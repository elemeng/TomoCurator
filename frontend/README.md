# TomoCurator Frontend

Next.js 16 (App Router, static export) + React 19 + shadcn/ui + Tailwind CSS 4 frontend for **CryoET Tilt Series Curator**.

Run with **Deno** (see `../AGENTS.md`); `node` is not available in the project toolchain.

## Development

```bash
# Backend API on port 8088 (see ../backend)
cd ../backend && cargo run

# Frontend dev server on port 3000, proxying API calls to the backend
cd ../frontend
NEXT_PUBLIC_API_BASE=http://localhost:8088 deno task dev
```

Open http://localhost:3000.

## Build

```bash
deno task build   # static export to out/
```

In production the Rust backend serves `out/` and the API from a single port.

## Structure

- `src/app/` — Next.js App Router layout and page
- `src/components/gallery/` — gallery, tilt series cards, frame thumbnails, scan dialog, file browser, cache manager
- `src/components/ui/` — shadcn/ui primitives
- `src/lib/api.ts` — API client (preview format constant `PREVIEW_FORMAT = "webp"`)
- `src/lib/cache.ts` — preview cache (memory LRU + IndexedDB, WebP)
- `src/lib/store.tsx` — React context state, localStorage persistence
- `src/lib/types.ts` — shared TypeScript types
