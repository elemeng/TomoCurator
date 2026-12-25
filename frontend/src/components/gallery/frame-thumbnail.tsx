"use client";

import { memo, useCallback, useSyncExternalStore } from "react";
import {
  getPreviewEntry,
  previewStoreKey,
  subscribePreviewKey,
} from "@/lib/cache";
import {
  setFrameSelection as setFrameSelectionStore,
  useFrameSelection,
} from "@/lib/selection";
import type { Frame } from "@/lib/types";
import { SlimCheckbox } from "@/components/ui/slim-checkbox";

interface FrameThumbnailProps {
  tsId: string;
  mdocPath: string;
  frame: Frame;
  thumbSize: number;
  bin: number;
  deleted?: boolean;
}

function FrameThumbnailImpl({
  tsId,
  mdocPath,
  frame,
  thumbSize,
  bin,
  deleted,
}: FrameThumbnailProps) {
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

  // Subscribes to this single frame's selection only, so toggling one
  // thumbnail does not re-render the other frames, cards or toolbar.
  const isSelected = useFrameSelection(mdocPath, frame.zIndex, frame.selected);

  const toggle = useCallback(() => {
    setFrameSelectionStore(mdocPath, frame.zIndex, !isSelected);
  }, [mdocPath, frame.zIndex, isSelected]);

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      toggle();
    },
    [toggle],
  );

  let content;
  if (entry.status === "error") {
    content = (
      <div
        className="flex h-full w-full items-center justify-center overflow-hidden bg-[color-mix(in_oklab,var(--danger)_12%,var(--surface))] p-[var(--space-1)] text-center text-[10px] leading-tight text-[var(--danger)]"
        title={entry.message}
      >
        {entry.message}
      </div>
    );
  } else if (entry.status === "ready") {
    content = (
      <img
        src={entry.url}
        alt={`${frame.angle.toFixed(1)}°`}
        loading="lazy"
        decoding="async"
        className="h-full w-full object-contain"
      />
    );
  } else {
    content = (
      <div className="flex h-full w-full items-center justify-center bg-[var(--surface-muted)] text-[length:var(--text-xs)] text-[var(--text-muted)]">
        {frame.angle.toFixed(1)}°
      </div>
    );
  }

  return (
    <div
      className={`inline-flex cursor-pointer flex-col items-center ${
        deleted ? "opacity-75" : ""
      }`}
      onClick={handleClick}
    >
      <figure
        className={`p-[var(--space-1)] ${
          deleted
            ? "rounded-[var(--radius-sm)] border-2 border-dashed border-[var(--tone-rose)]"
            : ""
        }`}
        style={{ width: thumbSize, height: thumbSize }}
      >
        {content}
      </figure>
      <div className="flex items-center gap-[var(--space-1)] px-[var(--space-1)]">
        <span className="text-[length:var(--text-xs)] font-medium tabular-nums text-[var(--text-secondary)]">
          {frame.angle.toFixed(1)}°
        </span>
        <SlimCheckbox
          checked={isSelected}
          onCheckedChange={() => toggle()}
          aria-label={`Toggle frame ${frame.angle.toFixed(1)}°`}
          className="size-[18px]"
        />
      </div>
    </div>
  );
}

/** Memoized so a parent re-render (e.g. loading progress) skips unchanged frames. */
export const FrameThumbnail = memo(FrameThumbnailImpl);
