import { SvelteMap } from "svelte/reactivity";
import { fetchPng } from "./api";
import type { TiltSeries } from "./types";

// Cache limits
const MAX_MEMORY_CACHE = 2 * 1024 * 1024 * 1024; // 2GB

interface MemoryEntry {
  data: Blob;
  size: number;
  mrcPath: string;
  pngMtime: number;
}
/** Insertion-ordered as an LRU: a memory hit moves the entry to the end. */
const memoryCache = new Map<string, MemoryEntry>();
let memoryTotal = 0;

// IndexedDB setup
const DB_NAME = "TsSvCache";
const DB_VERSION = 3;
const STORE_NAME = "pngs";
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
    request.onblocked = () => {
      console.warn("[cache] IndexedDB open blocked by another tab; continuing without persisted cache");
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

// ── Preview state (fine-grained reactive: one signal per key) ───

export type PreviewEntry =
  | { status: "loading" }
  | { status: "ready"; url: string; mtime: number; blob: Blob }
  | { status: "error"; message: string };

const previews = new SvelteMap<string, PreviewEntry>();

export function previewStoreKey(tsId: string, zIndex: number, bin: number): string {
  return `${tsId}_${zIndex}_bin${bin}`;
}

const LOADING_ENTRY: PreviewEntry = { status: "loading" };

/** Reactive read: subscribing component is notified only when THIS key changes. */
export function getPreviewEntry(key: string): PreviewEntry {
  // NOTE: a missing key makes SvelteMap.get track the map's global version
  // (so any later insert re-runs this reader). `seedPreviewEntries` registers
  // every frame's key up front so mounted thumbnails only depend on their
  // own per-key source — this keeps a batch of 1000+ preview arrivals O(n).
  return previews.get(key) ?? LOADING_ENTRY;
}

/** Register loading placeholders for every frame of a tilt series (once). */
export function seedPreviewEntries(ts: TiltSeries, bin: number) {
  for (const frame of ts.frames) {
    const key = previewStoreKey(ts.id, frame.zIndex, bin);
    if (!previews.has(key)) previews.set(key, LOADING_ENTRY);
  }
}

/** Drop every preview entry of one tilt series (after frames were removed). */
export function prunePreviewEntries(tsId: string, keepZ: Set<number>, bin: number) {
  const prefix = `${tsId}_`;
  const suffix = `_bin${bin}`;
  for (const key of [...previews.keys()]) {
    if (!key.startsWith(prefix) || !key.endsWith(suffix)) continue;
    const z = Number(key.slice(prefix.length, key.length - suffix.length));
    if (!keepZ.has(z)) {
      const entry = previews.get(key);
      if (entry?.status === "ready") URL.revokeObjectURL(entry.url);
      previews.delete(key);
    }
  }
}

function setPreviewLoading(key: string) {
  const previous = previews.get(key);
  if (previous?.status === "loading") return;
  if (previous?.status === "ready") URL.revokeObjectURL(previous.url);
  previews.set(key, LOADING_ENTRY);
}

/**
 * Mark a preview ready. If the entry already shows this exact blob (e.g. an
 * unchanged frame reloaded after a save), keep the existing object URL and
 * skip the store write when the mtime is unchanged too — no image reload and
 * no thumbnail flicker.
 */
function setPreviewReady(key: string, blob: Blob, mtime: number) {
  const previous = previews.get(key);
  if (previous?.status === "ready" && previous.blob === blob) {
    if (previous.mtime !== mtime) {
      previews.set(key, { status: "ready", url: previous.url, mtime, blob });
    }
    return;
  }
  if (previous?.status === "ready") URL.revokeObjectURL(previous.url);
  previews.set(key, { status: "ready", url: URL.createObjectURL(blob), mtime, blob });
}

function setPreviewError(key: string, message: string) {
  const previous = previews.get(key);
  if (previous?.status === "ready") URL.revokeObjectURL(previous.url);
  previews.set(key, { status: "error", message });
}

// ── Disk persistence: IndexedDB ────────────────────────────────

interface StoredPreview {
  blob: Blob;
  mrcPath: string;
  pngMtime: number;
}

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

function dropMemoryEntry(key: string) {
  const item = memoryCache.get(key);
  if (!item) return;
  memoryCache.delete(key);
  memoryTotal -= item.size;
}

/** Evict from the front of the insertion-ordered LRU until the new blob fits. */
function evictIfNeeded(size: number) {
  if (size > MAX_MEMORY_CACHE) return;
  while (memoryTotal + size > MAX_MEMORY_CACHE && memoryCache.size > 0) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    dropMemoryEntry(oldestKey);
  }
}

function rememberInMemory(
  key: string,
  blob: Blob,
  mrcPath: string,
  pngMtime: number,
): void {
  dropMemoryEntry(key);
  memoryCache.set(key, { data: blob, size: blob.size, mrcPath, pngMtime });
  memoryTotal += blob.size;
}

/** Move a memory hit to the most-recently-used end and return it. */
function touchMemory(key: string): MemoryEntry | undefined {
  const item = memoryCache.get(key);
  if (!item) return undefined;
  memoryCache.delete(key);
  memoryCache.set(key, item);
  return item;
}

/** Clear all cached previews (memory + IndexedDB) and reset the preview store. */
export async function clearCache(): Promise<void> {
  memoryCache.clear();
  memoryTotal = 0;
  for (const entry of previews.values()) {
    if (entry.status === "ready") URL.revokeObjectURL(entry.url);
  }
  previews.clear();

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

export async function loadTiltSeriesPreviews(
  ts: TiltSeries,
  bin: number,
  onProgress?: (done: number, total: number) => void,
): Promise<{ success: number; failed: number }> {
  const total = ts.frames.length;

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

  const frames: TiltSeries["frames"][number][] = [];
  const storageKeys: string[] = [];
  const memoryHits: boolean[] = [];
  const missingFromMemory: string[] = [];

  for (const frame of ts.frames) {
    const key = previewStoreKey(ts.id, frame.zIndex, bin);
    // Ensure the key exists (seeded placeholders are already LOADING_ENTRY).
    if (!previews.has(key)) previews.set(key, LOADING_ENTRY);
    if (!frame.mrcPath.startsWith("/")) {
      setPreviewError(key, "No matching image file for this frame");
      continue;
    }
    const storageKey = cacheKey(ts.id, frame.zIndex, bin);
    const mem = memoryCache.get(storageKey);
    const useMemory = !!mem && mem.mrcPath === frame.mrcPath;
    frames.push(frame);
    storageKeys.push(storageKey);
    memoryHits.push(useMemory);
    // Frames still in memory keep their current <img> (no flicker / reload);
    // frames missing from memory show the loading placeholder right away.
    if (!useMemory) {
      missingFromMemory.push(storageKey);
      setPreviewLoading(key);
    }
  }

  if (frames.length === 0) return { success: 0, failed: 0 };

  // Only frames not served from memory need an IndexedDB lookup.
  const stored = await readStoredBatch(missingFromMemory);

  const toFetch: { frame: TiltSeries["frames"][number]; storageKey: string }[] = [];

  let done = 0;
  let success = 0;
  let failed = 0;
  const pendingWrites: { key: string; value: StoredPreview }[] = [];

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const storageKey = storageKeys[i];
    const key = previewStoreKey(ts.id, frame.zIndex, bin);

    if (memoryHits[i]) {
      const mem = touchMemory(storageKey)!;
      setPreviewReady(key, mem.data, mem.pngMtime);
      success++;
      done++;
      progress(done);
      continue;
    }

    const entry = stored.get(storageKey);
    if (entry && entry.mrcPath === frame.mrcPath) {
      evictIfNeeded(entry.blob.size);
      rememberInMemory(storageKey, entry.blob, frame.mrcPath, entry.pngMtime);
      setPreviewReady(key, entry.blob, entry.pngMtime);
      success++;
      done++;
      progress(done);
      continue;
    }

    toFetch.push({ frame, storageKey });
  }

  const CONCURRENCY = 12;
  let next = 0;

  async function fetchWorker() {
    while (next < toFetch.length) {
      const { frame, storageKey } = toFetch[next++];
      const key = previewStoreKey(ts.id, frame.zIndex, bin);
      try {
        const result = await fetchPng(ts.id, frame.zIndex, bin);
        evictIfNeeded(result.blob.size);
        rememberInMemory(storageKey, result.blob, frame.mrcPath, result.pngMtime);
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

  await Promise.all(Array.from({ length: CONCURRENCY }, () => fetchWorker()));
  await writeStoredBatch(pendingWrites);
  return { success, failed };
}
