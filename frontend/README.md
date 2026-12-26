# TomoCurator UI

Vite + Svelte 5 (runes) + Tailwind CSS 4 + daisyUI 5 frontend for TomoCurator.

## Scripts

```bash
bun install
bun run dev      # Vite dev server on :5173, proxies /api -> http://localhost:8088
                 # (override target with VITE_API_TARGET)
bun run build    # static bundle -> dist/
bun run check    # svelte-check (TypeScript)
```

## Layout

```
src/
  main.ts, App.svelte        entry; mounts Gallery + ToastHost
  app.css                    Tailwind 4 / daisyUI 5 themes + semantic tokens
  lib/
    types.ts, frames.ts      shared types + timestamp parsing/sorting
    api.ts                   fetch wrappers (scan stream, list, preview, saveAll)
    cache.ts                 preview store (SvelteMap per key) + memory/IndexedDB cache
    selection.svelte.ts      fine-grained per-frame selection store (SvelteMap)
    store.svelte.ts          tilt series list + persistence/hydration
    preview-progress.svelte.ts  isolated load-progress store
    toast.svelte.ts          toast queue
    icons.ts                 inlined SVG icon paths (no icon library runtime)
  components/
    gallery/                 Gallery, TiltSeriesCard, FrameThumbnail, ScanDialog,
                             FileBrowser, PreviewLoadProgress
    player/                  PlayerView, MainImage, PlayerThumb, FrameStatus, ShortcutsHelp
    ui/                      Button, Modal, NumberField, Kbd, Logo, ThemeToggle,
                             ToastHost, EmptyState, Icon
```

## Notes

- Only single-slice MRC previews are served by the backend; the UI fetches WebP previews per frame (`/api/preview/{ts}/{z}?bin=..&format=webp`) and caches them in memory + IndexedDB.
- `bun run build` outputs `dist/`; `../build.sh` copies it to `../backend/frontend-dist/` before compiling the Rust binary.
- Performance rules: no Motion/Radix/icon-library runtime; icons are inlined SVG paths; frame selection and preview state live in module-level `SvelteMap` stores (`selection.svelte.ts`, `cache.ts`) so a toggle updates only the affected checkbox/card count; do not add `content-visibility: auto` to the frame grid (it caused layout drift during scroll).
