<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "./Icon.svelte";
  import type { IconName } from "$lib/icons";

  let {
    variant = "secondary",
    size = "sm",
    icon,
    iconOnly = false,
    loading = false,
    class: className = "",
    children,
    onclick,
    ...rest
  }: {
    variant?: "primary" | "secondary" | "ghost";
    size?: "sm" | "md";
    icon?: IconName;
    iconOnly?: boolean;
    loading?: boolean;
    class?: string;
    children?: Snippet;
    onclick?: (e: MouseEvent) => void;
    [key: string]: unknown;
  } = $props();

  const variants: Record<string, string> = {
    primary:
      "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-foreground)] hover:opacity-90",
    secondary:
      "border-[var(--line)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-muted)]",
    ghost:
      "border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--foreground)]",
  };

  const sizes: Record<string, string> = {
    sm: "h-7 rounded-[var(--radius-control)] px-2 text-[length:var(--text-xs)]",
    md: "h-8 rounded-[var(--radius-control)] px-2.5 text-[length:var(--text-sm)]",
  };
</script>

<button
  type="button"
  class="inline-flex shrink-0 cursor-pointer items-center justify-center gap-[var(--space-1)] border font-medium whitespace-nowrap transition-colors select-none disabled:cursor-not-allowed disabled:opacity-50 {variants[variant]} {sizes[size]} {iconOnly ? 'w-7 px-0' : ''} {className}"
  {onclick}
  disabled={(rest.disabled as boolean) || loading}
  {...rest}
>
  {#if loading}
    <span
      class="inline-block size-3 animate-spin rounded-full border-2 border-current border-t-transparent"
      aria-hidden="true"
    ></span>
  {:else if icon}
    <Icon name={icon} size={size === "sm" ? 14 : 16} />
  {/if}
  {#if !iconOnly}
    {@render children?.()}
  {/if}
</button>
