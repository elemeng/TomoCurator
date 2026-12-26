# CryoET Tilt Series Curator

A web application for **Cryo-ET tilt series filtering, inspection, and visualization**.
Point your browser at it, scan a project directory, and start curating.

#### NOTE: This repo was renamed from **ts_go** to **TomoCurator** for semantics correctness.


![CryoET Tilt Series Curator screenshot](TomoCurator.png)

---

## Quick Start

### Option A — Install with cargo (crates.io)

```bash
cargo install tomocurator
tomocurator
```

Requires Rust 1.90+ at install time only. The crate embeds the built web UI
(Vite + Svelte), so `cargo install` produces a single self-contained
`tomocurator` binary — no frontend directory or Bun/Node needed.

The server listens on port **8088** by default. If the port is busy, it
automatically tries the next one. Then open:

```
http://<server-ip>:8088
```

### Option B — Download a prebuilt release

Download `TomoCurator-*.tar.gz` from the [releases page](https://github.com/elemeng/TomoCurator/releases).

No Rust, Bun, Node.js, or any other toolchain is required — the tarball is fully self-contained and contains a **single statically linked executable** (`tomocurator`) with the web UI embedded. It runs on **any Linux distribution** regardless of glibc version.

```bash
tar xzf TomoCurator-*.tar.gz
cd TomoCurator-release
./tomocurator
```

The server should run on the same machine (or same network filesystem) where your MRC and mdoc files are stored. It does not need GPU or large memory — a typical HPC login node or lab workstation is fine.

### Open the browser

On any computer that has network access to the server, open:

```
http://<server-ip>:8088
```

That's it. You will see the **CryoET Tilt Series Curator** interface. Click **LoadTomo**, point it at your mdoc and MRC directories, and start curating.

---

### Example scenario

> **Tom** has motion-corrected movies converted to MRC files on a remote HPC machine named `cryo-em-001`. He has mdoc files alongside them describing the tilt series.
>
> Tom downloads the release tarball on `cryo-em-001`:
> ```bash
> scp TomoCurator-20260715.tar.gz tom@cryo-em-001:~/curation/
> ssh tom@cryo-em-001
> cd ~/curation
> tar xzf TomoCurator-20260715.tar.gz
> cd TomoCurator-release
> ./tomocurator
> ```
>
> The server starts and prints:
> ```
> ✅ Server started on port 8088
>    → App:  http://localhost:8088
>    → API:  http://localhost:8088/api/
> ```
>
> Tom notes the server's IP (`cryo-em-001` = `10.20.30.40`), then opens a browser on his laptop:
> ```
> http://10.20.30.40:8088
> ```
>
> He clicks **LoadTomo**, fills in his mdoc and MRC directories, and starts curating.

---

### Port configuration

If port 8088 is occupied, set a custom one:

```bash
PORT=9090 ./tomocurator
```

Or let it auto-scan a range:

```bash
PORT=8088 PORT_MAX_TRIES=100 ./tomocurator
```

---

### Stopping the server

Press `Ctrl+C` in the terminal where `tomocurator` is running.

---

## Features

- **Tilt Series Curation** — Browse, inspect, and curate Cryo-ET tilt series interactively
- **Frame-level Selection** — Select, invert, reset, and persist frame selections per tilt series
- **Batch Operations** — Select all / clear all frames across multiple tilt series at once
- **Binning Control** — Adjust preview binning (1x, 2x, 4x, 8x) from the toolbar, with Lanczos-3 anti-aliased resampling
- **Sorting** — Sort frames by tilt angle (ascending) or by acquisition time (DateTime from mdoc)
- **Deleted Frame Recovery** — "Show Deleted" toggle reveals removed frames with a pink dashed outline; re-select and save to restore
- **Automatic Preview Rendering** — Scanning immediately feeds frames into a backend render pool that renders previews at full speed independently of the frontend; the browser loads them one tilt series at a time with per-frame concurrent GETs and caches them
- **Refresh Cache** — One button that clears the browser preview cache (memory + IndexedDB) and re-fetches all previews from the backend
- **Streaming Scan** — The scan endpoint streams results as NDJSON: each tilt series card appears with loading placeholders as soon as its mdoc is parsed
- **Image Matching** — Each mdoc SubFramePath filename stem (extension stripped) resolves directly to `<image_dir>/<stem>.mrc` (`.eer`/`.tif` in the mdoc map to `.mrc` on disk). No directory scan.
- **Single-Slice MRC** — Only single-slice MRC files (`nz = 1`) are accepted; multi-slice volumes are rejected with a clear error message
- **Modern lightweight UI** — Vite + Svelte 5 (runes) + Tailwind 4 + daisyUI 5; fine-grained reactivity (`SvelteMap` per frame/preview key) so a frame toggle touches only its checkbox and card counter; light/dark theme switch via `data-theme`
- **High Performance** — Lossless WebP previews (PNG still available), LRU preview caching (2GB), background render pool, parallel SIMD image pipeline, O(1) exact-stem image matching, HTTP gzip compression, immutable static asset caching, ~2.6 MB static-musl release binary
- **MRC Support** — Reads MRC mode 0/1/2/6/12 (Int8, Int16, Float32, Uint16, Float16) and TIFF files
- **Original Snapshot** — During scan, each mdoc is copied to `<name>.mdoc.bak` once (an existing `.mdoc.bak` is never overwritten). Parsed mdoc documents are kept in backend memory (`HashMap`); saves rebuild the file from the in-memory copy and overwrite the working mdoc directly (no temp file / rename)
- **Save / Delete Semantics** — A tilt series with every frame deselected is backed up (`.mdoc.bak`) and removed from disk and from in-memory state, not left as a header-only mdoc; header-only leftovers from older versions are cleaned up on the next scan when their `.mdoc.bak` exists. Removing a tilt series also purges its preview cache/artifacts
- **Fast Streaming UI** — Scan streams NDJSON; cards expand and load previews as they arrive; per-frame selection and per-key preview stores keep frame toggles to ~1 DOM mutation; layout keeps scroll height stable (no `content-visibility` reflow)
- **Self-contained** — No Rust, Bun, Node.js, or Python required at runtime

---

## API Overview

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/mdoc/scan` | Scan directory for mdoc files (streams NDJSON per tilt series; shows cards as soon as parsed) |
| GET | `/api/mdoc/list` | List all tilt series |
| GET | `/api/mdoc/{ts_id}` | Get specific tilt series |
| POST | `/api/mdoc/save-all` | Save frame selections for multiple mdocs; returns `saved`, `deleted`, `failed`. All-deselected mdocs are backed up and deleted |
| POST | `/api/mdoc/delete-all` | Delete mdoc files (keeps `.mdoc.bak` original snapshot) and drop their state/previews |
| POST | `/api/preview/{ts_id}/warm?bin=8&format=webp` | Optional: wait for the render pool to finish all previews of a tilt series (the UI uses per-frame GETs) |
| GET | `/api/preview/{ts_id}/{frame_id}?bin=8&format=webp` | Get preview of a frame. `format=webp` (default) or `format=png` |
| GET | `/api/files/user-home` | User home directory |
| GET | `/api/files/list?path=/data` | List directory contents |
| GET | `/health` | Health check |

---

## For Developers

### Prerequisites

| Tool | Version | Purpose |
|------|---------|---------|
| **Bun** | 1.3+ | Frontend runtime & package manager (with `bun install` / `bun run build` / `bun run check`) |
| **Rust** | 1.90+ | Backend compiler (edition 2024; `wide 1.8` requires 1.90) |

### Build

The backend crate embeds the built frontend (`backend/frontend-dist/`, a
committed copy of `frontend/dist`), so it is a single self-contained binary.
No extra system packages (no `musl-gcc`/`musl-tools`) are needed: the stable
Rust toolchain's bundled `rust-lld` plus its self-contained musl crt/libc
link the static binary (see `backend/.cargo/config.toml` + `backend/musl-linker.sh`).

```bash
./build.sh          # fully static musl binary — runs on any Linux distro (default)
./build.sh --host   # dynamic binary against the host glibc (not portable)
```

The binary is `backend/target/x86_64-unknown-linux-musl/release/tomocurator`
(or `backend/target/release/tomocurator` with `--host`); copy it anywhere and
run it (the current static musl binary is ~2.6 MB, stripped). Note: a
host-target build links against the build machine's glibc and fails on older
systems (`GLIBC_2.xx not found`) — always use the default musl build for
distribution. CI (`.github/workflows/release.yml`) does the same steps and
packages the musl binary as the release tarball.

Release profile (`backend/Cargo.toml`): `opt-level = "z"`, `lto = "fat"`,
`codegen-units = 1`, `strip = true`; panic stays `unwind` because render
workers isolate per-frame failures with `catch_unwind`. Linking uses stable
Rust's bundled `rust-lld` via `backend/.cargo/config.toml` +
`backend/musl-linker.sh` (`--icf=safe`, `--build-id=none`, `-z nognustack`,
`relocation-model=static`). No UPX or nightly features are used.

### Publishing to crates.io

`backend/frontend-dist/` must hold the current `frontend/dist/` build before
packaging (`./build.sh` does this), then publish from `backend/`:

```bash
cd backend
cargo publish --registry crates-io --dry-run   # verify package
cargo publish --registry crates-io
```

The published crate embeds the built frontend from `backend/frontend-dist/`,
so `cargo install` yields a single self-contained binary with no frontend
source in the package. (`--registry crates-io` is needed when `~/.cargo/config.toml`
points the default registry at a mirror such as ustc.)

### Development mode

```bash
# Terminal 1: Backend (serves API on port 8088)
cd backend && cargo run

# Terminal 2: Frontend dev server (Vite on port 5173, proxies /api to backend)
cd frontend && bun install && bun run dev
```

Open http://localhost:5173 (Vite dev server with hot reload).

**Note:** In production, the Rust backend serves both the API and the static frontend on a single port. In dev mode, the Vite dev server proxies `/api` to `http://localhost:8088` (override with `VITE_API_TARGET`).

### Debug diagnostics

```bash
./tomocurator --debug        # or -d / TOMOCURATOR_DEBUG=1
RUST_LOG=tomocurator=debug ./tomocurator
```

Adds DEBUG-level output (off by default):

- **Per render job**: result (rendered / cached / failed), total ms, plus the per-phase breakdown `read / bin / contrast / encode / write` and output size
- **Per HTTP request**: `METHOD path -> status in Xms`
- **Once per second (`perf`)**: render throughput `fps`, jobs completed / rendered / cached / failed, queue depth, in-flight jobs, average job ms, process and system CPU cores used (`N/nproc`), RSS, and HTTP `req/s` + average request latency

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `8088` | Backend listen port |
| `PORT_MAX_TRIES` | `10` | Number of ports to try if busy |
| `FRONTEND_DIR` | (embedded) | Serve static files from this directory instead of embedded UI |
| `CORS_ORIGIN` | (any) | Restrict CORS to a specific origin (e.g. `http://localhost:5173`) |
| `VITE_API_TARGET` | `http://localhost:8088` | Vite dev proxy target for `/api` |
| `PREVIEW_WORKERS` | `nproc` (min 2) | Number of background preview render workers |
| `RUST_LOG` | `info` | Log filter using `target=level` syntax (e.g. `debug`, `tomocurator=debug`) |
| `TOMOCURATOR_DEBUG` | (unset) | `1`/`true` enables the same diagnostics as `--debug` |
| `PORT_FILE` | (unset) | Write the chosen port number to this file |

### Project structure

```
TomoCurator/
├── frontend/          # Vite + Svelte 5 + Tailwind 4 + daisyUI 5 UI
├── backend/           # Rust + Axum API server
│   ├── src/
│   │   ├── routes/    # API endpoints (mdoc, preview, files, health)
│   │   ├── mdoc/      # MDOC parsing & writing
│   │   ├── image/     # Image processing (read, Lanczos-3 resize, SIMD contrast, WebP/PNG encode)
│   │   ├── cache/     # LRU memory cache
│   │   ├── matcher/   # SubFramePath stem → <image_dir>/<stem>.mrc resolution
│   │   ├── state/     # In-memory project state
│   │   ├── frontend.rs  # Embedded frontend resolution/serving
│   │   ├── diag.rs    # `--debug` timing + perf diagnostics
│   │   └── models/    # Shared types
│   ├── .cargo/config.toml  # musl target linker flags (rust-lld, icf=safe, static)
│   ├── musl-linker.sh # Resolves rust-lld from the active Rust toolchain
│   ├── frontend-dist/ # Committed copy of frontend/dist (embedded at compile time)
│   └── Cargo.toml
├── e2e/               # End-to-end test (Playwright)
├── test/              # Test data (mdoc, mrc)
├── build.sh           # Local build (frontend -> embedded -> cargo build --release)
└── test.sh            # Release binary smoke test
```

### Image pipeline

```
MRC single slice (nz = 1) / TIFF
  → Array2<f32>  (parallel row-band read; mrc SIMD conversion kernels)
  → Lanczos-3 resize  (parallel, SIMD vertical pass)
  → autocontrast  (parallel, f32x8 SIMD: normalize + gamma + quantize)
  → WebP (lossless, default) / PNG (fast) bytes
```

Operates entirely in **f32** precision. Source data is read in its native mode and converted to f32 at the read boundary. MRC files with `nz != 1` are rejected with a clear error instead of silently reading the first slice.

### Testing

```bash
cd backend && cargo test                              # Backend unit tests
cd backend && cargo clippy --all-targets -- -D warnings  # Lint
cd backend && cargo fmt --check                       # Format check
cd frontend && bun run check                          # svelte-check
bun install && bunx playwright install chromium       # one-time browser install for E2E
bun run e2e/scan-and-view.ts                          # E2E test (Playwright)
./test.sh                                             # Release binary smoke test
```

---

## License

MIT License.
