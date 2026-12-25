"use client";

import { useCallback, useSyncExternalStore } from "react";
import type { SelectionState, TiltSeries } from "./types";

/**
 * Fine-grained selection store.
 *
 * Selection overrides live in a module-level store with per-frame-key and
 * per-tilt-series listeners, instead of a React context. Toggling one frame
 * re-renders only that thumbnail (and its card's selection counter) — never
 * every other frame, card, toolbar or player thumbnail.
 *
 * `original` (the scan-time `Frame.selected`) is the default when a frame has
 * no override.
 */

type Listener = () => void;

const STORAGE_KEY = "ts_selections";
const PERSIST_DELAY_MS = 1000;

/** mdocPath -> (zIndex -> selected override) */
const overrides = new Map<string, Map<number, boolean>>();

const keyListeners = new Map<string, Set<Listener>>();
const tsListeners = new Map<string, Set<Listener>>();
// Per-(mdocPath) version counter so a card re-renders only when its own
// series changes (used for the selected-count badge).
const tsVersions = new Map<string, number>();

function frameKey(mdocPath: string, zIndex: number): string {
  return `${mdocPath}\u0000${zIndex}`;
}

function notifyKey(mdocPath: string, zIndex: number) {
  const set = keyListeners.get(frameKey(mdocPath, zIndex));
  if (!set) return;
  for (const listener of [...set]) listener();
}

function notifyTs(mdocPath: string) {
  tsVersions.set(mdocPath, (tsVersions.get(mdocPath) ?? 0) + 1);
  const set = tsListeners.get(mdocPath);
  if (!set) return;
  for (const listener of [...set]) listener();
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function persist() {
  if (typeof localStorage === "undefined") return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    try {
      const serializable: Record<string, Record<number, boolean>> = {};
      for (const [mdocPath, tsSelections] of overrides) {
        serializable[mdocPath] = Object.fromEntries(tsSelections);
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(serializable));
    } catch (e) {
      console.warn("Failed to persist selections:", e);
    }
  }, PERSIST_DELAY_MS);
}

/** Load persisted overrides (called once on the client). */
export function hydrateSelections(raw: string | null) {
  if (!raw) return;
  try {
    const parsed: Record<string, Record<number, boolean>> = JSON.parse(raw);
    for (const [mdocPath, tsSelections] of Object.entries(parsed)) {
      const map = new Map<number, boolean>();
      for (const [zIndex, selected] of Object.entries(tsSelections)) {
        map.set(Number(zIndex), selected);
      }
      overrides.set(mdocPath, map);
      // Subscribers may already be mounted (hydration runs in an effect);
      // notify them so the UI reflects the restored overrides.
      for (const zIndex of map.keys()) notifyKey(mdocPath, zIndex);
      notifyTs(mdocPath);
    }
  } catch (e) {
    console.warn("Failed to restore selections:", e);
  }
}

// ── Reads ─────────────────────────────────────────────────────

export function getFrameSelection(
  mdocPath: string,
  zIndex: number,
  original: boolean,
): boolean {
  return overrides.get(mdocPath)?.get(zIndex) ?? original;
}

/** A detached Map copy of all overrides (for saving). */
export function getSelectionsSnapshot(): SelectionState {
  const snapshot = new Map<string, Map<number, boolean>>();
  for (const [mdocPath, tsSelections] of overrides) {
    snapshot.set(mdocPath, new Map(tsSelections));
  }
  return snapshot;
}

// ── Writes ────────────────────────────────────────────────────

function tsMapFor(mdocPath: string): Map<number, boolean> {
  let map = overrides.get(mdocPath);
  if (!map) {
    map = new Map();
    overrides.set(mdocPath, map);
  }
  return map;
}

export function setFrameSelection(
  mdocPath: string,
  zIndex: number,
  selected: boolean,
) {
  const map = tsMapFor(mdocPath);
  if (map.get(zIndex) === selected) return;
  map.set(zIndex, selected);
  notifyKey(mdocPath, zIndex);
  notifyTs(mdocPath);
  persist();
}

export function setBatchSelection(
  mdocPath: string,
  selections: Map<number, boolean>,
) {
  const map = tsMapFor(mdocPath);
  let changed = false;
  for (const [zIndex, selected] of selections) {
    if (map.get(zIndex) === selected) continue;
    map.set(zIndex, selected);
    changed = true;
  }
  if (!changed) return;
  for (const zIndex of selections.keys()) notifyKey(mdocPath, zIndex);
  notifyTs(mdocPath);
  persist();
}

export function clearTsSelections(mdocPath: string) {
  const previous = overrides.get(mdocPath);
  if (!previous) return;
  overrides.delete(mdocPath);
  for (const zIndex of previous.keys()) notifyKey(mdocPath, zIndex);
  notifyTs(mdocPath);
  persist();
}

export function clearAllSelections() {
  if (overrides.size === 0) return;
  const previous = [...overrides.entries()];
  overrides.clear();
  for (const [mdocPath, map] of previous) {
    for (const zIndex of map.keys()) notifyKey(mdocPath, zIndex);
    notifyTs(mdocPath);
  }
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem(STORAGE_KEY);
  }
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

// ── React bindings ────────────────────────────────────────────

function subscribeSelectionKey(key: string, listener: Listener): () => void {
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

function subscribeTsSelection(mdocPath: string, listener: Listener): () => void {
  let set = tsListeners.get(mdocPath);
  if (!set) {
    set = new Set();
    tsListeners.set(mdocPath, set);
  }
  set.add(listener);
  return () => {
    const current = tsListeners.get(mdocPath);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) tsListeners.delete(mdocPath);
  };
}

/** Subscribe a single frame checkbox/thumbnail to just its own selection. */
export function useFrameSelection(
  mdocPath: string,
  zIndex: number,
  original: boolean,
): boolean {
  const subscribe = useCallback(
    (listener: Listener) =>
      subscribeSelectionKey(frameKey(mdocPath, zIndex), listener),
    [mdocPath, zIndex],
  );
  const get = useCallback(
    () => getFrameSelection(mdocPath, zIndex, original),
    [mdocPath, zIndex, original],
  );
  return useSyncExternalStore(subscribe, get, get);
}

/** Subscribe a tilt series card to any selection change within it. */
export function useTsSelectionVersion(mdocPath: string): number {
  const subscribe = useCallback(
    (listener: Listener) => subscribeTsSelection(mdocPath, listener),
    [mdocPath],
  );
  const get = useCallback(() => tsVersions.get(mdocPath) ?? 0, [mdocPath]);
  return useSyncExternalStore(subscribe, get, get);
}

/** Selected frame count for a tilt series, reactive to its own changes. */
export function useSelectedCount(ts: TiltSeries): number {
  useTsSelectionVersion(ts.mdocPath);
  let count = 0;
  for (const frame of ts.frames) {
    if (getFrameSelection(ts.mdocPath, frame.zIndex, frame.selected)) count++;
  }
  return count;
}
