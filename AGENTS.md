<!-- BEGIN:nextjs-agent-rules -->
# Frontend Toolchain: Bun + Next.js 16

## Runtime

- **Bun 1.3+** is the JavaScript/TypeScript runtime and package manager.
- **`node` / `npm` / `npx` are NOT available** — use `bun` / `bunx` and `bun run <script>`.
- `bun.lock` is the lockfile; restore dependencies with `bun install` (CI: `bun install --frozen-lockfile`).
- Deno has been retired from this project (the former `deno.json` / `deno.lock` are gone).

## Commands

| Action | Command |
|--------|---------|
| Install deps | `bun install` |
| Dev server | `bun run dev` |
| Production build | `bun run build` (static export to `out/`) |
| Script runner | `bun run <script>` (reads `package.json` scripts) |
| Lint | `bun run lint` |

## Configuration

- **`package.json`** — dependencies and scripts (`dev`, `build`, `lint`), `packageManager: bun@1.3.14`
- `backend/frontend-dist/` — the **built** frontend (`frontend/out` copy) embedded into the backend crate at compile time. It is tracked in git so `cargo publish` ships compiled assets; refresh it after every frontend build (`cp -r frontend/out/* backend/frontend-dist/`)
- **`bun.lock`** — dependency lockfile
- **`next.config.mjs`** — Next.js config (static export mode: `output: "export"`)
- **`node_modules/`** — managed by `bun install`
- The root `package.json` / `bun.lock` only exist for the Playwright-based E2E test (`bun run e2e`); the frontend has its own `frontend/package.json` + `frontend/bun.lock`.
- **`tsconfig.json`** — TypeScript config (Next.js + `@/*` path alias)

## API Calls

- Frontend uses **relative API paths** (`/api/mdoc/scan`, `/api/preview/...`)
- In dev mode, set `NEXT_PUBLIC_API_BASE=http://localhost:8000` in `.env.local`
- In production, the Rust backend serves both the API and the static frontend on one port

## Deployment

- Build the frontend into `backend/frontend-dist/`, then `cargo build --release` (or `--target x86_64-unknown-linux-musl` for a fully static binary)
- The binary is fully self-contained (frontend embedded) — no Rust, Bun, or Node needed on the target machine
- Local build helper: `./build.sh` — frontend build → copy to `backend/frontend-dist` → `cargo build --release --target x86_64-unknown-linux-musl`, producing a fully static binary at `backend/target/x86_64-unknown-linux-musl/release/tomocurator` (default; `--host` builds against host glibc)
- CI (`.github/workflows/release.yml`) builds the frontend, embeds it, compiles the musl binary and packages it as the release tarball
<!-- END:nextjs-agent-rules --><!-- END:nextjs-agent-rules -->

---

# Backend Toolchain: Rust + Axum

- **Rust** (edition 2024, 1.90+) with Cargo. Dependencies are in `backend/Cargo.toml` (`wide 1.8` requires Rust 1.90).

| Action | Command |
|--------|---------|
| Dev server | `cd backend && cargo run` |
| Debug diagnostics | `cd backend && cargo run -- --debug` (or `--debug` / `-d` / `TOMOCURATOR_DEBUG=1` on the binary) |
| Build release | `cd backend && cargo build --release` |
| Unit tests | `cd backend && cargo test` |
| Lint | `cd backend && cargo clippy --all-targets -- -D warnings` |
| Format check | `cd backend && cargo fmt --check` |

## Backend layout

- `src/routes/` — Axum endpoints (`mdoc`, `preview`, `files`, `health`)
- `src/image/` — `reader.rs` (single-slice MRC/TIFF, parallel row bands), `binning.rs` (Lanczos-3 resize), `contrast.rs` (f32x8 SIMD autocontrast), `encoder.rs` (WebP lossless / PNG fast)
- `src/matcher/image_match.rs` — SubFramePath stem → `image_dir/<stem>.mrc` direct path resolution
- `src/cache/lru.rs` — LRU preview cache keyed by `(ts_id, frame, bin, format)`
- `src/mdoc/` — SerialEM mdoc parser and writer (in-memory parsed docs, direct overwrite; original preserved as `.mdoc.bak` at scan)
- `src/state/project_state.rs` — in-memory scan state (parsed TiltSeries + parsed mdoc documents, write lock)
- `src/diag.rs` — `--debug` diagnostics: per-job render phase timing, per-request timing middleware, 1s perf stats (fps, CPU cores, RSS, HTTP req/s)

## Important rules

- MRC files must be **single-slice** (`nz == 1`); `read_image` rejects multi-slice volumes with a clear error.
- Preview queries take `?bin=1|2|4|8&format=webp|png` (default `webp`, lossless).
- Mdoc scans use `std::fs::read_dir` (flat, `.mdoc` only); image lookup builds `image_dir/<SubFramePath stem>.mrc` directly (no image directory scan, no prefix/suffix cuts).
