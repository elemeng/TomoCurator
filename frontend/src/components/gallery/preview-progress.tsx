"use client";

import { useSyncExternalStore } from "react";
import { Progress } from "@/components/arc/progress/progress";

export interface LoadProgressState {
  /** Tilt series currently being loaded (null when idle). */
  loadingTs: string | null;
  done: number;
  total: number;
}

const INITIAL: LoadProgressState = { loadingTs: null, done: 0, total: 0 };

let state: LoadProgressState = INITIAL;
const listeners = new Set<() => void>();

function set(next: LoadProgressState) {
  state = next;
  for (const l of [...listeners]) l();
}

/** Mark a tilt series as loading. Only the progress banner re-renders. */
export function setLoadingSeries(tsId: string | null, total = 0) {
  set(tsId ? { loadingTs: tsId, done: 0, total } : INITIAL);
}

export function setLoadingProgress(done: number, total: number) {
  if (!state.loadingTs) return;
  if (state.done === done && state.total === total) return;
  set({ ...state, done, total });
}

export function getLoadProgress(): LoadProgressState {
  return state;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Isolated progress banner: subscribing here keeps per-frame progress updates
 * from re-rendering the toolbar and the whole gallery tree.
 */
export function PreviewLoadProgress() {
  const { loadingTs, done, total } = useSyncExternalStore(
    subscribe,
    getLoadProgress,
    getLoadProgress,
  );
  if (!loadingTs || total === 0) return null;
  return (
    <div className="mb-[var(--space-4)] rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-[var(--space-4)]">
      <Progress
        label={`Loading previews - ${loadingTs}`}
        value={done}
        max={total}
        showValue
      />
    </div>
  );
}
