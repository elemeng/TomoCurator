import type { TiltSeries } from "./types";
import { fetchPng, warmPreviews } from "./api";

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
const previewListeners = new Set<() => void>();

export function previewStoreKey(tsId: string, zIndex: number, bin: number): string {
  return `${tsId}_${zIndex}_bin${bin}`;
}

const LOADING_ENTRY: PreviewEntry = { status: "loading" };

export function getPreviewEntry(key: string): PreviewEntry {
  return previews.get(key) ?? LOADING_ENTRY;
}

export function subscribePreviews(listener: () => void): () => void {
  previewListeners.add(listener);
  return () => {
    previewListeners.delete(listener);
  };
}

function notifyPreviewListeners() {
  for (const listener of previewListeners) listener();
}

function setPreviewLoading(key: string) {
  const previous = previews.get(key);
  if (previous?.status === "ready") URL.revokeObjectURL(previous.url);
  previews.delete(key);
}

function setPreviewReady(key: string, blob: Blob, mtime: number) {
  const previous = previews.get(key);
  if (previous?.status === "ready") URL.revokeObjectURL(previous.url);
  previews.set(key, { status: "ready", url: URL.createObjectURL(blob), mtime });
  notifyPreviewListeners();
}

function setPreviewError(key: string, message: string) {
  const previous = previews.get(key);
  if (previous?.status === "ready") URL.revokeObjectURL(previous.url);
  previews.set(key, { status: "error", message });
  notifyPreviewListeners();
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

// ── Tilt-series preview warm + load ────────────────────────────

/**
 * Load every preview of one tilt series, one tilt series at a time.
 *
 * 1. `POST /api/preview/{tsId}/warm` makes the backend render any missing
 *    previews in parallel (disk/memory hits are skipped) and returns
 *    per-frame disk mtimes plus per-frame render errors.
 * 2. Each frame is served from the browser cache when the stored mtime
 *    matches, otherwise fetched once from the backend and cached.
 *
 * Frames are prefetched with bounded concurrency; the shared preview store
 * lets thumbnails render progressively as blobs arrive.
 */
export async function loadTiltSeriesPreviews(
  ts: TiltSeries,
  bin: number,
  onProgress?: (done: number, total: number) => void,
): Promise<{ success: number; failed: number }> {
  const total = ts.frames.length;
  for (const frame of ts.frames) {
    setPreviewLoading(previewStoreKey(ts.id, frame.zIndex, bin));
  }
  notifyPreviewListeners();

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

  let warm;
  try {
    warm = await warmPreviews(ts.id, bin);
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to warm previews";
    for (const frame of frames) {
      setPreviewError(previewStoreKey(ts.id, frame.zIndex, bin), message);
    }
    return { success: 0, failed: frames.length };
  }

  const mtimes = new Map<number, number>();
  for (const frame of warm.frames) mtimes.set(frame.zIndex, frame.mtime);

  for (const err of warm.errors) {
    setPreviewError(previewStoreKey(ts.id, err.zIndex, bin), err.error);
  }

  // Pre-compute storage keys and fetch the browser-cache state in ONE
  // IndexedDB transaction per tilt series (not one per frame).
  const storageKeys = frames.map((frame) => cacheKey(ts.id, frame.zIndex, bin));
  const stored = await readStoredBatch(storageKeys);

  type Pending = {
    frame: TiltSeries["frames"][number];
    storageKey: string;
  };
  const toFetch: Pending[] = [];

  let done = 0;
  let success = 0;
  let failed = 0;
  const pendingWrites: { key: string; value: StoredPreview }[] = [];

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const storageKey = storageKeys[i];
    const key = previewStoreKey(ts.id, frame.zIndex, bin);
    const mtime = mtimes.get(frame.zIndex);

    if (mtime === undefined) {
      failed++;
      done++;
      onProgress?.(done, total);
      continue;
    }

    const mem = memoryCache.get(storageKey);
    if (mem && mem.mrcPath === frame.mrcPath && mem.pngMtime === mtime) {
      mem.timestamp = Date.now();
      setPreviewReady(key, mem.data, mtime);
      success++;
      done++;
      onProgress?.(done, total);
      continue;
    }

    const entry = stored.get(storageKey);
    if (
      entry &&
      entry.mrcPath === frame.mrcPath &&
      entry.pngMtime === mtime
    ) {
      await evictIfNeeded(entry.blob.size);
      rememberInMemory(storageKey, entry.blob, frame.mrcPath, mtime);
      setPreviewReady(key, entry.blob, mtime);
      success++;
      done++;
      onProgress?.(done, total);
      continue;
    }

    // Needs a network fetch from the backend (already warmed).
    toFetch.push({ frame, storageKey });
  }

  // Fetch only the frames missing from the browser cache, with enough
  // concurrency to use the network while the backend serves memory-cached
  // bytes. Results are written back in one batched IndexedDB transaction.
  const FETCH_CONCURRENCY = 8;
  let next = 0;

  async function fetchWorker() {
    while (next < toFetch.length) {
      const { frame, storageKey } = toFetch[next++];
      const key = previewStoreKey(ts.id, frame.zIndex, bin);
      const mtime = mtimes.get(frame.zIndex)!;
      try {
        const result = await fetchPng(ts.id, frame.zIndex, bin);
        const effectiveMtime = result.pngMtime || mtime;
        await evictIfNeeded(result.blob.size);
        rememberInMemory(storageKey, result.blob, frame.mrcPath, effectiveMtime);
        pendingWrites.push({
          key: storageKey,
          value: {
            blob: result.blob,
            mrcPath: frame.mrcPath,
            pngMtime: effectiveMtime,
          },
        });
        setPreviewReady(key, result.blob, mtime);
        success++;
      } catch (e) {
        const message = e instanceof Error ? e.message : "Failed to load preview";
        setPreviewError(key, message);
        failed++;
      }
      done++;
      onProgress?.(done, total);
    }
  }

  await Promise.all(
    Array.from({ length: FETCH_CONCURRENCY }, () => fetchWorker()),
  );
  await writeStoredBatch(pendingWrites);
  return { success, failed };
}
