<!-- BEGIN:nextjs-agent-rules -->
# Frontend Toolchain: Deno + Next.js 16

## Runtime

- **Deno 2.9.2** is the JavaScript/TypeScript runtime and package manager.
  `node` is NOT available — never use npm, npx, node, or package.json scripts directly.
- All JS/TS files run with Deno's built-in TypeScript support (no tsc config needed).

## Commands

| Action | Command |
|--------|---------|
| Install deps | `deno install --allow-scripts` |
| Dev server | `deno task dev` |
| Production build | `deno task build` (static export to `out/`) |
| Format code | `deno fmt` |
| Lint | `deno lint` |

## Configuration

- **`deno.json`** — project config (tasks, unstable flags, compiler options)
- **`next.config.mjs`** — Next.js config (static export mode: `output: "export"`)
- **`package.json`** — kept only for npm dependency declarations; Deno reads it
- **`node_modules/`** — exists because Next.js requires it; managed by `deno install`
- Dependencies use `npm:` specifiers (e.g. `npm:next@16`, `npm:react@19`)

## API Calls

- Frontend uses **relative API paths** (`/api/mdoc/scan`, `/api/preview/...`)
- In dev mode, set `NEXT_PUBLIC_API_BASE=http://localhost:8000` in `.env.local`
- In production, the Rust backend serves both the API and the static frontend on one port

## Key Deno flags in deno.json

```json
{
  "unstable": ["detect-cjs", "node-globals", "unsafe-proto", "sloppy-imports"],
  "nodeModulesDir": "auto"
}
```

## Deployment

- Build the release tarball: `./build-release.sh` (from project root)
- This runs `cargo build --release` and `deno task build`, then packages everything
- The tarball is fully self-contained — no Rust or Deno needed on the target machine
<!-- END:nextjs-agent-rules -->

---

# Backend Toolchain: Rust + Axum

- **Rust** (edition 2024, 1.90+) with Cargo. Dependencies are in `backend/Cargo.toml` (`wide 1.8` requires Rust 1.90).

| Action | Command |
|--------|---------|
| Dev server | `cd backend && cargo run` |
| Build release | `cd backend && cargo build --release` |
| Unit tests | `cd backend && cargo test` |
| Lint | `cd backend && cargo clippy --all-targets -- -D warnings` |
| Format check | `cd backend && cargo fmt --check` |

## Backend layout

- `src/routes/` — Axum endpoints (`mdoc`, `preview`, `files`, `health`)
- `src/image/` — `reader.rs` (single-slice MRC/TIFF, parallel row bands), `binning.rs` (Lanczos-3 resize), `contrast.rs` (f32x8 SIMD autocontrast), `encoder.rs` (WebP lossless / PNG fast)
- `src/matcher/cut_match.rs` — SubFramePath stem → image stem matching (memchr SIMD + rayon)
- `src/cache/lru.rs` — LRU preview cache keyed by `(ts_id, frame, bin, format)`
- `src/mdoc/` — SerialEM mdoc parser and writer (with timestamped backups)
- `src/state/project_state.rs` — in-memory scan state

## Important rules

- MRC files must be **single-slice** (`nz == 1`); `read_image` rejects multi-slice volumes with a clear error.
- Preview queries take `?bin=1|2|4|8&format=webp|png` (default `webp`, lossless).
- Image matching cuts apply to the **SubFramePath filename stem** (extension stripped), not the mdoc filename.
- Directory scans use `jwalk`; image matching uses `memchr` and `rayon`.
