"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  getFrameSelection,
  setFrameSelection,
  useFrameSelection,
} from "@/lib/selection";
import {
  getPreviewEntry,
  previewStoreKey,
  subscribePreviewKey,
} from "@/lib/cache";
import { sortFrames } from "@/lib/frames";
import type { Frame, TiltSeries } from "@/lib/types";
import { Button } from "@/components/arc/button/button";
import { Badge } from "@/components/arc/badge/badge";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { SlimCheckbox } from "@/components/ui/slim-checkbox";
import { Select } from "@/components/arc/select/select";
import { NumberField } from "@/components/arc/number-field/number-field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/arc/popover/popover";
import { Kbd } from "@/components/arc/kbd/kbd";
import { Icon } from "@/components/arc/lib/icons";
import {
  ArrowLeftRightIcon,
  FullScreenIcon,
  KeyboardIcon,
  PlayIcon,
  RepeatIcon,
} from "@hugeicons/core-free-icons";
import { StopGlyph } from "@/components/arc/lib/icons";

interface PlayerViewProps {
  tiltSeries: TiltSeries[];
  bin: number;
  sortBy: "angle" | "time";
  selectedTsIds: Set<string>;
  onToggleTsSelection: (tsId: string) => void;
}

const MIN_FPS = 1;
const MAX_FPS = 30;
const MIN_ZOOM = 25;
const MAX_ZOOM = 800;
const ZOOM_STEP = 25;
type PlayMode = "loop" | "pingpong";

export function PlayerView({
  tiltSeries,
  bin,
  sortBy,
  selectedTsIds,
  onToggleTsSelection,
}: PlayerViewProps) {
  const [currentTsId, setCurrentTsId] = useState<string | null>(null);
  const [frameIndex, setFrameIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [playMode, setPlayMode] = useState<PlayMode>("pingpong");
  const [fps, setFps] = useState(9);
  const [zoomPct, setZoomPct] = useState(100);
  const [fit, setFit] = useState(true);
  const [showHelp, setShowHelp] = useState(false);

  // Keep a valid TS selected as the list changes (scan, save, delete...).
  useEffect(() => {
    if (tiltSeries.length === 0) {
      setCurrentTsId(null);
      return;
    }
    if (!currentTsId || !tiltSeries.some((ts) => ts.id === currentTsId)) {
      setCurrentTsId(tiltSeries[0].id);
      setFrameIndex(0);
      setPlaying(false);
    }
  }, [tiltSeries, currentTsId]);

  const currentTsIndex = Math.max(
    0,
    tiltSeries.findIndex((ts) => ts.id === currentTsId),
  );
  const currentTs = tiltSeries[currentTsIndex] ?? null;

  const frames = useMemo(
    () => (currentTs ? sortFrames(currentTs.frames, sortBy) : []),
    [currentTs, sortBy],
  );

  // Clamp frame index when the frame list shrinks or re-sorts.
  useEffect(() => {
    if (frames.length === 0) {
      if (frameIndex !== 0) setFrameIndex(0);
    } else if (frameIndex >= frames.length) {
      setFrameIndex(0);
    }
  }, [frames, frameIndex]);

  const currentFrame: Frame | null = frames[frameIndex] ?? null;

  const selectTs = useCallback((tsId: string) => {
    setCurrentTsId(tsId);
    setFrameIndex(0);
    setPlaying(false);
  }, []);

  const stepFrame = useCallback(
    (delta: number) => {
      if (frames.length === 0) return;
      setFrameIndex((prev) => {
        const next = prev + delta;
        return ((next % frames.length) + frames.length) % frames.length;
      });
    },
    [frames.length],
  );

  const stepTs = useCallback(
    (delta: number) => {
      if (tiltSeries.length === 0) return;
      const next =
        (currentTsIndex + delta + tiltSeries.length) % tiltSeries.length;
      selectTs(tiltSeries[next].id);
    },
    [tiltSeries, currentTsIndex, selectTs],
  );

  // Read the selection imperatively when toggling, so the PlayerView itself
  // does not subscribe to selection changes. Only the affected thumbnail and
  // the status label re-render.
  const toggleFrameSelection = useCallback(() => {
    if (!currentTs || !currentFrame) return;
    const current = getFrameSelection(
      currentTs.mdocPath,
      currentFrame.zIndex,
      currentFrame.selected,
    );
    setFrameSelection(currentTs.mdocPath, currentFrame.zIndex, !current);
  }, [currentTs, currentFrame]);

  const toggleCurrentTsSelection = useCallback(() => {
    if (!currentTs) return;
    onToggleTsSelection(currentTs.id);
  }, [currentTs, onToggleTsSelection]);

  const applyZoom = useCallback((pct: number) => {
    setFit(false);
    setZoomPct(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(pct))));
  }, []);

  // Playback direction (+1 forward, -1 backward), used by ping-pong mode.
  const directionRef = useRef<1 | -1>(1);

  // Auto-scroll the thumbnail strip so the active frame stays visible with a
  // comfortable margin from both edges of the main view.
  const stripRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const thumb = strip.querySelector<HTMLElement>(
      `[data-thumb-index="${frameIndex}"]`,
    );
    if (!thumb) return;
    const stripRect = strip.getBoundingClientRect();
    const thumbRect = thumb.getBoundingClientRect();
    // Prefer centering the active thumbnail. Half a thumb of margin is
    // guaranteed as long as the strip overflows; near the ends the scroll
    // position clamps naturally.
    const margin = thumbRect.width / 2;
    const left =
      strip.scrollLeft +
      (thumbRect.left - stripRect.left) -
      Math.max(margin, (strip.clientWidth - thumbRect.width) / 2);
    strip.scrollTo({
      left,
      behavior: playing ? "auto" : "smooth",
    });
  }, [frameIndex, currentTsId, frames.length, playing]);

  // Playback loop: advance one frame per 1/fps seconds.
  // - loop: 0 → last → 0 → ...
  // - pingpong: forward, then backward at the ends, bouncing instead of wrapping.
  useEffect(() => {
    if (!playing || frames.length < 2) return;
    directionRef.current = 1;
    const timer = setInterval(() => {
      setFrameIndex((prev) => {
        if (playMode === "loop") {
          return (prev + 1) % frames.length;
        }
        const dir = directionRef.current;
        const next = prev + dir;
        if (next >= frames.length - 1) {
          directionRef.current = -1;
          return frames.length - 1;
        }
        if (next <= 0) {
          directionRef.current = 1;
          return 0;
        }
        return next;
      });
    }, 1000 / fps);
    return () => clearInterval(timer);
  }, [playing, fps, frames.length, playMode]);

  // Stop playback if the current TS has fewer than two frames.
  useEffect(() => {
    if (playing && frames.length < 2) setPlaying(false);
  }, [playing, frames.length]);

  // Hotkeys. Ignore typing in form fields and modifier combinations.
  useEffect(() => {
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
          setPlaying((p) => !p);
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
  }, [stepFrame, stepTs, toggleFrameSelection, toggleCurrentTsSelection]);

  // Stop playback when leaving player mode / unmounting.
  const setPlayingRef = useRef(setPlaying);
  setPlayingRef.current = setPlaying;
  useEffect(() => {
    return () => setPlayingRef.current(false);
  }, []);

  if (tiltSeries.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-[length:var(--text-sm)] text-[var(--text-muted)]">
        No tilt series loaded. Switch to Gallery mode and scan a project.
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0">
      {/* Left column: mdoc list — icon-collapsed on md, full list on xl */}
      <aside className="hidden w-14 shrink-0 overflow-y-auto border-r border-[var(--border)] bg-[var(--surface)] md:block xl:w-64">
        <div className="hidden border-b border-[var(--border)] px-[var(--space-3)] py-[var(--space-2)] text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-muted)] xl:block">
          Tilt Series ({tiltSeries.length})
        </div>
        <ul>
          {tiltSeries.map((ts) => {
            const active = ts.id === currentTs?.id;
            return (
              <li
                key={ts.id}
                className={`flex cursor-pointer flex-col items-center justify-center gap-[2px] px-[var(--space-1)] py-[var(--space-2)] text-[length:var(--text-sm)] transition-colors xl:flex-row xl:items-center xl:justify-start xl:gap-[var(--space-1)] xl:px-[var(--space-3)] ${
                  active
                    ? "bg-[var(--accent-soft)] font-medium text-[var(--foreground)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"
                }`}
                onClick={() => selectTs(ts.id)}
                title={ts.id}
              >
                <Checkbox
                  checked={selectedTsIds.has(ts.id)}
                  onCheckedChange={() => onToggleTsSelection(ts.id)}
                  aria-label={`Select ${ts.id}`}
                  style={{ "--control-height-md": "var(--space-5)" } as React.CSSProperties}
                />
                <span className="hidden min-w-0 flex-1 truncate xl:block">
                  {ts.id}
                </span>
                <span className="text-[length:var(--text-xs)] font-semibold tabular-nums text-[var(--text-secondary)] xl:hidden">
                  {ts.id.split("_").pop()?.slice(-3) || ts.id.slice(0, 3)}
                </span>
                <span className="shrink-0 text-[length:var(--text-xs)] tabular-nums text-[var(--text-muted)]">
                  {ts.frames.length}
                </span>
              </li>
            );
          })}
        </ul>
      </aside>

      {/* Right column: display + overlay controls + thumbnails */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Compact TS switcher for small screens (below md) */}
        <div className="flex shrink-0 items-center gap-[var(--space-2)] border-b border-[var(--border)] bg-[var(--surface)] px-[var(--space-2)] py-[var(--space-1)] md:hidden">
          <div className="ts-select min-w-0 flex-1">
            <Select
              label="Tilt series"
              value={currentTs?.id ?? ""}
              onValueChange={(value) => selectTs(value)}
              options={tiltSeries.map((ts) => ({
                value: ts.id,
                label: `${ts.id} (${ts.frames.length})`,
              }))}
            />
          </div>
          {currentTs && (
            <Checkbox
              checked={selectedTsIds.has(currentTs.id)}
              onCheckedChange={() => onToggleTsSelection(currentTs.id)}
              aria-label={`Select ${currentTs.id}`}
            />
          )}
        </div>
        {/* Main display */}
        <div className="relative min-h-0 flex-1">
          {currentFrame && currentTs ? (
            <MainImage
              tsId={currentTs.id}
              frame={currentFrame}
              bin={bin}
              fit={fit}
              zoomPct={zoomPct}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-[var(--background)]">
              <span className="text-[length:var(--text-sm)] text-[var(--text-muted)]">
                No frames
              </span>
            </div>
          )}
          {currentFrame && currentTs && (
            <FrameStatus
              mdocPath={currentTs.mdocPath}
              frame={currentFrame}
            />
          )}

          {/* Floating playback controls, bottom-center of the main view */}
          <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center px-[var(--space-2)] sm:bottom-3 sm:px-[var(--space-4)]">
            <div
              className="player-controls pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-[var(--space-1)] rounded-[var(--radius-panel)] border border-[var(--border)] bg-[color-mix(in_oklab,var(--surface)_72%,transparent)] px-[var(--space-2)] py-[var(--space-1)] text-[var(--foreground)] shadow-[var(--shadow-floating)] backdrop-blur-md sm:gap-[var(--space-2)] sm:px-[var(--space-3)] sm:py-[var(--space-2)]"
            >
              <Button
                variant={playing ? "primary" : "secondary"}
                size="sm"
                onClick={() => setPlaying((p) => !p)}
                disabled={frames.length < 2}
                aria-label={playing ? "Stop" : "Play"}
                title="Play / stop (Space)"
              >
                <Icon icon={playing ? StopGlyph : PlayIcon} size={14} />
                <span className="hidden sm:inline">{playing ? "Stop" : "Play"}</span>
              </Button>
              <div className="flex items-center gap-[var(--space-1)] border-l border-[var(--border)] pl-[var(--space-2)]">
                <Button
                  variant={playMode === "loop" ? "primary" : "ghost"}
                  size="sm"
                  iconOnly
                  onClick={() => setPlayMode("loop")}
                  aria-label="Loop playback"
                  aria-pressed={playMode === "loop"}
                  title="Loop: play forward and wrap around"
                >
                  <Icon icon={RepeatIcon} size={16} />
                </Button>
                <Button
                  variant={playMode === "pingpong" ? "primary" : "ghost"}
                  size="sm"
                  iconOnly
                  onClick={() => setPlayMode("pingpong")}
                  aria-label="Ping-pong playback"
                  aria-pressed={playMode === "pingpong"}
                  title="Ping-pong: bounce forward then backward"
                >
                  <Icon icon={ArrowLeftRightIcon} size={16} />
                </Button>
              </div>
              <div
                className="arc-bare-control flex items-center gap-[var(--space-1)] border-l border-[var(--border)] pl-[var(--space-2)]"
                style={{ "--number-field-width": "5.25rem" } as React.CSSProperties}
              >
                <span className="hidden text-[length:var(--text-xs)] text-[var(--text-muted)] sm:inline">
                  FPS
                </span>
                <NumberField
                  label="FPS"
                  size="sm"
                  min={MIN_FPS}
                  max={MAX_FPS}
                  step={1}
                  value={fps}
                  onValueChange={(value) => setFps(value)}
                  limitHint={false}
                />
              </div>
              <div className="flex items-center gap-[var(--space-1)] border-l border-[var(--border)] pl-[var(--space-2)]">
                <div
                  className="arc-bare-control"
                  style={
                    {
                      "--number-field-width": "5.25rem",
                    } as React.CSSProperties
                  }
                >
                  <NumberField
                    label="Zoom"
                    size="sm"
                    min={MIN_ZOOM}
                    max={MAX_ZOOM}
                    step={ZOOM_STEP}
                    value={zoomPct}
                    onValueChange={(value) => {
                      if (Number.isFinite(value) && value > 0) applyZoom(value);
                    }}
                    limitHint={false}
                  />
                </div>
                <Button
                  variant={fit ? "primary" : "ghost"}
                  size="sm"
                  onClick={() => {
                    if (fit) {
                      setFit(false);
                      setZoomPct(100);
                    } else {
                      setFit(true);
                    }
                  }}
                  aria-label={fit ? "Switch zoom to 100%" : "Fit image to main view"}
                  aria-pressed={fit}
                  title={fit ? "Switch to 100%" : "Fit image to main view"}
                >
                  <Icon icon={FullScreenIcon} size={16} />
                  <span className="hidden sm:inline">{fit ? "Fit" : "100%"}</span>
                </Button>
              </div>
              <div className="hidden items-center gap-[var(--space-2)] border-l border-[var(--border)] pl-[var(--space-2)] sm:flex">
                {currentTs && (
                  <span className="hidden max-w-48 sm:inline-flex">
                    <Badge tone="info" variant="outline" size="sm" className="truncate">
                      {currentTs.id}
                    </Badge>
                  </span>
                )}
                {frames.length > 0 && (
                  <span className="text-[length:var(--text-xs)] tabular-nums">
                    {frameIndex + 1} / {frames.length}
                  </span>
                )}
              </div>
              <span className="hidden sm:inline-flex">
                <Popover open={showHelp} onOpenChange={setShowHelp}>
                  <PopoverTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      title="Keyboard shortcuts"
                      aria-label="Keyboard shortcuts"
                      aria-expanded={showHelp}
                      className={
                        showHelp
                          ? "bg-[color-mix(in_oklab,var(--foreground)_15%,transparent)]"
                          : ""
                      }
                    >
                      <Icon icon={KeyboardIcon} size={16} />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent side="top" align="end" className="w-72">
                    <ShortcutsHelp />
                  </PopoverContent>
                </Popover>
              </span>
            </div>
          </div>
        </div>

        {/* Bottom thumbnail strip */}
        <div
          ref={stripRef}
          className="flex shrink-0 gap-[var(--space-2)] overflow-x-auto border-t border-[var(--border)] bg-[var(--background)] py-[var(--space-2)] pl-14 pr-14"
        >
          {frames.map((frame, index) => (
            <PlayerThumb
              key={`${frame.zIndex}_bin${bin}`}
              index={index}
              tsId={currentTs!.id}
              mdocPath={currentTs!.mdocPath}
              frame={frame}
              bin={bin}
              active={index === frameIndex}
              onSelect={setFrameIndex}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/** Subscribes to just this frame's selection so toggling it does not re-render the player. */
function FrameStatus({ mdocPath, frame }: { mdocPath: string; frame: Frame }) {
  const selected = useFrameSelection(mdocPath, frame.zIndex, frame.selected);
  return (
    <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-[var(--space-2)] rounded-[var(--radius-control)] border border-[var(--border)] bg-[color-mix(in_oklab,var(--surface)_78%,transparent)] px-[var(--space-2)] py-[var(--space-1)] text-[length:var(--text-xs)] text-[var(--foreground)] shadow-[var(--shadow-resting)] backdrop-blur-md">
      <span>{frame.angle.toFixed(1)}°</span>
      <span className="text-[var(--text-muted)]">z={frame.zIndex}</span>
      <span
        className={
          selected ? "text-[var(--success)]" : "text-[var(--danger)]"
        }
      >
        {selected ? "selected" : "removed"}
      </span>
    </div>
  );
}

const MainImage = memo(function MainImage({
  tsId,
  frame,
  bin,
  fit,
  zoomPct,
}: {
  tsId: string;
  frame: Frame;
  bin: number;
  fit: boolean;
  zoomPct: number;
}) {
  const key = previewStoreKey(tsId, frame.zIndex, bin);
  const subscribe = useCallback(
    (listener: () => void) => subscribePreviewKey(key, listener),
    [key],
  );
  const entry = useSyncExternalStore(
    subscribe,
    () => getPreviewEntry(key),
    () => getPreviewEntry(key),
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [viewport, setViewport] = useState<{ w: number; h: number } | null>(
    null,
  );

  // Track the main view size so Fit can scale the image to fill the canvas
  // (longest side, 10px margin on each edge).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () =>
      setViewport({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const onLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    setNatural({ w: img.naturalWidth, h: img.naturalHeight });
  };

  let imgStyle: React.CSSProperties | undefined;
  if (natural && viewport && natural.w > 0 && natural.h > 0) {
    let scale: number;
    if (fit) {
      // Fit: fill the main view on the longest side, keeping a 10px margin.
      const availW = Math.max(1, viewport.w - 20);
      const availH = Math.max(1, viewport.h - 20);
      scale = Math.min(availW / natural.w, availH / natural.h);
    } else {
      scale = zoomPct / 100;
    }
    imgStyle = {
      width: `${natural.w * scale}px`,
      height: `${natural.h * scale}px`,
      maxWidth: "none",
      maxHeight: "none",
      flexShrink: 0,
    };
  }

  return (
    <div
      ref={containerRef}
      className="flex h-full w-full overflow-auto bg-[var(--background)]"
    >
      {entry.status === "error" ? (
        <div className="m-auto max-w-md p-[var(--space-4)] text-center text-[length:var(--text-sm)] text-[var(--danger)]">
          {entry.message}
        </div>
      ) : entry.status !== "ready" ? (
        <span className="m-auto text-[length:var(--text-sm)] text-[var(--text-muted)]">
          Loading preview...
        </span>
      ) : (
        <img
          src={entry.url}
          alt={`${frame.angle.toFixed(1)}°`}
          className="m-auto object-contain"
          style={imgStyle}
          draggable={false}
          onLoad={onLoad}
        />
      )}
    </div>
  );
});

const SHORTCUTS: { keys: string[]; label: string }[] = [
  { keys: ["space"], label: "Play / stop" },
  { keys: ["a", "left"], label: "Previous tilt" },
  { keys: ["d", "right"], label: "Next tilt" },
  { keys: ["w", "up", "s", "down"], label: "Toggle frame selection" },
  { keys: ["e"], label: "Next tilt series" },
  { keys: ["q"], label: "Previous tilt series" },
  { keys: ["f"], label: "Toggle tilt series selection" },
];

function ShortcutsHelp() {
  return (
    <div className="flex flex-col gap-[var(--space-2)]">
      <div className="v2-label text-[var(--foreground)]">Keyboard shortcuts</div>
      <ul className="flex flex-col gap-[var(--space-1)]">
        {SHORTCUTS.map(({ keys, label }) => (
          <li
            key={label}
            className="flex items-center justify-between gap-[var(--space-3)]"
          >
            <span className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {label}
            </span>
            <span className="flex shrink-0 items-center gap-[var(--space-1)]">
              {keys.map((key, i) => (
                <span key={key} className="flex items-center gap-[var(--space-1)]">
                  {i > 0 && (
                    <span className="text-[length:var(--text-xs)] text-[var(--text-muted)]">
                      /
                    </span>
                  )}
                  <Kbd keys={key} size="sm" />
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const PlayerThumb = memo(function PlayerThumb({
  tsId,
  mdocPath,
  frame,
  bin,
  index,
  active,
  onSelect,
}: {
  tsId: string;
  mdocPath: string;
  frame: Frame;
  bin: number;
  index: number;
  active: boolean;
  onSelect: (index: number) => void;
}) {
  const key = previewStoreKey(tsId, frame.zIndex, bin);
  const subscribe = useCallback(
    (listener: () => void) => subscribePreviewKey(key, listener),
    [key],
  );
  const entry = useSyncExternalStore(
    subscribe,
    () => getPreviewEntry(key),
    () => getPreviewEntry(key),
  );
  const selected = useFrameSelection(mdocPath, frame.zIndex, frame.selected);
  const handleToggle = useCallback(() => {
    setFrameSelection(mdocPath, frame.zIndex, !selected);
  }, [mdocPath, frame.zIndex, selected]);

  return (
    <div
      data-thumb-index={index}
      className={`flex w-20 shrink-0 cursor-pointer flex-col items-center rounded-[var(--radius-control)] border p-[var(--space-1)] transition-colors sm:w-28 ${
        active
          ? "border-[var(--accent)] bg-[var(--accent-soft)]"
          : "border-transparent hover:bg-[var(--surface-muted)]"
      }`}
      onClick={() => onSelect(index)}
    >
      <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-[var(--radius-sm)] bg-[var(--surface-muted)] sm:h-24 sm:w-24">
        {entry.status === "ready" ? (
          <img
            src={entry.url}
            alt={`${frame.angle.toFixed(1)}°`}
            className="h-full w-full object-contain"
          />
        ) : entry.status === "error" ? (
          <span className="p-[var(--space-1)] text-center text-[9px] leading-tight text-[var(--danger)]">
            {entry.message}
          </span>
        ) : (
          <span className="text-[length:var(--text-xs)] text-[var(--text-muted)]">
            {frame.angle.toFixed(1)}°
          </span>
        )}
      </div>
      <div className="mt-[var(--space-1)] flex items-center gap-[var(--space-1)]">
        <span className="text-[length:var(--text-xs)] tabular-nums text-[var(--text-secondary)]">
          {frame.angle.toFixed(1)}°
        </span>
        <SlimCheckbox
          checked={selected}
          onCheckedChange={handleToggle}
          aria-label={`Toggle frame ${frame.angle.toFixed(1)}°`}
        />
      </div>
    </div>
  );
});
