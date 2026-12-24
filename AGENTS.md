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

- **`package.json`** — dependencies and scripts (`dev`, `build`, `start`, `lint`), `packageManager: bun@1.3.14`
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

- Build the release tarball: `./build-release.sh` (from project root)
- This runs `cargo build --release --target x86_64-unknown-linux-musl` and `bun run build`, then packages everything
- The tarball is fully self-contained — no Rust, Bun, or Node needed on the target machine
<!-- END:nextjs-agent-rules --><!-- END:nextjs-agent-rules -->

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
