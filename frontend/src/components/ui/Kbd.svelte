<script lang="ts">
  let { keys }: { keys: string } = $props();
</script>

<kbd
  class="inline-flex min-w-[1.4rem] items-center justify-center rounded-[5px] border border-[var(--line)] bg-[var(--surface-muted)] px-1 font-mono text-[10px] leading-5 text-[var(--text-secondary)]"
>
  {keys}
</kbd>
