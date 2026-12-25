import { SvelteMap } from "svelte/reactivity";
import { fetchPng } from "./api";
import type { TiltSeries } from "./types";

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
  | { status: "ready"; url: string; mtime: number }
  | { status: "error"; message: string };

const previews = new SvelteMap<string, PreviewEntry>();

export function previewStoreKey(tsId: string, zIndex: number, bin: number): string {
  return `${tsId}_${zIndex}_bin${bin}`;
}

const LOADING_ENTRY: PreviewEntry = { status: "loading" };

/** Reactive read: subscribing component is notified only when THIS key changes. */
export function getPreviewEntry(key: string): PreviewEntry {
  return previews.get(key) ?? LOADING_ENTRY;
}

function setPreviewLoading(key: string) {
  const previous = previews.get(key);
  if (previous?.status === "ready") URL.revokeObjectURL(previous.url);
  previews.set(key, LOADING_ENTRY);
}

function setPreviewReady(key: string, blob: Blob, mtime: number) {
  const previous = previews.get(key);
  if (previous?.status === "ready") URL.revokeObjectURL(previous.url);
  previews.set(key, { status: "ready", url: URL.createObjectURL(blob), mtime });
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

async function evictIfNeeded(size: number): Promise<void> {
  if (size > MAX_MEMORY_CACHE) return;

  let total = 0;
  for (const item of memoryCache.values()) total += item.size;
  if (total + size <= MAX_MEMORY_CACHE) return;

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

  const CONCURRENCY = 12;
  let next = 0;

  async function fetchWorker() {
    while (next < toFetch.length) {
      const { frame, storageKey } = toFetch[next++];
      const key = previewStoreKey(ts.id, frame.zIndex, bin);
      try {
        const result = await fetchPng(ts.id, frame.zIndex, bin);
        await evictIfNeeded(result.blob.size);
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
