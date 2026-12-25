"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAppState } from "@/lib/store";
import {
  clearAllSelections as clearAllSelectionsStore,
  getFrameSelection,
  getSelectionsSnapshot,
  setBatchSelection,
} from "@/lib/selection";
import { saveAll, scanProject, listTiltSeries } from "@/lib/api";
import { clearCache, loadTiltSeriesPreviews } from "@/lib/cache";
import { TiltSeriesCard } from "./tilt-series-card";
import { ScanDialog } from "./scan-dialog";
import {
  PreviewLoadProgress,
  setLoadingProgress,
  setLoadingSeries,
} from "./preview-progress";
import { PlayerView } from "@/components/player/player-view";
import type { Frame, ScanConfig, TiltSeries } from "@/lib/types";
import { Button } from "@/components/arc/button/button";
import { Badge } from "@/components/arc/badge/badge";
import { Select } from "@/components/arc/select/select";
import { Slider } from "@/components/arc/slider/slider";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { Logo } from "@/components/ui/logo";
import { toast } from "@/components/ui/toast";
import { Icon } from "@/components/arc/lib/icons";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  Folder01Icon,
  PlayIcon,
  RefreshIcon,
  SaveIcon,
  Tick02Icon,
  Cancel01Icon,
  Sorting01Icon,
} from "@hugeicons/core-free-icons";

const EMPTY_FRAMES: Frame[] = [];

const BIN_OPTIONS = [
  { value: "1", label: "1x" },
  { value: "2", label: "2x" },
  { value: "4", label: "4x" },
  { value: "8", label: "8x" },
];

export function Gallery() {
  const { tiltSeries, setTiltSeries } = useAppState();

  const [expandedTs, setExpandedTs] = useState<Set<string>>(new Set());
  const [selectedTsIds, setSelectedTsIds] = useState<Set<string>>(new Set());
  const [thumbSize, setThumbSize] = useState(128);
  const [bin, setBin] = useState(8);
  const [isSaving, setIsSaving] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadingAnyTs, setLoadingAnyTs] = useState(false);
  const [showScanDialog, setShowScanDialog] = useState(false);
  const [scanPhase, setScanPhase] = useState<string | null>(null);
  const loadTokenRef = useRef(0);
  const [deletedFrames, setDeletedFrames] = useState<Map<string, Frame[]>>(new Map());
  const [sortBy, setSortBy] = useState<"angle" | "time">("angle");
  const [showDeleted, setShowDeleted] = useState(false);
  const [mode, setMode] = useState<"gallery" | "player">("gallery");

  // Load persisted state on mount
  useEffect(() => {
    try {
      const saved = localStorage.getItem("gallery_thumbSize");
      if (saved) setThumbSize(parseInt(saved, 10));
    } catch (e) {
      console.warn("Failed to load persisted thumbSize:", e);
    }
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
    setLoadingAnyTs(true);
    for (const ts of series) {
      if (loadTokenRef.current !== token) return; // superseded by a newer load
      setLoadingSeries(ts.id, ts.frames.length);
      const result = await loadTiltSeriesPreviews(ts, targetBin, (done, total) => {
        if (loadTokenRef.current === token) setLoadingProgress(done, total);
      });
      success += result.success;
      failed += result.failed;
    }
    if (loadTokenRef.current !== token) return;
    setLoadingAnyTs(false);
    setLoadingSeries(null);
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
      const result = await saveAll(tiltSeries, getSelectionsSnapshot(), deletePaths);

      // Refresh tilt series from backend to reflect saved changes
      // (deselected frames removed, angle ranges recalculated)
      let remainingSeries = tiltSeries;
      try {
        remainingSeries = await listTiltSeries();
        setTiltSeries(remainingSeries);
      } catch {
        // If refresh fails, fall back to local deletion only
        if (deletePaths.length > 0) {
          const deletedSet = new Set(deletePaths);
          remainingSeries = tiltSeries.filter((ts) => !deletedSet.has(ts.mdocPath));
          setTiltSeries(remainingSeries);
        }
      }

      // Store removed frames for "Show Deleted" — only for tilt series that
      // still exist (a TS with every frame deselected is deleted entirely,
      // so its removed frames are not shown).
      const surviving = new Set(remainingSeries.map((ts) => ts.mdocPath));
      for (const path of [...removedFrames.keys()]) {
        if (!surviving.has(path)) removedFrames.delete(path);
      }
      setDeletedFrames(removedFrames);

      // Clear all selections
      clearAllSelectionsStore();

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
    selectedTsIds,
    setTiltSeries,
  ]);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--background)]">
      {/* Navbar */}
      <header className="z-50 shrink-0 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="app-toolbar flex items-center gap-[var(--space-2)] overflow-x-auto px-[var(--space-3)] py-[var(--space-2)]">
          <div className="flex shrink-0 items-center gap-[var(--space-2)]">
            <span title="CryoET Gallery" aria-label="CryoET Gallery">
              <Logo />
            </span>
            <SegmentedControl
              label="View mode"
              value={mode}
              onValueChange={(next) => setMode(next as "gallery" | "player")}
              options={[
                { value: "gallery", label: "Gallery" },
                { value: "player", label: "Player" },
              ]}
            />
            <Button
              size="sm"
              onClick={() => setShowScanDialog(true)}
              aria-label="LoadTomo"
              title="LoadTomo"
            >
              <Icon icon={Folder01Icon} size={16} />
              <span className="hidden min-[1150px]:inline">LoadTomo</span>
            </Button>
          </div>

          <div className="mx-auto hidden shrink-0 items-center gap-[var(--space-1)] sm:flex">
            <div className="flex items-center gap-[var(--space-1)]">
              <Button
                variant="secondary"
                size="sm"
                onClick={expandAll}
                aria-label="Expand"
                title="Expand all"
              >
                <Icon icon={ArrowDown01Icon} size={14} />
                <span className="hidden min-[1150px]:inline">Expand</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={collapseAll}
                aria-label="Collapse"
                title="Collapse all"
              >
                <Icon icon={ArrowRight01Icon} size={14} />
                <span className="hidden min-[1150px]:inline">Collapse</span>
              </Button>
            </div>
            <div className="flex items-center gap-[var(--space-1)] border-l border-[var(--border)] pl-[var(--space-2)]">
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  setSelectedTsIds(new Set(tiltSeries.map((t) => t.id)))}
                aria-label="All"
                title="Select all tilt series"
              >
                <Icon icon={Tick02Icon} size={14} />
                <span className="hidden min-[1150px]:inline">All</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setSelectedTsIds(new Set())}
                aria-label="Clear"
                title="Clear tilt series selection"
              >
                <Icon icon={Cancel01Icon} size={14} />
                <span className="hidden min-[1150px]:inline">Clear</span>
              </Button>
            </div>
            <div className="flex items-center border-l border-[var(--border)] pl-[var(--space-2)]">
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  setSortBy((prev) => (prev === "angle" ? "time" : "angle"))
                }
                aria-label={`Sort frames by ${sortBy === "angle" ? "angle" : "time"}`}
                title={`Sort by ${sortBy} — click to switch to ${sortBy === "angle" ? "time" : "angle"}`}
              >
                <Icon icon={Sorting01Icon} size={14} />
                <span className="hidden min-[1150px]:inline">
                  Sort: {sortBy === "angle" ? "Angle" : "Time"}
                </span>
              </Button>
            </div>
            {deletedFrames.size > 0 && (
              <div className="flex items-center gap-[var(--space-1)] border-l border-[var(--border)] pl-[var(--space-2)]">
                <Button
                  variant={showDeleted ? "primary" : "secondary"}
                  size="sm"
                  onClick={() => setShowDeleted((prev) => !prev)}
                  aria-pressed={showDeleted}
                >
                  {showDeleted ? "Hide Deleted" : "Show Deleted"}
                </Button>
              </div>
            )}
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-[var(--space-2)]">
            <span className="hidden 2xl:inline-flex">
              <Badge tone="info" variant="outline">
                {tiltSeries.length} TS
              </Badge>
            </span>
            <div className="bin-select">
              <Select
                label="Bin"
                value={bin.toString()}
                onValueChange={(value) => setBin(Number(value))}
                options={BIN_OPTIONS}
              />
            </div>
            <div className="arc-bare-control hidden w-[12rem] items-center gap-[var(--space-2)] 2xl:flex">
              <span className="whitespace-nowrap text-[length:var(--text-xs)] text-[var(--text-muted)]">
                Thumb
              </span>
              <Slider
                label="Thumb size"
                min={64}
                max={1024}
                step={8}
                value={thumbSize}
                onValueChange={(value) => setThumbSize(value)}
                format={(value) => `${value}px`}
                bubble={false}
                showValue={false}
                className="min-w-0 flex-1"
              />
              <span className="w-8 shrink-0 text-right text-[length:var(--text-xs)] tabular-nums text-[var(--text-muted)]">
                {thumbSize}
              </span>
            </div>
            <div className="hidden items-center gap-[var(--space-2)] sm:flex">
              <Button
                variant="secondary"
                size="sm"
                onClick={handleRefreshCache}
                disabled={isRefreshing || loadingAnyTs}
                aria-label="Refresh Cache"
                title="Clear cached previews and fetch them from the backend again"
              >
                <Icon icon={RefreshIcon} size={14} />
                <span className="hidden min-[1150px]:inline">
                  {isRefreshing ? "Refreshing..." : "Refresh"}
                </span>
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={handleSaveAll}
                disabled={isSaving}
                loading={isSaving}
                aria-label="Save"
                title="Save all selections to mdoc"
              >
                <Icon icon={SaveIcon} size={14} />
                <span className="hidden min-[1150px]:inline">
                  {isSaving ? "Saving..." : "Save"}
                </span>
              </Button>
            </div>
            <ThemeToggle />
          </div>
        </div>
      </header>

      {/* Content */}
      {mode === "player" ? (
        <div className="min-h-0 flex-1 pb-14 sm:pb-0">
          <PlayerView
            tiltSeries={tiltSeries}
            bin={bin}
            sortBy={sortBy}
            selectedTsIds={selectedTsIds}
            onToggleTsSelection={toggleTsSelection}
          />
        </div>
      ) : (
        <main className="min-h-0 flex-1 overflow-y-auto p-[var(--space-4)] pb-16 sm:pb-[var(--space-4)]">
          {/* Batch filter operations */}
          {selectedTsIds.size > 0 && (
            <div className="mb-[var(--space-4)] flex flex-wrap items-center gap-[var(--space-3)] rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-[var(--space-3)] py-[var(--space-2)]">
              <span className="text-[length:var(--text-sm)] font-medium text-[var(--foreground)]">
                {selectedTsIds.size} TS selected
              </span>
              <div className="flex gap-[var(--space-2)]">
                <Button
                  variant="secondary"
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
                  <Icon icon={Tick02Icon} size={14} />
                  All
                </Button>
                <Button
                  variant="secondary"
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
                  <Icon icon={Cancel01Icon} size={14} />
                  None
                </Button>
              </div>
            </div>
          )}

          {/* Scan in progress */}
          {scanPhase && (
            <div className="mb-[var(--space-4)] rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-[var(--space-4)]">
              <p className="text-[length:var(--text-sm)] font-medium text-[var(--foreground)]">
                Scanning project — parsing mdoc files...
              </p>
            </div>
          )}

          {/* Preview loading progress (subscribes to its own store) */}
          <PreviewLoadProgress />

          {/* Tilt Series List */}
          <div className="flex flex-col gap-[var(--space-4)]">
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
                deletedFrames={deletedFrames.get(ts.mdocPath) ?? EMPTY_FRAMES}
                onToggle={toggleTs}
                onToggleSelection={toggleTsSelection}
              />
            ))}
          </div>

          {/* Empty state */}
          {tiltSeries.length === 0 && (
            <EmptyState
              title="No tilt series loaded"
              description="Configure and scan a project directory to inspect and curate its tilt series."
              icon={<Icon icon={PlayIcon} size={20} />}
              action={
                <Button
                  onClick={() => setShowScanDialog(true)}
                  aria-label="LoadTomo"
                >
                  <Icon icon={Folder01Icon} size={16} />
                  LoadTomo
                </Button>
              }
            />
          )}
        </main>
      )}

      {/* Mobile bottom navigation (small screens only) */}
      <nav
        className="fixed inset-x-0 bottom-0 z-50 flex items-center justify-around gap-[var(--space-1)] border-t border-[var(--border)] bg-[var(--surface)] px-[var(--space-1)] py-[var(--space-1)] sm:hidden"
        aria-label="Toolbar"
      >
        <Button
          variant="secondary"
          size="sm"
          iconOnly
          onClick={expandAll}
          aria-label="Expand"
          title="Expand all"
        >
          <Icon icon={ArrowDown01Icon} size={16} />
        </Button>
        <Button
          variant="secondary"
          size="sm"
          iconOnly
          onClick={collapseAll}
          aria-label="Collapse"
          title="Collapse all"
        >
          <Icon icon={ArrowRight01Icon} size={16} />
        </Button>
        <Button
          variant="secondary"
          size="sm"
          iconOnly
          onClick={() => setSelectedTsIds(new Set(tiltSeries.map((t) => t.id)))}
          aria-label="All"
          title="Select all tilt series"
        >
          <Icon icon={Tick02Icon} size={16} />
        </Button>
        <Button
          variant="secondary"
          size="sm"
          iconOnly
          onClick={() => setSelectedTsIds(new Set())}
          aria-label="Clear"
          title="Clear tilt series selection"
        >
          <Icon icon={Cancel01Icon} size={16} />
        </Button>
        <Button
          variant="secondary"
          size="sm"
          iconOnly
          onClick={() =>
            setSortBy((prev) => (prev === "angle" ? "time" : "angle"))
          }
          aria-label={`Sort frames by ${sortBy === "angle" ? "angle" : "time"}`}
          title={`Sort by ${sortBy} — click to switch to ${sortBy === "angle" ? "time" : "angle"}`}
        >
          <Icon icon={Sorting01Icon} size={16} />
        </Button>
        <Button
          variant="secondary"
          size="sm"
          iconOnly
          onClick={handleRefreshCache}
          disabled={isRefreshing || loadingAnyTs}
          aria-label="Refresh Cache"
          title="Clear cached previews and fetch them from the backend again"
        >
          <Icon icon={RefreshIcon} size={16} />
        </Button>
        <Button
          variant="primary"
          size="sm"
          iconOnly
          onClick={handleSaveAll}
          disabled={isSaving}
          loading={isSaving}
          aria-label="Save"
          title="Save all selections to mdoc"
        >
          <Icon icon={SaveIcon} size={16} />
        </Button>
      </nav>

      {/* Scan Dialog */}
      <ScanDialog
        open={showScanDialog}
        onOpenChange={setShowScanDialog}
        onScan={handleScan}
      />
    </div>
  );
}
