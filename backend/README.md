# tomocurator

CryoET Tilt Series Curator — a self-contained Axum backend with an embedded
Vite + Svelte web UI for inspecting and curating cryo-ET tilt series from
SerialEM `.mdoc` files.

## Install

```bash
cargo install tomocurator
tomocurator
```

Then open http://localhost:8088 (or the port printed at startup).

The binary embeds the built frontend, so no separate frontend directory is
needed. To serve an external frontend build instead (for development), set
`FRONTEND_DIR=/path/to/frontend/dist` (directory must contain `index.html` and `assets/`).

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8088` | Listen port (falls back to the next free port) |
| `FRONTEND_DIR` | (embedded) | Serve static files from this directory instead |
| `CORS_ORIGIN` | (any) | Restrict CORS to one origin |
| `PREVIEW_WORKERS` | `nproc` | Background preview render worker count |

## Links

- Source: https://github.com/elemeng/TomoCurator
- License: MIT
