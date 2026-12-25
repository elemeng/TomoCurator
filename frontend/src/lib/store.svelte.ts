import { hydrateSelections } from "./selection.svelte";
import type { TiltSeries } from "./types";

/**
 * App-level reactive state (module singleton). Fine-grained UI state (frame
 * selection, previews, load progress) lives in its own stores so updating one
 * thumbnail never re-renders the whole tree.
 */

const STORAGE_VERSION_KEY = "ts_storage_version";
const CURRENT_STORAGE_VERSION = 2;

/**
 * `$state.raw` on a class field keeps the big TiltSeries/Frame arrays unproxied
 * (no deep-proxy overhead per frame object). Assignment to `tiltSeries` still
 * notifies readers, which is the only mutation this store performs.
 */
class AppState {
  tiltSeries = $state.raw<TiltSeries[]>([]);
}
export const appState = new AppState();

let persistTimer: ReturnType<typeof setTimeout> | null = null;

export function setTiltSeries(series: TiltSeries[]) {
  appState.tiltSeries = series;
  if (typeof localStorage === "undefined") return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    try {
      localStorage.setItem("ts_tiltSeries", JSON.stringify(series));
    } catch (e) {
      console.warn("Failed to persist tilt series:", e);
    }
  }, 500);
}

/** Restore persisted state once on startup. */
export function hydrateApp() {
  try {
    const version = localStorage.getItem(STORAGE_VERSION_KEY);
    if (version !== String(CURRENT_STORAGE_VERSION)) {
      localStorage.removeItem("ts_tiltSeries");
      localStorage.removeItem("ts_selections");
      localStorage.setItem(STORAGE_VERSION_KEY, String(CURRENT_STORAGE_VERSION));
      return;
    }

    const savedTs = localStorage.getItem("ts_tiltSeries");
    if (savedTs) {
      appState.tiltSeries = JSON.parse(savedTs);
    }

    hydrateSelections(localStorage.getItem("ts_selections"));
  } catch (e) {
    console.warn("Failed to restore persisted state:", e);
  }
}
