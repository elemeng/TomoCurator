<script lang="ts">
  import { toasts, dismissToast } from "$lib/toast.svelte";
</script>

<div
  class="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
  aria-live="polite"
>
  {#each toasts as t (t.id)}
    <div
      class="toast-item pointer-events-auto flex items-start gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3 py-2 text-[length:var(--text-sm)] text-[var(--foreground)] shadow-[var(--shadow-floating)]"
      data-type={t.type}
      role="status"
    >
      <span
        class="mt-0.5 size-2 shrink-0 rounded-full"
        style="background: {t.type === 'error'
          ? 'var(--danger)'
          : t.type === 'warning'
            ? 'var(--warning)'
            : t.type === 'success'
              ? 'var(--success)'
              : 'var(--info)'}"
      ></span>
      <div class="min-w-0 flex-1">
        <div class="font-medium">{t.title}</div>
        {#if t.description}
          <div class="mt-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
            {t.description}
          </div>
        {/if}
      </div>
      <button
        type="button"
        class="shrink-0 cursor-pointer px-1 text-[var(--text-muted)] hover:text-[var(--foreground)]"
        aria-label="Dismiss notification"
        onclick={() => dismissToast(t.id)}
      >
        ×
      </button>
    </div>
  {/each}
</div>
