<script lang="ts">
  import type { Snippet } from "svelte";
  import type { IconName } from "$lib/icons";
  import Icon from "./Icon.svelte";

  let {
    icon,
    title,
    children,
  }: { icon: IconName; title: string; children?: Snippet } = $props();
</script>

<div
  class="flex flex-col items-center justify-center gap-[var(--space-3)] rounded-[var(--radius-panel)] border border-dashed border-[var(--line)] bg-[var(--surface)] px-[var(--space-6)] py-[var(--space-12)] text-center"
>
  <span
    class="flex size-12 items-center justify-center rounded-full bg-[var(--surface-muted)] text-[var(--text-secondary)]"
  >
    <Icon name={icon} size={20} />
  </span>
  <h3 class="v2-heading text-[var(--foreground)]">{title}</h3>
  {#if children}
    <div class="max-w-sm text-[length:var(--text-sm)] text-[var(--text-muted)]">
      {@render children()}
    </div>
  {/if}
</div>
