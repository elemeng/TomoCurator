<script lang="ts">
  import type { IconName } from "$lib/icons";
  import { icons } from "$lib/icons";

  let {
    name,
    size = 16,
    class: className = "",
  }: { name: IconName; size?: number; class?: string } = $props();
</script>

<svg
  xmlns="http://www.w3.org/2000/svg"
  viewBox="0 0 24 24"
  width={size}
  height={size}
  fill="none"
  aria-hidden="true"
  class={className}
>
  {#each icons[name] as [tag, attrs] (tag + JSON.stringify(attrs))}
    {#if tag === "path"}
      <path {...attrs} />
    {:else if tag === "rect"}
      <rect {...attrs} />
    {:else if tag === "circle"}
      <circle {...attrs} />
    {/if}
  {/each}
</svg>
