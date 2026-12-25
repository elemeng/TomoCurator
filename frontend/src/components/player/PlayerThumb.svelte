<script lang="ts">
  import { getPreviewEntry, previewStoreKey } from "$lib/cache";
  import { getFrameSelection, setFrameSelection } from "$lib/selection.svelte";
  import type { Frame } from "$lib/types";

  let {
    tsId,
    mdocPath,
    frame,
    bin,
    index,
    active,
    onSelect,
  }: {
    tsId: string;
    mdocPath: string;
    frame: Frame;
    bin: number;
    index: number;
    active: boolean;
    onSelect: () => void;
  } = $props();

  const key = $derived(previewStoreKey(tsId, frame.zIndex, bin));
  const entry = $derived(getPreviewEntry(key));
  const selected = $derived(
    getFrameSelection(mdocPath, frame.zIndex, frame.selected),
  );

  function handleToggle(e: Event) {
    e.stopPropagation();
    setFrameSelection(mdocPath, frame.zIndex, !selected);
  }
</script>

<div
  data-thumb-index={index}
  class="flex w-20 shrink-0 cursor-pointer flex-col items-center rounded-[var(--radius-control)] border p-[var(--space-1)] transition-colors sm:w-28 {active
    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
    : 'border-transparent hover:bg-[var(--surface-muted)]'}"
  onclick={onSelect}
>
  <div
    class="flex h-16 w-16 items-center justify-center overflow-hidden rounded-[var(--radius-sm)] bg-[var(--surface-muted)] sm:h-24 sm:w-24"
  >
    {#if entry.status === "ready"}
      <img
        src={entry.url}
        alt="{frame.angle.toFixed(1)}°"
        class="h-full w-full object-contain"
      />
    {:else if entry.status === "error"}
      <span
        class="p-[var(--space-1)] text-center text-[9px] leading-tight text-[var(--danger)]"
      >
        {entry.message}
      </span>
    {:else}
      <span class="text-[length:var(--text-xs)] text-[var(--text-muted)]">
        {frame.angle.toFixed(1)}°
      </span>
    {/if}
  </div>
  <div class="mt-[var(--space-1)] flex items-center gap-[var(--space-1)]">
    <span
      class="text-[length:var(--text-xs)] tabular-nums text-[var(--text-secondary)]"
    >
      {frame.angle.toFixed(1)}°
    </span>
    <input
      type="checkbox"
      checked={selected}
      onchange={handleToggle}
      onclick={(e) => e.stopPropagation()}
      aria-label="Toggle frame {frame.angle.toFixed(1)}°"
      class="m-0 size-[18px] shrink-0 cursor-pointer accent-[var(--accent)]"
    />
  </div>
</div>
