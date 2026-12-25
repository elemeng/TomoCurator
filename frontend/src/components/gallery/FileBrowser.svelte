<script lang="ts">
  import { listDirectory } from "$lib/api";
  import Button from "$components/ui/Button.svelte";
  import Icon from "$components/ui/Icon.svelte";
  import Modal from "$components/ui/Modal.svelte";

  interface FileEntry {
    name: string;
    type: "dir" | "file";
  }

  let {
    open = $bindable(false),
    onSelect,
    initialPath,
    title = "Select Directory",
  }: {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    onSelect: (path: string) => void;
    initialPath?: string;
    title?: string;
  } = $props();

  let currentPath = $state("");
  let entries = $state<FileEntry[]>([]);
  let isLoading = $state(false);
  let error = $state<string | null>(null);
  let searchTerm = $state("");
  let selectedDir = $state<string | null>(null);
  let showHidden = $state(false);

  async function loadDirectory(path: string) {
    isLoading = true;
    error = null;
    try {
      const result = await listDirectory(path);
      entries = result;
      currentPath = path;
    } catch (e) {
      error = e instanceof Error ? e.message : "Failed to load directory";
      entries = [];
    } finally {
      isLoading = false;
    }
  }

  // Load initial path on open.
  $effect(() => {
    if (open) {
      selectedDir = null;
      loadDirectory(initialPath || "/");
    }
  });

  const breadcrumbs = $derived(
    currentPath === "/" ? [] : currentPath.split("/").filter(Boolean),
  );

  const filteredEntries = $derived(
    entries
      .filter((entry) => {
        if (!showHidden && entry.name.startsWith(".")) return false;
        if (
          searchTerm &&
          !entry.name.toLowerCase().includes(searchTerm.toLowerCase())
        )
          return false;
        return true;
      })
      .sort((a, b) => {
        if (a.type === "dir" && b.type === "file") return -1;
        if (a.type === "file" && b.type === "dir") return 1;
        return a.name.localeCompare(b.name);
      }),
  );

  function navigateTo(name: string) {
    const newPath = currentPath === "/" ? `/${name}` : `${currentPath}/${name}`;
    selectedDir = newPath;
    loadDirectory(newPath);
  }

  function navigateUp() {
    const parts = currentPath.split("/").filter(Boolean);
    if (parts.length > 0) {
      parts.pop();
      const newPath = parts.length === 0 ? "/" : `/${parts.join("/")}`;
      selectedDir = newPath;
      loadDirectory(newPath);
    }
  }

  function navigateToBreadcrumb(index: number) {
    const path =
      index === -1 ? "/" : `/${breadcrumbs.slice(0, index + 1).join("/")}`;
    selectedDir = path;
    loadDirectory(path);
  }

  function rowSelected(entry: FileEntry) {
    const fullPath =
      currentPath === "/" ? `/${entry.name}` : `${currentPath}/${entry.name}`;
    return selectedDir === fullPath;
  }

  function handleSelectDir() {
    if (selectedDir) {
      onSelect(selectedDir);
      open = false;
    }
  }
</script>

<Modal bind:open {title} description={currentPath || "Root"} class="flex max-h-[min(600px,calc(100dvh-3rem))] max-w-[42rem] flex-col">
  <div class="flex min-h-0 flex-1 flex-col gap-[var(--space-3)]">
    <!-- Search bar -->
    <div class="flex items-end gap-[var(--space-2)]">
      <div class="min-w-0 flex-1">
        <label
          for="file-browser-filter"
          class="mb-1 block text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]"
        >
          Filter files
        </label>
        <input
          id="file-browser-filter"
          type="search"
          bind:value={searchTerm}
          placeholder="Filter files..."
          class="h-[var(--control-height-md,2.375rem)] w-full rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface)] px-[var(--space-3)] text-[length:var(--text-sm)] text-[var(--foreground)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
        />
      </div>
      <Button
        variant="secondary"
        onclick={() => (showHidden = !showHidden)}
        title={showHidden ? "Hide hidden files" : "Show hidden files"}
        aria-label={showHidden ? "Hide hidden files" : "Show hidden files"}
        aria-pressed={showHidden}
      >
        <Icon name={showHidden ? "eyeOff" : "eye"} size={16} />
        Hidden
      </Button>
    </div>

    <!-- Breadcrumb navigation -->
    <div
      class="flex flex-wrap items-center gap-[var(--space-1)] text-[length:var(--text-xs)]"
    >
      <Button
        variant="ghost"
        icon="home"
        iconOnly
        onclick={() => navigateToBreadcrumb(-1)}
        aria-label="Go to root"
        title="Go to root"
      />
      <Button
        variant="ghost"
        icon="arrowUp"
        iconOnly
        onclick={navigateUp}
        aria-label="Go to parent directory"
        title="Go to parent directory"
      />
      <button
        type="button"
        class="cursor-pointer text-[var(--text-secondary)] hover:text-[var(--foreground)]"
        onclick={() => navigateToBreadcrumb(-1)}
      >
        /
      </button>
      {#each breadcrumbs as crumb, i (i)}
        <span class="flex items-center gap-[var(--space-1)]">
          <span class="text-[var(--text-muted)]">/</span>
          <button
            type="button"
            class="cursor-pointer hover:text-[var(--foreground)] {i === breadcrumbs.length - 1
              ? 'font-medium text-[var(--foreground)]'
              : 'text-[var(--text-secondary)]'}"
            onclick={() => navigateToBreadcrumb(i)}
          >
            {crumb}
          </button>
        </span>
      {/each}
    </div>

    <!-- File listing -->
    <div
      class="min-h-0 flex-1 overflow-auto rounded-[var(--radius-control)] border border-[var(--line)]"
    >
      {#if error}
        <div
          role="alert"
          class="m-[var(--space-3)] rounded-[var(--radius-control)] border border-[var(--danger)] bg-[color-mix(in_oklab,var(--danger)_10%,var(--surface))] p-[var(--space-3)] text-[length:var(--text-sm)] text-[var(--danger)]"
        >
          {error}
        </div>
      {/if}

      {#if isLoading}
        <div
          class="flex h-full items-center justify-center p-[var(--space-6)] text-[length:var(--text-sm)] text-[var(--text-muted)]"
        >
          Loading...
        </div>
      {:else if filteredEntries.length === 0}
        <div
          class="flex h-full items-center justify-center p-[var(--space-6)] text-[length:var(--text-sm)] text-[var(--text-muted)]"
        >
          {searchTerm ? `No files match "${searchTerm}"` : "Directory is empty"}
        </div>
      {:else}
        <div class="grid grid-cols-1 p-[var(--space-2)]">
          {#each filteredEntries as entry (entry.name)}
            <div
              role="option"
              aria-selected={rowSelected(entry)}
              tabindex="0"
              class="flex cursor-pointer items-center gap-[var(--space-3)] rounded-[var(--radius-sm)] px-[var(--space-3)] py-[var(--space-2)] text-left text-[length:var(--text-sm)] transition-colors hover:bg-[var(--surface-muted)] {rowSelected(
                entry,
              )
                ? 'bg-[var(--accent-soft)]'
                : ''}"
              onclick={() => {
                const fullPath =
                  currentPath === "/"
                    ? `/${entry.name}`
                    : `${currentPath}/${entry.name}`;
                selectedDir = fullPath;
              }}
              ondblclick={() => {
                if (entry.type === "dir") navigateTo(entry.name);
              }}
            >
              <Icon name={entry.type === "dir" ? "folder" : "file"} size={16} />
              <span class="min-w-0 flex-1 truncate">{entry.name}</span>
              {#if entry.type === "dir"}
                <button
                  type="button"
                  class="shrink-0 cursor-pointer rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-[length:var(--text-xs)] text-[var(--link-accent)] hover:bg-[var(--accent-soft)]"
                  onclick={(e) => {
                    e.stopPropagation();
                    navigateTo(entry.name);
                  }}
                >
                  Open
                </button>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>

    <div
      class="flex items-center justify-between gap-[var(--space-3)] border-t border-[var(--line)] pt-[var(--space-3)]"
    >
      <span
        class="min-w-0 max-w-[60%] truncate text-[length:var(--text-xs)] text-[var(--text-muted)]"
      >
        {selectedDir || "No directory selected"}
      </span>
      <div class="flex shrink-0 gap-[var(--space-2)]">
        <Button variant="secondary" onclick={() => (open = false)}>Cancel</Button>
        <Button variant="primary" onclick={handleSelectDir} disabled={!selectedDir}>
          Select This Directory
        </Button>
      </div>
    </div>
  </div>
</Modal>
