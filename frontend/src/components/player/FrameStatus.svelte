<script lang="ts">
  import { getFrameSelection } from "$lib/selection.svelte";
  import type { Frame } from "$lib/types";

  let { mdocPath, frame }: { mdocPath: string; frame: Frame } = $props();
  const selected = $derived(
    getFrameSelection(mdocPath, frame.zIndex, frame.selected),
  );
</script>

<div
  class="pointer-events-none absolute top-3 left-3 flex items-center gap-[var(--space-2)] rounded-[var(--radius-control)] border border-[var(--line)] bg-[color-mix(in_oklab,var(--surface)_78%,transparent)] px-[var(--space-2)] py-[var(--space-1)] text-[length:var(--text-xs)] text-[var(--foreground)] shadow-[0_1px_2px_oklch(0%_0_0/0.04)] backdrop-blur-md"
>
  <span>{frame.angle.toFixed(1)}°</span>
  <span class="text-[var(--text-muted)]">z={frame.zIndex}</span>
  <span class={selected ? "text-[var(--success)]" : "text-[var(--danger)]"}>
    {selected ? "selected" : "removed"}
  </span>
</div>
