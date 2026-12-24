# CryoET Tilt Series Curator v1.2.1

### 📦 Download
- `TomoCurator-v1.2.1.tar.gz` — fully self-contained release tarball

### 🔧 Usage
```bash
tar xzf TomoCurator-v1.2.1.tar.gz
cd TomoCurator-release
./run.sh
```
Then open `http://<server-ip>:8088` in your browser.

---

## What's new in v1.2.1

### ⚡ Much faster scanning
- **Direct image path resolution** — each mdoc `SubFramePath` stem resolves directly to `<image_dir>/<stem>.mrc` with an existence check. No image directory scan, no HashMap indexing, no substring search.
- **Flat `std::fs::read_dir`** for mdoc discovery (`.mdoc` only); removed `jwalk` and `memchr` dependencies.
- Scan stage drops from ~26s to well under a second on typical projects (previous cost was image indexing + per-frame substring matching).

### 🧹 Removed prefix/suffix cut mechanism
- The cut parameters (`mdoc_prefix_cut`, `mdoc_suffix_cut`, `image_prefix_cut`, `image_suffix_cut`) were meaningful for the old mdoc-filename matching; with `SubFramePath` stem matching the stems are identical, so the cut mechanism is removed from the scan config, API, UI and docs.
- Renamed `backend/src/matcher/cut_match.rs` → `backend/src/matcher/image_match.rs`.

### 🌊 Progressive per-frame preview loading
- The frontend no longer calls `POST /api/preview/{ts_id}/warm` as a group barrier. It loads frames with concurrent per-frame GETs (12-way); each GET resolves as soon as its own background render job finishes, so thumbnails appear progressively within a tilt series.
- `warm` remains available as an optional API endpoint.

### 📝 Cleanups
- Removed per-frame `MrcMtime` stat during mdoc parsing and the unused `mrc_mtime` field.
- `warm` response/log now distinguishes `rendered` (newly rendered) from `cached` (reused from disk).
