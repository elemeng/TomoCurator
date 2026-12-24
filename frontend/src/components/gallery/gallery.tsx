"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useAppState } from "@/lib/store";
import { saveAll, scanProject, listTiltSeries } from "@/lib/api";
import { clearCache, loadTiltSeriesPreviews } from "@/lib/cache";
import { TiltSeriesCard } from "./tilt-series-card";
import { ScanDialog } from "./scan-dialog";
import type { Frame, ScanConfig, TiltSeries } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export function Gallery() {
  const {
    tiltSeries,
    setTiltSeries,
    selections,
    setFrameSelection,
    setBatchSelection,
    clearTsSelections,
    clearAllSelections,
    getFrameSelection,
  } = useAppState();

  const [expandedTs, setExpandedTs] = useState<Set<string>>(new Set());
  const [selectedTsIds, setSelectedTsIds] = useState<Set<string>>(new Set());
  const [thumbSize, setThumbSize] = useState(128);
  const [bin, setBin] = useState(8);
  const [isSaving, setIsSaving] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showScanDialog, setShowScanDialog] = useState(false);
  const [loadingTs, setLoadingTs] = useState<string | null>(null);
  const [scanPhase, setScanPhase] = useState<string | null>(null);
  const [loadProgress, setLoadProgress] = useState({ done: 0, total: 0 });
  const loadTokenRef = useRef(0);
  const [deletedFrames, setDeletedFrames] = useState<Map<string, Frame[]>>(new Map());
  const [sortBy, setSortBy] = useState<"angle" | "time">("angle");
  const [showDeleted, setShowDeleted] = useState(false);

  // Load persisted state on mount
  useEffect(() => {
    // Load thumbSize
    try {
      const saved = localStorage.getItem("gallery_thumbSize");
      if (saved) setThumbSize(parseInt(saved, 10));
    } catch (e) {
      console.warn("Failed to load persisted thumbSize:", e);
    }
    // Load bin
    try {
      const saved = localStorage.getItem("gallery_bin");
      if (saved) setBin(parseInt(saved, 10));
    } catch (e) {
      console.warn("Failed to load persisted bin:", e);
    }
  }, []);


  // Save thumbSize
  useEffect(() => {
    localStorage.setItem("gallery_thumbSize", thumbSize.toString());
  }, [thumbSize]);

  // Save bin
  useEffect(() => {
    localStorage.setItem("gallery_bin", bin.toString());
  }, [bin]);

  const hasInitiallyExpanded = useRef(false);

  // Expand all when tilt series load (only on initial load, not after collapse)
  useEffect(() => {
    if (tiltSeries.length > 0 && !hasInitiallyExpanded.current) {
      hasInitiallyExpanded.current = true;
      setExpandedTs(new Set(tiltSeries.map((ts) => ts.id)));
      setSelectedTsIds(new Set(tiltSeries.map((ts) => ts.id)));
    }
  }, [tiltSeries]);

  const toggleTs = useCallback((tsId: string) => {
    setExpandedTs((prev) => {
      const next = new Set(prev);
      if (next.has(tsId)) next.delete(tsId);
      else next.add(tsId);
      return next;
    });
  }, []);

  const expandAll = useCallback(() => {
    setExpandedTs(new Set(tiltSeries.map((ts) => ts.id)));
  }, [tiltSeries]);

  const collapseAll = useCallback(() => {
    setExpandedTs(new Set());
  }, []);

  const toggleTsSelection = useCallback((tsId: string) => {
    setSelectedTsIds((prev) => {
      const next = new Set(prev);
      if (next.has(tsId)) next.delete(tsId);
      else next.add(tsId);
      return next;
    });
  }, []);

  const loadAllPreviews = useCallback(async (series: TiltSeries[], targetBin: number) => {
    const token = ++loadTokenRef.current;
    let success = 0;
    let failed = 0;
    for (const ts of series) {
      if (loadTokenRef.current !== token) return; // superseded by a newer load
      setLoadingTs(ts.id);
      setLoadProgress({ done: 0, total: ts.frames.length });
      const result = await loadTiltSeriesPreviews(ts, targetBin, (done, total) => {
        if (loadTokenRef.current === token) setLoadProgress({ done, total });
      });
      success += result.success;
      failed += result.failed;
    }
    if (loadTokenRef.current !== token) return;
    setLoadingTs(null);
    if (failed > 0) {
      toast.warning(`Loaded ${success} previews, ${failed} failed`);
    }
  }, []);

  const scanningRef = useRef(false);

  const handleScan = useCallback(
    async (config: ScanConfig) => {
      scanningRef.current = true;
      const collected: TiltSeries[] = [];
      setScanPhase("scanning-mdocs");
      try {
        await scanProject(
          config,
          (ts) => {
            // Stream results: show each tilt series card (with loading
            // placeholders) as soon as it is parsed.
            collected.push(ts);
            setScanPhase("scanning-mdocs");
            setShowScanDialog(false);
            setTiltSeries([...collected]);
          },
          (status) => setScanPhase(status.phase),
        );
        setDeletedFrames(new Map());
        setShowScanDialog(false);
        toast.success(`Scanned ${collected.length} tilt series`);
      } catch (e) {
        toast.error("Scan failed", {
          description: e instanceof Error ? e.message : "Unknown error",
        });
      } finally {
        scanningRef.current = false;
        setScanPhase(null);
        // Trigger the preview-loading effect once the scan has finished.
        if (collected.length > 0) setTiltSeries([...collected]);
      }
    },
    [setTiltSeries],
  );

  // Load previews of all tilt series one series at a time whenever the loaded
  // list or the binning factor changes. Skipped while a scan is still
  // streaming results; the scan handler triggers it once complete.
  useEffect(() => {
    if (scanningRef.current) return;
    if (tiltSeries.length === 0) return;
    loadAllPreviews(tiltSeries, bin);
  }, [tiltSeries, bin, loadAllPreviews]);

  const handleRefreshCache = useCallback(async () => {
    if (tiltSeries.length === 0) {
      toast.info("No tilt series loaded");
      return;
    }
    setIsRefreshing(true);
    try {
      await clearCache();
      await loadAllPreviews(tiltSeries, bin);
      toast.success("Cache refreshed");
    } catch (e) {
      toast.error("Refresh failed", {
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setIsRefreshing(false);
    }
  }, [tiltSeries, bin, loadAllPreviews]);

  const handleSaveAll = useCallback(async () => {
    if (tiltSeries.length === 0) {
      toast.info("No tilt series loaded");
      return;
    }

    setIsSaving(true);
    try {
      const deletePaths: string[] = [];
      for (const ts of tiltSeries) {
        if (!selectedTsIds.has(ts.id)) {
          deletePaths.push(ts.mdocPath);
        }
      }

      // Compute which frames will be removed BEFORE saving (for "Show Deleted")
      const removedFrames = new Map<string, Frame[]>();
      for (const ts of tiltSeries) {
        if (deletePaths.includes(ts.mdocPath)) {
          // Entire TS will be deleted — all frames are removed
          removedFrames.set(ts.mdocPath, [...ts.frames]);
          continue;
        }
        const removed: Frame[] = [];
        for (const frame of ts.frames) {
          const effective = getFrameSelection(ts.mdocPath, frame.zIndex, frame.selected);
          if (!effective) {
            removed.push(frame);
          }
        }
        if (removed.length > 0) {
          removedFrames.set(ts.mdocPath, removed);
        }
      }

      // Always proceed with save (selections may be empty but effective state has changes)
      const result = await saveAll(tiltSeries, selections, deletePaths);

      // Refresh tilt series from backend to reflect saved changes
      // (deselected frames removed, angle ranges recalculated)
      try {
        const updatedSeries = await listTiltSeries();
        setTiltSeries(updatedSeries);
      } catch {
        // If refresh fails, fall back to local deletion only
        if (deletePaths.length > 0) {
          const deletedSet = new Set(deletePaths);
          setTiltSeries(tiltSeries.filter((ts) => !deletedSet.has(ts.mdocPath)));
        }
      }

      // Store removed frames for "Show Deleted" feature
      setDeletedFrames(removedFrames);

      // Clear all selections
      clearAllSelections();

      if (result.failed.length > 0) {
        toast.error(
          `Saved ${result.saved.length}, deleted ${result.deleted.length}`,
          {
            description: `Failed: ${result.failed.slice(0, 3).join(", ")}${
              result.failed.length > 3 ? "..." : ""
            }`,
          },
        );
      } else {
        toast.success(
          `Saved ${result.saved.length} tilt series, deleted ${result.deleted.length} mdocs`,
        );
      }
    } catch (e) {
      toast.error("Save failed", {
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setIsSaving(false);
    }
  }, [
    tiltSeries,
    selections,
    selectedTsIds,
    setTiltSeries,
    clearAllSelections,
    getFrameSelection,
  ]);

  return (
    <div className="min-h-screen bg-background">
      {/* Navbar */}
      <div className="sticky top-0 z-50 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="flex flex-wrap items-center gap-2 px-4 py-2">
          <div className="flex items-center gap-3">
            <h1 className="text-lg font-bold">CryoET Gallery</h1>
            <Button
              variant="default"
              size="sm"
              onClick={() => setShowScanDialog(true)}
            >
              Scan Project
            </Button>
          </div>

          <div className="flex flex-1 items-center justify-center gap-2">
            <div className="flex gap-1">
              <Button variant="outline" size="sm" onClick={expandAll}>
                ▼ Expand
              </Button>
              <Button variant="outline" size="sm" onClick={collapseAll}>
                ▶ Collapse
              </Button>
            </div>
            <div className="flex gap-1">
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  setSelectedTsIds(new Set(tiltSeries.map((t) => t.id)))}
              >
                ☑ All
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSelectedTsIds(new Set())}
              >
                ☐ Clear
              </Button>
            </div>
            <div className="flex items-center gap-1 border-l pl-2">
              <span className="text-xs text-muted-foreground">Sort:</span>
              <Button
                variant={sortBy === "angle" ? "default" : "outline"}
                size="sm"
                onClick={() => setSortBy("angle")}
                className="h-7 text-xs"
              >
                Angle ↑
              </Button>
              <Button
                variant={sortBy === "time" ? "default" : "outline"}
                size="sm"
                onClick={() => setSortBy("time")}
                className="h-7 text-xs"
              >
                Time
              </Button>
            </div>
            {deletedFrames.size > 0 && (
              <div className="flex items-center gap-1 border-l pl-2">
                <Button
                  variant={showDeleted ? "default" : "outline"}
                  size="sm"
                  onClick={() => setShowDeleted((prev) => !prev)}
                  className={
                    showDeleted
                      ? "h-7 border-pink-400 bg-pink-50 text-pink-700 hover:bg-pink-100"
                      : "h-7"
                  }
                >
                  {showDeleted ? "Hide Deleted" : "Show Deleted"}
                </Button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Badge variant="outline">{tiltSeries.length} TS</Badge>
            <div className="flex items-center gap-2 px-2">
              <span className="text-xs text-muted-foreground">Bin:</span>
              <select
                value={bin.toString()}
                onChange={(e) => setBin(Number(e.target.value))}
                className="h-7 w-16 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                aria-label="Binning factor"
              >
                <option value="1">1x</option>
                <option value="2">2x</option>
                <option value="4">4x</option>
                <option value="8">8x</option>
              </select>
            </div>
            <div className="flex items-center gap-2 px-2">
              <span className="text-xs text-muted-foreground">Zoom:</span>
              <input
                type="range"
                value={thumbSize}
                onChange={(e) => setThumbSize(Number(e.target.value))}
                min={64}
                max={1024}
                step={8}
                className="h-1.5 w-32 cursor-pointer accent-primary"
                aria-label="Thumbnail zoom"
              />
              <span className="text-xs text-muted-foreground">
                {thumbSize}px
              </span>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={handleRefreshCache}
              disabled={isRefreshing || loadingTs !== null}
              title="Clear cached previews and fetch them from the backend again"
            >
              {isRefreshing ? "Refreshing..." : "Refresh Cache"}
            </Button>
            <Button
              variant="default"
              size="sm"
              onClick={handleSaveAll}
              disabled={isSaving}
            >
              {isSaving ? "Saving..." : "Save All"}
            </Button>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="p-4">
        {/* Batch filter operations */}
        {selectedTsIds.size > 0 && (
          <div className="mb-4 flex items-center gap-2">
            <span className="text-sm font-medium">
              {selectedTsIds.size} TS selected
            </span>
            <div className="flex gap-1">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  for (const ts of tiltSeries) {
                    if (selectedTsIds.has(ts.id)) {
                      const map = new Map<number, boolean>();
                      for (const frame of ts.frames) {
                        map.set(frame.zIndex, true);
                      }
                      setBatchSelection(ts.mdocPath, map);
                    }
                  }
                }}
              >
                ☑ All
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  for (const ts of tiltSeries) {
                    if (selectedTsIds.has(ts.id)) {
                      const map = new Map<number, boolean>();
                      for (const frame of ts.frames) {
                        map.set(frame.zIndex, false);
                      }
                      setBatchSelection(ts.mdocPath, map);
                    }
                  }
                }}
              >
                ☐ None
              </Button>
            </div>
          </div>
        )}

        {/* Scan in progress */}
        {scanPhase && (
          <div className="mb-4 rounded-lg border bg-muted p-4">
            <p className="text-sm font-medium">
              Scanning project — parsing mdoc files...
            </p>
          </div>
        )}

        {/* Preview loading progress */}
        {loadingTs && loadProgress.total > 0 && (
          <div className="mb-4 rounded-lg border bg-muted p-4">
            <p className="text-sm font-medium">Loading previews...</p>
            <p className="text-xs text-muted-foreground">
              {loadProgress.done} / {loadProgress.total} - {loadingTs}
            </p>
          </div>
        )}

        {/* Tilt Series List */}
        <div className="space-y-4">
          {tiltSeries.map((ts) => (
            <TiltSeriesCard
              key={ts.id}
              ts={ts}
              isExpanded={expandedTs.has(ts.id)}
              isSelected={selectedTsIds.has(ts.id)}
              thumbSize={thumbSize}
              bin={bin}
              sortBy={sortBy}
              showDeleted={showDeleted}
              deletedFrames={deletedFrames.get(ts.mdocPath) || []}
              onDeletedFrameToggle={(zIndex, selected) => {
                setFrameSelection(ts.mdocPath, zIndex, selected);
              }}
              onToggle={() => toggleTs(ts.id)}
              onToggleSelection={() => toggleTsSelection(ts.id)}
              onSelectAll={(select) => {
                const map = new Map<number, boolean>();
                for (const frame of ts.frames) {
                  map.set(frame.zIndex, select);
                }
                setBatchSelection(ts.mdocPath, map);
              }}
              onInvert={() => {
                const map = new Map<number, boolean>();
                for (const frame of ts.frames) {
                  const current = getFrameSelection(
                    ts.mdocPath,
                    frame.zIndex,
                    frame.selected,
                  );
                  map.set(frame.zIndex, !current);
                }
                setBatchSelection(ts.mdocPath, map);
              }}
              onReset={() => clearTsSelections(ts.mdocPath)}
              onFrameToggle={(frame) => {
                const current = getFrameSelection(
                  ts.mdocPath,
                  frame.zIndex,
                  frame.selected,
                );
                setFrameSelection(ts.mdocPath, frame.zIndex, !current);
              }}
            />
          ))}
        </div>

        {/* Empty state */}
        {tiltSeries.length === 0 && (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <p className="text-lg text-muted-foreground">
              No tilt series loaded. Configure and scan a project directory.
            </p>
            <Button
              variant="default"
              className="mt-4"
              onClick={() => setShowScanDialog(true)}
            >
              Scan Project
            </Button>
          </div>
        )}
      </div>

      {/* Scan Dialog */}
      <ScanDialog
        open={showScanDialog}
        onOpenChange={setShowScanDialog}
        onScan={handleScan}
      />
    </div>
  );
}
