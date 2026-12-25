<script lang="ts">
  import { SvelteSet } from "svelte/reactivity";
  import { appState, setTiltSeries, hydrateApp } from "$lib/store.svelte";
  import {
    clearAllSelections,
    getFrameSelection,
    getSelectionsSnapshot,
    seedSelections,
    setBatchSelection,
  } from "$lib/selection.svelte";
  import { saveAll, scanProject, listTiltSeries } from "$lib/api";
  import { clearCache, loadTiltSeriesPreviews, prunePreviewEntries, seedPreviewEntries } from "$lib/cache";
  import {
    setLoadingSeries,
    setLoadingProgress,
  } from "$lib/preview-progress.svelte";
  import { toast } from "$lib/toast.svelte";
  import type { Frame, ScanConfig, TiltSeries } from "$lib/types";
  import Button from "$components/ui/Button.svelte";
  import Icon from "$components/ui/Icon.svelte";
  import Logo from "$components/ui/Logo.svelte";
  import ThemeToggle from "$components/ui/ThemeToggle.svelte";
  import EmptyState from "$components/ui/EmptyState.svelte";
  import TiltSeriesCard from "./TiltSeriesCard.svelte";
  import ScanDialog from "./ScanDialog.svelte";
  import PreviewLoadProgress from "./PreviewLoadProgress.svelte";
  import PlayerView from "$components/player/PlayerView.svelte";

  const BIN_OPTIONS = [
    { value: "1", label: "1x" },
    { value: "2", label: "2x" },
    { value: "4", label: "4x" },
    { value: "8", label: "8x" },
  ];

  // SvelteSet: `has(id)` is per-key reactive, so toggling one card/TS does
  // not re-evaluate every card's props.
  let expandedTs = new SvelteSet<string>();
  let selectedTsIds = new SvelteSet<string>();
  let thumbSize = $state(128);
  let bin = $state(8);
  let isSaving = $state(false);
  let isRefreshing = $state(false);
  let loadingAnyTs = $state(false);
  let showScanDialog = $state(false);
  let scanPhase = $state<string | null>(null);
  let loadToken = 0;
  let deletedFrames = $state<Map<string, Frame[]>>(new Map());
  let sortBy = $state<"angle" | "time">("angle");
  let showDeleted = $state(false);
  let mode = $state<"gallery" | "player">("gallery");
  let hasInitiallyExpanded = false;
  let scanning = false;

  const tiltSeries = $derived(appState.tiltSeries);

  const EMPTY_FRAMES: Frame[] = [];

  hydrateApp();

  // Register per-frame preview keys and expansion/selection entries BEFORE
  // cards mount: every thumbnail then subscribes only to its own key instead
  // of the store's global insert version (which would make a 1200-preview
  // stream O(n^2)).
  $effect.pre(() => {
    const series = appState.tiltSeries;
    const b = bin;
    for (const ts of series) {
      seedPreviewEntries(ts, b);
      seedSelections(ts);
    }
  });

  // Load persisted display settings on mount.
  $effect(() => {
    try {
      const saved = localStorage.getItem("gallery_thumbSize");
      if (saved) thumbSize = parseInt(saved, 10);
      const savedBin = localStorage.getItem("gallery_bin");
      if (savedBin) bin = parseInt(savedBin, 10);
    } catch (e) {
      console.warn("Failed to load persisted settings:", e);
    }
  });

  $effect(() => {
    localStorage.setItem("gallery_thumbSize", thumbSize.toString());
  });
  $effect(() => {
    localStorage.setItem("gallery_bin", bin.toString());
  });

  // Expand all when tilt series first load (not after the user collapses).
  $effect(() => {
    if (tiltSeries.length > 0 && !hasInitiallyExpanded) {
      hasInitiallyExpanded = true;
      for (const ts of tiltSeries) {
        expandedTs.add(ts.id);
        selectedTsIds.add(ts.id);
      }
    }
  });

  function toggleTs(tsId: string) {
    if (expandedTs.has(tsId)) expandedTs.delete(tsId);
    else expandedTs.add(tsId);
  }

  function expandAll() {
    for (const ts of tiltSeries) expandedTs.add(ts.id);
  }

  function collapseAll() {
    expandedTs.clear();
  }

  function toggleTsSelection(tsId: string) {
    if (selectedTsIds.has(tsId)) selectedTsIds.delete(tsId);
    else selectedTsIds.add(tsId);
  }

  async function loadAllPreviews(series: TiltSeries[], targetBin: number) {
    const token = ++loadToken;
    let success = 0;
    let failed = 0;
    loadingAnyTs = true;
    for (const ts of series) {
      if (loadToken !== token) return;
      setLoadingSeries(ts.id, ts.frames.length);
      const result = await loadTiltSeriesPreviews(ts, targetBin, (done, total) => {
        if (loadToken === token) setLoadingProgress(done, total);
      });
      success += result.success;
      failed += result.failed;
    }
    if (loadToken !== token) return;
    loadingAnyTs = false;
    setLoadingSeries(null);
    if (failed > 0) {
      toast.warning(`Loaded ${success} previews, ${failed} failed`);
    }
  }

  async function handleScan(config: ScanConfig) {
    scanning = true;
    const collected: TiltSeries[] = [];
    scanPhase = "scanning-mdocs";
    try {
      await scanProject(
        config,
        (ts) => {
          collected.push(ts);
          scanPhase = "scanning-mdocs";
          showScanDialog = false;
          // Expand/select each card as it streams in (instead of only the
          // first card expanded by the one-shot init effect).
          expandedTs.add(ts.id);
          selectedTsIds.add(ts.id);
          seedPreviewEntries(ts, bin);
          seedSelections(ts);
          setTiltSeries([...collected]);
        },
        (status) => (scanPhase = status.phase),
      );
      deletedFrames = new Map();
      showScanDialog = false;
      toast.success(`Scanned ${collected.length} tilt series`);
    } catch (e) {
      toast.error("Scan failed", {
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      scanning = false;
      scanPhase = null;
      if (collected.length > 0) setTiltSeries([...collected]);
    }
  }

  // Load previews one tilt series at a time whenever the list or bin changes.
  $effect(() => {
    const series = tiltSeries;
    const targetBin = bin;
    if (scanning) return;
    if (series.length === 0) return;
    queueMicrotask(() => {
      if (!scanning) loadAllPreviews(series, targetBin);
    });
  });

  async function handleRefreshCache() {
    if (tiltSeries.length === 0) {
      toast.info("No tilt series loaded");
      return;
    }
    isRefreshing = true;
    try {
      await clearCache();
      await loadAllPreviews(tiltSeries, bin);
      toast.success("Cache refreshed");
    } catch (e) {
      toast.error("Refresh failed", {
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      isRefreshing = false;
    }
  }

  async function handleSaveAll() {
    if (tiltSeries.length === 0) {
      toast.info("No tilt series loaded");
      return;
    }

    isSaving = true;
    try {
      const deletePaths: string[] = [];
      for (const ts of tiltSeries) {
        if (!selectedTsIds.has(ts.id)) {
          deletePaths.push(ts.mdocPath);
        }
      }

      const removedFrames = new Map<string, Frame[]>();
      for (const ts of tiltSeries) {
        if (deletePaths.includes(ts.mdocPath)) {
          removedFrames.set(ts.mdocPath, [...ts.frames]);
          continue;
        }
        const removed: Frame[] = [];
        for (const frame of ts.frames) {
          const effective = getFrameSelection(
            ts.mdocPath,
            frame.zIndex,
            frame.selected,
          );
          if (!effective) removed.push(frame);
        }
        if (removed.length > 0) removedFrames.set(ts.mdocPath, removed);
      }

      const result = await saveAll(
        tiltSeries,
        getSelectionsSnapshot(),
        deletePaths,
      );

      let remainingSeries = tiltSeries;
      try {
        const updated = await listTiltSeries();
        // The backend stores tilt series in a HashMap, so its /list order is
        // arbitrary. Keep the existing card order (stable DOM, no card jumps /
        // image re-mounts); append any series we have not seen before.
        const byPath = new Map(updated.map((ts) => [ts.mdocPath, ts]));
        const ordered = tiltSeries
          .map((ts) => byPath.get(ts.mdocPath))
          .filter((ts): ts is TiltSeries => ts !== undefined);
        const seen = new Set(ordered.map((ts) => ts.mdocPath));
        for (const ts of updated) {
          if (!seen.has(ts.mdocPath)) ordered.push(ts);
        }
        remainingSeries = ordered;
        setTiltSeries(ordered);
      } catch {
        if (deletePaths.length > 0) {
          const deletedSet = new Set(deletePaths);
          remainingSeries = tiltSeries.filter(
            (ts) => !deletedSet.has(ts.mdocPath),
          );
          setTiltSeries(remainingSeries);
        }
      }

      const surviving = new Set(remainingSeries.map((ts) => ts.mdocPath));
      for (const path of [...removedFrames.keys()]) {
        if (!surviving.has(path)) removedFrames.delete(path);
      }
      deletedFrames = removedFrames;

      // Refresh originals from the reloaded frames, then reset overrides to
      // those defaults (keeps every seeded per-key source in place). Also
      // drop preview entries of removed frames (frees blob URLs).
      for (const ts of remainingSeries) {
        seedSelections(ts);
        prunePreviewEntries(ts.id, new Set(ts.frames.map((f) => f.zIndex)), bin);
      }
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
      isSaving = false;
    }
  }

  function setBatchAll(select: boolean) {
    for (const ts of tiltSeries) {
      if (selectedTsIds.has(ts.id)) {
        const map = new Map<number, boolean>();
        for (const frame of ts.frames) map.set(frame.zIndex, select);
        setBatchSelection(ts.mdocPath, map);
      }
    }
  }
</script>

<div
  class="flex h-screen flex-col overflow-hidden bg-[var(--background)]"
  style="--thumb-size: {thumbSize}px"
>
  <!-- Navbar -->
  <header class="z-50 shrink-0 border-b border-[var(--line)] bg-[var(--surface)]">
    <div
      class="app-toolbar flex items-center gap-[var(--space-2)] overflow-x-auto px-[var(--space-3)] py-[var(--space-2)]"
    >
      <div class="flex shrink-0 items-center gap-[var(--space-2)]">
        <span title="CryoET Gallery" aria-label="CryoET Gallery">
          <Logo />
        </span>
        <div class="flex rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface-muted)] p-0.5">
          <button
            type="button"
            class="cursor-pointer rounded-[calc(var(--radius-control)-2px)] px-2 py-1 text-[length:var(--text-xs)] font-medium {mode === 'gallery'
              ? 'bg-[var(--surface)] text-[var(--foreground)] shadow-sm'
              : 'text-[var(--text-secondary)]'}"
            aria-pressed={mode === "gallery"}
            onclick={() => (mode = "gallery")}
          >
            Gallery
          </button>
          <button
            type="button"
            class="cursor-pointer rounded-[calc(var(--radius-control)-2px)] px-2 py-1 text-[length:var(--text-xs)] font-medium {mode === 'player'
              ? 'bg-[var(--surface)] text-[var(--foreground)] shadow-sm'
              : 'text-[var(--text-secondary)]'}"
            aria-pressed={mode === "player"}
            onclick={() => (mode = "player")}
          >
            Player
          </button>
        </div>
        <Button
          variant="primary"
          icon="folder"
          onclick={() => (showScanDialog = true)}
          aria-label="LoadTomo"
          title="LoadTomo"
        >
          <span class="hidden min-[1150px]:inline">LoadTomo</span>
        </Button>
      </div>

      <div class="mx-auto hidden shrink-0 items-center gap-[var(--space-1)] sm:flex">
        <div class="flex items-center gap-[var(--space-1)]">
          <Button variant="secondary" icon="arrowDown" onclick={expandAll} aria-label="Expand" title="Expand all">
            <span class="hidden min-[1150px]:inline">Expand</span>
          </Button>
          <Button variant="secondary" icon="arrowRight" onclick={collapseAll} aria-label="Collapse" title="Collapse all">
            <span class="hidden min-[1150px]:inline">Collapse</span>
          </Button>
        </div>
        <div class="flex items-center gap-[var(--space-1)] border-l border-[var(--line)] pl-[var(--space-2)]">
          <Button
            variant="secondary"
            icon="tick"
            onclick={() => {
              selectedTsIds.clear();
              for (const t of tiltSeries) selectedTsIds.add(t.id);
            }}
            aria-label="All"
            title="Select all tilt series"
          >
            <span class="hidden min-[1150px]:inline">All</span>
          </Button>
          <Button
            variant="secondary"
            icon="cancel"
            onclick={() => selectedTsIds.clear()}
            aria-label="Clear"
            title="Clear tilt series selection"
          >
            <span class="hidden min-[1150px]:inline">Clear</span>
          </Button>
        </div>
        <div class="flex items-center border-l border-[var(--line)] pl-[var(--space-2)]">
          <Button
            variant="secondary"
            icon="sorting"
            onclick={() => (sortBy = sortBy === "angle" ? "time" : "angle")}
            aria-label="Sort frames by {sortBy === 'angle' ? 'angle' : 'time'}"
            title="Sort by {sortBy} — click to switch to {sortBy === 'angle' ? 'time' : 'angle'}"
          >
            <span class="hidden min-[1150px]:inline">
              Sort: {sortBy === "angle" ? "Angle" : "Time"}
            </span>
          </Button>
        </div>
        {#if deletedFrames.size > 0}
          <div class="flex items-center gap-[var(--space-1)] border-l border-[var(--line)] pl-[var(--space-2)]">
            <Button
              variant={showDeleted ? "primary" : "secondary"}
              onclick={() => (showDeleted = !showDeleted)}
              aria-pressed={showDeleted}
            >
              {showDeleted ? "Hide Deleted" : "Show Deleted"}
            </Button>
          </div>
        {/if}
      </div>

      <div class="ml-auto flex shrink-0 items-center gap-[var(--space-2)]">
        <span
          class="hidden shrink-0 items-center rounded-full border border-[color-mix(in_oklab,var(--info)_24%,var(--surface))] bg-[color-mix(in_oklab,var(--info)_12%,var(--surface))] px-2 py-0.5 text-[length:var(--text-xs)] font-medium text-[var(--info)] 2xl:inline-flex"
        >
          {tiltSeries.length} TS
        </span>
        <label class="flex items-center gap-1.5">
          <span class="hidden text-[length:var(--text-xs)] whitespace-nowrap text-[var(--text-muted)] xl:inline">
            Bin
          </span>
          <select
            aria-label="Bin"
            value={bin.toString()}
            onchange={(e) => (bin = Number((e.target as HTMLSelectElement).value))}
            class="h-7 rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface)] px-1.5 text-[length:var(--text-xs)] text-[var(--foreground)]"
          >
            {#each BIN_OPTIONS as opt (opt.value)}
              <option value={opt.value}>{opt.label}</option>
            {/each}
          </select>
        </label>
        <div class="hidden items-center gap-[var(--space-2)] 2xl:flex">
          <span class="text-[length:var(--text-xs)] whitespace-nowrap text-[var(--text-muted)]">
            Thumb
          </span>
          <input
            type="range"
            min="64"
            max="1024"
            step="8"
            bind:value={thumbSize}
            aria-label="Thumb size"
            class="w-28 accent-[var(--accent)]"
          />
          <span
            class="w-8 shrink-0 text-right text-[length:var(--text-xs)] tabular-nums text-[var(--text-muted)]"
          >
            {thumbSize}
          </span>
        </div>
        <div class="hidden items-center gap-[var(--space-2)] sm:flex">
          <Button
            variant="secondary"
            icon="refresh"
            onclick={handleRefreshCache}
            disabled={isRefreshing || loadingAnyTs}
            aria-label="Refresh Cache"
            title="Clear cached previews and fetch them from the backend again"
          >
            <span class="hidden min-[1150px]:inline">
              {isRefreshing ? "Refreshing..." : "Refresh"}
            </span>
          </Button>
          <Button
            variant="primary"
            icon="save"
            onclick={handleSaveAll}
            loading={isSaving}
            aria-label="Save"
            title="Save all selections to mdoc"
          >
            <span class="hidden min-[1150px]:inline">
              {isSaving ? "Saving..." : "Save"}
            </span>
          </Button>
        </div>
        <ThemeToggle />
      </div>
    </div>
  </header>

  <!-- Content -->
  {#if mode === "player"}
    <div class="min-h-0 flex-1 pb-14 sm:pb-0">
      <PlayerView
        {tiltSeries}
        {bin}
        {sortBy}
        {selectedTsIds}
        onToggleTsSelection={toggleTsSelection}
      />
    </div>
  {:else}
    <main
      class="min-h-0 flex-1 overflow-y-auto p-[var(--space-4)] pb-16 sm:pb-[var(--space-4)]"
    >
      {#if selectedTsIds.size > 0}
        <div
          class="mb-[var(--space-4)] flex flex-wrap items-center gap-[var(--space-3)] rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface)] px-[var(--space-3)] py-[var(--space-2)]"
        >
          <span class="text-[length:var(--text-sm)] font-medium text-[var(--foreground)]">
            {selectedTsIds.size} TS selected
          </span>
          <div class="flex gap-[var(--space-2)]">
            <Button variant="secondary" icon="tick" onclick={() => setBatchAll(true)}>
              All
            </Button>
            <Button variant="secondary" icon="cancel" onclick={() => setBatchAll(false)}>
              None
            </Button>
          </div>
        </div>
      {/if}

      {#if scanPhase}
        <div
          class="mb-[var(--space-4)] rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface)] p-[var(--space-4)]"
        >
          <p class="text-[length:var(--text-sm)] font-medium text-[var(--foreground)]">
            Scanning project — parsing mdoc files...
          </p>
        </div>
      {/if}

      <PreviewLoadProgress />

      <div class="flex flex-col gap-[var(--space-4)]">
        {#each tiltSeries as ts (ts.id)}
          <TiltSeriesCard
            {ts}
            isExpanded={expandedTs.has(ts.id)}
            isSelected={selectedTsIds.has(ts.id)}
            {bin}
            {sortBy}
            {showDeleted}
            deletedFrames={deletedFrames.get(ts.mdocPath) ?? EMPTY_FRAMES}
            onToggle={toggleTs}
            onToggleSelection={toggleTsSelection}
          />
        {/each}
      </div>

      {#if tiltSeries.length === 0}
        <EmptyState icon="play" title="No tilt series loaded">
          Configure and scan a project directory to inspect and curate its tilt
          series.
          <div class="mt-[var(--space-4)]">
            <Button variant="primary" icon="folder" onclick={() => (showScanDialog = true)}>
              LoadTomo
            </Button>
          </div>
        </EmptyState>
      {/if}
    </main>
  {/if}

  <!-- Mobile bottom navigation -->
  <nav
    class="fixed inset-x-0 bottom-0 z-50 flex items-center justify-around gap-[var(--space-1)] border-t border-[var(--line)] bg-[var(--surface)] px-[var(--space-1)] py-[var(--space-1)] sm:hidden"
    aria-label="Toolbar"
  >
    <Button variant="secondary" icon="arrowDown" iconOnly onclick={expandAll} aria-label="Expand" title="Expand all" />
    <Button variant="secondary" icon="arrowRight" iconOnly onclick={collapseAll} aria-label="Collapse" title="Collapse all" />
    <Button
      variant="secondary"
      icon="tick"
      iconOnly
      onclick={() => {
              selectedTsIds.clear();
              for (const t of tiltSeries) selectedTsIds.add(t.id);
            }}
      aria-label="All"
      title="Select all tilt series"
    />
    <Button
      variant="secondary"
      icon="cancel"
      iconOnly
      onclick={() => selectedTsIds.clear()}
      aria-label="Clear"
      title="Clear tilt series selection"
    />
    <Button
      variant="secondary"
      icon="sorting"
      iconOnly
      onclick={() => (sortBy = sortBy === "angle" ? "time" : "angle")}
      aria-label="Sort frames by {sortBy === 'angle' ? 'angle' : 'time'}"
    />
    <Button
      variant="secondary"
      icon="refresh"
      iconOnly
      onclick={handleRefreshCache}
      disabled={isRefreshing || loadingAnyTs}
      aria-label="Refresh Cache"
      title="Clear cached previews and fetch them from the backend again"
    />
    <Button
      variant="primary"
      icon="save"
      iconOnly
      onclick={handleSaveAll}
      loading={isSaving}
      aria-label="Save"
      title="Save all selections to mdoc"
    />
  </nav>

  <ScanDialog bind:open={showScanDialog} onScan={handleScan} />
</div>
