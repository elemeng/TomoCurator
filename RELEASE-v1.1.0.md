# CryoET Tilt Series Curator v1.1.0

### 📦 Download
- `TomoCurator-v1.1.0.tar.gz` — fully self-contained release tarball

### 🔧 Usage
```bash
tar xzf TomoCurator-v1.1.0.tar.gz
cd TomoCurator-release
./run.sh
```
Then open `http://<server-ip>:8088` in your browser.

---

## What's new in v1.1.0

### ✨ Image matching
- **SubFramePath stem matching** — the mdoc `SubFramePath` filename is stripped of its extension
  and matched against image filenames in the selected directory.
- **Cut on the SubFramePath stem** — `mdoc_prefix_cut` / `mdoc_suffix_cut` now trim the
  `SubFramePath` filename stem (not the mdoc filename). `image_prefix_cut` /
  `image_suffix_cut` trim each image filename stem. All zero = automatic matching.
- **Extension-agnostic matching** — an mdoc recording `.eer`/`.tif` matches `.mrc` files.
- **SIMD + parallel matching** — `memchr::memmem` substring search with `rayon` fan-out
  (parallel path kicks in at ≥64 candidate images).

### ⚡ Preview rendering
- **Lossless WebP previews by default** (`?format=webp`; `?format=png` still supported).
  Roughly 40× faster first-render on the 4096² test data (0.5s → 0.06s) and much faster
  subsequent cache hits.
- **Single-encode pipeline** — preview bytes are encoded once and reused for both disk and
  memory caches (previously encoded twice).
- **MRC single-slice read** — only slice 0 is decoded (`subregion`), read in parallel
  row-bands so `mrc`'s SIMD conversion kernels run across cores.
- **Lanczos-3 anti-aliased resampling** replaces box averaging for binning (`1x/2x/4x/8x`),
  with a `wide::f32x8` vertical pass and `rayon` over rows.
- **SIMD autocontrast** — `wide::f32x8` normalize + gamma + quantize, parallel over rows.
- **Single-slice MRC only** — files with `nz != 1` are rejected with a clear error:
  `MRC file <path> has N slices; only single-slice MRC (nz = 1) is supported`.
  The frame thumbnail shows the backend error text instead of a silent placeholder.

### 🗂 Directories & frontend loading
- **`jwalk` parallel directory scanning** replaces `walkdir` for mdoc and image scans.
- **HTTP compression** — gzip/brotli for JSON, JS, CSS and HTML (`tower-http` CompressionLayer).
- **Immutable static caching** — `/_next/static/*` gets `Cache-Control: public, max-age=31536000, immutable`;
  app HTML stays revalidateable.
- **Faster startup validation** — `validateTsCache` uses one batch IndexedDB read plus one
  write transaction per tilt series instead of one transaction per frame.
- **WebP browser cache** — IndexedDB bumped to v3 with a `_webp` key suffix, purging old PNG entries.

### 🔧 Dependencies
- `mrc 0.8.0` (SIMD conversion kernels, zero-copy slice reads, mmap)
- `jwalk 0.9.0`, `rayon 1`, `memchr 2`, `wide 1.8.0`
- `tower-http` compression features enabled
- Removed `walkdir`
