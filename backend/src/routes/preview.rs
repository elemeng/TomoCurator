use axum::{
    Json,
    extract::Path as AxumPath,
    extract::Query,
    http::{HeaderValue, StatusCode, header},
    response::IntoResponse,
};
use serde::{Deserialize, Serialize};

use crate::image::encoder::{ImageFormat, cache_disk_path};
use crate::models::types::Frame;
use crate::render::{self, PREVIEW_CACHE, RenderJob};
use crate::state::project_state::PROJECT_STATE;

#[derive(Deserialize)]
pub struct PreviewParams {
    bin: Option<i32>,
    /// Output format: `webp` (default) or `png`.
    format: Option<String>,
}

pub fn router() -> axum::Router {
    axum::Router::new()
        .route("/{ts_id}/warm", axum::routing::post(warm_previews))
        .route("/{ts_id}/{frame_id}", axum::routing::get(get_preview))
}

/// Read the mtime of a file on disk, if it exists.
fn file_mtime(p: &std::path::Path) -> Option<u64> {
    std::fs::metadata(p)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
}

fn validate_params(bin: i32) -> Result<(), (StatusCode, String)> {
    if ![1, 2, 4, 8].contains(&bin) {
        return Err((
            StatusCode::BAD_REQUEST,
            "bin must be 1, 2, 4, or 8".to_string(),
        ));
    }
    Ok(())
}

async fn get_preview(
    AxumPath((ts_id, frame_id)): AxumPath<(String, i32)>,
    Query(params): Query<PreviewParams>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let bin = params.bin.unwrap_or(8);
    let format = ImageFormat::from_query(params.format.as_deref());
    validate_params(bin)?;

    // 1. Hot memory cache.
    {
        let mut cache = PREVIEW_CACHE.lock().map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("cache lock error: {e}"),
            )
        })?;
        if let Some(entry) = cache.get(&ts_id, frame_id, bin, format.extension()) {
            let data = entry.data.clone();
            let mtime = entry.mtime;
            drop(cache);
            return Ok(build_response(data, mtime, format));
        }
    }

    // 2. Disk cache.
    let png_dir = PROJECT_STATE
        .config
        .read()
        .await
        .as_ref()
        .map(|cfg| cfg.png_dir.clone());
    if let Some(dir) = &png_dir {
        let disk_path = cache_disk_path(dir, &ts_id, frame_id, bin, format);
        if let Ok(data) = std::fs::read(&disk_path) {
            let mtime = file_mtime(&disk_path);
            {
                let mut cache = PREVIEW_CACHE.lock().map_err(|e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("cache lock error: {e}"),
                    )
                })?;
                cache.put(
                    &ts_id,
                    frame_id,
                    bin,
                    format.extension(),
                    data.clone(),
                    mtime,
                );
            }
            return Ok(build_response(data, mtime, format));
        }
    }

    // 3. Not cached yet: join the background render queue and wait for the
    //    result (the renderer itself runs at full speed independently).
    let ts = PROJECT_STATE.get_tilt_series(&ts_id).await.ok_or_else(|| {
        (
            StatusCode::NOT_FOUND,
            format!("tilt series not found: {ts_id}"),
        )
    })?;

    let frame = ts
        .frames
        .iter()
        .find(|f| f.z_index == frame_id)
        .ok_or_else(|| {
            (
                StatusCode::NOT_FOUND,
                format!("frame not found: {frame_id}"),
            )
        })?;

    if frame.mrc_path.starts_with('/') {
        let job = RenderJob {
            ts_id: ts_id.clone(),
            frame_id,
            mrc_path: frame.mrc_path.clone(),
            bin,
            format,
            png_dir: png_dir.clone(),
        };
        let outcome = tokio::task::spawn_blocking(move || render::wait(job))
            .await
            .map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("task error: {e}"),
                )
            })?
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let disk_mtime = outcome.mtime;

        // Read back the freshly cached bytes (just written by the renderer).
        let data = {
            let mut cache = PREVIEW_CACHE.lock().map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("cache lock error: {e}"),
                )
            })?;
            cache
                .get(&ts_id, frame_id, bin, format.extension())
                .map(|entry| entry.data.clone())
                .ok_or_else(|| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "preview render finished but cache entry is missing".to_string(),
                    )
                })?
        };

        return Ok(build_response(data, disk_mtime, format));
    }

    Ok(build_response(Vec::new(), None, format))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WarmFrame {
    z_index: i32,
    mtime: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WarmError {
    z_index: i32,
    error: String,
}

#[derive(Serialize)]
struct WarmResponse {
    frames: Vec<WarmFrame>,
    /// Frames newly rendered (not already on disk).
    rendered: usize,
    /// Frames whose preview already existed on disk and was reused.
    cached: usize,
    total: usize,
    errors: Vec<WarmError>,
}

/// Ensure every frame of a tilt series has a preview.
///
/// The actual rendering is performed by the background render pool (which is
/// already fed during the scan); this endpoint just waits for the queued jobs
/// for the requested `bin`/`format` to finish and reports per-frame mtimes and
/// errors. Callers never block the renderer, and concurrent calls join the
/// same jobs.
async fn warm_previews(
    AxumPath(ts_id): AxumPath<String>,
    Query(params): Query<PreviewParams>,
) -> Result<Json<WarmResponse>, (StatusCode, String)> {
    let bin = params.bin.unwrap_or(8);
    let format = ImageFormat::from_query(params.format.as_deref());
    validate_params(bin)?;

    let ts = PROJECT_STATE.get_tilt_series(&ts_id).await.ok_or_else(|| {
        (
            StatusCode::NOT_FOUND,
            format!("tilt series not found: {ts_id}"),
        )
    })?;

    let png_dir = PROJECT_STATE
        .config
        .read()
        .await
        .as_ref()
        .map(|cfg| cfg.png_dir.clone());

    let frames: Vec<Frame> = ts
        .frames
        .iter()
        .filter(|f| f.mrc_path.starts_with('/'))
        .cloned()
        .collect();
    let total = ts.frames.len();

    let jobs: Vec<RenderJob> = frames
        .iter()
        .map(|frame| RenderJob {
            ts_id: ts_id.clone(),
            frame_id: frame.z_index,
            mrc_path: frame.mrc_path.clone(),
            bin,
            format,
            png_dir: png_dir.clone(),
        })
        .collect();

    let results = tokio::task::spawn_blocking(move || render::wait_all(jobs))
        .await
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("task error: {e}"),
            )
        })?;

    let mut frames_out = Vec::new();
    let mut errors = Vec::new();
    let mut rendered = 0;
    let mut cached = 0;

    for frame in &frames {
        let key = render::job_key(&ts_id, frame.z_index, bin, format);
        match results.get(&key) {
            Some(Ok(outcome)) => {
                if outcome.cached {
                    cached += 1;
                } else {
                    rendered += 1;
                }
                let mtime = outcome.mtime.unwrap_or_else(|| {
                    // Rendered only in memory (no disk cache configured).
                    result_mtime_from_cache(&ts_id, frame.z_index, bin, format).unwrap_or(0)
                });
                frames_out.push(WarmFrame {
                    z_index: frame.z_index,
                    mtime,
                });
            }
            Some(Err(e)) => errors.push(WarmError {
                z_index: frame.z_index,
                error: e.clone(),
            }),
            None => errors.push(WarmError {
                z_index: frame.z_index,
                error: "preview job was not scheduled".to_string(),
            }),
        }
    }

    tracing::info!(
        "warm {}: rendered={} cached={} total={} errors={}",
        ts_id,
        rendered,
        cached,
        total,
        errors.len()
    );

    Ok(Json(WarmResponse {
        frames: frames_out,
        rendered,
        cached,
        total,
        errors,
    }))
}

fn result_mtime_from_cache(
    ts_id: &str,
    frame_id: i32,
    bin: i32,
    format: ImageFormat,
) -> Option<u64> {
    let mut cache = PREVIEW_CACHE.lock().ok()?;
    cache
        .get(ts_id, frame_id, bin, format.extension())
        .and_then(|entry| entry.mtime)
}

/// Build a preview response with the requested content type and disk mtime.
fn build_response(
    data: Vec<u8>,
    disk_mtime: Option<u64>,
    format: ImageFormat,
) -> impl IntoResponse {
    let ctype = HeaderValue::from_static(format.content_type());
    let mtime_str = disk_mtime.map(|m| m.to_string());
    let mtime_hdr = mtime_str
        .as_ref()
        .and_then(|s| HeaderValue::from_str(s).ok());

    match mtime_hdr {
        Some(hdr) => (
            [
                (header::CONTENT_TYPE, ctype),
                (header::HeaderName::from_static("x-png-mtime"), hdr),
            ],
            data,
        )
            .into_response(),
        None => ([(header::CONTENT_TYPE, ctype)], data).into_response(),
    }
}
