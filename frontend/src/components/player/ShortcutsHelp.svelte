<script lang="ts">
  import Kbd from "$components/ui/Kbd.svelte";

  const SHORTCUTS: { keys: string[]; label: string }[] = [
    { keys: ["space"], label: "Play / stop" },
    { keys: ["a", "left"], label: "Previous tilt" },
    { keys: ["d", "right"], label: "Next tilt" },
    { keys: ["w", "up", "s", "down"], label: "Toggle frame selection" },
    { keys: ["e"], label: "Next tilt series" },
    { keys: ["q"], label: "Previous tilt series" },
    { keys: ["f"], label: "Toggle tilt series selection" },
  ];
</script>

<div class="flex flex-col gap-[var(--space-2)]">
  <div class="v2-label text-[var(--foreground)]">Keyboard shortcuts</div>
  <ul class="flex flex-col gap-[var(--space-1)]">
    {#each SHORTCUTS as { keys, label } (label)}
      <li
        class="flex items-center justify-between gap-[var(--space-3)]"
      >
        <span class="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {label}
        </span>
        <span class="flex shrink-0 items-center gap-[var(--space-1)]">
          {#each keys as key, i (key)}
            <span class="flex items-center gap-[var(--space-1)]">
              {#if i > 0}
                <span
                  class="text-[length:var(--text-xs)] text-[var(--text-muted)]"
                >
                  /
                </span>
              {/if}
              <Kbd keys={key} />
            </span>
          {/each}
        </span>
      </li>
    {/each}
  </ul>
</div>
