//! Diagnostics for `--debug`: periodic throughput, CPU and memory stats plus
//! lightweight CPU sampling from `/proc` (Linux). All output goes through
//! `tracing` at DEBUG level, so nothing is printed unless `--debug` (or
//! `RUST_LOG=debug`) is enabled.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use axum::extract::Request;
use axum::middleware::Next;
use axum::response::Response;

static DEBUG: AtomicBool = AtomicBool::new(false);

static REQ_COUNT: AtomicU64 = AtomicU64::new(0);
static REQ_NANOS: AtomicU64 = AtomicU64::new(0);

pub fn set_debug(enabled: bool) {
    DEBUG.store(enabled, Ordering::Relaxed);
}

pub fn debug_enabled() -> bool {
    DEBUG.load(Ordering::Relaxed)
}

/// Axum middleware: measures each request and, in debug mode, logs method,
/// path, status and duration. Cheap when debug is off (two clock calls).
pub async fn request_timing(request: Request, next: Next) -> Response {
    let method = request.method().clone();
    let path = request
        .uri()
        .path_and_query()
        .map(|p| p.as_str().to_string())
        .unwrap_or_default();
    let started = Instant::now();
    let response = next.run(request).await;
    let elapsed = started.elapsed();
    record_request(elapsed);
    if debug_enabled() {
        let status = response.status().as_u16();
        // Preview image payloads are large; keep the line compact.
        tracing::debug!(
            target: "http",
            "{method} {path} -> {status} in {:.1}ms",
            elapsed.as_secs_f64() * 1000.0
        );
    }
    response
}

/// Record one handled HTTP request (used for req/s + average latency stats).
pub fn record_request(duration: Duration) {
    REQ_COUNT.fetch_add(1, Ordering::Relaxed);
    REQ_NANOS.fetch_add(duration.as_nanos() as u64, Ordering::Relaxed);
}

fn proc_cpu_seconds() -> Option<f64> {
    // /proc/self/stat: utime (field 14) and stime (field 15), after `) `.
    let stat = std::fs::read_to_string("/proc/self/stat").ok()?;
    let after_comm = stat.rsplit_once(')')?.1;
    let fields: Vec<&str> = after_comm.split_whitespace().collect();
    let utime: f64 = fields.get(11)?.parse().ok()?;
    let stime: f64 = fields.get(12)?.parse().ok()?;
    // Linux USER_HZ is 100 on virtually all builds.
    Some((utime + stime) / 100.0)
}

/// System-wide CPU time as (total busy seconds, total seconds) since boot.
fn system_cpu_seconds() -> Option<(f64, f64)> {
    let stat = std::fs::read_to_string("/proc/stat").ok()?;
    let line = stat.lines().next()?;
    let mut nums = line
        .split_whitespace()
        .skip(1)
        .map(|v| v.parse::<f64>().ok());
    let user = nums.next()??;
    let nice = nums.next()?.unwrap_or(0.0);
    let system = nums.next()?.unwrap_or(0.0);
    let idle = nums.next()??;
    let iowait = nums.next()?.unwrap_or(0.0);
    let irq = nums.next()?.unwrap_or(0.0);
    let softirq = nums.next()?.unwrap_or(0.0);
    let steal = nums.next()?.unwrap_or(0.0);
    let busy = user + nice + system + irq + softirq + steal;
    let total = busy + idle + iowait;
    let hz = 100.0;
    Some((busy / hz, total / hz))
}

fn rss_mb() -> Option<f64> {
    // /proc/self/statm: size resident ... (in pages)
    let statm = std::fs::read_to_string("/proc/self/statm").ok()?;
    let resident: f64 = statm.split_whitespace().nth(1)?.parse().ok()?;
    Some(resident * 4096.0 / (1024.0 * 1024.0))
}

fn cores() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
}

/// Background thread that prints one aggregated line per second while debug
/// mode is active: render throughput, queue depth, CPU cores used, RSS and
/// HTTP request rate/latency.
pub fn spawn_stats_reporter() {
    std::thread::Builder::new()
        .name("diag-stats".to_string())
        .spawn(|| {
            let mut last = Instant::now();
            let mut prev_proc = proc_cpu_seconds();
            let mut prev_sys = system_cpu_seconds();
            let mut prev_jobs: u64 = 0;
            let mut prev_reqs: u64 = 0;
            let mut prev_req_nanos: u64 = 0;
            let total_cores = cores();

            loop {
                std::thread::sleep(Duration::from_secs(1));
                if !debug_enabled() {
                    last = Instant::now();
                    prev_proc = proc_cpu_seconds();
                    prev_sys = system_cpu_seconds();
                    let s = crate::render::stats();
                    prev_jobs = s.completed;
                    prev_reqs = REQ_COUNT.load(Ordering::Relaxed);
                    prev_req_nanos = REQ_NANOS.load(Ordering::Relaxed);
                    continue;
                }
                let now = Instant::now();
                let wall = now.duration_since(last).as_secs_f64().max(0.001);
                last = now;

                let proc = proc_cpu_seconds();
                let sys = system_cpu_seconds();
                let proc_cores = match (proc, prev_proc) {
                    (Some(now), Some(prev)) => (now - prev) / wall,
                    _ => 0.0,
                };
                let sys_cores = match (sys, prev_sys) {
                    (Some((busy, total)), Some((pbusy, ptotal))) => {
                        (busy - pbusy) / (total - ptotal).max(0.001) * total_cores as f64
                    }
                    _ => 0.0,
                };
                prev_proc = proc;
                prev_sys = sys;

                let s = crate::render::stats();
                let jobs_delta = s.completed.saturating_sub(prev_jobs);
                let fps = jobs_delta as f64 / wall;
                prev_jobs = s.completed;

                let reqs = REQ_COUNT.load(Ordering::Relaxed);
                let req_nanos = REQ_NANOS.load(Ordering::Relaxed);
                let req_delta = reqs.saturating_sub(prev_reqs);
                let req_rps = req_delta as f64 / wall;
                let req_avg_ms = if req_delta > 0 {
                    (req_nanos.saturating_sub(prev_req_nanos) as f64 / req_delta as f64) / 1e6
                } else {
                    0.0
                };
                prev_reqs = reqs;
                prev_req_nanos = req_nanos;

                let avg_job_ms = if s.completed > 0 {
                    s.render_nanos as f64 / s.completed as f64 / 1e6
                } else {
                    0.0
                };

                tracing::debug!(
                    target: "perf",
                    "render={:.1}fps jobs={} (+{}) rendered={} cached={} failed={} queue={} running={} avg_job={:.1}ms | \
                     cpu process={:.2}/{total_cores} system={:.2}/{total_cores} | rss={:.0}MB | http={:.1}req/s avg={:.1}ms total={}",
                    fps,
                    s.completed,
                    jobs_delta,
                    s.rendered,
                    s.cached,
                    s.failed,
                    s.queue_len,
                    s.inflight,
                    avg_job_ms,
                    proc_cores,
                    sys_cores,
                    rss_mb().unwrap_or(0.0),
                    req_rps,
                    req_avg_ms,
                    reqs,
                );
            }
        })
        .expect("spawn diag-stats thread");
}
