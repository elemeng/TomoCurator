use axum::Router;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::ServeDir;
use tracing_subscriber::filter::{LevelFilter, Targets};
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;

mod cache;
mod diag;
mod frontend;
mod image;
mod matcher;
mod mdoc;
mod models;
mod render;
mod routes;
mod state;

#[tokio::main]
async fn main() {
    // `--debug` / `-d` (or TOMOCURATOR_DEBUG=1) turns on verbose diagnostics:
    // per-job render phases, per-request timing and a 1-second stats line
    // (render fps, queue depth, CPU cores used, RSS, HTTP req/s + latency).
    let debug_flag = std::env::args().any(|a| a == "--debug" || a == "-d")
        || std::env::var("TOMOCURATOR_DEBUG").is_ok_and(|v| v == "1" || v == "true");
    if debug_flag {
        diag::set_debug(true);
    }

    // Initialize tracing: default INFO, or DEBUG when --debug is given.
    let default_filter = if debug_flag {
        // Named targets (perf/http/render) are separate from the crate target.
        "info,tomocurator=debug,perf=debug,http=debug,render=debug"
    } else {
        "info"
    };
    // `RUST_LOG` overrides the built-in filter using the same `target=level`
    // syntax. Parsed with `filter::Targets` (no regex-based EnvFilter).
    let filter: Targets = std::env::var("RUST_LOG")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or_else(|| default_filter.parse().expect("built-in log filter parses"));
    // The fmt layer's own default cap is INFO; lift it so the Targets layer
    // above decides (DEBUG for tomocurator/perf/http/render when --debug).
    tracing_subscriber::fmt()
        .with_max_level(LevelFilter::TRACE)
        .finish()
        .with(filter)
        .init();

    if debug_flag {
        tracing::info!("debug diagnostics enabled (per-job phases, per-request timing, 1s stats)");
        diag::spawn_stats_reporter();
    }

    // Determine where the static frontend comes from: external directory
    // (dev / release tarball) or the copy embedded in the binary (crates.io).
    let frontend_source = frontend::resolve_frontend();
    match &frontend_source {
        frontend::FrontendSource::Directory(path) => {
            tracing::info!("Serving frontend from directory: {}", path.display());
        }
        frontend::FrontendSource::Embedded => {
            tracing::info!("Serving embedded frontend assets (crates.io build)");
        }
        frontend::FrontendSource::Unavailable => {
            tracing::warn!(
                "No frontend found (FRONTEND_DIR, ./frontend, or embedded assets) — API-only mode"
            );
        }
    }

    // Configure CORS (still needed for dev mode with separate ports)
    let cors_origin: tower_http::cors::AllowOrigin = match std::env::var("CORS_ORIGIN") {
        Ok(origin) if !origin.is_empty() => match origin.parse::<axum::http::HeaderValue>() {
            Ok(hv) => hv.into(),
            Err(e) => {
                tracing::warn!(
                    "Invalid CORS_ORIGIN value '{origin}': {e}, falling back to AllowOrigin::any()"
                );
                Any.into()
            }
        },
        _ => Any.into(),
    };
    let cors = CorsLayer::new()
        .allow_origin(cors_origin)
        .allow_methods(Any)
        .allow_headers(Any);

    use tower_http::compression::CompressionLayer;

    // Build the application router with all route groups
    let api = Router::new()
        // API endpoints
        .nest("/api/mdoc", routes::mdoc::router())
        .nest("/api/preview", routes::preview::router())
        .nest("/api/files", routes::files::router())
        // Root-level routes (health check)
        .merge(routes::health::router());

    // Serve static frontend files for everything else: from an external
    // directory when available, otherwise from the embedded assets.
    let app = match frontend_source {
        frontend::FrontendSource::Directory(dir) => {
            api.fallback_service(ServeDir::new(dir).append_index_html_on_directories(true))
        }
        frontend::FrontendSource::Embedded => api.fallback(embedded_fallback),
        frontend::FrontendSource::Unavailable => api.fallback(no_frontend),
    }
    // Apply CORS
    .layer(cors)
    // Compress JSON/JS/CSS/HTML responses (images are already compressed).
    .layer(CompressionLayer::new())
    // Long-lived cache headers for content-hashed static assets.
    .layer(axum::middleware::from_fn(add_cache_headers))
    // `--debug`: per-request timing + HTTP throughput stats.
    .layer(axum::middleware::from_fn(diag::request_timing));

    // Determine port — env var, or default 8088
    let default_port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8088);

    // Try ports in range, with friendly messages
    let max_attempts: u16 = std::env::var("PORT_MAX_TRIES")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(10);

    let mut port = default_port;
    let mut bound = None;

    for attempt in 0..max_attempts {
        let addr = format!("0.0.0.0:{port}");
        match tokio::net::TcpListener::bind(&addr).await {
            Ok(listener) => {
                tracing::info!("✅ Server started on port {port}");
                tracing::info!("   → App:  http://localhost:{port}");
                tracing::info!("   → API:  http://localhost:{port}/api/");
                // Optionally write the chosen port to a file (PORT_FILE)
                if let Ok(path) = std::env::var("PORT_FILE") {
                    let _ = std::fs::write(&path, port.to_string());
                }
                // Print to stdout for the launcher script to parse
                println!("__PORT__={port}");
                bound = Some((listener, port));
                break;
            }
            Err(e) => {
                let err_msg = e.to_string();
                let kind_str = match e.kind() {
                    std::io::ErrorKind::AddrInUse => "bind: Address already in use",
                    std::io::ErrorKind::PermissionDenied => "bind: Permission denied",
                    _ => &err_msg,
                };
                eprintln!("⚠  Port {port} is already in use by another process ({kind_str}).");

                if attempt < max_attempts - 1 {
                    eprintln!("   → Retrying with port {}...", port + 1);
                }
                port += 1;
            }
        }
    }

    let (listener, _final_port) = bound.unwrap_or_else(|| {
        eprintln!(
            "\n❌ Could not find a free port in range {}-{}.",
            default_port,
            default_port + max_attempts - 1
        );
        eprintln!("   Possible fixes:");
        eprintln!("     • Set PORT=xxxx to pick a specific port");
        eprintln!("     • Check firewall rules: firewall-cmd --list-ports");
        eprintln!("     • Check what is using the port: ss -tlnp | grep {default_port}");
        std::process::exit(1);
    });

    axum::serve(listener, app).await.expect("Server failed");
}

/// Fallback handler for non-API routes when the frontend is embedded.
async fn embedded_fallback(request: axum::extract::Request) -> Response {
    let path = request.uri().path();
    match frontend::serve_embedded(path) {
        Some(response) => response,
        None => (StatusCode::NOT_FOUND, "not found").into_response(),
    }
}

/// Fallback handler when no frontend is available (API-only build).
async fn no_frontend() -> Response {
    (
        StatusCode::NOT_FOUND,
        "frontend not available — API-only mode",
    )
        .into_response()
}

/// Add cache headers for static frontend assets:
/// - `/assets/*` files are content-hashed (Vite) → immutable one-year cache.
/// - HTML/root responses stay revalidateable so new releases take effect.
async fn add_cache_headers(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::http::header::{CACHE_CONTROL, HeaderValue};

    let path = request.uri().path().to_string();
    let mut response = next.run(request).await;

    let cache_value = if path.starts_with("/assets/") {
        Some("public, max-age=31536000, immutable")
    } else if path.starts_with("/api/") {
        None
    } else {
        Some("public, max-age=0, must-revalidate")
    };

    if let Some(value) = cache_value {
        response
            .headers_mut()
            .entry(CACHE_CONTROL)
            .or_insert(HeaderValue::from_static(value));
    }

    response
}
