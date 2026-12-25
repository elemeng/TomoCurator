<script lang="ts">
  import { fetchUserHome } from "$lib/api";
  import type { ScanConfig } from "$lib/types";
  import Button from "$components/ui/Button.svelte";
  import Modal from "$components/ui/Modal.svelte";
  import FileBrowser from "./FileBrowser.svelte";

  const STORAGE_KEY = "ts_scan_config";

  let {
    open = $bindable(false),
    onScan,
  }: {
    open?: boolean;
    onScan: (config: ScanConfig) => Promise<void>;
  } = $props();

  type DirField = "mdoc_dir" | "image_dir" | "png_dir";
  const FIELDS: DirField[] = ["mdoc_dir", "image_dir", "png_dir"];

  const DEFAULTS: ScanConfig = { mdoc_dir: "", image_dir: "", png_dir: "" };

  function loadPersistedConfig(): Partial<ScanConfig> {
    if (typeof localStorage === "undefined") return {};
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return JSON.parse(saved);
    } catch (e) {
      console.warn("Failed to load persisted scan config:", e);
    }
    return {};
  }

  let config = $state<ScanConfig>({ ...DEFAULTS, ...loadPersistedConfig() });
  let isScanning = $state(false);
  let error = $state<string | null>(null);
  let browserTarget = $state<DirField | null>(null);
  let hasInitialized = false;

  // Persist config changes after first initialization.
  $effect(() => {
    if (!hasInitialized) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch (e) {
      console.warn("Failed to persist scan config:", e);
    }
  });

  // Fill in user home for empty fields on first open.
  $effect(() => {
    if (open && !hasInitialized) {
      hasInitialized = true;
      const persisted = loadPersistedConfig();
      if (!persisted.mdoc_dir) {
        fetchUserHome()
          .then((home) => {
            config.mdoc_dir = config.mdoc_dir || home;
            config.image_dir = config.image_dir || home;
            config.png_dir = config.png_dir || home;
          })
          .catch((e) => console.warn("Failed to fetch user home directory:", e));
      }
    }
  });

  function dirLabel(field: DirField): string {
    switch (field) {
      case "mdoc_dir":
        return "MDOC Directory";
      case "image_dir":
        return "Image Directory";
      case "png_dir":
        return "Preview Output Directory";
    }
  }

  function dirPlaceholder(field: DirField): string {
    switch (field) {
      case "mdoc_dir":
        return "/path/to/mdoc/files";
      case "image_dir":
        return "/path/to/image/files";
      case "png_dir":
        return "/path/to/png/cache";
    }
  }

  async function handleScan() {
    isScanning = true;
    error = null;
    try {
      await onScan({ ...config });
    } catch (e) {
      error = e instanceof Error ? e.message : "Scan failed";
    } finally {
      isScanning = false;
    }
  }
</script>

<Modal bind:open title="LoadTomo" description="Directories containing mdoc files, MRC images, and preview output." class="max-w-[32rem]">
  <div class="flex flex-col gap-[var(--space-4)]">
    {#if error}
      <div
        role="alert"
        class="rounded-[var(--radius-control)] border border-[var(--danger)] bg-[color-mix(in_oklab,var(--danger)_10%,var(--surface))] p-[var(--space-3)] text-[length:var(--text-sm)] text-[var(--danger)]"
      >
        {error}
      </div>
    {/if}

    {#each FIELDS as field (field)}
      <div class="flex items-end gap-[var(--space-2)]">
        <div class="min-w-0 flex-1">
          <label
            for={field}
            class="mb-1 block text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]"
          >
            {dirLabel(field)}
          </label>
          <input
            id={field}
            type="text"
            bind:value={config[field]}
            placeholder={dirPlaceholder(field)}
            class="h-[var(--control-height-md,2.375rem)] w-full rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface)] px-[var(--space-3)] text-[length:var(--text-sm)] text-[var(--foreground)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
          />
        </div>
        <Button
          variant="secondary"
          icon="folder"
          iconOnly
          class="size-[var(--control-height-md,2.375rem)]"
          onclick={() => (browserTarget = field)}
          aria-label="Browse for {dirLabel(field)}"
          title="Browse for {dirLabel(field)}"
        />
      </div>
    {/each}

    <div class="flex justify-end gap-[var(--space-2)]">
      <Button variant="secondary" onclick={() => (open = false)}>Cancel</Button>
      <Button variant="primary" onclick={handleScan} loading={isScanning}>
        {isScanning ? "Scanning..." : "Scan"}
      </Button>
    </div>
  </div>
</Modal>

{#if browserTarget}
  <FileBrowser
    open={browserTarget !== null}
    onOpenChange={(next) => {
      if (!next) browserTarget = null;
    }}
    onSelect={(path) => {
      if (browserTarget) {
        config[browserTarget] = path;
        browserTarget = null;
      }
    }}
    initialPath={config[browserTarget]}
    title={`Select ${dirLabel(browserTarget)}`}
  />
{/if}
