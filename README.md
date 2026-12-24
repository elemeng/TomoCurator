# CryoET Tilt Series Curator

A web application for **Cryo-ET tilt series filtering, inspection, and visualization**.
Point your browser at it, scan a project directory, and start curating.

#### NOTE: This repo was renamed from **ts_go** to **TomoCurator** for semantics correctness.


![CryoET Tilt Series Curator screenshot](TomoCurator.png)

---

## Quick Start (for end users)

### 1. Download the latest release

Download `TomoCurator-*.tar.gz` from the [releases page](https://github.com/elemeng/TomoCurator/releases).

No Rust, Bun, Node.js, or any other toolchain is required — the tarball is fully self-contained.
The backend binary is **statically linked with musl** — it runs on **any Linux distribution** regardless of glibc version.

### 2. Unpack on the machine where your data lives

```bash
tar xzf TomoCurator-*.tar.gz
cd TomoCurator-release
```

The server should run on the same machine (or same network filesystem) where your MRC and mdoc files are stored. It does not need GPU or large memory — a typical HPC login node or lab workstation is fine.

### 3. Run the server

```bash
./run.sh
```

The server listens on port **8088** by default. If the port is busy, it automatically tries the next one.

### 4. Open the browser

On any computer that has network access to the server, open:

```
http://<server-ip>:8088
```

That's it. You will see the **CryoET Tilt Series Curator** interface. Click **Scan Project**, point it at your mdoc and MRC directories, and start curating.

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
> ./run.sh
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
> He clicks **Scan Project**, fills in his mdoc and MRC directories, and starts curating.

---

### Port configuration

If port 8088 is occupied, set a custom one:

```bash
PORT=9090 ./run.sh
```

Or let it auto-scan a range:

```bash
PORT=8088 PORT_MAX_TRIES=100 ./run.sh
```

---

### Stopping the server

Press `Ctrl+C` in the terminal where `run.sh` is running.

---

## Features

- **Tilt Series Curation** — Browse, inspect, and curate Cryo-ET tilt series interactively
- **Frame-level Selection** — Select, invert, reset, and persist frame selections per tilt series
- **Batch Operations** — Select all / clear all frames across multiple tilt series at once
- **Binning Control** — Adjust preview binning (1x, 2x, 4x, 8x) from the toolbar, with Lanczos-3 anti-aliased resampling
- **Sorting** — Sort frames by tilt angle (ascending) or by acquisition time (DateTime from mdoc)
- **Deleted Frame Recovery** — "Show Deleted" toggle reveals removed frames with a pink dashed outline; re-select and save to restore
- **Automatic Preview Rendering** — Scanning immediately feeds frames into a backend render pool that renders previews at full speed independently of the frontend; the browser loads them one tilt series at a time and caches them. No viewport lazy-loading or manual cache button
- **Streaming Scan** — The scan endpoint streams results as NDJSON: each tilt series card appears with loading placeholders as soon as its mdoc is parsed
- **Image Matching** — Automatic extension-agnostic matching from each mdoc SubFramePath filename stem (extension stripped) to image filenames in the chosen directory, with optional prefix/suffix cuts on the SubFramePath stem and image filename stem. Zero cuts means fully automatic matching.
- **Single-Slice MRC** — Only single-slice MRC files (`nz = 1`) are accepted; multi-slice volumes are rejected with a clear error message
- **High Performance** — Lossless WebP previews (PNG still available), LRU preview caching (2GB), in-flight request deduplication, parallel SIMD image pipeline, parallel directory scanning (jwalk), parallel SIMD substring matching (memchr + rayon), HTTP compression (gzip/brotli), immutable static asset caching
- **MRC Support** — Reads MRC mode 0/1/2/6/12 (Int8, Int16, Float32, Uint16, Float16) and TIFF files
- **Automatic Backups** — Timestamped `.mdoc.{timestamp}.bak` files on every destructive operation
- **Self-contained** — No Rust, Bun, Node.js, or Python required at runtime

---

## API Overview

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/mdoc/scan` | Scan directory for mdoc files (streams NDJSON per tilt series; shows cards as soon as parsed) |
| GET | `/api/mdoc/list` | List all tilt series |
| GET | `/api/mdoc/{ts_id}` | Get specific tilt series |
| POST | `/api/mdoc/save-all` | Save frame selections for multiple mdocs |
| POST | `/api/mdoc/delete-all` | Delete mdoc files (with timestamped backup) |
| POST | `/api/preview/{ts_id}/warm?bin=8&format=webp` | Wait for the render pool to finish all previews of a tilt series; returns per-frame mtimes and errors |
| GET | `/api/preview/{ts_id}/{frame_id}?bin=8&format=webp` | Get preview of a frame. `format=webp` (default) or `format=png` |
| GET | `/api/files/user-home` | User home directory |
| GET | `/api/files/list?path=/data` | List directory contents |
| GET | `/health` | Health check |

---

## For Developers

### Prerequisites

| Tool | Version | Purpose |
|------|---------|---------|
| **Bun** | 1.3+ | Frontend runtime & package manager (with `bun install` / `bun run build`) |
| **Rust** | 1.90+ | Backend compiler (edition 2024; `wide 1.8` requires 1.90) |

### Build release tarball

```bash
# Prerequisites: musl-gcc (for fully static binary)
# Ubuntu/Debian: sudo apt install musl-tools
# Fedora/RHEL:   sudo dnf install musl-gcc

./build-release.sh
```

This produces `TomoCurator-{date}.tar.gz` — the same format as the downloadable releases.

The backend is built with `x86_64-unknown-linux-musl` target, producing a **fully statically linked binary** that runs on any Linux distribution without any dependencies.

### Development mode

```bash
# Terminal 1: Backend (serves API on port 8088)
cd backend && cargo run

# Terminal 2: Frontend dev server (port 3000, proxying API to backend)
cd frontend && bun install && NEXT_PUBLIC_API_BASE=http://localhost:8088 bun run dev
```

Open http://localhost:3000 (Next.js dev server with hot reload).

**Note:** In production, the Rust backend serves both the API and the static frontend on a single port. In dev mode, the frontend dev server runs on port 3000 and the backend on 8088; set `NEXT_PUBLIC_API_BASE` so the frontend knows where to find the API.

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `8088` | Backend listen port |
| `PORT_MAX_TRIES` | `10` | Number of ports to try if busy |
| `FRONTEND_DIR` | `./frontend` | Path to static frontend files |
| `CORS_ORIGIN` | (any) | Restrict CORS to a specific origin (e.g. `http://localhost:3000`) |
| `NEXT_PUBLIC_API_BASE` | (empty) | Dev-mode API base URL (frontend) |
| `PREVIEW_WORKERS` | `nproc` (min 2) | Number of background preview render workers |

### Project structure

```
TomoCurator/
├── frontend/          # Next.js 16 + React UI
├── backend/           # Rust + Axum API server
│   ├── src/
│   │   ├── routes/    # API endpoints (mdoc, preview, files, health)
│   │   ├── mdoc/      # MDOC parsing & writing
│   │   ├── image/     # Image processing (read, Lanczos-3 resize, SIMD contrast, WebP/PNG encode)
│   │   ├── cache/     # LRU memory cache
│   │   ├── matcher/   # SubFramePath → image matching (cut stems, memchr SIMD + rayon)
│   │   ├── state/     # In-memory project state
│   │   └── models/    # Shared types
│   └── Cargo.toml
├── e2e/               # End-to-end test (Playwright)
├── test/              # Test data (mdoc, mrc)
├── docs/              # Documentation
├── scripts/           # Launcher scripts
├── build-release.sh   # Release tarball builder
├── test.sh            # Integration test script
└── port_free.sh       # Port scanning utility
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
cd backend && cargo test              # Backend unit tests (matcher, reader, Lanczos-3, SIMD, encoders)
bun install && bunx playwright install chromium   # one-time browser install for E2E
bun run e2e/scan-and-view.ts          # E2E test (Playwright)
./test.sh                             # Full release pipeline test
```

---

## License

MIT License.
