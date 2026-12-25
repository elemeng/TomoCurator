# TomoCurator Frontend

Next.js 16 (App Router, static export) + React 19 + ARC UI components/tokens + Tailwind CSS 4 frontend for **CryoET Tilt Series Curator**.

Run with **Bun** (see `../AGENTS.md`). Dependencies are declared in `package.json` and pinned in `bun.lock`; run `bun install` to restore `node_modules`.

## Development

```bash
# Backend API on port 8088 (see ../backend)
cd ../backend && cargo run

# Frontend dev server on port 3000, proxying API calls to the backend
cd ../frontend
bun install
NEXT_PUBLIC_API_BASE=http://localhost:8088 bun run dev
```

Open http://localhost:3000.

## Build

```bash
bun install
bun run build   # static export to out/
```

In production the Rust backend serves `out/` and the API from a single port.

## Structure

- `src/app/` — Next.js App Router layout and page
- `src/components/gallery/` — gallery, tilt series cards, frame thumbnails, scan dialog, file browser
- `src/components/player/` — player mode (tilt series list, main display, thumbnail strip, playback overlay, shortcuts help)
- `src/lib/frames.ts` — frame sorting helpers (angle / acquisition time)
- `src/components/arc/` — free ARC UI components installed from the `@uiarc` registry (animated-counter, badge, button, checkbox, dialog, empty-state, input, kbd, number-field, popover, progress, search-field, segmented-control, select, slider, theme-switch, toast-stack), plus `foundation.css` design tokens
- `src/components/ui/` — theme toggle and toast bridge over ARC UI
- `src/lib/api.ts` — API client (preview format constant `PREVIEW_FORMAT = "webp"`)
- `src/lib/cache.ts` — preview store + cache (memory LRU + IndexedDB, WebP) and TS-by-TS prefetch (`loadTiltSeriesPreviews`)
- `src/lib/store.tsx` — React context state, localStorage persistence
- `src/lib/types.ts` — shared TypeScript types
