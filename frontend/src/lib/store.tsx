'use client';

import React, { createContext, useContext, useState, useCallback, useRef, useEffect } from 'react';
import type { TiltSeries, SelectionState } from './types';

interface AppState {
  tiltSeries: TiltSeries[];
  setTiltSeries: (series: TiltSeries[]) => void;
  selections: SelectionState;
  setFrameSelection: (mdocPath: string, zIndex: number, selected: boolean) => void;
  setBatchSelection: (mdocPath: string, selectionsMap: Map<number, boolean>) => void;
  clearTsSelections: (mdocPath: string) => void;
  clearAllSelections: () => void;
  getFrameSelection: (mdocPath: string, zIndex: number, original: boolean) => boolean;
}

const AppContext = createContext<AppState | null>(null);

const STORAGE_VERSION_KEY = 'ts_storage_version';
const CURRENT_STORAGE_VERSION = 2;

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [tiltSeries, setTiltSeriesState] = useState<TiltSeries[]>([]);
  const [selections, setSelections] = useState<SelectionState>(new Map());
  const selectionsRef = useRef<SelectionState>(new Map());
  // Keep ref in sync with latest selections state
  selectionsRef.current = selections;
  const persistTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

      const savedSel = localStorage.getItem('ts_selections');
      if (savedSel) {
        const parsed: Record<string, Record<number, boolean>> = JSON.parse(savedSel);
        const selections = new Map<string, Map<number, boolean>>();
        for (const [mdocPath, tsSelections] of Object.entries(parsed)) {
          selections.set(mdocPath, new Map(Object.entries(tsSelections).map(([k, v]) => [Number(k), v])));
        }
        setSelections(selections);
      }
    } catch (e) {
      console.warn("Failed to restore persisted state:", e);
    }
  }, []);

  const persistSelections = useCallback((state: SelectionState) => {
    // Debounced persist to localStorage
    selectionsRef.current = state;
    if (persistTimeoutRef.current) {
      clearTimeout(persistTimeoutRef.current);
    }
    persistTimeoutRef.current = setTimeout(() => {
      const serializable: Record<string, Record<number, boolean>> = {};
      for (const [mdocPath, tsSelections] of selectionsRef.current) {
        serializable[mdocPath] = Object.fromEntries(tsSelections);
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('ts_selections', JSON.stringify(serializable));
      }
    }, 1000);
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

  const setFrameSelection = useCallback(
    (mdocPath: string, zIndex: number, selected: boolean) => {
      setSelections((prev) => {
        const newState = new Map(prev);
        if (!newState.has(mdocPath)) {
          newState.set(mdocPath, new Map());
        }
        const tsSelections = newState.get(mdocPath)!;
        tsSelections.set(zIndex, selected);
        persistSelections(newState);
        return newState;
      });
    },
    [persistSelections]
  );

  const setBatchSelection = useCallback(
    (mdocPath: string, selectionsMap: Map<number, boolean>) => {
      setSelections((prev) => {
        const newState = new Map(prev);
        if (!newState.has(mdocPath)) {
          newState.set(mdocPath, new Map());
        }
        const tsSelections = newState.get(mdocPath)!;
        for (const [zIndex, selected] of selectionsMap) {
          tsSelections.set(zIndex, selected);
        }
        persistSelections(newState);
        return newState;
      });
    },
    [persistSelections]
  );

  const clearTsSelections = useCallback((mdocPath: string) => {
    setSelections((prev) => {
      const newState = new Map(prev);
      newState.delete(mdocPath);
      persistSelections(newState);
      return newState;
    });
  }, [persistSelections]);

  const clearAllSelections = useCallback(() => {
    setSelections(new Map());
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('ts_selections');
    }
  }, []);

  const getFrameSelection = useCallback(
    (mdocPath: string, zIndex: number, original: boolean): boolean => {
      const tsSelections = selections.get(mdocPath);
      if (!tsSelections) return original;
      return tsSelections.get(zIndex) ?? original;
    },
    [selections]
  );

  return (
    <AppContext.Provider
      value={{
        tiltSeries,
        setTiltSeries,
        selections,
        setFrameSelection,
        setBatchSelection,
        clearTsSelections,
        clearAllSelections,
        getFrameSelection,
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
