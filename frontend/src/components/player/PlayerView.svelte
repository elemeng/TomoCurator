<script lang="ts">
  import {
    getFrameSelection,
    setFrameSelection,
  } from "$lib/selection.svelte";
  import { getPreviewEntry, previewStoreKey } from "$lib/cache";
  import { sortFrames } from "$lib/frames";
  import type { Frame, TiltSeries } from "$lib/types";
  import Button from "$components/ui/Button.svelte";
  import Icon from "$components/ui/Icon.svelte";
  import NumberField from "$components/ui/NumberField.svelte";
  import MainImage from "./MainImage.svelte";
  import FrameStatus from "./FrameStatus.svelte";
  import PlayerThumb from "./PlayerThumb.svelte";
  import ShortcutsHelp from "./ShortcutsHelp.svelte";

  let {
    tiltSeries,
    bin,
    sortBy,
    selectedTsIds,
    onToggleTsSelection,
  }: {
    tiltSeries: TiltSeries[];
    bin: number;
    sortBy: "angle" | "time";
    selectedTsIds: Set<string>;
    onToggleTsSelection: (tsId: string) => void;
  } = $props();

  const MIN_FPS = 1;
  const MAX_FPS = 30;
  const MIN_ZOOM = 25;
  const MAX_ZOOM = 800;
  const ZOOM_STEP = 25;

  let currentTsId = $state<string | null>(null);
  let frameIndex = $state(0);
  let playing = $state(false);
  let playMode = $state<"loop" | "pingpong">("pingpong");
  let fps = $state(9);
  let zoomPct = $state(100);
  let fit = $state(true);
  let showHelp = $state(false);

  // Keep a valid TS selected as the list changes (scan, save, delete...).
  $effect(() => {
    if (tiltSeries.length === 0) {
      currentTsId = null;
      return;
    }
    if (!currentTsId || !tiltSeries.some((ts) => ts.id === currentTsId)) {
      currentTsId = tiltSeries[0].id;
      frameIndex = 0;
      playing = false;
    }
  });

  const currentTsIndex = $derived(
    Math.max(
      0,
      tiltSeries.findIndex((ts) => ts.id === currentTsId),
    ),
  );
  const currentTs = $derived(tiltSeries[currentTsIndex] ?? null);

  const frames = $derived(
    currentTs ? sortFrames(currentTs.frames, sortBy) : [],
  );

  // Clamp frame index when the frame list shrinks or re-sorts.
  $effect(() => {
    if (frames.length === 0) {
      if (frameIndex !== 0) frameIndex = 0;
    } else if (frameIndex >= frames.length) {
      frameIndex = 0;
    }
  });

  const currentFrame = $derived(frames[frameIndex] ?? null);

  function selectTs(tsId: string) {
    currentTsId = tsId;
    frameIndex = 0;
    playing = false;
  }

  function stepFrame(delta: number) {
    if (frames.length === 0) return;
    const next = frameIndex + delta;
    frameIndex = ((next % frames.length) + frames.length) % frames.length;
  }

  function stepTs(delta: number) {
    if (tiltSeries.length === 0) return;
    const next =
      (currentTsIndex + delta + tiltSeries.length) % tiltSeries.length;
    selectTs(tiltSeries[next].id);
  }

  function toggleFrameSelection() {
    if (!currentTs || !currentFrame) return;
    const current = getFrameSelection(
      currentTs.mdocPath,
      currentFrame.zIndex,
      currentFrame.selected,
    );
    setFrameSelection(currentTs.mdocPath, currentFrame.zIndex, !current);
  }

  function toggleCurrentTsSelection() {
    if (currentTs) onToggleTsSelection(currentTs.id);
  }

  function applyZoom(pct: number) {
    fit = false;
    zoomPct = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(pct)));
  }

  // Playback direction (+1 forward, -1 backward), used by ping-pong mode.
  let direction: 1 | -1 = 1;

  // Thumbnail strip auto-scroll: keep the active thumbnail visible with at
  // least half a thumbnail of margin from both edges of the main view.
  let stripEl = $state<HTMLDivElement | null>(null);
  $effect(() => {
    const strip = stripEl;
    if (!strip) return;
    // Track dependencies:
    const index = frameIndex;
    const tsId = currentTsId;
    const len = frames.length;
    const isPlaying = playing;
    if (len === 0) return;
    const thumb = strip.querySelector<HTMLElement>(
      `[data-thumb-index="${index}"]`,
    );
    if (!thumb) return;
    const stripRect = strip.getBoundingClientRect();
    const thumbRect = thumb.getBoundingClientRect();
    const margin = thumbRect.width / 2;
    const left =
      strip.scrollLeft +
      (thumbRect.left - stripRect.left) -
      Math.max(margin, (strip.clientWidth - thumbRect.width) / 2);
    strip.scrollTo({ left, behavior: isPlaying ? "auto" : "smooth" });
    void tsId;
  });

  // Playback loop: advance one frame per 1/fps seconds.
  $effect(() => {
    if (!playing || frames.length < 2) return;
    direction = 1;
    const timer = setInterval(() => {
      if (playMode === "loop") {
        frameIndex = (frameIndex + 1) % frames.length;
      } else {
        const next = frameIndex + direction;
        if (next >= frames.length - 1) {
          direction = -1;
          frameIndex = frames.length - 1;
        } else if (next <= 0) {
          direction = 1;
          frameIndex = 0;
        } else {
          frameIndex = next;
        }
      }
    }, 1000 / fps);
    return () => clearInterval(timer);
  });

  // Stop playback if the current TS has fewer than two frames.
  $effect(() => {
    if (playing && frames.length < 2) playing = false;
  });

  // Hotkeys. Ignore typing in form fields and modifier combinations.
  $effect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable
      ) {
        return;
      }

      switch (e.code) {
        case "Space":
          e.preventDefault();
          playing = !playing;
          break;
        case "KeyA":
        case "ArrowLeft":
          e.preventDefault();
          stepFrame(-1);
          break;
        case "KeyD":
        case "ArrowRight":
          e.preventDefault();
          stepFrame(1);
          break;
        case "KeyW":
        case "ArrowUp":
        case "KeyS":
        case "ArrowDown":
          e.preventDefault();
          toggleFrameSelection();
          break;
        case "KeyE":
          e.preventDefault();
          stepTs(1);
          break;
        case "KeyQ":
          e.preventDefault();
          stepTs(-1);
          break;
        case "KeyF":
          e.preventDefault();
          toggleCurrentTsSelection();
          break;
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // Stop playback when leaving player mode / unmounting.
  $effect(() => {
    return () => {
      playing = false;
    };
  });
</script>

{#if tiltSeries.length === 0}
  <div
    class="flex h-full items-center justify-center text-[length:var(--text-sm)] text-[var(--text-muted)]"
  >
    No tilt series loaded. Switch to Gallery mode and scan a project.
  </div>
{:else}
  <div class="flex h-full min-h-0">
    <!-- Left column: mdoc list — icon-collapsed on md, full list on xl -->
    <aside
      class="hidden w-14 shrink-0 overflow-y-auto border-r border-[var(--line)] bg-[var(--surface)] md:block xl:w-64"
    >
      <div
        class="hidden border-b border-[var(--line)] px-[var(--space-3)] py-[var(--space-2)] text-[length:var(--text-xs)] font-semibold tracking-wide text-[var(--text-muted)] uppercase xl:block"
      >
        Tilt Series ({tiltSeries.length})
      </div>
      <ul>
        {#each tiltSeries as ts (ts.id)}
          {@const active = ts.id === currentTs?.id}
          <li
            class="flex cursor-pointer flex-col items-center justify-center gap-[2px] px-[var(--space-1)] py-[var(--space-2)] text-[length:var(--text-sm)] transition-colors xl:flex-row xl:items-center xl:justify-start xl:gap-[var(--space-1)] xl:px-[var(--space-3)] {active
              ? 'bg-[var(--accent-soft)] font-medium text-[var(--foreground)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]'}"
            onclick={() => selectTs(ts.id)}
            role="button"
            tabindex="0"
            onkeydown={(e) => {
              if (e.key === "Enter" || e.key === " ") selectTs(ts.id);
            }}
            title={ts.id}
          >
            <input
              type="checkbox"
              checked={selectedTsIds.has(ts.id)}
              onchange={(e) => {
                e.stopPropagation();
                onToggleTsSelection(ts.id);
              }}
              onclick={(e) => e.stopPropagation()}
              aria-label="Select {ts.id}"
              class="m-0 size-4 shrink-0 cursor-pointer accent-[var(--accent)]"
            />
            <span class="hidden min-w-0 flex-1 truncate xl:block">{ts.id}</span>
            <span
              class="text-[length:var(--text-xs)] font-semibold tabular-nums text-[var(--text-secondary)] xl:hidden"
            >
              {ts.id.split("_").pop()?.slice(-3) || ts.id.slice(0, 3)}
            </span>
            <span
              class="shrink-0 text-[length:var(--text-xs)] tabular-nums text-[var(--text-muted)]"
            >
              {ts.frames.length}
            </span>
          </li>
        {/each}
      </ul>
    </aside>

    <!-- Right column: display + overlay controls + thumbnails -->
    <div class="flex min-w-0 flex-1 flex-col">
      <!-- Compact TS switcher for small screens (below md) -->
      <div
        class="flex shrink-0 items-center gap-[var(--space-2)] border-b border-[var(--line)] bg-[var(--surface)] px-[var(--space-2)] py-[var(--space-1)] md:hidden"
      >
        <select
          aria-label="Tilt series"
          value={currentTs?.id ?? ""}
          onchange={(e) => selectTs((e.target as HTMLSelectElement).value)}
          class="h-8 min-w-0 flex-1 rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface)] px-2 text-[length:var(--text-sm)] text-[var(--foreground)]"
        >
          {#each tiltSeries as ts (ts.id)}
            <option value={ts.id}>{ts.id} ({ts.frames.length})</option>
          {/each}
        </select>
        {#if currentTs}
          <input
            type="checkbox"
            checked={selectedTsIds.has(currentTs.id)}
            onchange={() => onToggleTsSelection(currentTs.id)}
            aria-label="Select {currentTs.id}"
            class="m-0 size-4 shrink-0 cursor-pointer accent-[var(--accent)]"
          />
        {/if}
      </div>

      <!-- Main display -->
      <div class="relative min-h-0 flex-1">
        {#if currentFrame && currentTs}
          <MainImage
            tsId={currentTs.id}
            frame={currentFrame}
            {bin}
            {fit}
            {zoomPct}
          />
        {:else}
          <div
            class="flex h-full w-full items-center justify-center bg-[var(--background)]"
          >
            <span class="text-[length:var(--text-sm)] text-[var(--text-muted)]">
              No frames
            </span>
          </div>
        {/if}

        {#if currentFrame && currentTs}
          <FrameStatus mdocPath={currentTs.mdocPath} frame={currentFrame} />
        {/if}

        <!-- Floating playback controls, bottom-center of the main view -->
        <div
          class="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center px-[var(--space-2)] sm:bottom-3 sm:px-[var(--space-4)]"
        >
          <div
            class="player-controls pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-[var(--space-1)] rounded-[var(--radius-panel)] border border-[var(--line)] bg-[color-mix(in_oklab,var(--surface)_72%,transparent)] px-[var(--space-2)] py-[var(--space-1)] text-[var(--foreground)] shadow-[var(--shadow-floating)] backdrop-blur-md sm:gap-[var(--space-2)] sm:px-[var(--space-3)] sm:py-[var(--space-2)]"
          >
            <Button
              variant={playing ? "primary" : "secondary"}
              onclick={() => (playing = !playing)}
              disabled={frames.length < 2}
              aria-label={playing ? "Stop" : "Play"}
              title="Play / stop (Space)"
            >
              <Icon name={playing ? "stop" : "play"} size={14} />
              <span class="hidden sm:inline">{playing ? "Stop" : "Play"}</span>
            </Button>

            <div
              class="flex items-center gap-[var(--space-1)] border-l border-[var(--line)] pl-[var(--space-2)]"
            >
              <Button
                variant={playMode === "loop" ? "primary" : "ghost"}
                iconOnly
                onclick={() => (playMode = "loop")}
                aria-label="Loop playback"
                aria-pressed={playMode === "loop"}
                title="Loop: play forward and wrap around"
              >
                <Icon name="repeat" size={16} />
              </Button>
              <Button
                variant={playMode === "pingpong" ? "primary" : "ghost"}
                iconOnly
                onclick={() => (playMode = "pingpong")}
                aria-label="Ping-pong playback"
                aria-pressed={playMode === "pingpong"}
                title="Ping-pong: bounce forward then backward"
              >
                <Icon name="arrowLeftRight" size={16} />
              </Button>
            </div>

            <div
              class="flex items-center gap-[var(--space-1)] border-l border-[var(--line)] pl-[var(--space-2)]"
            >
              <span
                class="hidden text-[length:var(--text-xs)] text-[var(--text-muted)] sm:inline"
              >
                FPS
              </span>
              <NumberField
                label="FPS"
                min={MIN_FPS}
                max={MAX_FPS}
                step={1}
                bind:value={fps}
              />
            </div>

            <div
              class="flex items-center gap-[var(--space-1)] border-l border-[var(--line)] pl-[var(--space-2)]"
            >
              <NumberField
                label="Zoom"
                min={MIN_ZOOM}
                max={MAX_ZOOM}
                step={ZOOM_STEP}
                bind:value={zoomPct}
                onValueChange={(value) => {
                  if (Number.isFinite(value) && value > 0) applyZoom(value);
                }}
              />
              <Button
                variant={fit ? "primary" : "ghost"}
                onclick={() => {
                  if (fit) {
                    fit = false;
                    zoomPct = 100;
                  } else {
                    fit = true;
                  }
                }}
                aria-label={fit ? "Switch zoom to 100%" : "Fit image to main view"}
                aria-pressed={fit}
                title={fit ? "Switch to 100%" : "Fit image to main view"}
              >
                <Icon name="fullScreen" size={16} />
                <span class="hidden sm:inline">{fit ? "Fit" : "100%"}</span>
              </Button>
            </div>

            <div
              class="hidden items-center gap-[var(--space-2)] border-l border-[var(--line)] pl-[var(--space-2)] sm:flex"
            >
              {#if currentTs}
                <span
                  class="inline-flex max-w-48 items-center rounded-full border border-[color-mix(in_oklab,var(--info)_24%,var(--surface))] bg-[color-mix(in_oklab,var(--info)_12%,var(--surface))] px-2 py-0.5 text-[length:var(--text-xs)] font-medium text-[var(--info)]"
                  title={currentTs.id}
                >
                  <span class="truncate">{currentTs.id}</span>
                </span>
              {/if}
              {#if frames.length > 0}
                <span class="text-[length:var(--text-xs)] tabular-nums">
                  {frameIndex + 1} / {frames.length}
                </span>
              {/if}
            </div>

            <div class="relative hidden sm:inline-flex">
              <Button
                variant="ghost"
                iconOnly
                title="Keyboard shortcuts"
                aria-label="Keyboard shortcuts"
                aria-expanded={showHelp}
                onclick={() => (showHelp = !showHelp)}
              >
                <Icon name="keyboard" size={16} />
              </Button>
              {#if showHelp}
                <div
                  class="absolute right-0 bottom-full z-50 mb-2 w-72 rounded-[var(--radius-panel)] border border-[var(--line)] bg-[var(--surface-raised)] p-[var(--space-3)] text-[var(--foreground)] shadow-[var(--shadow-floating)]"
                >
                  <ShortcutsHelp />
                </div>
              {/if}
            </div>
          </div>
        </div>
      </div>

      <!-- Bottom thumbnail strip -->
      <div
        bind:this={stripEl}
        class="flex shrink-0 gap-[var(--space-2)] overflow-x-auto border-t border-[var(--line)] bg-[var(--background)] py-[var(--space-2)] pr-14 pl-14"
      >
        {#if currentTs}
          {#each frames as frame, index (frame.zIndex)}
            <PlayerThumb
              tsId={currentTs.id}
              mdocPath={currentTs.mdocPath}
              {frame}
              {bin}
              {index}
              active={index === frameIndex}
              onSelect={() => (frameIndex = index)}
            />
          {/each}
        {/if}
      </div>
    </div>
  </div>
{/if}
