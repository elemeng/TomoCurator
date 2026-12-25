//! Serves the static frontend.
//!
//! Resolution order:
//! 1. `FRONTEND_DIR` environment variable (explicit override)
//! 2. `frontend/` next to the executable or in the working directory
//!    (tarball / dev layout, where `frontend/dist` is copied)
//! 3. Embedded assets compiled into the binary from `backend/frontend-dist`
//!    (populated from `frontend/dist` before `cargo build --release`)
//!    (crates.io installs have no external frontend directory)
//!
//! The embedded path is resolved at compile time; a placeholder directory is
//! committed so API-only builds still compile.

use std::path::PathBuf;

use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use include_dir::{Dir, include_dir};
use mime_guess::from_path;

/// Built Vite/Svelte static bundle, embedded at compile time for crates.io builds.
static EMBEDDED_FRONTEND: Dir<'static> = include_dir!("$CARGO_MANIFEST_DIR/frontend-dist");

/// Where the static frontend is coming from.
pub enum FrontendSource {
    /// Serve files from this directory on disk.
    Directory(PathBuf),
    /// Serve files embedded in the binary.
    Embedded,
    /// No frontend available — API only.
    Unavailable,
}

/// Pick the frontend source using the documented precedence.
pub fn resolve_frontend() -> FrontendSource {
    if let Ok(dir) = std::env::var("FRONTEND_DIR") {
        let path = PathBuf::from(&dir);
        if path.is_dir() {
            return FrontendSource::Directory(path);
        }
        tracing::warn!("FRONTEND_DIR='{dir}' does not exist or is not a directory — falling back");
    }

    if let Ok(exe) = std::env::current_exe()
        && let Some(parent) = exe.parent()
    {
        let sibling = parent.join("frontend");
        if is_built_bundle(&sibling) {
            return FrontendSource::Directory(sibling);
        }
    }

    let cwd_frontend = PathBuf::from("frontend");
    if is_built_bundle(&cwd_frontend) {
        return FrontendSource::Directory(cwd_frontend);
    }

    if EMBEDDED_FRONTEND.get_file("index.html").is_some() {
        return FrontendSource::Embedded;
    }

    FrontendSource::Unavailable
}

/// A directory is only treated as a built frontend when it contains both the
/// entry HTML and Vite's hashed `assets/` directory. This avoids mistaking the
/// frontend source tree (`frontend/index.html` + `src/`) for a build output.
fn is_built_bundle(dir: &std::path::Path) -> bool {
    dir.join("index.html").is_file() && dir.join("assets").is_dir()
}

/// Serve a path from the embedded frontend (with SPA-friendly fallbacks).
///
/// Returns `None` when the path is outside the embedded tree.
pub fn serve_embedded(path: &str) -> Option<Response> {
    EMBEDDED_FRONTEND.get_file("index.html")?;
    let trimmed = path.trim_start_matches('/');
    let relative = if trimmed.is_empty() {
        "index.html"
    } else {
        trimmed
    };

    if let Some(file) = EMBEDDED_FRONTEND.get_file(relative) {
        return Some(file_response(relative, file.contents()));
    }

    // Directory paths like `/_not-found/` → `index.html` inside them.
    let with_index = format!("{}/index.html", relative.trim_end_matches('/'));
    if let Some(file) = EMBEDDED_FRONTEND.get_file(&with_index) {
        return Some(file_response(&with_index, file.contents()));
    }

    None
}

fn file_response(path: &str, bytes: &'static [u8]) -> Response {
    let mime = from_path(path).first_or_octet_stream();
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, mime.as_ref()),
            (header::CACHE_CONTROL, cache_control_for(path)),
        ],
        bytes,
    )
        .into_response()
}

fn cache_control_for(path: &str) -> &'static str {
    if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=0, must-revalidate"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_assets_are_present_when_built_with_frontend() {
        if EMBEDDED_FRONTEND.get_file("index.html").is_none() {
            // Packaging without a built frontend is allowed (API-only build).
            return;
        }
        let index = EMBEDDED_FRONTEND
            .get_file("index.html")
            .expect("embedded index.html");
        assert!(!index.contents().is_empty());
        assert!(index.contents().windows(5).any(|w| w == b"<html"));
    }

    #[test]
    fn cache_headers_follow_asset_hash_rules() {
        assert_eq!(
            cache_control_for("assets/index-abc123.js"),
            "public, max-age=31536000, immutable"
        );
        assert_eq!(
            cache_control_for("index.html"),
            "public, max-age=0, must-revalidate"
        );
    }
}
