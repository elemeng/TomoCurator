# Frontend Toolchain: Bun + Vite + Svelte 5 + daisyUI 5

## Runtime

- **Bun 1.3+** is the JavaScript/TypeScript runtime and package manager.
- **`node` / `npm` / `npx` are NOT available** — use `bun` / `bunx` and `bun run <script>`.
- `bun.lock` is the lockfile; restore dependencies with `bun install` (CI: `bun install --frozen-lockfile`).

## Commands

| Action | Command |
|--------|---------|
| Install deps | `bun install` |
| Dev server | `bun run dev` (Vite on 5173, proxies `/api` to `http://localhost:8088`) |
| Production build | `bun run build` (static bundle to `dist/`) |
| Type check | `bun run check` (`svelte-check`) |
| Script runner | `bun run <script>` (reads `package.json` scripts) |

## Configuration

- **`package.json`** — dependencies and scripts (`dev`, `build`, `check`), `packageManager: bun@1.3.14`
- **`vite.config.ts`** — Vite + `@sveltejs/vite-plugin-svelte` + `@tailwindcss/vite`, aliases `$lib` / `$components`, dev proxy `/api -> :8088`, build output `dist/`
- **`src/app.css`** — Tailwind 4 import, daisyUI 5 theme blocks (dark/light), semantic CSS variables, compact NumberField / player overflow rules
- `backend/frontend-dist/` — the **built** frontend (`frontend/dist` copy) embedded into the backend crate at compile time. It is tracked in git so `cargo publish` ships compiled assets; refresh it after every frontend build (`cp -r frontend/dist/* backend/frontend-dist/`)
- **`node_modules/`** — managed by `bun install`
- The root `package.json` / `bun.lock` only exist for the Playwright-based E2E test (`bun run e2e`); the frontend has its own `frontend/package.json` + `frontend/bun.lock`.
- **`tsconfig.json`** — TypeScript config (`$lib/*` -> `src/lib/*`, `$components/*` -> `src/components/*`)
- **State**: module-level runes stores (`src/lib/selection.svelte.ts`: `SvelteMap` keyed per frame -> toggling one thumbnail updates only that checkbox + its card count; `src/lib/cache.ts`: `SvelteMap` preview store per key). Icons are inlined SVG paths in `src/lib/icons.ts`.

## API Calls

- Frontend uses **relative API paths** (`/api/mdoc/scan`, `/api/preview/...`)
- In dev mode Vite proxies `/api` to `VITE_API_TARGET` (default `http://localhost:8088`), so no API base config is needed
- In production, the Rust backend serves both the API and the static frontend on one port; Vite's hashed `assets/*` get immutable caching (`backend/src/frontend.rs`, `main.rs`), and `resolve_frontend` only treats a `frontend/` dir as built when it contains `index.html` + `assets/`

## Deployment

- Build the frontend (`bun run build` -> `frontend/dist`) into `backend/frontend-dist/`, then `cargo build --release` (or `--target x86_64-unknown-linux-musl` for a fully static binary)
- The binary is fully self-contained (frontend embedded) — no Rust, Bun, or Node needed on the target machine
- Local build helper: `./build.sh` — frontend build → copy to `backend/frontend-dist` → `cargo build --release --target x86_64-unknown-linux-musl`, producing a fully static binary at `backend/target/x86_64-unknown-linux-musl/release/tomocurator` (default; `--host` builds against host glibc)
- CI (`.github/workflows/release.yml`) builds the frontend, embeds it, compiles the musl binary and packages it as the release tarball

---

# Backend Toolchain: Rust + Axum

- **Rust** (edition 2024, 1.90+) with Cargo. Dependencies are in `backend/Cargo.toml` (`wide 1.8` requires Rust 1.90).

| Action | Command |
|--------|---------|
| Dev server | `cd backend && cargo run` |
| Debug diagnostics | `cd backend && cargo run -- --debug` (or `--debug` / `-d` / `TOMOCURATOR_DEBUG=1` on the binary) |
| Build release (musl, default) | `cd backend && cargo build --release --target x86_64-unknown-linux-musl` |
| Build release (host glibc) | `cd backend && cargo build --release` |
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
- `src/frontend.rs` — embedded frontend resolution (`frontend-dist/`), hashed `assets/*` immutable cache
- `.cargo/config.toml` + `musl-linker.sh` — stable-only musl linking with the toolchain's `rust-lld` (`--icf=safe`, `--build-id=none`, `-z nognustack`, `relocation-model=static`)
- `[profile.release]` in `Cargo.toml` — `opt-level = "z"`, `lto = "fat"`, `codegen-units = 1`, `strip = true`; panic stays `unwind` (render workers use `catch_unwind`)

## Important rules

- MRC files must be **single-slice** (`nz == 1`); `read_image` rejects multi-slice volumes with a clear error.
- Preview queries take `?bin=1|2|4|8&format=webp|png` (default `webp`, lossless).
- Saves rebuild from the in-memory mdoc doc (kept in sync after each write); a tilt series with every frame deselected is backed up (`.mdoc.bak`) and deleted from disk + state. Scan cleans up header-only leftovers only when `.mdoc.bak` exists.
- Do not enable `panic = "abort"` or strip `.eh_frame` — `render.rs` catch_unwind relies on unwinding tables.
- Do not use `--icf=all`; `--icf=safe` only. No UPX, no nightly features.
- Logging: `RUST_LOG` uses `target=level` syntax parsed by `filter::Targets` (no `EnvFilter`/regex dependency).
- Mdoc scans use `std::fs::read_dir` (flat, `.mdoc` only); image lookup builds `image_dir/<SubFramePath stem>.mrc` directly (no image directory scan, no prefix/suffix cuts).
