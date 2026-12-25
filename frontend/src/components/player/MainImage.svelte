<script lang="ts">
  import { getPreviewEntry, previewStoreKey } from "$lib/cache";
  import type { Frame } from "$lib/types";

  let {
    tsId,
    frame,
    bin,
    fit,
    zoomPct,
  }: {
    tsId: string;
    frame: Frame;
    bin: number;
    fit: boolean;
    zoomPct: number;
  } = $props();

  const key = $derived(previewStoreKey(tsId, frame.zIndex, bin));
  const entry = $derived(getPreviewEntry(key));

  let containerEl = $state<HTMLDivElement | null>(null);
  let natural = $state<{ w: number; h: number } | null>(null);
  let viewport = $state<{ w: number; h: number } | null>(null);

  $effect(() => {
    const el = containerEl;
    if (!el) return;
    const measure = () => (viewport = { w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  });

  // Reset natural size when the frame or preview changes.
  $effect(() => {
    void key;
    void entry.status;
    natural = null;
  });

  function onLoad(e: Event) {
    const img = e.currentTarget as HTMLImageElement;
    natural = { w: img.naturalWidth, h: img.naturalHeight };
  }

  const imgStyle = $derived.by(() => {
    if (!natural || !viewport || natural.w <= 0 || natural.h <= 0) return undefined;
    let scale: number;
    if (fit) {
      const availW = Math.max(1, viewport.w - 20);
      const availH = Math.max(1, viewport.h - 20);
      scale = Math.min(availW / natural.w, availH / natural.h);
    } else {
      scale = zoomPct / 100;
    }
    return `width:${natural.w * scale}px;height:${natural.h * scale}px;max-width:none;max-height:none;flex-shrink:0`;
  });
</script>

<div
  bind:this={containerEl}
  class="flex h-full w-full overflow-auto bg-[var(--background)]"
>
  {#if entry.status === "error"}
    <div
      class="m-auto max-w-md p-[var(--space-4)] text-center text-[length:var(--text-sm)] text-[var(--danger)]"
    >
      {entry.message}
    </div>
  {:else if entry.status !== "ready"}
    <span class="m-auto text-[length:var(--text-sm)] text-[var(--text-muted)]">
      Loading preview...
    </span>
  {:else}
    <img
      src={entry.url}
      alt="{frame.angle.toFixed(1)}°"
      class="m-auto object-contain"
      style={imgStyle}
      draggable="false"
      onload={onLoad}
    />
  {/if}
</div>
