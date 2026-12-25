import { SvelteMap } from "svelte/reactivity";
import { fetchPng } from "./api";
import type { SelectionState } from "./types";

/**
 * Fine-grained selection store.
 *
 * `overrides` is a nested SvelteMap:
 *   mdocPath -> (zIndex -> selected override)
 * Reading one frame's key subscribes only to that key, so toggling a frame
 * updates just that checkbox and the owning card's selected-count badge.
 */

const STORAGE_KEY = "ts_selections";
const PERSIST_DELAY_MS = 1000;

const overrides = new SvelteMap<string, SvelteMap<number, boolean>>();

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

/** Load persisted overrides (called once on startup). */
export function hydrateSelections(raw: string | null) {
  if (!raw) return;
  try {
    const parsed: Record<string, Record<number, boolean>> = JSON.parse(raw);
    for (const [mdocPath, tsSelections] of Object.entries(parsed)) {
      const map = new SvelteMap<number, boolean>();
      for (const [zIndex, selected] of Object.entries(tsSelections)) {
        map.set(Number(zIndex), selected);
      }
      overrides.set(mdocPath, map);
    }
  } catch (e) {
    console.warn("Failed to restore selections:", e);
  }
}

export function getFrameSelection(
  mdocPath: string,
  zIndex: number,
  original: boolean,
): boolean {
  const map = overrides.get(mdocPath);
  if (!map) return original;
  return map.get(zIndex) ?? original;
}

/** Detached snapshot of all overrides (for saving). */
export function getSelectionsSnapshot(): SelectionState {
  const snapshot = new Map<string, Map<number, boolean>>();
  for (const [mdocPath, tsSelections] of overrides) {
    snapshot.set(mdocPath, new Map(tsSelections));
  }
  return snapshot;
}

function tsMapFor(mdocPath: string): SvelteMap<number, boolean> {
  let map = overrides.get(mdocPath);
  if (!map) {
    map = new SvelteMap<number, boolean>();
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
  if (changed) persist();
}

export function clearTsSelections(mdocPath: string) {
  if (!overrides.has(mdocPath)) return;
  overrides.delete(mdocPath);
  persist();
}

export function clearAllSelections() {
  if (overrides.size === 0) return;
  overrides.clear();
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem(STORAGE_KEY);
  }
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}
