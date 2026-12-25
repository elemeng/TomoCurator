<script lang="ts">
  import {
    getPreviewEntry,
    previewStoreKey,
  } from "$lib/cache";
  import {
    getFrameSelection,
    setFrameSelection,
  } from "$lib/selection.svelte";
  import type { Frame } from "$lib/types";

  let {
    tsId,
    mdocPath,
    frame,
    thumbSize,
    bin,
    deleted = false,
  }: {
    tsId: string;
    mdocPath: string;
    frame: Frame;
    thumbSize: number;
    bin: number;
    deleted?: boolean;
  } = $props();

  const key = $derived(previewStoreKey(tsId, frame.zIndex, bin));
  const entry = $derived(getPreviewEntry(key));
  const isSelected = $derived(
    getFrameSelection(mdocPath, frame.zIndex, frame.selected),
  );

  function toggle(e?: MouseEvent) {
    e?.stopPropagation();
    setFrameSelection(mdocPath, frame.zIndex, !isSelected);
  }
</script>

<div
  class="inline-flex cursor-pointer flex-col items-center {deleted ? 'opacity-75' : ''}"
  onclick={toggle}
>
  <figure
    class="p-[var(--space-1)] {deleted
      ? 'rounded-[var(--radius-sm)] border-2 border-dashed border-[var(--tone-rose)]'
      : ''}"
    style="width: {thumbSize}px; height: {thumbSize}px"
  >
    {#if entry.status === "error"}
      <div
        class="flex h-full w-full items-center justify-center overflow-hidden bg-[color-mix(in_oklab,var(--danger)_12%,var(--surface))] p-[var(--space-1)] text-center text-[10px] leading-tight text-[var(--danger)]"
        title={entry.message}
      >
        {entry.message}
      </div>
    {:else if entry.status === "ready"}
      <img
        src={entry.url}
        alt="{frame.angle.toFixed(1)}°"
        loading="lazy"
        decoding="async"
        class="h-full w-full object-contain"
      />
    {:else}
      <div
        class="flex h-full w-full items-center justify-center bg-[var(--surface-muted)] text-[length:var(--text-xs)] text-[var(--text-muted)]"
      >
        {frame.angle.toFixed(1)}°
      </div>
    {/if}
  </figure>
  <div class="flex items-center gap-[var(--space-1)] px-[var(--space-1)]">
    <span
      class="text-[length:var(--text-xs)] font-medium tabular-nums text-[var(--text-secondary)]"
    >
      {frame.angle.toFixed(1)}°
    </span>
    <input
      type="checkbox"
      checked={isSelected}
      onchange={(e) => {
        e.stopPropagation();
        toggle();
      }}
      onclick={(e) => e.stopPropagation()}
      aria-label="Toggle frame {frame.angle.toFixed(1)}°"
      class="m-0 size-[18px] shrink-0 cursor-pointer appearance-none rounded-[5px] border border-[var(--line-strong)] bg-[var(--surface)] align-middle accent-[var(--accent)] checked:border-[var(--accent)] checked:bg-[var(--accent)]"
    />
  </div>
</div>
