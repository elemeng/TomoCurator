<script lang="ts">
  import { loadProgress } from "$lib/preview-progress.svelte";

  const pct = $derived(
    loadProgress.total > 0
      ? Math.round((loadProgress.done / loadProgress.total) * 100)
      : 0,
  );
</script>

{#if loadProgress.loadingTs && loadProgress.total > 0}
  <div class="mb-[var(--space-4)] rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface)] p-[var(--space-4)]">
    <div class="mb-1 flex items-center justify-between text-[length:var(--text-xs)]">
      <span class="text-[var(--text-secondary)]">
        Loading previews — {loadProgress.loadingTs}
      </span>
      <span class="tabular-nums text-[var(--text-muted)]">
        {loadProgress.done} / {loadProgress.total}
      </span>
    </div>
    <div class="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
      <div
        class="h-full rounded-full bg-[var(--accent)] transition-[width] duration-150"
        style="width: {pct}%"
      ></div>
    </div>
  </div>
{/if}
