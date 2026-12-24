//! Background preview renderer.
//!
//! Frames are pushed into a queue as soon as they are discovered during a scan
//! (or requested by the frontend), and a fixed pool of worker threads renders
//! them at full speed — independent of any frontend request rate or network
//! speed. Results are written to the memory cache and disk cache; waiters
//! observe the shared job status instead of triggering a render themselves.

use std::collections::{HashMap, VecDeque};
use std::sync::{Condvar, LazyLock, Mutex};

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

    let pending: HashMap<String, RenderJob> = jobs
        .into_iter()
        .map(|job| (job.key(), job))
        .collect();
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
                    results.entry(key.clone()).or_insert_with(|| Err(message.clone()));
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
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| render_job(&job)))
            .unwrap_or_else(|_| Err(format!("preview render panicked for {key}")));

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

    // Read the single slice (one MRC slice per frame).
    let img_f32 = read_image(&job.mrc_path)?;

    // Bin if needed.
    let binned = if job.bin > 1 {
        crate::image::binning::bin_ndarray(&img_f32, job.bin as usize)
    } else {
        img_f32
    };

    // Apply autocontrast.
    let contrasted = autocontrast_minmax(&binned, 0.1, 99.9, 0.75, false);

    // Encode once; reuse bytes for disk and memory caches.
    let data = encode_image(&contrasted, job.format)?;

    let disk_mtime = job.png_dir.as_deref().and_then(|dir| {
        let disk_path = cache_disk_path(dir, &job.ts_id, job.frame_id, job.bin, job.format);
        if save_encoded(&data, &disk_path).is_ok() {
            file_mtime(&disk_path)
        } else {
            None
        }
    });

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





