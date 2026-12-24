# Cache System Documentation

## Overview

This document describes the caching architecture for preview images, MDOC files, and application state in the CryoET Tilt Series Curator (v1.2.0).

Preview images are encoded as **lossless WebP** by default (PNG remains available via `?format=png`). All caches are keyed by format so WebP and PNG entries never collide.

## Table of Contents

1. [Preview Cache System](#preview-cache-system)
2. [MDOC Cache System](#mdoc-cache-system)
3. [Status/State Management](#statusstate-management)
4. [Cache Coordination](#cache-coordination)
5. [Performance Considerations](#performance-considerations)
6. [API Reference](#api-reference)

---

## Preview Cache System

### Frontend Architecture (`src/lib/cache.ts`)

#### Two-Tier Cache Hierarchy

```
Request → Memory Cache → IndexedDB → Backend API
         (hit: update timestamp)
         (miss: check IndexedDB, promote to memory)
         (miss: fetch from backend, cache both)
```

**Key Design Principle:** Memory cache and IndexedDB operate independently. Items evicted from memory remain in IndexedDB until explicitly deleted.

#### 1. Preview Store (what thumbnails render)

Thumbnails no longer load per viewport. Every preview of a loaded tilt series is fetched up front, one tilt series at a time, and rendered from a shared store:

```typescript
type PreviewEntry =
  | { status: "loading" }
  | { status: "ready"; url: string; mtime: number }
  | { status: "error"; message: string };

function previewStoreKey(tsId: string, zIndex: number, bin: number): string
function getPreviewEntry(key: string): PreviewEntry
function subscribePreviews(listener: () => void): () => void
```

`FrameThumbnail` subscribes via `useSyncExternalStore` and renders the object URL when ready, a placeholder while loading, or the backend error text on failure (e.g. multi-slice MRC).

#### 2. Memory Cache (LRU)

- **Maximum Size:** 2GB
- **Cache Key Format:** `{tsId}_{zIndex}_bin{bin}_webp`
- **Eviction Policy:** LRU when exceeding 2GB capacity
- **Tracked Properties:** `data` (Blob), `size`, `timestamp`, `mrcPath`, `pngMtime`

#### 3. IndexedDB Cache

- **Database Name:** `TsSvCache`
- **Version:** 3
- **Store Name:** `pngs`
- **Persistence:** Survives browser restarts
- **No quota management** (relies on browser's built-in storage limits)
- **DB version bumps** purge stale cache entries when the cache format changes
- v1.1.0 bumped from version 2 (PNG, key `{tsId}_{zIndex}_bin{bin}`) to version 3 (WebP, key suffix `_webp`), dropping old entries on upgrade
- `onblocked` is handled: if another tab holds an older-version connection, the frontend logs a warning and continues without the persisted cache instead of hanging

#### Tilt-Series Prefetch (`loadTiltSeriesPreviews`)

```typescript
async function loadTiltSeriesPreviews(
  ts: TiltSeries,
  bin: number,
  onProgress?: (done: number, total: number) => void,
): Promise<{ success: number; failed: number }>
```

1. The gallery calls `loadTiltSeriesPreviews` for each tilt series sequentially whenever the loaded tilt series or the binning factor changes (`gallery.tsx` effect). There is no viewport lazy-loading and no manual Cache/Clear button.
2. `POST /api/preview/{tsId}/warm?bin=N&format=webp` makes the backend render every missing preview of that series in parallel (disk/memory hits are skipped) and returns per-frame disk mtimes plus per-frame errors.
3. The frontend then serves each frame from memory cache when its stored `mtime` equals the backend mtime, otherwise from IndexedDB when it matches, otherwise fetches it once from the backend (`GET /api/preview/{tsId}/{frameId}`) and stores it in both caches. Fetch concurrency is 4.
4. Previews are published into the shared store as they arrive, so thumbnails render progressively.


### Backend Background Render Pool (`backend/src/render.rs`)

Previews are rendered by a persistent follower process inside the backend,
independent of any frontend request:

- **Queue:** `RenderJob { ts_id, frame_id, mrc_path, bin, format, png_dir }` keyed by `{ts_id}_{frame_id}_bin{bin}_{ext}`. Duplicate keys are never queued twice.
- **Feeding:** `POST /api/mdoc/scan` streams NDJSON (`status` → per-TS `tiltSeries` lines → `done`); as each mdoc is parsed it calls `render::enqueue_tilt_series`, so frames start rendering the moment they are discovered — the frontend is not waited on. The frontend shows each tilt series card + loading placeholders as its line arrives.
- **Workers:** `N = available_parallelism` background threads (= `nproc`, min 2; override with `PREVIEW_WORKERS`) pull jobs from a `Mutex<VecDeque>` + `Condvar` queue and render at full speed. A job reuses an existing on-disk preview instead of re-rendering (MRC sources are immutable), so rescans with a populated preview directory finish in milliseconds.
- **Background render pool (v1.2.0):** scan streams NDJSON and immediately feeds `render::enqueue_tilt_series`; a persistent `nproc`-worker pool renders previews at full speed independent of the frontend. `GET /api/preview/{ts_id}/{frame_id}` and `POST /api/preview/{ts_id}/warm` only wait on the shared job status. Jobs reuse existing on-disk previews (MRC sources are immutable) so rescans are near-instant.
- **Streaming scan (v1.2.0):** `POST /api/mdoc/scan` streams status + per-tilt-series NDJSON lines; the frontend shows cards with loading placeholders as soon as each mdoc is parsed.
- **Render pipeline optimizations (v1.1.0):**
  - MRC read is zero-copy (`subregion` → borrowed `DataView`); Float16 converts with `half`'s F16C/NEON slice kernels in 64k-element parallel chunks, integer modes convert in parallel chunks, Float32 is copied directly (~7ms vs ~51ms for 4096²).
  - Lanczos-3 vertical pass keeps four `f32x8` accumulators (32 columns) in registers across taps; weights are stored in one flat buffer (`AxisWeights`) instead of per-pixel `Vec`s.
  - Binning, contrast (`f32x8`) and the upload/download prefetch all use rayon / bounded concurrency.
- **Results:** written to `PREVIEW_CACHE` and `{png_dir}/...` then stored as `JobStatus::Done(Result)`. `GET /api/preview/{id}` and `POST /api/preview/{ts_id}/warm` only **wait** on the shared job status; they never trigger a duplicate render and never block the pool.
- **Reset:** each new scan calls `render::reset()` to drop stale queued jobs and status entries.
- **Errors:** per-job errors (e.g. multi-slice MRC) are recorded as `JobStatus::Done(Err(msg))` and returned by `warm` so the UI can show them.

### Backend Architecture (`backend/src/cache/lru.rs`)

#### LRU Cache

- **Maximum Size:** 2048MB (2GB)
- **Data Structure:** `HashMap<u64, PngCacheEntry>`
- **Cache Key:** Hash of `ts_id`, `frame_id`, `bin`, and `format` (`"webp"` / `"png"`) via `DefaultHasher`
- **Eviction Policy:** When over capacity, evicts the entry with the oldest `last_accessed` timestamp (O(n) scan, only on write path)
- **Instance:** Global singleton `PREVIEW_CACHE` in `backend/src/routes/preview.rs`

**Warm endpoint (`POST /api/preview/{ts_id}/warm`):**
- Joins the background render queue for every frame with an absolute `mrc_path` (the scan already enqueued them for `bin=8` / WebP).
- Missing `bin`/format combinations are enqueued and rendered by the same worker pool; the endpoint just waits for completion.
- Returns `{ frames: [{ zIndex, mtime }], rendered, total, errors: [{ zIndex, error }] }`.

**Entry Fields:**
- `data: Vec<u8>` — encoded image bytes (WebP or PNG)
- `mtime: Option<u64>` — disk mtime of the cached preview file
- `last_accessed: u64` — epoch seconds of last access (for LRU eviction)

**Key Functions:**

```rust
pub fn get(&mut self, ts_id: &str, frame_id: i32, bin: i32, format: &str) -> Option<&PngCacheEntry>
pub fn put(&mut self, ts_id: &str, frame_id: i32, bin: i32, format: &str, data: Vec<u8>, mtime: Option<u64>)
pub fn clear(&mut self)
```

### Backend Disk Cache (`backend/src/routes/preview.rs`)

#### File System Cache

- **Path Pattern:** `{png_dir}/{ts_id}/bin{bin}/frame_{frame_id:04d}.{webp|png}`
- **Checked After:** Memory cache check (middle tier)
- **Updated On:** Preview generation via `save_encoded()` (write temp file → atomic rename)
- **Default Format:** `webp` (lossless); `?format=png` selects PNG with fast compression

**Cache Hierarchy:**

```
Request → Memory Cache → Disk Cache → Preview Generation
         (hit: update timestamp)
         (miss: check disk, update memory)
         (miss: generate, save to disk + memory)
```

### Concurrent Task Deduplication

The backend prevents duplicate preview generation when multiple requests arrive simultaneously for the same frame + bin + format:

```rust
static INFLIGHT: LazyLock<Mutex<HashMap<String, watch::Receiver<Option<Result<(Arc<Vec<u8>>, Option<u64>), String>>>>>>;
```

The in-flight key includes the output format (`{ts_id}_{frame_id}_bin{bin}_{ext}`). The first request becomes the producer; later requests clone the receiver and `wait_for` the published result (whether `Ok` payload or `Err` message). An `InFlightGuard` removes the map entry and wakes waiters with an error on every exit path, including early `?` returns, so no entry can be left dangling.

Temp files for atomic disk writes are unique per render (`frame_0006.webp.<pid>.<counter>.tmp`) so parallel renders of one frame cannot clobber each other's temp file.

### Preview Generation Pipeline

`backend/src/routes/preview.rs::generate_preview`

```
MRC single slice (nz = 1) / TIFF
  → read_image()            # parallel row-band read; mrc SIMD conversion kernels
  → bin_ndarray()           # Lanczos-3 resize (parallel, f32x8 vertical pass)
  → autocontrast_minmax()   # f32x8 SIMD normalize + gamma + quantize (parallel rows)
  → encode_image()          # WebP lossless (default) or PNG fast
  → save_encoded()          # atomic disk write, then memory cache
```

**Validation & error handling:**
- `bin` must be `1`, `2`, `4`, or `8` (400 otherwise)
- `format` defaults to `webp`; `png` is accepted
- MRC files with `nz != 1` return a 500 with:
  `MRC file <path> has <n> slices; only single-slice MRC (nz = 1) is supported`
- The frontend displays backend error text in the frame thumbnail (`loadError`)

---

## MDOC Cache System

### Backend State Management (`backend/src/state/project_state.rs`)

#### Project State

```rust
pub struct ProjectState {
    pub config: RwLock<Option<ScanConfig>>,
    pub tilt_series: RwLock<HashMap<String, TiltSeries>>,
}
```

**Key Operations:**

```rust
pub async fn set_config(config: ScanConfig)                              // Reset state on new scan
pub async fn add_tilt_series(ts: TiltSeries)                             // Store parsed tilt series
pub async fn get_tilt_series(ts_id: &str) -> Option<TiltSeries>
pub async fn list_tilt_series() -> Vec<TiltSeries>
pub async fn remove_tilt_series_by_mdoc_path(mdoc_path: &str)
pub async fn update_tilt_series_frames(mdoc_path: &str, selections: &HashMap<i32, bool>) -> Result<(), String>
```

**Global Instance:** `PROJECT_STATE` (singleton via `LazyLock`)

### Frontend Persistence (`src/lib/store.tsx`)

#### TiltSeries Storage

- **localStorage Key:** `ts_tiltSeries`
- **Auto-save:** On changes via `setTiltSeries`
- **Load:** On app mount from `useEffect` hydration
- **Clear:** After successful save (backend refresh)
- **Version check:** `ts_storage_version` key purges stale data on format changes

#### Selection State

**Type Definition:**

```typescript
type SelectionState = Map<mdocPath, Map<zIndex, boolean>>
```

- **localStorage Key:** `ts_selections`
- **Debounce:** 1 second to avoid excessive writes
- **Load:** On app mount from `useEffect` hydration
- **Clear:** After successful save

**Key Functions (via `AppProvider` context):**

```typescript
function getFrameSelection(mdocPath: string, zIndex: number, original: boolean): boolean
function setFrameSelection(mdocPath: string, zIndex: number, selected: boolean): void
function setBatchSelection(mdocPath: string, selectionsMap: Map<number, boolean>): void
function clearTsSelections(mdocPath: string): void
function clearAllSelections(): void
```

### MDOC File Operations

#### Parser (`backend/src/mdoc/parser.rs`)

**Format:** SerialEM mdoc

**Sections:**
- Header with `ImageFile`
- `[ZValue = X]`: Individual frame sections

**Extracted Fields:**
- `TiltAngle`: Frame angle
- `SubFramePath`: Image path, matched to actual files via `ImageMatcher::match_subframe_path`
- `mrcPath`: Resolved image path (or original filename when unmatched)
- `mrcMtime`: Source file modification time
- `DateTime`: Frame timestamp for time-based sorting

**Image matching (`backend/src/matcher/cut_match.rs`):**

1. Parse the `SubFramePath`, take its basename, strip the extension → mdoc stem.
2. Apply `mdoc_prefix_cut` / `mdoc_suffix_cut` to that stem → match key.
3. For every image under `image_dir`, apply `image_prefix_cut` / `image_suffix_cut` to its stem.
4. Match by substring containment (`memchr::memmem` SIMD finder; parallel via `rayon` when ≥64 candidates). Extensions are ignored, so `.eer`/`.tif` entries match `.mrc` files.
5. With all cuts at 0 the same logic performs automatic extension-agnostic matching.

**Returns:** `Result<TiltSeries, String>` with parsed frames

#### Writer (`backend/src/mdoc/writer.rs`)

**Operations:**
1. Create timestamped backup: `{mdocPath}.{timestamp}.bak`
2. Parse the mdoc file via `emdoc`
3. Remove unselected frame blocks (by ZValue)
4. Write to `.mdoc.tmp` → atomic rename to `.mdoc`
5. Return backup path

**Signature:**

```rust
pub fn write_mdoc_with_selections(
    mdoc_path: &str,
    selections: &HashMap<i32, bool>,
) -> Result<String, String>
```

### API Endpoints (`backend/src/routes/mdoc.rs`)

```
POST /api/mdoc/scan           # Scan directory (jwalk), stream NDJSON: status lines,
                              # one {type:"tiltSeries"} line per parsed mdoc,
                              # then {type:"done", total}
GET  /api/mdoc/list           # List all tilt series
GET  /api/mdoc/{ts_id}        # Get specific tilt series
POST /api/mdoc/save-all       # Save all selections (batch)
POST /api/mdoc/delete-all     # Delete multiple mdoc files
```

---

## Status/State Management

### Frontend State Architecture

#### React `useState` (`gallery.tsx`)

**UI State:**

```typescript
const [expandedTs, setExpandedTs] = useState<Set<string>>(new Set());
const [selectedTsIds, setSelectedTsIds] = useState<Set<string>>(new Set());
const [thumbSize, setThumbSize] = useState(128);

// Operation State
const [isSaving, setIsSaving] = useState(false);
const [isCaching, setIsCaching] = useState(false);
const [cacheProgress, setCacheProgress] = useState({ cached: 0, total: 0, currentTs: '' });
const [showScanDialog, setShowScanDialog] = useState(false);
```

#### React Context (`src/lib/store.tsx`)

Global state shared across components via `createContext` + `useContext`:

```typescript
interface AppState {
  tiltSeries: TiltSeries[];
  setTiltSeries: (series: TiltSeries[]) => void;
  selections: SelectionState;
  setFrameSelection: (mdocPath, zIndex, selected) => void;
  setBatchSelection: (mdocPath, selectionsMap) => void;
  clearTsSelections: (mdocPath) => void;
  clearAllSelections: () => void;
  getFrameSelection: (mdocPath, zIndex, original) => boolean;
}
```

**Persistence:** Both `tiltSeries` and `selections` are persisted to `localStorage` on change. On app mount, they are restored via hydration effects.

**Key behavior:**
- `selections` act as **overrides** — if a frame has no selection override, the original `frame.selected` value from the scan is used
- Selections are debounced (1s) before writing to `localStorage`
- On successful save, selections are cleared entirely

#### Toast Notifications (sonner)

```typescript
import { toast } from 'sonner';

toast.success('Scanned 12 tilt series');
toast.error('Save failed', { description: '...' });
toast.warning('No tilt series selected');
toast.info('No changes to save');
```

### Persistence

**localStorage Keys:**

```typescript
'ts_tiltSeries'           // Tilt series data
'ts_selections'           // Frame selections (debounced 1s)
'ts_storage_version'      // Cache version (purges stale data on mismatch)
'ts_scan_config'          // Persisted scan dialog config (paths + cut values)
'gallery_thumbSize'       // Thumbnail width in pixels
'gallery_bin'             // Preferred binning factor
```

### Backend State Flow

```
Scan → Parse MDOC → Store in project_state → Return to frontend
Save → Write MDOC → Backup → Update project_state → Clear overrides
Delete → Backup → Delete file → Remove from project_state
```

---

## Cache Coordination

### Preview Cache Lifecycle

1. **Initial Load:** Check memory → IndexedDB → Backend
2. **On Display:** Lazy load via intersection observer
3. **After Scan:** Validate cached previews against backend mtimes
4. **Manual Operations:** none (no Cache/Clear button; previews are loaded automatically)

### MDOC Cache Lifecycle

1. **Scan:** Parse all mdoc files, store in project_state
2. **Load:** Restore from localStorage
3. **Edit:** Track overrides in selections store
4. **Save:** Write to file, backup, update state, clear overrides
5. **Delete:** Backup, remove file, clear from state

### Cache Invalidation

**Preview Memory Cache Cleared On:**
- LRU eviction (when exceeding 2GB limit)
- `bin` change (a separate key per `bin`)
- Page reload (memory only)

**Preview IndexedDB Cache Cleared On:**
- DB version upgrade (format change)

**MDOC State Cleared On:**
- New scan
- Save operation (state updated)
- Delete operation

**Selections Cleared On:**
- Save operation
- Manual reset

---

## Performance Considerations

### Preview Cache

**Strengths:**
- Two-tier design balances speed and capacity
- LRU eviction prevents memory overflow
- IndexedDB provides persistence across reloads
- Tilt-series prefetch: one `warm` call renders all missing previews on the backend, then the frontend downloads them with 4-way concurrency
- Concurrent task deduplication prevents duplicate preview generation

**Optimizations (v1.1.0/v1.2.0):**
- WebP lossless encoding by default (smaller and faster than PNG)
- Single encode per preview: bytes reused for disk and memory caches
- Lanczos-3 anti-aliased resampling (parallel, `wide::f32x8`)
- `f32x8` SIMD autocontrast
- Parallel row-band MRC read hitting mrc's SIMD conversion kernels
- MRC single-slice validation rejects multi-slice volumes with a clear error

### MDOC Cache

**Strengths:**
- In-memory backend state for fast access
- localStorage persistence for frontend
- Debounced writes to reduce I/O
- ImageMatcher cache for file lookups

**Optimizations (v1.1.0/v1.2.0):**
- SubFramePath stem matching (extension-agnostic) with configurable cuts
- `memchr::memmem` SIMD substring search; parallel over candidates with `rayon`
- `jwalk` parallel directory scanning for mdocs and images
- `Cargo.toml` dependencies: `mrc 0.8.0`, `jwalk 0.9.0`, `wide 1.8.0`, `rayon 1`, `memchr 2`

### Potential Issues

1. **localStorage Capacity:**
   - localStorage has 5-10MB limit
   - May overflow with large tiltSeries data
   - Version-based purging helps migrate formats

2. **Cache Versioning:**
   - `ts_storage_version` key enables format migration
   - DB version bumps purge IndexedDB on format changes

3. **Memory Usage:**
   - Multiple state stores may consume significant memory
   - LRU eviction bounds the memory cache at 2GB

4. **IndexedDB Quota:**
   - Relies on browser's built-in storage limits
   - No explicit quota management in the application

---

## API Reference

### Frontend Cache API (`src/lib/cache.ts`)

#### Preview Cache Functions

```typescript
// Store subscription for thumbnails
function previewStoreKey(tsId: string, zIndex: number, bin: number): string
function getPreviewEntry(key: string): PreviewEntry
function subscribePreviews(listener: () => void): () => void

// Warm + download every preview of one tilt series (used by the gallery)
async function loadTiltSeriesPreviews(ts: TiltSeries, bin: number, onProgress?: (done: number, total: number) => void): Promise<{ success: number; failed: number }>

```

#### IndexedDB

```typescript
// Open IndexedDB database (handles onblocked; returns null if unavailable)
function initDB(): Promise<IDBDatabase | null>
```

### Frontend API Client (`src/lib/api.ts`)

```typescript
// Preferred preview output format sent to the backend
export const PREVIEW_FORMAT = "webp";

// Scan project directory
async function scanProject(
  config: ScanConfig,
  onTiltSeries?: (ts: TiltSeries) => void,
  onStatus?: (status: ScanStatus) => void,
): Promise<TiltSeries[]>

// List all tilt series
async function listTiltSeries(): Promise<TiltSeries[]>

// Fetch preview image from backend (WebP by default; surfaces backend error text)
async function fetchPng(tsId: string, zIndex: number, bin?: number): Promise<{ blob: Blob; pngMtime: number }>

// Warm all missing previews of a tilt series in parallel; returns mtimes + errors
async function warmPreviews(tsId: string, bin?: number): Promise<WarmResult>

// Save all selections (batch)
async function saveAll(tiltSeries: TiltSeries[], selectionsState: SelectionState, deletePaths?: string[]): Promise<SaveAllResult>

// Get user home directory
async function fetchUserHome(): Promise<string>

// List directory contents
async function listDirectory(path: string): Promise<{ name: string; type: "dir" | "file" }[]>

```

### Backend Cache API (`backend/src/cache/lru.rs`)

```rust
// Get from LRU cache (updates last_accessed timestamp)
pub fn get(&mut self, ts_id: &str, frame_id: i32, bin: i32, format: &str) -> Option<&PngCacheEntry>

// Put in LRU cache (evicts oldest entries if over capacity)
pub fn put(&mut self, ts_id: &str, frame_id: i32, bin: i32, format: &str, data: Vec<u8>, mtime: Option<u64>)

// Clear LRU cache
pub fn clear(&mut self)
```

### Backend State API (`backend/src/state/project_state.rs`)

```rust
// Set project configuration (also clears all tilt series)
pub async fn set_config(config: ScanConfig)

// Add tilt series
pub async fn add_tilt_series(ts: TiltSeries)

// Get tilt series by id
pub async fn get_tilt_series(ts_id: &str) -> Option<TiltSeries>

// List all tilt series
pub async fn list_tilt_series() -> Vec<TiltSeries>

// Remove tilt series by mdoc path
pub async fn remove_tilt_series_by_mdoc_path(mdoc_path: &str)

// Update frames after save (removes deselected frames, recalculates angle range)
pub async fn update_tilt_series_frames(mdoc_path: &str, selections: &HashMap<i32, bool>) -> Result<(), String>
```

### Backend MDOC API (`backend/src/routes/mdoc.rs`)

```
# Scan project
POST /api/mdoc/scan
Request: ScanConfig
Response: { tiltSeries: TiltSeries[], total: number }

# List tilt series
GET /api/mdoc/list
Response: TiltSeries[]

# Get tilt series
GET /api/mdoc/{ts_id}
Response: TiltSeries

# Save all selections
POST /api/mdoc/save-all
Request: { selections: Record<mdocPath, Record<zIndex, bool>> }
Response: { success, saved, failed, deleted, backups, message }

# Delete all
POST /api/mdoc/delete-all
Request: { mdoc_paths: string[] }
Response: { success, deleted, failed, message }

```

### Backend Preview API (`backend/src/routes/preview.rs`)

```
# Get preview
GET /api/preview/{ts_id}/{frame_id}
Query: bin (1,2,4,8), format ("webp" default | "png")
Response: image/webp or image/png (with x-png-mtime header)

# Warm missing previews of a tilt series (parallel render on the backend)
POST /api/preview/{ts_id}/warm
Query: bin (1,2,4,8), format ("webp" default | "png")
Response: { frames: [{zIndex, mtime}], rendered, total, errors: [{zIndex, error}] }
```

---

## Data Structures

### Type Definitions (`src/lib/types.ts`)

```typescript
// Frame in mdoc
interface Frame {
  zIndex: number;
  angle: number;
  mrcPath: string;
  selected: boolean;
  mrcMtime: number;
  dateTime: string;
}

// Tilt Series from mdoc file
interface TiltSeries {
  id: string;
  mdocPath: string;
  frames: Frame[];
  angleRange: [number, number];
}

// Scan configuration
interface ScanConfig {
  mdoc_dir: string;
  image_dir: string;
  png_dir: string;
  mdoc_prefix_cut?: number;
  mdoc_suffix_cut?: number;
  image_prefix_cut?: number;
  image_suffix_cut?: number;
}

// Selection state
type SelectionState = Map<string, Map<number, boolean>>;

// Preview cache item
interface PngCacheItem {
  data: Blob;
  timestamp: number;
  size: number;
  mrcPath: string;
  pngMtime: number;
}

// Save all result
interface SaveAllResult {
  success: boolean;
  saved: string[];
  failed: string[];
  deleted: string[];
  message: string;
}
```

### Backend Types (`backend/src/models/types.rs`)

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub z_index: i32,
    pub angle: f64,
    pub mrc_path: String,
    pub selected: bool,
    pub mrc_mtime: u64,
    #[serde(default)]
    pub date_time: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TiltSeries {
    pub id: String,
    pub mdoc_path: String,
    pub frames: Vec<Frame>,
    pub angle_range: (f64, f64),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanConfig {
    pub mdoc_dir: String,
    pub image_dir: String,
    pub png_dir: String,
    #[serde(default)]
    pub mdoc_prefix_cut: i32,
    #[serde(default)]
    pub mdoc_suffix_cut: i32,
    #[serde(default)]
    pub image_prefix_cut: i32,
    #[serde(default)]
    pub image_suffix_cut: i32,
}

#[derive(Debug, Serialize)]
pub struct SaveAllResponse {
    pub success: bool,
    pub saved: Vec<String>,
    pub failed: Vec<String>,
    pub deleted: Vec<String>,
    pub message: String,
    pub backups: Vec<String>,
}
```

---

## Best Practices

### When Using Preview Cache

1. **Use `loadTiltSeriesPreviews()` for all preview loading** — it handles warm, cache lookup and progressive rendering
2. **Let LRU manage memory** — Don't manually clear unless necessary; items stay in IndexedDB

### When Using MDOC Cache

1. **Let selections persist automatically** — Debounced writes optimize performance
2. **Clear selections after save** — Prevents stale data
3. **Use overrides for unsaved changes** — Keeps original data intact
4. **Re-scan after external changes** — Ensures consistency between file and state

### State Management

1. **Use `useCallback` for stable function references** — Prevents unnecessary re-renders
2. **Use `useRef` for initial-expansion tracking** — Prevents re-expansion bugs
3. **Persist critical state to localStorage** — Survives page refreshes
4. **Clear stale state appropriately** — Prevents memory leaks

---

## Troubleshooting

### Preview Cache Issues

**Problem:** Previews not loading
- Check: Backend API is running
- Check: Frame has a valid `mrcPath` (starts with `/`, no matching error shown)
- Check: Multi-slice MRC error — the thumbnail displays the backend error text
- Solution: Clear cache and retry

**Problem:** Memory usage too high
- Check: LRU eviction is working (2GB limit)
- Solution: Reduce `MAX_MEMORY_CACHE` or clear cache

**Problem:** Stale previews after file changes
- Check: the `warm` call succeeded and the stored `pngMtime` matches the backend mtime
- Solution: Re-scan project (it re-warms and revalidates) or clear the browser cache

**Problem:** IndexedDB entries not found after upgrade
- Check: DB version was bumped (purges old format entries)
- Solution: Re-cache previews

### MDOC Cache Issues

**Problem:** Selections not persisting
- Check: localStorage is accessible
- Check: Debounce timer is working
- Solution: Check browser console for errors

**Problem:** Unsaved changes lost
- Check: Save operation completed successfully
- Check: Backup file was created (`.{timestamp}.bak`)
- Solution: Restore from backup

**Problem:** TiltSeries not loading
- Check: localStorage has data
- Check: Scan was successful
- Solution: Re-scan project

### State Issues

**Problem:** UI not updating
- Check: Using state/context correctly
- Check: Dependencies in `useEffect`/`useCallback` are correct
- Solution: Verify React reactivity chain

---

## Future Improvements

1. **localStorage Capacity Management**
   - Implement compression for large data
   - Add chunking for oversized data
   - Fallback to IndexedDB for large datasets

2. **Cache Versioning**
   - Add version metadata to cache entries
   - Implement granular migration strategies
   - Automatic cache invalidation on version changes

3. **Memory Management**
   - Implement cleanup on component unmount
   - Add memory usage monitoring
   - Automatic cleanup for stale data

4. **Performance Monitoring**
   - Add cache hit/miss metrics
   - Track operation timings
   - Performance dashboard for developers

5. **IndexedDB Optimization**
   - Implement explicit quota management
   - Add manual quota management controls
   - Implement cache warming strategies

6. **Advanced Cache Strategies**
   - Implement predictive caching based on usage patterns
   - Add cache priority levels (critical vs optional)
   - Add cache sharing across browser tabs

---

## References

- **Frontend Store:** `src/lib/store.tsx`
- **Frontend Types:** `src/lib/types.ts`
- **Frontend Cache:** `src/lib/cache.ts`
- **Frontend API Client:** `src/lib/api.ts`
- **Frontend Components:** `src/components/gallery/`
- **Backend Cache:** `backend/src/cache/lru.rs`
- **Backend State:** `backend/src/state/project_state.rs`
- **Backend MDOC API:** `backend/src/routes/mdoc.rs`
- **Backend Preview API:** `backend/src/routes/preview.rs`
- **Image Pipeline:** `backend/src/image/` (reader, binning, contrast, encoder)
- **Matcher:** `backend/src/matcher/cut_match.rs`
- **MDOC Parser:** `backend/src/mdoc/parser.rs`
- **MDOC Writer:** `backend/src/mdoc/writer.rs`
- **Backend Types:** `backend/src/models/types.rs`
