# Cache System Documentation

## Overview

This document describes the caching architecture for preview images, MDOC files, and application state in the CryoET Tilt Series Curator (v1.1.0).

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

#### 1. Memory Cache (LRU)

- **Maximum Size:** 2GB
- **Data Structure:** `Map<string, PngCacheItem>`
- **Cache Key Format:** `{tsId}_{zIndex}_bin{bin}_webp`
- **Eviction Policy:** LRU when exceeding 2GB capacity
- **Tracked Properties:**
  - `data`: Blob (preview image data, WebP by default)
  - `size`: number (bytes)
  - `timestamp`: number (last access time)
  - `mrcPath`: string (source file path, used for validity)
  - `pngMtime`: number (disk preview mtime for staleness checks; retained field name for API compatibility)

**Key Functions:**

```typescript
// Get preview with automatic promotion from IndexedDB
async function getPng(tsId: string, zIndex: number, mrcPath: string, bin = 8): Promise<{ blob: Blob; pngMtime: number } | null>

// Store in memory + IndexedDB
async function putPng(tsId: string, zIndex: number, data: Blob, mrcPath: string, pngMtime: number, bin = 8): Promise<void>

// Clear all memory + IndexedDB cache
async function clearCache(): Promise<void>
```

#### 2. IndexedDB Cache

- **Database Name:** `TsSvCache`
- **Version:** 3
- **Store Name:** `pngs`
- **Persistence:** Survives browser restarts
- **No quota management** (relies on browser's built-in storage limits)
- **DB version bumps** purge stale cache entries when the cache format changes
- v1.1.0 bumped from version 2 (PNG, key `{tsId}_{zIndex}_bin{bin}`) to version 3 (WebP, key suffix `_webp`), dropping old entries on upgrade

**Initialization:**

```typescript
async function initDB(): Promise<IDBDatabase>
```

#### Cache Validation

The frontend validates cached previews against backend disk mtimes:

```typescript
// Validate cached previews for a tilt series against backend mtimes
async function validateTsCache(ts: TiltSeries, bin = 8): Promise<void>
```

This fetches current disk mtimes from the backend (`GET /api/preview/{ts_id}/frame-mtimes?bin=N&format=webp`) and evicts entries whose stored `pngMtime` differs from the backend's current value. A single readonly IndexedDB transaction reads all keys for the series, then a single readwrite transaction deletes stale entries.

#### Bulk Caching

```typescript
// Cache all selected frames of a single tilt series (concurrency = 6)
async function cacheMdoc(ts: TiltSeries, bin?: number, onProgress?: (current: number, total: number) => void): Promise<{ success: number; failed: number }>

// Cache all tilt series sequentially
async function cacheAllMdocs(tiltSeries: TiltSeries[], bin?: number, onProgress?: (progress) => void): Promise<{ success: number; failed: number; total: number }>
```

Bulk caching requests `format=webp` via the API client's `PREVIEW_FORMAT` constant.

### Backend Architecture (`backend/src/cache/lru.rs`)

#### LRU Cache

- **Maximum Size:** 2048MB (2GB)
- **Data Structure:** `HashMap<u64, PngCacheEntry>`
- **Cache Key:** Hash of `ts_id`, `frame_id`, `bin`, and `format` (`"webp"` / `"png"`) via `DefaultHasher`
- **Eviction Policy:** When over capacity, evicts the entry with the oldest `last_accessed` timestamp (O(n) scan, only on write path)
- **Instance:** Global singleton `PREVIEW_CACHE` in `backend/src/routes/preview.rs`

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
static INFLIGHT: LazyLock<Mutex<HashMap<String, oneshot::Receiver<(Vec<u8>, Option<u64>)>>>>;
```

The in-flight key includes the output format (`{ts_id}_{frame_id}_bin{bin}_{ext}`). When a request arrives while another is already processing the same key, the second request waits on the `oneshot::Receiver` for the first to complete. The inflight entry is always cleaned up after processing (success or failure) to prevent stale entries.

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
POST /api/mdoc/scan           # Scan directory (jwalk), parse all mdoc files
GET  /api/mdoc/list           # List all tilt series
GET  /api/mdoc/{ts_id}        # Get specific tilt series
POST /api/mdoc/save-all       # Save all selections (batch)
POST /api/mdoc/delete-all     # Delete multiple mdoc files
POST /api/mdoc/batch-save     # Save selections for a single mdoc
POST /api/mdoc/backup-delete  # Backup and delete an mdoc file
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
4. **Manual Operations:** Cache all / Clear cache

### MDOC Cache Lifecycle

1. **Scan:** Parse all mdoc files, store in project_state
2. **Load:** Restore from localStorage
3. **Edit:** Track overrides in selections store
4. **Save:** Write to file, backup, update state, clear overrides
5. **Delete:** Backup, remove file, clear from state

### Cache Invalidation

**Preview Memory Cache Cleared On:**
- LRU eviction (when exceeding 2GB limit)
- Manual clear operation
- `validateTsCache` (stale mtime mismatch)

**Preview IndexedDB Cache Cleared On:**
- Manual clear operation
- `validateTsCache` (stale mtime mismatch)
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
- Lazy loading via IntersectionObserver reduces initial load time
- Concurrent task deduplication prevents duplicate preview generation

**Optimizations (v1.1.0):**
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

**Optimizations (v1.1.0):**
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
// Get preview from cache hierarchy (memory → IndexedDB → backend)
async function getPng(tsId: string, zIndex: number, mrcPath: string, bin?: number): Promise<{ blob: Blob; pngMtime: number } | null>

// Store preview in cache (memory + IndexedDB)
async function putPng(tsId: string, zIndex: number, data: Blob, mrcPath: string, pngMtime: number, bin?: number): Promise<void>

// Clear all preview cache (memory + IndexedDB)
async function clearCache(): Promise<void>

// Validate cached previews against backend mtimes
async function validateTsCache(ts: TiltSeries, bin?: number): Promise<void>

// Cache all selected frames of a single tilt series
async function cacheMdoc(ts: TiltSeries, bin?: number, onProgress?: (current: number, total: number) => void): Promise<{ success: number; failed: number }>

// Cache all tilt series sequentially
async function cacheAllMdocs(tiltSeries: TiltSeries[], bin?: number, onProgress?: (progress) => void): Promise<{ success: number; failed: number; total: number }>
```

#### IndexedDB

```typescript
// Initialize IndexedDB database
async function initDB(): Promise<IDBDatabase>
```

### Frontend API Client (`src/lib/api.ts`)

```typescript
// Preferred preview output format sent to the backend
export const PREVIEW_FORMAT = "webp";

// Scan project directory
async function scanProject(config: ScanConfig): Promise<TiltSeries[]>

// List all tilt series
async function listTiltSeries(): Promise<TiltSeries[]>

// Get specific tilt series
async function getTiltSeries(tsId: string): Promise<TiltSeries | null>

// Fetch preview image from backend (WebP by default; surfaces backend error text)
async function fetchPng(tsId: string, zIndex: number, bin?: number): Promise<{ blob: Blob; pngMtime: number }>

// Fetch preview disk mtimes for a tilt series
async function fetchMtimes(tsId: string, bin?: number): Promise<Map<number, number>>

// Save all selections (batch)
async function saveAll(tiltSeries: TiltSeries[], selectionsState: SelectionState, deletePaths?: string[]): Promise<SaveAllResult>

// Get user home directory
async function fetchUserHome(): Promise<string>

// List directory contents
async function listDirectory(path: string): Promise<{ name: string; type: "dir" | "file" }[]>

// Save/load/list scan configurations
async function saveConfig(config: ScanConfig): Promise<void>
async function loadConfig(filename: string): Promise<ScanConfig>
async function listConfigs(): Promise<string[]>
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

# Batch save single mdoc
POST /api/mdoc/batch-save
Request: { mdoc_path, selections: Record<zIndex, bool> }
Response: { success, message, backup_path?, updated_tilt_series? }

# Backup and delete
POST /api/mdoc/backup-delete
Request: { mdoc_path }
Response: { success, message, backup_path? }
```

### Backend Preview API (`backend/src/routes/preview.rs`)

```
# Get preview
GET /api/preview/{ts_id}/{frame_id}
Query: bin (1,2,4,8), format ("webp" default | "png")
Response: image/webp or image/png (with x-png-mtime header)

# Get frame disk mtimes
GET /api/preview/{ts_id}/frame-mtimes
Query: bin (1,2,4,8), format ("webp" default | "png")
Response: { mtimes: Record<zIndex, mtime> }

# Get capabilities
GET /api/preview/capabilities
Response: { supported_bins, default_bin, format, formats }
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

1. **Use `getPng()` for all preview access** — It handles the cache hierarchy automatically
2. **Let LRU manage memory** — Don't manually clear unless necessary; items stay in IndexedDB
3. **Use `cacheAllMdocs()` for offline preparation** — Pre-cache before going offline
4. **Use `validateTsCache()` after scan** — Ensures cached previews are still fresh
5. **Use `clearCache()` to free space** — Clears both memory and IndexedDB caches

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
- Check: `validateTsCache()` was called after scan
- Solution: Re-scan project or manually clear cache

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
