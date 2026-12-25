use std::path::Path;

use axum::{Json, extract::Path as AxumPath};
use serde_json::{Value, json};

use crate::image::encoder::ImageFormat;
use crate::matcher::image_match::ImageMatcher;
use crate::mdoc::parser::parse_mdoc_file;
use crate::mdoc::writer::{
    apply_selections, ensure_original_backup, remove_empty_leftover, write_mdoc_direct,
};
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
    // Channel carries (NDJSON line, parsed doc) so the stream task can store
    // both the TiltSeries and the in-memory mdoc document.
    let (tx, rx) = tokio::sync::mpsc::channel::<(String, Option<emdoc::Mdoc>)>(64);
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
        let matcher = ImageMatcher::new(&scan_config.image_dir);
        let _ = tx.blocking_send((status("scanning-mdocs", serde_json::json!({})), None));

        let mut found = 0usize;
        let mut mdoc_paths: Vec<std::path::PathBuf> = std::fs::read_dir(&scan_config.mdoc_dir)
            .map(|entries| {
                entries
                    .filter_map(|entry| entry.ok())
                    .map(|entry| entry.path())
                    .filter(|path| path.is_file())
                    .filter(|path| {
                        path.extension()
                            .and_then(|ext| ext.to_str())
                            .is_some_and(|ext| ext.eq_ignore_ascii_case("mdoc"))
                    })
                    .collect()
            })
            .unwrap_or_default();
        mdoc_paths.sort();
        for path in mdoc_paths {
            match parse_mdoc_file(&path.to_string_lossy(), &matcher) {
                Ok((ts, mdoc)) => {
                    found += 1;
                    // Preserve the original before anything can overwrite it.
                    // The backup is created once; an existing `.mdoc.bak` is
                    // never overwritten.
                    if let Err(e) = ensure_original_backup(&path) {
                        tracing::warn!(
                            "Failed to preserve original backup for {}: {}",
                            path.display(),
                            e
                        );
                    }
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
                    if tx.blocking_send((line, Some(mdoc))).is_err() {
                        return; // client disconnected
                    }
                }
                Err(e) => {
                    // Leftover from an older version: every frame was
                    // deselected and a header-only mdoc was written instead
                    // of deleting the file. Clean it up when the original
                    // snapshot is present (the backup is the source of truth).
                    if remove_empty_leftover(&path) {
                        tracing::warn!(
                            "Removed header-only mdoc leftover {} (original kept as .mdoc.bak)",
                            path.display()
                        );
                    } else {
                        tracing::warn!("Failed to parse {}: {}", path.display(), e);
                    }
                }
            }
        }

        tracing::info!("Found {} tilt series", found);
        let done = serde_json::to_string(&serde_json::json!({
            "type": "done",
            "total": found,
        }))
        .unwrap_or_default();
        let _ = tx.blocking_send((done, None));
    });

    // Stream each line to the client; as a side effect also register the
    // parsed tilt series in the in-memory project state (for /list and
    // /{ts_id}) before yielding it.
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        let (line, mdoc) = rx.recv().await?;
        if let Some(mdoc) = mdoc
            && let Ok(value) = serde_json::from_str::<Value>(&line)
            && value.get("type").and_then(|v| v.as_str()) == Some("tiltSeries")
            && let Ok(ts) = serde_json::from_value::<TiltSeries>(
                value.get("tiltSeries").cloned().unwrap_or(Value::Null),
            )
        {
            PROJECT_STATE.add_tilt_series(ts, mdoc).await;
        }
        Some((Ok::<_, std::convert::Infallible>(format!("{line}\n")), rx))
    });

    // `.fuse()` makes repeated polls after termination return `None` instead
    // of re-polling the completed `unfold` future (which panics).
    use futures_util::StreamExt;
    let body = Body::from_stream(stream.fuse());
    Ok(([(header::CONTENT_TYPE, "application/x-ndjson")], body).into_response())
}

async fn list_tilt_series() -> Json<Vec<TiltSeries>> {
    let series = PROJECT_STATE.list_tilt_series().await;
    Json(series)
}

async fn get_tilt_series(
    AxumPath(ts_id): AxumPath<String>,
) -> Result<Json<TiltSeries>, (axum::http::StatusCode, String)> {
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
    let mut deleted = Vec::new();

    if request.selections.is_empty() {
        return Json(SaveAllResponse {
            success: true,
            message: "No changes to save".to_string(),
            saved: vec![],
            failed: vec![],
            deleted: vec![],
        });
    }

    // Serialize saves so concurrent requests cannot interleave their
    // read-modify-write of the in-memory docs or overwrite each other.
    let _guard = PROJECT_STATE.write_lock.lock().await;

    for (mdoc_path, selections) in &request.selections {
        let path = Path::new(mdoc_path);
        if !path.exists() {
            failed.push(format!("{mdoc_path}: file not found"));
            continue;
        }

        // Saves are rebuilt from the in-memory parsed doc (kept in sync with
        // the last successful write), never re-read from the working mdoc.
        let Some(doc) = PROJECT_STATE.get_mdoc_doc(mdoc_path).await else {
            failed.push(format!("{mdoc_path}: not loaded, rescan project"));
            continue;
        };

        // Make sure the original snapshot exists (normally created at scan).
        if let Err(e) = ensure_original_backup(path) {
            failed.push(format!("{mdoc_path}: {e}"));
            continue;
        }

        let filtered = apply_selections(&doc, selections);

        // Every frame deselected: back up (already ensured above) and delete
        // the mdoc from disk, dropping it from the in-memory state entirely.
        if filtered.blocks().is_empty() {
            match std::fs::remove_file(path) {
                Ok(()) => {
                    if let Some(ts) = PROJECT_STATE.take_tilt_series_by_mdoc_path(mdoc_path).await {
                        purge_preview_artifacts(&ts.id).await;
                    }
                    deleted.push(mdoc_path.clone());
                }
                Err(e) => {
                    tracing::error!("Failed to delete {}: {}", mdoc_path, e);
                    failed.push(format!("{mdoc_path}: {e}"));
                }
            }
            continue;
        }

        match write_mdoc_direct(path, &filtered) {
            Ok(()) => {
                // Keep the in-memory document in sync with what was written
                // so later saves build from the current content instead of
                // resurrecting previously removed frames.
                PROJECT_STATE.set_mdoc_doc(mdoc_path, filtered).await;
                match PROJECT_STATE
                    .update_tilt_series_frames(mdoc_path, selections)
                    .await
                {
                    Ok(()) => saved.push(mdoc_path.clone()),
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
        format!(
            "Saved {} mdoc files, deleted {} mdocs",
            saved.len(),
            deleted.len()
        )
    } else {
        format!(
            "Saved {} mdoc files, deleted {} mdocs, {} failed",
            saved.len(),
            deleted.len(),
            failed.len()
        )
    };

    Json(SaveAllResponse {
        success,
        saved,
        failed,
        deleted,
        message,
    })
}

async fn delete_all(Json(request): Json<DeleteAllRequest>) -> Json<Value> {
    let mut deleted = Vec::new();
    let mut failed = Vec::new();

    let _guard = PROJECT_STATE.write_lock.lock().await;

    for mdoc_path_str in &request.mdoc_paths {
        let mdoc_path = Path::new(mdoc_path_str);
        if !mdoc_path.exists() {
            failed.push(format!("{mdoc_path_str}: file not found"));
            continue;
        }

        // Ensure the original snapshot exists before deleting; an existing
        // `.mdoc.bak` is never overwritten.
        if let Err(e) = ensure_original_backup(mdoc_path) {
            failed.push(format!("{mdoc_path_str}: {e}"));
            continue;
        }

        match std::fs::remove_file(mdoc_path) {
            Ok(_) => {
                if let Some(ts) = PROJECT_STATE
                    .take_tilt_series_by_mdoc_path(mdoc_path_str)
                    .await
                {
                    purge_preview_artifacts(&ts.id).await;
                }
                deleted.push(mdoc_path_str.clone());
            }
            Err(e) => {
                failed.push(format!("{mdoc_path_str}: {e}"));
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

/// Drop everything the renderer and caches hold for a removed tilt series:
/// queued jobs, in-memory previews and the disk preview directory
/// (`<png_dir>/<ts_id>/`).
async fn purge_preview_artifacts(ts_id: &str) {
    render::invalidate_tilt_series(ts_id);
    let png_dir = PROJECT_STATE
        .config
        .read()
        .await
        .as_ref()
        .map(|cfg| cfg.png_dir.clone());
    if let Some(dir) = png_dir {
        let target = Path::new(&dir).join(ts_id);
        if let Err(e) = std::fs::remove_dir_all(&target)
            && e.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!("Failed to remove preview dir {}: {e}", target.display());
        }
    }
}
