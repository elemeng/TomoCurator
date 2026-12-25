'use client';

import React, { createContext, useContext, useState, useCallback, useRef, useEffect } from 'react';
import type { TiltSeries, SelectionState } from './types';
import {
  clearAllSelections as clearAllSelectionsStore,
  getSelectionsSnapshot,
  hydrateSelections,
} from './selection';

interface AppState {
  tiltSeries: TiltSeries[];
  setTiltSeries: (series: TiltSeries[]) => void;
  /**
   * Current selection overrides. NOTE: kept for consumers that need the map
   * snapshot (Save All); reading it does NOT subscribe to changes. Components
   * that display or toggle a frame/TS selection should use the fine-grained
   * hooks in `@/lib/selection` (`useFrameSelection`, `useSelectedCount`).
   */
  getSelections: () => SelectionState;
  clearAllSelections: () => void;
}

const AppContext = createContext<AppState | null>(null);

const STORAGE_VERSION_KEY = 'ts_storage_version';
const CURRENT_STORAGE_VERSION = 2;

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [tiltSeries, setTiltSeriesState] = useState<TiltSeries[]>([]);

  // Hydration-safe localStorage restore — runs once on client after mount,
  // avoiding React hydration mismatch (#418) between static HTML and client state.
  // Also purges stale persisted data on version mismatch (e.g. after cache key format changes).
  useEffect(() => {
    try {
      const version = localStorage.getItem(STORAGE_VERSION_KEY);
      if (version !== String(CURRENT_STORAGE_VERSION)) {
        // Version mismatch — wipe old persisted data to avoid stale state
        localStorage.removeItem('ts_tiltSeries');
        localStorage.removeItem('ts_selections');
        localStorage.setItem(STORAGE_VERSION_KEY, String(CURRENT_STORAGE_VERSION));
        return;
      }

      const savedTs = localStorage.getItem('ts_tiltSeries');
      if (savedTs) {
        setTiltSeriesState(JSON.parse(savedTs));
      }

      hydrateSelections(localStorage.getItem('ts_selections'));
    } catch (e) {
      console.warn("Failed to restore persisted state:", e);
    }
  }, []);

  // Debounce the localStorage write so streaming a scan (one setTiltSeries per
  // parsed tilt series) does not serialize the whole list on every frame.
  const persistTsRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setTiltSeries = useCallback((series: TiltSeries[]) => {
    setTiltSeriesState(series);
    if (typeof localStorage === 'undefined') return;
    if (persistTsRef.current) clearTimeout(persistTsRef.current);
    persistTsRef.current = setTimeout(() => {
      try {
        localStorage.setItem('ts_tiltSeries', JSON.stringify(series));
      } catch (e) {
        console.warn("Failed to persist tilt series:", e);
      }
    }, 500);
  }, []);

  const getSelections = useCallback(() => getSelectionsSnapshot(), []);

  const clearAllSelections = useCallback(() => {
    clearAllSelectionsStore();
  }, []);

  return (
    <AppContext.Provider
      value={{
        tiltSeries,
        setTiltSeries,
        getSelections,
        clearAllSelections,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useAppState() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useAppState must be used within an AppProvider');
  }
  return context;
}
