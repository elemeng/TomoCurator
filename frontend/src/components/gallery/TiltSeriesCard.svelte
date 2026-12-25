<script lang="ts">
  import {
    clearTsSelections,
    getFrameSelection,
    setBatchSelection,
  } from "$lib/selection.svelte";
  import type { Frame, TiltSeries } from "$lib/types";
  import { sortFrames } from "$lib/frames";
  import Icon from "$components/ui/Icon.svelte";
  import Button from "$components/ui/Button.svelte";
  import FrameThumbnail from "./FrameThumbnail.svelte";

  let {
    ts,
    isExpanded,
    isSelected,
    thumbSize,
    bin,
    sortBy,
    showDeleted,
    deletedFrames,
    onToggle,
    onToggleSelection,
  }: {
    ts: TiltSeries;
    isExpanded: boolean;
    isSelected: boolean;
    thumbSize: number;
    bin: number;
    sortBy: "angle" | "time";
    showDeleted: boolean;
    deletedFrames: Frame[];
    onToggle: (tsId: string) => void;
    onToggleSelection: (tsId: string) => void;
  } = $props();

  const sortedFrames = $derived(sortFrames(ts.frames, sortBy));
  // Reactive read of this TS's frame overrides => selected count updates
  // only when a frame in THIS series changes.
  const selectedCount = $derived.by(() => {
    let count = 0;
    for (const frame of ts.frames) {
      if (getFrameSelection(ts.mdocPath, frame.zIndex, frame.selected)) count++;
    }
    return count;
  });
  const hasDeleted = $derived(deletedFrames.length > 0);

  function onSelectAll(select: boolean) {
    const map = new Map<number, boolean>();
    for (const frame of ts.frames) map.set(frame.zIndex, select);
    setBatchSelection(ts.mdocPath, map);
  }

  function onInvert() {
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
  }

  function onReset() {
    clearTsSelections(ts.mdocPath);
  }
</script>

<section
  class="overflow-hidden rounded-[var(--radius-panel)] border border-[var(--line)] bg-[var(--surface)]"
>
  <!-- Header -->
  <div class="p-[var(--space-4)]">
    <div class="flex items-center justify-between gap-[var(--space-3)]">
      <div class="flex min-w-0 items-center gap-[var(--space-3)]">
        <input
          type="checkbox"
          checked={isSelected}
          onchange={() => onToggleSelection(ts.id)}
          aria-label="Select {ts.id}"
          class="m-0 size-4 shrink-0 cursor-pointer accent-[var(--accent)]"
        />
        <button
          type="button"
          onclick={() => onToggle(ts.id)}
          aria-label={isExpanded ? `Collapse ${ts.id}` : `Expand ${ts.id}`}
          aria-expanded={isExpanded}
          class="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--foreground)]"
        >
          <Icon name={isExpanded ? "arrowDown" : "arrowRight"} size={16} />
        </button>
        <div class="min-w-0">
          <h2 class="v2-heading truncate text-[var(--foreground)]">{ts.id}</h2>
          <p class="v2-caption truncate text-[var(--text-muted)]">
            {ts.frames.length} frames | {ts.angleRange[0]}° → {ts.angleRange[1]}°
            {#if hasDeleted}
              <span class="ml-[var(--space-2)] text-[var(--danger)]">
                ({deletedFrames.length} deleted)
              </span>
            {/if}
          </p>
        </div>
      </div>
      <span
        class="inline-flex shrink-0 items-center rounded-full border border-[color-mix(in_oklab,var(--info)_24%,var(--surface))] bg-[color-mix(in_oklab,var(--info)_12%,var(--surface))] px-2 py-0.5 text-[length:var(--text-xs)] font-medium tabular-nums text-[var(--info)]"
      >
        {selectedCount} / {ts.frames.length}
      </span>
    </div>

    {#if isExpanded}
      <div class="mt-[var(--space-3)] flex items-center justify-end gap-[var(--space-3)]">
        <div class="flex gap-[var(--space-2)]">
          <Button variant="secondary" onclick={() => onSelectAll(true)}>All</Button>
          <Button variant="secondary" onclick={onInvert}>Invert</Button>
          <Button variant="ghost" onclick={onReset}>Reset</Button>
        </div>
      </div>
    {/if}
  </div>

  <!-- Frames Grid -->
  {#if isExpanded}
    <div class="px-[var(--space-4)] pb-[var(--space-4)]">
      <div
        class="grid gap-[var(--space-2)] [content-visibility:auto] [contain-intrinsic-size:auto_160px]"
        style="grid-template-columns: repeat(auto-fill, minmax({thumbSize}px, 1fr))"
      >
        {#each sortedFrames as frame (frame.zIndex)}
          <FrameThumbnail
            tsId={ts.id}
            mdocPath={ts.mdocPath}
            {frame}
            {bin}
            {thumbSize}
          />
        {/each}
      </div>

      {#if showDeleted && hasDeleted}
        <div class="mt-[var(--space-4)]">
          <div class="mb-[var(--space-2)] flex items-center gap-[var(--space-2)]">
            <div class="h-px flex-1 bg-[var(--line)]"></div>
            <span
              class="text-[length:var(--text-xs)] font-medium text-[var(--tone-rose)]"
            >
              Deleted Frames — check to restore on next save
            </span>
            <div class="h-px flex-1 bg-[var(--line)]"></div>
          </div>
          <div
            class="grid gap-[var(--space-2)]"
            style="grid-template-columns: repeat(auto-fill, minmax({thumbSize}px, 1fr))"
          >
            {#each deletedFrames as frame (frame.zIndex)}
              <FrameThumbnail
                tsId={ts.id}
                mdocPath={ts.mdocPath}
                {frame}
                {bin}
                {thumbSize}
                deleted={true}
              />
            {/each}
          </div>
        </div>
      {/if}
    </div>
  {/if}
</section>
