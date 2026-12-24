use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use axum::{
    extract::Path as AxumPath,
    extract::Query,
    http::{HeaderValue, StatusCode, header},
    response::IntoResponse,
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::oneshot;

use crate::cache::lru::PngCache;
use crate::image::contrast::autocontrast_minmax;
use crate::image::encoder::{
    ImageFormat, cache_disk_path, encode_image, save_encoded,
};
use crate::image::reader::read_image;
use crate::state::project_state::PROJECT_STATE;

type InFlightTask = oneshot::Receiver<(Vec<u8>, Option<u64>)>;

/// Global preview cache (keyed by ts_id, frame, bin, format).
static PREVIEW_CACHE: LazyLock<Mutex<PngCache>> =
    LazyLock::new(|| Mutex::new(PngCache::new(2048)));

/// In-flight task deduplication.
static INFLIGHT: LazyLock<Mutex<HashMap<String, InFlightTask>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Deserialize)]
pub struct PreviewParams {
    bin: Option<i32>,
    /// Output format: `webp` (default) or `png`.
    format: Option<String>,
}

pub fn router() -> axum::Router {
    axum::Router::new()
        .route("/{ts_id}/{frame_id}", axum::routing::get(get_preview))
        .route("/{ts_id}/frame-mtimes", axum::routing::get(get_mtimes))
        .route("/capabilities", axum::routing::get(get_capabilities))
}

/// Read the mtime of a file on disk, if it exists.
fn file_mtime(p: &std::path::Path) -> Option<u64> {
    std::fs::metadata(p).ok().and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
}

/// Build the downstream cache key for in-flight deduplication.
fn task_key(ts_id: &str, frame_id: i32, bin: i32, format: ImageFormat) -> String {
    format!("{ts_id}_{frame_id}_bin{bin}_{}", format.extension())
}

async fn get_preview(
    AxumPath((ts_id, frame_id)): AxumPath<(String, i32)>,
    Query(params): Query<PreviewParams>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let bin = params.bin.unwrap_or(8);
    let format = ImageFormat::from_query(params.format.as_deref());

    if ![1, 2, 4, 8].contains(&bin) {
        return Err((
            StatusCode::BAD_REQUEST,
            "bin must be 1, 2, 4, or 8".to_string(),
        ));
    }

    let task_key = task_key(&ts_id, frame_id, bin, format);

    // 1. Hot memory cache.
    {
        let mut cache = PREVIEW_CACHE.lock().map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("cache lock error: {e}"),
            )
        })?;
        if let Some(entry) = cache.get(&ts_id, frame_id, bin, format.extension()) {
            return Ok(build_response(
                entry.data.clone(),
                entry.mtime,
                format,
            ));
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
            return Ok(build_response(data, mtime, format));
        }
    }

    // 3. Deduplicate concurrent generation.
    let existing_rx = {
        let mut inflight = INFLIGHT.lock().map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("lock error: {e}"),
            )
        })?;
        inflight.remove(&task_key)
    };
    if let Some(rx) = existing_rx {
        let (data, mtime) = rx.await.map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "task cancelled".to_string(),
            )
        })?;
        return Ok(build_response(data, mtime, format));
    }

    let (tx, rx) = oneshot::channel();
    {
        let mut inflight = INFLIGHT.lock().map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("lock error: {e}"),
            )
        })?;
        inflight.insert(task_key.clone(), rx);
    }

    // 4. Generate outside the async runtime: one MRC slice, bin, contrast,
    //    encode once.
    let result = {
        let ts = PROJECT_STATE
            .get_tilt_series(&ts_id)
            .await
            .ok_or_else(|| (StatusCode::NOT_FOUND, format!("tilt series not found: {ts_id}")))?;

        let frame = ts
            .frames
            .iter()
            .find(|f| f.z_index == frame_id)
            .ok_or_else(|| (StatusCode::NOT_FOUND, format!("frame not found: {frame_id}")))?;

        let mrc_path = frame.mrc_path.clone();
        let ts_id_clone = ts_id.clone();

        tokio::task::spawn_blocking(move || {
            generate_preview(
                &mrc_path,
                &ts_id_clone,
                frame_id,
                bin,
                format,
                png_dir.as_deref(),
            )
        })
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("task error: {e}")))?
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
    };

    {
        let mut inflight = INFLIGHT.lock().map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("lock error: {e}"),
            )
        })?;
        inflight.remove(&task_key);
    }

    let (data, disk_mtime) = result;
    let _ = tx.send((data.clone(), disk_mtime));
    Ok(build_response(data, disk_mtime, format))
}

#[derive(Serialize)]
struct MtimesResponse {
    mtimes: HashMap<i32, u64>,
}

/// Return the disk mtime for every frame of a tilt series without generating
/// or transmitting preview data.
async fn get_mtimes(
    AxumPath(ts_id): AxumPath<String>,
    Query(params): Query<PreviewParams>,
) -> Result<Json<MtimesResponse>, (StatusCode, String)> {
    let bin = params.bin.unwrap_or(8);
    let format = ImageFormat::from_query(params.format.as_deref());

    if ![1, 2, 4, 8].contains(&bin) {
        return Err((
            StatusCode::BAD_REQUEST,
            "bin must be 1, 2, 4, or 8".to_string(),
        ));
    }

    let png_dir = match PROJECT_STATE.config.read().await.as_ref() {
        Some(cfg) => cfg.png_dir.clone(),
        None => return Ok(Json(MtimesResponse { mtimes: HashMap::new() })),
    };

    let ts = PROJECT_STATE
        .get_tilt_series(&ts_id)
        .await
        .ok_or_else(|| (StatusCode::NOT_FOUND, format!("tilt series not found: {ts_id}")))?;

    let mut mtimes = HashMap::with_capacity(ts.frames.len());
    for frame in &ts.frames {
        let disk_path = cache_disk_path(&png_dir, &ts_id, frame.z_index, bin, format);
        if let Some(mtime) = file_mtime(&disk_path) {
            mtimes.insert(frame.z_index, mtime);
        }
    }

    Ok(Json(MtimesResponse { mtimes }))
}

/// Build a preview response with the requested content type and disk mtime.
fn build_response(
    data: Vec<u8>,
    disk_mtime: Option<u64>,
    format: ImageFormat,
) -> impl IntoResponse {
    let ctype = HeaderValue::from_static(format.content_type());
    let mtime_str = disk_mtime.map(|m| m.to_string());
    let mtime_hdr = mtime_str.as_ref().and_then(|s| HeaderValue::from_str(s).ok());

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

fn generate_preview(
    mrc_path: &str,
    ts_id: &str,
    frame_id: i32,
    bin: i32,
    format: ImageFormat,
    png_dir: Option<&str>,
) -> Result<(Vec<u8>, Option<u64>), String> {
    // Read the single slice (one MRC slice per frame).
    let img_f32 = read_image(mrc_path)?;

    // Bin if needed.
    let binned = if bin > 1 {
        crate::image::binning::bin_ndarray(&img_f32, bin as usize)
    } else {
        img_f32
    };

    // Apply autocontrast.
    let contrasted = autocontrast_minmax(&binned, 0.1, 99.9, 0.75, false);

    // Encode once and reuse the bytes for both disk and memory caches.
    let data = encode_image(&contrasted, format)?;

    let disk_mtime = png_dir.and_then(|dir| {
        let disk_path = cache_disk_path(dir, ts_id, frame_id, bin, format);
        if save_encoded(&data, &disk_path).is_ok() {
            file_mtime(&disk_path)
        } else {
            None
        }
    });

    let mut cache = PREVIEW_CACHE
        .lock()
        .map_err(|e| format!("cache lock error: {e}"))?;
    cache.put(
        ts_id,
        frame_id,
        bin,
        format.extension(),
        data.clone(),
        disk_mtime,
    );

    Ok((data, disk_mtime))
}

async fn get_capabilities() -> Json<Value> {
    Json(json!({
        "supported_bins": [1, 2, 4, 8],
        "default_bin": 8,
        "format": "webp",
        "formats": ["webp", "png"]
    }))
}
