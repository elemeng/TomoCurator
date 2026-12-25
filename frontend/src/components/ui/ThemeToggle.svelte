<script lang="ts">
  import Icon from "./Icon.svelte";

  const STORAGE_KEY = "arc-theme";

  let theme = $state<"light" | "dark">("dark");

  $effect(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    theme = saved === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", theme);
  });

  function toggle() {
    const next = theme === "light" ? "dark" : "light";
    theme = next;
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem(STORAGE_KEY, next);
  }
</script>

<button
  type="button"
  class="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--foreground)]"
  aria-label="Toggle color theme"
  title="Toggle color theme"
  onclick={toggle}
>
  <Icon name={theme === "light" ? "moon" : "sun"} size={16} />
</button>
