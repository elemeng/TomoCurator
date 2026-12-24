# CryoET Tilt Series Curator v1.2.0

### 📦 Download
- `TomoCurator-v1.2.0.tar.gz` — fully self-contained release tarball

### 🔧 Usage
```bash
tar xzf TomoCurator-v1.2.0.tar.gz
cd TomoCurator-release
./run.sh
```
Then open `http://<server-ip>:8088` in your browser.

---

## What's new in v1.2.0

### 🚀 Background preview rendering
- **Render pool** — a persistent `nproc`-worker pool (`PREVIEW_WORKERS` can override) renders previews at full speed as soon as frames are discovered during the scan, independent of the frontend request rate or network speed
- **No duplicate rendering** — `GET /api/preview/{ts_id}/{frame_id}` and `POST /api/preview/{ts_id}/warm` only wait on the shared render job status
- **Disk cache reuse** — existing on-disk previews are loaded instead of re-rendered, so rescans with a populated preview directory finish in milliseconds
- **Streaming scan** — `POST /api/mdoc/scan` streams NDJSON (`status` → per-tilt-series lines → `done`); cards and loading placeholders appear as soon as each mdoc is parsed
- **Tilt-series-by-tilt-series loading** — the browser loads previews one tilt series at a time with batched IndexedDB reads/writes; no viewport lazy-loading or manual cache button

### ⚡ Faster preview pipeline
- **Zero-copy MRC read** — reads the borrowed `DataView`; Float16 converts with `half`'s F16C/NEON slice kernels (parallel 64k chunks), integer modes convert in parallel
- **Faster Lanczos-3 resize** — flat `AxisWeights` buffers and a 4×`f32x8` vertical pass
- **Single encode + atomic writes** — unique temp file names avoid parallel write races

### 🧹 Cleanup & smaller frontend
- **Removed unused UI stack** — replaced `@base-ui/react` components with native elements; dropped `next-themes`, `shadcn`, `tw-animate-css`, unused Google fonts and unused UI files. Initial JS ~911KB → ~721KB (gzip 279KB → 213KB)
- **Removed dead endpoints/APIs** — `batch-save`, `backup-delete`, `frame-mtimes`, `capabilities`, config-file endpoints and unused frontend exports
- **Dead code removal** — unused LRU `clear`, stale types and helpers

### 🔧 Toolchain
- **Bun** replaces Deno for the frontend toolchain (`bun.lock`, `packageManager: bun@1.3.14`, `oven-sh/setup-bun@v2` in CI); scripts and E2E converted

### 🧪 Testing
- Backend unit tests: matcher, single/multi-slice MRC reader, Lanczos-3 vs `image` crate reference, SIMD binning, encoders, render queue keys/dedup
- Bun-based E2E test with Playwright
- Full release pipeline test script (`test.sh`)

### 📚 Documentation
- Updated README, docs/CACHE_SYSTEM.md, frontend README and AGENTS.md for Bun toolchain, streaming scan and background render pool
