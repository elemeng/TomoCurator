<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    open = $bindable(false),
    title,
    description,
    class: className = "",
    children,
  }: {
    open?: boolean;
    title: string;
    description?: string;
    class?: string;
    children?: Snippet;
  } = $props();

  let dialogEl = $state<HTMLDialogElement | null>(null);

  $effect(() => {
    const el = dialogEl;
    if (!el) return;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
  });

  function onCancel(e: Event) {
    e.preventDefault();
    open = false;
  }
</script>

<dialog
  bind:this={dialogEl}
  class="modal"
  oncancel={onCancel}
  onclick={(e) => {
    if (e.target === dialogEl) open = false;
  }}
  aria-label={title}
>
  <div
    class="modal-box max-w-[calc(100vw-2rem)] rounded-[var(--radius-panel)] border border-[var(--line)] bg-[var(--surface)] p-[var(--space-4)] text-[var(--foreground)] {className}"
  >
    <div class="mb-[var(--space-3)]">
      <h3 class="v2-heading">{title}</h3>
      {#if description}
        <p class="v2-caption mt-1 text-[var(--text-muted)]">{description}</p>
      {/if}
    </div>
    {@render children?.()}
  </div>
  <form method="dialog" class="modal-backdrop">
    <button aria-label="Close dialog">close</button>
  </form>
</dialog>
