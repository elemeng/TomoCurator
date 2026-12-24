use std::path::Path;

use axum::{
    extract::Path as AxumPath,
    Json,
};
use serde_json::{json, Value};

use crate::mdoc::parser::parse_mdoc_file;
use crate::mdoc::writer::{create_timestamped_backup, write_mdoc_with_selections};
use crate::image::encoder::ImageFormat;
use crate::matcher::cut_match::{CutParams, ImageMatcher};
use crate::models::types::{
    DeleteAllRequest, SaveAllRequest, SaveAllResponse, ScanConfig, TiltSeries,
};
use crate::render;
use crate::state::project_state::PROJECT_STATE;

pub fn router() -> axum::Router {
    axum::Router::new()
        .route("/scan", axum::routing::post(scan_project))
        .route("/list", axum::routing::get(list_tilt_series))
        .route("/{ts_id}", axum::routing::get(get_tilt_series))
        .route("/save-all", axum::routing::post(save_all))
        .route("/delete-all", axum::routing::post(delete_all))
}

async fn scan_project(
    Json(config): Json<ScanConfig>,
) -> Result<axum::response::Response, (axum::http::StatusCode, String)> {
    use axum::body::Body;
    use axum::http::header;
    use axum::response::IntoResponse;

    tracing::info!("Scanning project: {:?}", config);

    // Validate the mdoc directory before streaming starts so a missing
    // directory still yields a proper HTTP 404.
    let mdoc_dir = Path::new(&config.mdoc_dir);
    if !mdoc_dir.exists() {
        return Err((
            axum::http::StatusCode::NOT_FOUND,
            format!("mdoc directory not found: {}", config.mdoc_dir),
        ));
    }

    PROJECT_STATE.set_config(config.clone()).await;

    // A new scan starts a fresh render queue: drop any leftover jobs from the
    // previous project.
    render::reset();

    // The walk and parse run on a blocking thread; each parsed tilt series is
    // pushed to the frontend immediately as one NDJSON line (so the UI can show
    // TS cards + placeholders while the rest of the scan is still running).
    let (tx, rx) = tokio::sync::mpsc::channel::<String>(64);
    let scan_config = config.clone();

    tokio::task::spawn_blocking(move || {
        let status = |phase: &str, detail: serde_json::Value| {
            serde_json::to_string(&serde_json::json!({
                "type": "status",
                "phase": phase,
                "detail": detail,
            }))
            .unwrap_or_default()
        };
        let _ = tx.blocking_send(status("indexing-images", serde_json::json!({})));

        let mut matcher = ImageMatcher::new(
            &scan_config.image_dir,
            CutParams::from_i32(
                scan_config.mdoc_prefix_cut,
                scan_config.mdoc_suffix_cut,
                scan_config.image_prefix_cut,
                scan_config.image_suffix_cut,
            ),
        );
        matcher.build_cache();
        let _ = tx.blocking_send(status(
            "scanning-mdocs",
            serde_json::json!({ "images": matcher.len() }),
        ));

        let mut found = 0usize;
        let walker = jwalk::WalkDir::new(Path::new(&scan_config.mdoc_dir))
            .max_depth(10)
            .skip_hidden(false)
            .sort(true);
        for entry in walker.into_iter().filter_map(|e| e.ok()) {
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("mdoc") {
                continue;
            }
            match parse_mdoc_file(&path.to_string_lossy(), &matcher) {
                Ok(ts) => {
                    found += 1;
                    // Feed the background renderer immediately: frames start
                    // rendering at full speed as soon as they are discovered.
                    render::enqueue_tilt_series(
                        &ts,
                        Some(&scan_config.png_dir),
                        8,
                        ImageFormat::WebP,
                    );
                    let line = serde_json::to_string(&serde_json::json!({
                        "type": "tiltSeries",
                        "tiltSeries": ts,
                    }))
                    .unwrap_or_default();
                    if tx.blocking_send(line).is_err() {
                        return; // client disconnected
                    }
                }
                Err(e) => {
                    tracing::warn!("Failed to parse {}: {}", path.display(), e);
                }
            }
        }

        tracing::info!("Found {} tilt series", found);
        let done = serde_json::to_string(&serde_json::json!({
            "type": "done",
            "total": found,
        }))
        .unwrap_or_default();
        let _ = tx.blocking_send(done);
    });

    // Stream each line to the client; as a side effect also register the
    // parsed tilt series in the in-memory project state (for /list and
    // /{ts_id}) before yielding it.
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        let line = rx.recv().await?;
        if let Ok(value) = serde_json::from_str::<Value>(&line)
            && value.get("type").and_then(|v| v.as_str()) == Some("tiltSeries")
            && let Ok(ts) = serde_json::from_value::<TiltSeries>(
                value.get("tiltSeries").cloned().unwrap_or(Value::Null),
            )
        {
            PROJECT_STATE.add_tilt_series(ts).await;
        }
        Some((Ok::<_, std::convert::Infallible>(format!("{line}\n")), rx))
    });

    // `.fuse()` makes repeated polls after termination return `None` instead
    // of re-polling the completed `unfold` future (which panics).
    use futures_util::StreamExt;
    let body = Body::from_stream(stream.fuse());
    Ok((
        [(header::CONTENT_TYPE, "application/x-ndjson")],
        body,
    )
        .into_response())
}

async fn list_tilt_series() -> Json<Vec<TiltSeries>> {
    let series = PROJECT_STATE.list_tilt_series().await;
    Json(series)
}

async fn get_tilt_series(AxumPath(ts_id): AxumPath<String>) -> Result<Json<TiltSeries>, (axum::http::StatusCode, String)> {
    match PROJECT_STATE.get_tilt_series(&ts_id).await {
        Some(ts) => Ok(Json(ts)),
        None => Err((
            axum::http::StatusCode::NOT_FOUND,
            format!("tilt series not found: {ts_id}"),
        )),
    }
}

async fn save_all(Json(request): Json<SaveAllRequest>) -> Json<SaveAllResponse> {
    let mut saved = Vec::new();
    let mut failed = Vec::new();
    let mut backups = Vec::new();

    if request.selections.is_empty() {
        return Json(SaveAllResponse {
            success: true,
            message: "No changes to save".to_string(),
            saved: vec![],
            failed: vec![],
            deleted: vec![],
            backups: vec![],
        });
    }

    for (mdoc_path, selections) in &request.selections {
        match write_mdoc_with_selections(mdoc_path, selections) {
            Ok(backup_path) => {
                match PROJECT_STATE.update_tilt_series_frames(mdoc_path, selections).await {
                    Ok(()) => {
                        saved.push(mdoc_path.clone());
                        backups.push(backup_path);
                    }
                    Err(e) => {
                        tracing::warn!("{}: in-memory state update failed: {}", mdoc_path, e);
                        failed.push(format!("{mdoc_path}: {e}"));
                    }
                }
            }
            Err(e) => {
                tracing::error!("Failed to save {}: {}", mdoc_path, e);
                failed.push(format!("{mdoc_path}: {e}"));
            }
        }
    }

    let success = failed.is_empty();
    let message = if success {
        format!("Saved {} mdoc files", saved.len())
    } else {
        format!("Saved {} mdoc files, {} failed", saved.len(), failed.len())
    };

    Json(SaveAllResponse {
        success,
        saved,
        failed,
        deleted: vec![],
        message,
        backups,
    })
}

async fn delete_all(Json(request): Json<DeleteAllRequest>) -> Json<Value> {
    let mut deleted = Vec::new();
    let mut failed = Vec::new();

    for mdoc_path_str in &request.mdoc_paths {
        let mdoc_path = Path::new(mdoc_path_str);
        if !mdoc_path.exists() {
            failed.push(format!("{mdoc_path_str}: file not found"));
            continue;
        }

        // Create a timestamped backup and then delete the original.
        // We never overwrite `.mdoc.bak`; the permanent original snapshot
        // (created on first save) stays untouched.
        match create_timestamped_backup(mdoc_path) {
            Ok(_backup) => {
                // Delete original
                match std::fs::remove_file(mdoc_path) {
                    Ok(_) => {
                        PROJECT_STATE.remove_tilt_series_by_mdoc_path(mdoc_path_str).await;
                        deleted.push(mdoc_path_str.clone());
                    }
                    Err(e) => {
                        failed.push(format!("{mdoc_path_str}: {e}"));
                    }
                }
            }
            Err(e) => {
                failed.push(format!("{mdoc_path_str}: backup failed - {e}"));
            }
        }
    }

    Json(json!({
        "success": failed.is_empty(),
        "deleted": deleted,
        "failed": failed,
        "message": format!("Deleted {} mdoc files, {} failed", deleted.len(), failed.len())
    }))
}
