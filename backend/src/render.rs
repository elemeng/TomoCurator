//! Background preview renderer.
//!
//! Frames are pushed into a queue as soon as they are discovered during a scan
//! (or requested by the frontend), and a fixed pool of worker threads renders
//! them at full speed — independent of any frontend request rate or network
//! speed. Results are written to the memory cache and disk cache; waiters
//! observe the shared job status instead of triggering a render themselves.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, LazyLock, Mutex};
use std::time::Instant;

use crate::cache::lru::PngCache;
use crate::image::contrast::autocontrast_minmax;
use crate::image::encoder::{ImageFormat, cache_disk_path, encode_image, save_encoded};
use crate::image::reader::read_image;
use crate::models::types::TiltSeries;

/// Global in-memory preview cache (keyed by ts_id, frame, bin, format).
pub static PREVIEW_CACHE: LazyLock<Mutex<PngCache>> =
    LazyLock::new(|| Mutex::new(PngCache::new(2048)));

/// Number of concurrent render jobs.
///
/// Defaults to the number of available cores (`nproc`): the workload is
/// CPU-bound per frame (MRC slice conversion + Lanczos resize + contrast +
/// encode) and measured throughput scales with the number of jobs in flight.
/// No memory-based cap is applied — target hosts (HPC nodes) have ample RAM.
/// `PREVIEW_WORKERS` can override the default explicitly.
fn worker_count() -> usize {
    if let Ok(value) = std::env::var("PREVIEW_WORKERS")
        && let Ok(parsed) = value.parse::<usize>()
        && parsed > 0
    {
        return parsed;
    }
    std::thread::available_parallelism()
        .map(|n| n.get().max(2))
        .unwrap_or(2)
}

#[derive(Debug, Clone)]
pub struct RenderJob {
    pub ts_id: String,
    pub frame_id: i32,
    pub mrc_path: String,
    pub bin: i32,
    pub format: ImageFormat,
    pub png_dir: Option<String>,
}

impl RenderJob {
    fn key(&self) -> String {
        job_key(&self.ts_id, self.frame_id, self.bin, self.format)
    }
}

pub fn job_key(ts_id: &str, frame_id: i32, bin: i32, format: ImageFormat) -> String {
    format!("{ts_id}_{frame_id}_bin{bin}_{}", format.extension())
}

/// Outcome of a render job.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct JobOutcome {
    /// Disk mtime of the preview file (when the disk cache is configured and
    /// the write/read succeeded).
    pub mtime: Option<u64>,
    /// True when an existing on-disk preview was reused instead of rendering
    /// the MRC again.
    pub cached: bool,
}

/// Result of a render job: outcome or error message.
pub type JobResult = Result<JobOutcome, String>;

#[derive(Debug, Clone)]
enum JobStatus {
    Queued,
    Running,
    Done(JobResult),
}

#[derive(Default)]
struct QueueState {
    pending: VecDeque<RenderJob>,
    status: HashMap<String, JobStatus>,
}

static QUEUE: LazyLock<(Mutex<QueueState>, Condvar)> =
    LazyLock::new(|| (Mutex::new(QueueState::default()), Condvar::new()));

static WORKERS: LazyLock<()> = LazyLock::new(|| {
    let count = worker_count();
    tracing::info!("starting {count} preview render worker(s)");
    for index in 0..count {
        std::thread::Builder::new()
            .name(format!("preview-render-{index}"))
            .spawn(worker_loop)
            .expect("spawn preview render worker thread");
    }
});

fn ensure_workers() {
    LazyLock::force(&WORKERS);
}

// ── Diagnostics counters (read by the `--debug` stats reporter) ──────────

static COMPLETED_JOBS: AtomicU64 = AtomicU64::new(0);
static RENDERED_JOBS: AtomicU64 = AtomicU64::new(0);
static CACHED_JOBS: AtomicU64 = AtomicU64::new(0);
static FAILED_JOBS: AtomicU64 = AtomicU64::new(0);
static RENDER_NANOS: AtomicU64 = AtomicU64::new(0);
static RUNNING_JOBS: AtomicU64 = AtomicU64::new(0);

/// Snapshot of render-pool counters for diagnostics (`--debug`).
#[derive(Debug, Clone, Copy, Default)]
pub struct RenderStats {
    pub completed: u64,
    pub rendered: u64,
    pub cached: u64,
    pub failed: u64,
    pub render_nanos: u64,
    pub queue_len: usize,
    pub inflight: u64,
}

pub fn stats() -> RenderStats {
    let queue_len = QUEUE.0.lock().map(|state| state.pending.len()).unwrap_or(0);
    RenderStats {
        completed: COMPLETED_JOBS.load(Ordering::Relaxed),
        rendered: RENDERED_JOBS.load(Ordering::Relaxed),
        cached: CACHED_JOBS.load(Ordering::Relaxed),
        failed: FAILED_JOBS.load(Ordering::Relaxed),
        render_nanos: RENDER_NANOS.load(Ordering::Relaxed),
        queue_len,
        inflight: RUNNING_JOBS.load(Ordering::Relaxed),
    }
}

fn file_mtime(path: &std::path::Path) -> Option<u64> {
    std::fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
}

/// Drop all queued jobs and status entries (called when a new scan starts).
pub fn reset() {
    let (lock, condvar) = &*QUEUE;
    if let Ok(mut state) = lock.lock() {
        state.pending.clear();
        state.status.clear();
        condvar.notify_all();
    }
}

/// Forget every render artifact of one tilt series: queued/waiting job
/// statuses and the in-memory preview cache. Disk previews are cleaned up by
/// the caller (needs the png_dir configuration).
pub fn invalidate_tilt_series(ts_id: &str) {
    let (lock, condvar) = &*QUEUE;
    if let Ok(mut state) = lock.lock() {
        state.pending.retain(|job| job.ts_id != ts_id);
        state
            .status
            .retain(|key, _| !job_key_belongs_to_ts(key, ts_id));
        condvar.notify_all();
    }
    if let Ok(mut cache) = PREVIEW_CACHE.lock() {
        cache.remove_ts(ts_id);
    }
}

/// Whether a `job_key` (`{ts_id}_{frame_id}_bin{bin}_{ext}`) belongs to
/// `ts_id`. Avoids matching another series whose id merely shares a prefix
/// (e.g. `Position_1_1` vs `Position_1_1_2`).
fn job_key_belongs_to_ts(key: &str, ts_id: &str) -> bool {
    key.strip_prefix(ts_id)
        .and_then(|rest| rest.strip_prefix('_'))
        .and_then(|rest| rest.split('_').next())
        .is_some_and(|frame| !frame.is_empty() && frame.chars().all(|c| c.is_ascii_digit()))
}

/// Add a job to the queue unless the same key is already queued, running, or
/// finished.
fn enqueue_locked(state: &mut QueueState, job: RenderJob) {
    let key = job.key();
    if state.status.contains_key(&key) {
        return;
    }
    state.status.insert(key, JobStatus::Queued);
    state.pending.push_back(job);
    let (_, condvar) = &*QUEUE;
    condvar.notify_all();
}

/// Queue every frame of a tilt series that has an absolute resolved image path.
pub fn enqueue_tilt_series(ts: &TiltSeries, png_dir: Option<&str>, bin: i32, format: ImageFormat) {
    ensure_workers();
    let (lock, _) = &*QUEUE;
    if let Ok(mut state) = lock.lock() {
        for frame in &ts.frames {
            if !frame.mrc_path.starts_with('/') {
                continue;
            }
            enqueue_locked(
                &mut state,
                RenderJob {
                    ts_id: ts.id.clone(),
                    frame_id: frame.z_index,
                    mrc_path: frame.mrc_path.clone(),
                    bin,
                    format,
                    png_dir: png_dir.map(str::to_string),
                },
            );
        }
    }
}

/// Queue `job` if needed and block until its result is available.
///
/// If a scan reset clears the job while we wait, the job is re-enqueued with
/// the new scan's settings (the stored `png_dir` is refreshed from the job
/// passed in by the caller).
pub fn wait(job: RenderJob) -> JobResult {
    ensure_workers();
    let key = job.key();
    let (lock, condvar) = &*QUEUE;

    let mut state = match lock.lock() {
        Ok(state) => state,
        Err(e) => return Err(format!("preview queue lock poisoned: {e}")),
    };

    loop {
        match state.status.get(&key) {
            Some(JobStatus::Done(result)) => return result.clone(),
            Some(_) => {
                state = match condvar.wait(state) {
                    Ok(state) => state,
                    Err(e) => return Err(format!("preview queue lock poisoned: {e}")),
                };
            }
            None => {
                // Job was never queued or was cleared by a reset.
                enqueue_locked(&mut state, job.clone());
            }
        }
    }
}

/// Queue missing jobs and block until every requested key has finished.
///
/// Returns a map of key -> result for the keys that were requested.
pub fn wait_all(jobs: Vec<RenderJob>) -> HashMap<String, JobResult> {
    ensure_workers();
    let (lock, condvar) = &*QUEUE;

    let pending: HashMap<String, RenderJob> =
        jobs.into_iter().map(|job| (job.key(), job)).collect();
    let mut results: HashMap<String, JobResult> = HashMap::new();

    let mut state = match lock.lock() {
        Ok(state) => state,
        Err(e) => {
            let message = format!("preview queue lock poisoned: {e}");
            for key in pending.keys() {
                results.insert(key.clone(), Err(message.clone()));
            }
            return results;
        }
    };

    for job in pending.values() {
        enqueue_locked(&mut state, job.clone());
    }

    loop {
        for (key, job) in &pending {
            if results.contains_key(key) {
                continue;
            }
            match state.status.get(key) {
                Some(JobStatus::Done(result)) => {
                    results.insert(key.clone(), result.clone());
                }
                Some(_) => {}
                None => {
                    // Cleared by a scan reset: re-enqueue in the new project.
                    enqueue_locked(&mut state, job.clone());
                }
            }
        }
        if results.len() == pending.len() {
            return results;
        }
        state = match condvar.wait(state) {
            Ok(state) => state,
            Err(e) => {
                let message = format!("preview queue lock poisoned: {e}");
                for key in pending.keys() {
                    results
                        .entry(key.clone())
                        .or_insert_with(|| Err(message.clone()));
                }
                return results;
            }
        };
    }
}

fn worker_loop() {
    let (lock, condvar) = &*QUEUE;
    loop {
        let job = {
            let mut state = match lock.lock() {
                Ok(state) => state,
                Err(_) => return,
            };
            loop {
                if let Some(job) = state.pending.pop_front() {
                    let key = job.key();
                    state.status.insert(key, JobStatus::Running);
                    break job;
                }
                state = match condvar.wait(state) {
                    Ok(state) => state,
                    Err(_) => return,
                };
            }
        };

        let key = job.key();
        let started = Instant::now();
        RUNNING_JOBS.fetch_add(1, Ordering::Relaxed);
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| render_job(&job)))
            .unwrap_or_else(|_| Err(format!("preview render panicked for {key}")));
        RUNNING_JOBS.fetch_sub(1, Ordering::Relaxed);
        let elapsed = started.elapsed();
        RENDER_NANOS.fetch_add(elapsed.as_nanos() as u64, Ordering::Relaxed);
        COMPLETED_JOBS.fetch_add(1, Ordering::Relaxed);
        match &result {
            Ok(outcome) if outcome.cached => {
                CACHED_JOBS.fetch_add(1, Ordering::Relaxed);
            }
            Ok(_) => {
                RENDERED_JOBS.fetch_add(1, Ordering::Relaxed);
            }
            Err(e) => {
                FAILED_JOBS.fetch_add(1, Ordering::Relaxed);
                tracing::debug!(
                    target: "render",
                    "job failed after {:.1}ms: {key}: {e}",
                    elapsed.as_secs_f64() * 1000.0
                );
            }
        }
        if crate::diag::debug_enabled() {
            let outcome = match &result {
                Ok(o) if o.cached => "cached",
                Ok(_) => "rendered",
                Err(_) => "failed",
            };
            tracing::debug!(
                target: "render",
                "job {outcome} in {:.1}ms: {key} ({})",
                elapsed.as_secs_f64() * 1000.0,
                job.mrc_path
            );
        }

        if let Ok(mut state) = lock.lock() {
            state.status.insert(key, JobStatus::Done(result));
            condvar.notify_all();
        }
    }
}

/// Render one preview synchronously, writing it to the memory cache and
/// (when configured) the disk cache. Returns the disk mtime when written.
///
/// A preview already present on disk is reused instead of re-rendered (the
/// MRC source is immutable), so rescans with a populated preview directory
/// finish almost instantly.
pub fn render_job(job: &RenderJob) -> JobResult {
    // Reuse an existing on-disk preview when available.
    if let Some(dir) = job.png_dir.as_deref() {
        let disk_path = cache_disk_path(dir, &job.ts_id, job.frame_id, job.bin, job.format);
        if let Ok(data) = std::fs::read(&disk_path) {
            let disk_mtime = file_mtime(&disk_path);
            let mut cache = PREVIEW_CACHE
                .lock()
                .map_err(|e| format!("cache lock error: {e}"))?;
            cache.put(
                &job.ts_id,
                job.frame_id,
                job.bin,
                job.format.extension(),
                data,
                disk_mtime,
            );
            return Ok(JobOutcome {
                mtime: disk_mtime,
                cached: true,
            });
        }
    }

    let debug = crate::diag::debug_enabled();
    let t_start = Instant::now();

    // Read the single slice (one MRC slice per frame).
    let img_f32 = read_image(&job.mrc_path)?;
    let t_read = t_start.elapsed();

    // Bin if needed.
    let binned = if job.bin > 1 {
        crate::image::binning::bin_ndarray(&img_f32, job.bin as usize)
    } else {
        img_f32
    };
    let t_bin = t_start.elapsed();

    // Apply autocontrast.
    let contrasted = autocontrast_minmax(&binned, 0.1, 99.9, 0.75, false);
    let t_contrast = t_start.elapsed();

    // Encode once; reuse bytes for disk and memory caches.
    let data = encode_image(&contrasted, job.format)?;
    let t_encode = t_start.elapsed();

    let disk_mtime = job.png_dir.as_deref().and_then(|dir| {
        let disk_path = cache_disk_path(dir, &job.ts_id, job.frame_id, job.bin, job.format);
        if save_encoded(&data, &disk_path).is_ok() {
            file_mtime(&disk_path)
        } else {
            None
        }
    });

    if debug {
        let ms = |d: std::time::Duration| d.as_secs_f64() * 1000.0;
        tracing::debug!(
            target: "render",
            "phases: read={:.1}ms bin={:.1}ms contrast={:.1}ms encode={:.1}ms write={:.1}ms out={}KiB ({}x{})",
            ms(t_read),
            ms(t_bin.saturating_sub(t_read)),
            ms(t_contrast.saturating_sub(t_bin)),
            ms(t_encode.saturating_sub(t_contrast)),
            ms(t_start.elapsed().saturating_sub(t_encode)),
            data.len() / 1024,
            contrasted.dim().1,
            contrasted.dim().0,
        );
    }

    {
        let mut cache = PREVIEW_CACHE
            .lock()
            .map_err(|e| format!("cache lock error: {e}"))?;
        cache.put(
            &job.ts_id,
            job.frame_id,
            job.bin,
            job.format.extension(),
            data,
            disk_mtime,
        );
    }

    Ok(JobOutcome {
        mtime: disk_mtime,
        cached: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn job_keys_include_format_and_bin() {
        let a = job_key("TS", 5, 8, ImageFormat::WebP);
        let b = job_key("TS", 5, 8, ImageFormat::Png);
        let c = job_key("TS", 5, 4, ImageFormat::WebP);
        assert_ne!(a, b);
        assert_ne!(a, c);
        assert!(a.ends_with("_webp"));
        assert!(b.ends_with("_png"));
    }

    #[test]
    fn duplicate_jobs_are_not_enqueued() {
        let key = job_key("dup_test", 1, 8, ImageFormat::WebP);
        let (lock, _) = &*QUEUE;
        let mut state = lock.lock().expect("queue lock");
        // Ensure a clean slate for this key even if other tests used the queue.
        state.status.remove(&key);
        state.pending.retain(|job| job.key() != key);

        let job = RenderJob {
            ts_id: "dup_test".to_string(),
            frame_id: 1,
            mrc_path: "/nonexistent.mrc".to_string(),
            bin: 8,
            format: ImageFormat::WebP,
            png_dir: None,
        };
        let before = state.pending.len();
        enqueue_locked(&mut state, job.clone());
        assert_eq!(state.pending.len(), before + 1);
        enqueue_locked(&mut state, job);
        assert_eq!(state.pending.len(), before + 1);

        state.status.remove(&key);
        state.pending.retain(|job| job.key() != key);
    }
}
