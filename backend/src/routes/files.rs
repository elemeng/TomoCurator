use std::path::Path;

use axum::{Json, extract::Query, http::StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub struct ListDirParams {
    path: Option<String>,
}

pub fn router() -> axum::Router {
    axum::Router::new()
        .route("/user-home", axum::routing::get(get_user_home))
        .route("/list", axum::routing::get(list_directory))
}

async fn get_user_home() -> Json<Value> {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/home/user".to_string());
    Json(json!({ "home": home }))
}

async fn list_directory(
    Query(params): Query<ListDirParams>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let path_str = params.path.unwrap_or_else(|| "/data".to_string());
    let dir_path = std::path::absolute(Path::new(&path_str))
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("invalid path: {e}")))?;

    if !dir_path.exists() {
        return Err((
            StatusCode::NOT_FOUND,
            format!("directory not found: {path_str}"),
        ));
    }
    if !dir_path.is_dir() {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("not a directory: {path_str}"),
        ));
    }

    let mut entries = Vec::new();
    let mut read_dir = std::fs::read_dir(&dir_path)
        .map_err(|e| (StatusCode::FORBIDDEN, format!("permission denied: {e}")))?;

    while let Some(entry) = read_dir.next().transpose().map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("read error: {e}"),
        )
    })? {
        let name = entry.file_name().to_string_lossy().to_string();
        let file_type = if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            "dir"
        } else {
            "file"
        };
        entries.push(json!({ "name": name, "type": file_type }));
    }

    // Sort: directories first, then by name
    entries.sort_by(|a, b| {
        let a_is_dir = a["type"] == "dir";
        let b_is_dir = b["type"] == "dir";
        if a_is_dir != b_is_dir {
            return if a_is_dir {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            };
        }
        a["name"]
            .as_str()
            .unwrap_or("")
            .cmp(b["name"].as_str().unwrap_or(""))
    });

    Ok(Json(json!({
        "path": dir_path.to_string_lossy().to_string(),
        "entries": entries
    })))
}
