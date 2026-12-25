import type { TiltSeries } from "./types";
import { fetchPng } from "./api";

// Cache limits
const MAX_MEMORY_CACHE = 2 * 1024 * 1024 * 1024; // 2GB

interface MemoryEntry {
  data: Blob;
  size: number;
  timestamp: number;
  mrcPath: string;
  pngMtime: number;
}
const memoryCache = new Map<string, MemoryEntry>();

// IndexedDB setup
const DB_NAME = "TsSvCache";
const DB_VERSION = 3;
const STORE_NAME = "pngs";
// Bump the on-disk cache format alongside DB_VERSION. WebP previews are
// smaller and encode faster than the old PNG previews.
const CACHE_FORMAT_SUFFIX = "_webp";

let dbPromise: Promise<IDBDatabase | null> | null = null;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

function initDB(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === "undefined") return Promise.resolve(null);

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    const done = (value: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () => done(null);
    // Never hang if another tab still holds an older-version connection.
    request.onblocked = () => {
      console.warn(
        "[cache] IndexedDB open blocked by another tab; continuing without persisted cache",
      );
      done(null);
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      done(database);
    };
    request.onupgradeneeded = (event) => {
      const database = (event.target as IDBOpenDBRequest).result;
      const oldVersion = event.oldVersion;
      // Bump version to purge stale cache entries from previous key formats
      // (v1: PNG {tsId}_{zIndex}_bin{bin}; v3: WebP {tsId}_{zIndex}_bin{bin}_webp)
      if (oldVersion < 3 && database.objectStoreNames.contains(STORE_NAME)) {
        database.deleteObjectStore(STORE_NAME);
      }
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME);
      }
    };
  });
  return dbPromise;
}

function cacheKey(tsId: string, zIndex: number, bin = 8): string {
  return `${tsId}_${zIndex}_bin${bin}${CACHE_FORMAT_SUFFIX}`;
}

// ── Preview state store (what thumbnails render) ───────────────

export type PreviewEntry =
  | { status: "loading" }
  | { status: "ready"; url: string; mtime: number }
  | { status: "error"; message: string };

const previews = new Map<string, PreviewEntry>();

export function previewStoreKey(tsId: string, zIndex: number, bin: number): string {
  return `${tsId}_${zIndex}_bin${bin}`;
}

const LOADING_ENTRY: PreviewEntry = { status: "loading" };

export function getPreviewEntry(key: string): PreviewEntry {
  return previews.get(key) ?? LOADING_ENTRY;
}

// Per-key listeners so a newly arrived preview notifies only the thumbnail
// (and player image) that renders it, not every mounted subscriber.
const keyListeners = new Map<string, Set<() => void>>();

export function subscribePreviewKey(key: string, listener: () => void): () => void {
  let set = keyListeners.get(key);
  if (!set) {
    set = new Set();
    keyListeners.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = keyListeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) keyListeners.delete(key);
  };
}

function notifyPreviewKey(key: string) {
  const set = keyListeners.get(key);
  if (!set) return;
  for (const listener of [...set]) listener();
}

function setPreviewLoading(key: string) {
  const previous = previews.get(key);
  if (previous?.status === "ready") URL.revokeObjectURL(previous.url);
  previews.delete(key);
  notifyPreviewKey(key);
}

function setPreviewReady(key: string, blob: Blob, mtime: number) {
  const previous = previews.get(key);
  if (previous?.status === "ready") URL.revokeObjectURL(previous.url);
  previews.set(key, { status: "ready", url: URL.createObjectURL(blob), mtime });
  notifyPreviewKey(key);
}

function setPreviewError(key: string, message: string) {
  const previous = previews.get(key);
  if (previous?.status === "ready") URL.revokeObjectURL(previous.url);
  previews.set(key, { status: "error", message });
  notifyPreviewKey(key);
}

// ── Disk persistence: IndexedDB ────────────────────────────────

interface StoredPreview {
  blob: Blob;
  mrcPath: string;
  pngMtime: number;
}

/** Read many preview entries in a single readonly IndexedDB transaction. */
async function readStoredBatch(
  keys: string[],
): Promise<Map<string, StoredPreview>> {
  const result = new Map<string, StoredPreview>();
  if (keys.length === 0) return result;
  const database = await initDB();
  if (!database) return result;

  await withTimeout(
    new Promise<void>((resolve) => {
      try {
        const tx = database.transaction([STORE_NAME], "readonly");
        const store = tx.objectStore(STORE_NAME);
        for (const key of keys) {
          const req = store.get(key);
          req.onsuccess = () => {
            const value = req.result as StoredPreview | undefined;
            if (value) result.set(key, value);
          };
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    }),
    3000,
    undefined as void,
  );
  return result;
}

/** Write many preview entries in a single readwrite IndexedDB transaction. */
async function writeStoredBatch(
  entries: { key: string; value: StoredPreview }[],
): Promise<void> {
  if (entries.length === 0) return;
  const database = await initDB();
  if (!database) return;

  await withTimeout(
    new Promise<void>((resolve) => {
      try {
        const tx = database.transaction([STORE_NAME], "readwrite");
        const store = tx.objectStore(STORE_NAME);
        for (const { key, value } of entries) {
          store.put(value, key);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    }),
    3000,
    undefined as void,
  );
}

async function evictIfNeeded(size: number): Promise<void> {
  if (size > MAX_MEMORY_CACHE) return; // single item too large, skip cache

  let total = 0;
  for (const item of memoryCache.values()) total += item.size;
  if (total + size <= MAX_MEMORY_CACHE) return;

  // LRU eviction: repeatedly drop the entry with the oldest timestamp.
  while (total + size > MAX_MEMORY_CACHE && memoryCache.size > 0) {
    let oldestKey: string | null = null;
    let oldestTime = Infinity;
    for (const [key, item] of memoryCache.entries()) {
      if (item.timestamp < oldestTime) {
        oldestTime = item.timestamp;
        oldestKey = key;
      }
    }
    if (!oldestKey) break;
    const item = memoryCache.get(oldestKey);
    if (item) {
      memoryCache.delete(oldestKey);
      total -= item.size;
    }
  }
}

function rememberInMemory(
  key: string,
  blob: Blob,
  mrcPath: string,
  pngMtime: number,
): void {
  memoryCache.set(key, {
    data: blob,
    size: blob.size,
    timestamp: Date.now(),
    mrcPath,
    pngMtime,
  });
}

/** Clear all cached previews (memory + IndexedDB) and reset the preview store. */
export async function clearCache(): Promise<void> {
  memoryCache.clear();
  for (const entry of previews.values()) {
    if (entry.status === "ready") URL.revokeObjectURL(entry.url);
  }
  previews.clear();
  for (const key of [...keyListeners.keys()]) notifyPreviewKey(key);

  const database = await initDB();
  if (!database) return;
  await withTimeout(
    new Promise<void>((resolve) => {
      try {
        const tx = database.transaction([STORE_NAME], "readwrite");
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    }),
    3000,
    undefined as void,
  );
}

// ── Tilt-series preview load ───────────────────────────────────

/**
 * Load every preview of one tilt series, one tilt series at a time.
 *
 * There is no group-wide `warm` barrier: each frame is fetched with a
 * concurrent GET (`CONCURRENCY = 12`). The backend already renders previews
 * in its background pool as they are discovered during the scan, so each
 * GET resolves the moment that single frame is ready — thumbnails appear
 * progressively as blobs arrive.
 *
 * Frames already in the memory/IndexedDB cache (same `mrcPath`, MRC sources
 * are immutable) are served locally without a request.
 */
export async function loadTiltSeriesPreviews(
  ts: TiltSeries,
  bin: number,
  onProgress?: (done: number, total: number) => void,
): Promise<{ success: number; failed: number }> {
  const total = ts.frames.length;

  // Progress is cosmetic; fade it in at most ~8 times/second so a quick
  // series of cached hits does not re-render the whole gallery per frame.
  let lastProgressAt = 0;
  let lastDone = -1;
  const progress = (done: number) => {
    if (!onProgress) return;
    const now = performance.now();
    if (done < total && now - lastProgressAt < 120) return;
    lastProgressAt = now;
    if (done !== lastDone) {
      lastDone = done;
      onProgress(done, total);
    }
  };
  for (const frame of ts.frames) {
    setPreviewLoading(previewStoreKey(ts.id, frame.zIndex, bin));
  }

  const frames = ts.frames.filter((frame) => frame.mrcPath.startsWith("/"));
  for (const frame of ts.frames) {
    if (!frame.mrcPath.startsWith("/")) {
      setPreviewError(
        previewStoreKey(ts.id, frame.zIndex, bin),
        "No matching image file for this frame",
      );
    }
  }
  if (frames.length === 0) return { success: 0, failed: 0 };

  // Pre-compute storage keys and read the browser-cache state in ONE
  // IndexedDB transaction per tilt series (not one per frame).
  const storageKeys = frames.map((frame) => cacheKey(ts.id, frame.zIndex, bin));
  const stored = await readStoredBatch(storageKeys);

  const toFetch: { frame: TiltSeries["frames"][number]; storageKey: string }[] = [];

  let done = 0;
  let success = 0;
  let failed = 0;
  const pendingWrites: { key: string; value: StoredPreview }[] = [];

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const storageKey = storageKeys[i];
    const key = previewStoreKey(ts.id, frame.zIndex, bin);

    const mem = memoryCache.get(storageKey);
    if (mem && mem.mrcPath === frame.mrcPath) {
      mem.timestamp = Date.now();
      setPreviewReady(key, mem.data, mem.pngMtime);
      success++;
      done++;
      progress(done);
      continue;
    }

    const entry = stored.get(storageKey);
    if (entry && entry.mrcPath === frame.mrcPath) {
      await evictIfNeeded(entry.blob.size);
      rememberInMemory(storageKey, entry.blob, frame.mrcPath, entry.pngMtime);
      setPreviewReady(key, entry.blob, entry.pngMtime);
      success++;
      done++;
      progress(done);
      continue;
    }

    toFetch.push({ frame, storageKey });
  }

  // Fetch missing frames concurrently. Each GET waits only for its own frame
  // to finish rendering on the backend, so results arrive independently.
  const CONCURRENCY = 12;
  let next = 0;

  async function fetchWorker() {
    while (next < toFetch.length) {
      const { frame, storageKey } = toFetch[next++];
      const key = previewStoreKey(ts.id, frame.zIndex, bin);
      try {
        const result = await fetchPng(ts.id, frame.zIndex, bin);
        await evictIfNeeded(result.blob.size);
        rememberInMemory(
          storageKey,
          result.blob,
          frame.mrcPath,
          result.pngMtime,
        );
        pendingWrites.push({
          key: storageKey,
          value: {
            blob: result.blob,
            mrcPath: frame.mrcPath,
            pngMtime: result.pngMtime,
          },
        });
        setPreviewReady(key, result.blob, result.pngMtime);
        success++;
      } catch (e) {
        const message = e instanceof Error ? e.message : "Failed to load preview";
        setPreviewError(key, message);
        failed++;
      }
      done++;
      progress(done);
    }
  }

  await Promise.all(
    Array.from({ length: CONCURRENCY }, () => fetchWorker()),
  );
  await writeStoredBatch(pendingWrites);
  return { success, failed };
}
