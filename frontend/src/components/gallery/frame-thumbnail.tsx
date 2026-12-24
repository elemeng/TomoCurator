"use client";

import { useCallback, useSyncExternalStore } from "react";
import { getPreviewEntry, previewStoreKey, subscribePreviews } from "@/lib/cache";
import type { Frame } from "@/lib/types";
import { Checkbox } from "@/components/ui/checkbox";

interface FrameThumbnailProps {
  tsId: string;
  frame: Frame;
  isSelected: boolean;
  thumbSize: number;
  bin: number;
  deleted?: boolean;
  onToggle: () => void;
}

export function FrameThumbnail({
  tsId,
  frame,
  isSelected,
  thumbSize,
  bin,
  deleted,
  onToggle,
}: FrameThumbnailProps) {
  const key = previewStoreKey(tsId, frame.zIndex, bin);
  const entry = useSyncExternalStore(
    subscribePreviews,
    () => getPreviewEntry(key),
    () => getPreviewEntry(key),
  );

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onToggle();
    },
    [onToggle],
  );

  // Placeholder SVG for unloaded frames
  const placeholderSvg =
    `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' fill='%23e5e7eb'/%3E%3Ctext x='50' y='50' text-anchor='middle' dominant-baseline='middle' font-size='12'%3E${
      frame.angle.toFixed(1)
    }°%3C/text%3E%3C/svg%3E`;

  let content;
  if (entry.status === "error") {
    content = (
      <div
        className="flex h-full w-full items-center justify-center overflow-hidden bg-destructive/10 p-1 text-center text-[10px] leading-tight text-destructive"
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
        className="h-full w-full object-contain"
      />
    );
  } else {
    content = (
      <div className="flex h-full w-full items-center justify-center bg-muted">
        <img
          src={placeholderSvg}
          alt={`${frame.angle.toFixed(1)}°`}
          className="h-full w-full object-contain opacity-60"
        />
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
        className={`p-1 ${deleted ? "rounded-md border-2 border-dashed border-pink-400" : ""}`}
        style={{ width: thumbSize, height: thumbSize }}
      >
        {content}
      </figure>
      <div className="flex items-center gap-2 px-2 py-1">
        <span className="text-xs font-medium">{frame.angle.toFixed(1)}°</span>
        <Checkbox
          checked={isSelected}
          onCheckedChange={onToggle}
          className={`h-3 w-3 ${deleted ? "accent-pink-500" : ""}`}
        />
      </div>
    </div>
  );
}
