"use client";

import { memo, useCallback, useMemo } from "react";
import {
  clearTsSelections,
  getFrameSelection,
  setBatchSelection,
  useSelectedCount,
} from "@/lib/selection";
import type { Frame, TiltSeries } from "@/lib/types";
import { Badge } from "@/components/arc/badge/badge";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { Icon } from "@/components/arc/lib/icons";
import { SlimButton } from "@/components/ui/slim-button";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
} from "@hugeicons/core-free-icons";
import { FrameThumbnail } from "./frame-thumbnail";
import { sortFrames } from "@/lib/frames";

interface TiltSeriesCardProps {
  ts: TiltSeries;
  isExpanded: boolean;
  isSelected: boolean;
  thumbSize: number;
  bin: number;
  sortBy: "angle" | "time";
  showDeleted: boolean;
  deletedFrames: Frame[];
  onToggle: (tsId: string) => void;
  onToggleSelection: (tsId: string) => void;
}

function TiltSeriesCardImpl({
  ts,
  isExpanded,
  isSelected,
  thumbSize,
  bin,
  sortBy,
  showDeleted,
  deletedFrames,
  onToggle,
  onToggleSelection,
}: TiltSeriesCardProps) {
  const onSelectAll = useCallback(
    (select: boolean) => {
      const map = new Map<number, boolean>();
      for (const frame of ts.frames) map.set(frame.zIndex, select);
      setBatchSelection(ts.mdocPath, map);
    },
    [ts.frames, ts.mdocPath],
  );

  const onInvert = useCallback(() => {
    const map = new Map<number, boolean>();
    for (const frame of ts.frames) {
      const current = getFrameSelection(
        ts.mdocPath,
        frame.zIndex,
        frame.selected,
      );
      map.set(frame.zIndex, !current);
    }
    setBatchSelection(ts.mdocPath, map);
  }, [ts.frames, ts.mdocPath]);

  const onReset = useCallback(() => {
    clearTsSelections(ts.mdocPath);
  }, [ts.mdocPath]);

  // Sort frames based on the current sort mode
  const sortedFrames = useMemo(
    () => sortFrames(ts.frames, sortBy),
    [ts.frames, sortBy],
  );

  // Only this series' own selection changes re-render the card.
  const selectedCount = useSelectedCount(ts);

  const hasDeleted = deletedFrames.length > 0;

  return (
    <section className="overflow-hidden rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)]">
      {/* Header */}
      <div className="p-[var(--space-4)]">
        <div className="flex items-center justify-between gap-[var(--space-3)]">
          <div className="flex min-w-0 items-center gap-[var(--space-3)]">
            <Checkbox
              checked={isSelected}
              onCheckedChange={() => onToggleSelection(ts.id)}
              aria-label={`Select ${ts.id}`}
            />
            <SlimButton
              variant="ghost"
              onClick={() => onToggle(ts.id)}
              aria-label={isExpanded ? `Collapse ${ts.id}` : `Expand ${ts.id}`}
              aria-expanded={isExpanded}
              className="size-7 px-0"
            >
              <Icon
                icon={isExpanded ? ArrowDown01Icon : ArrowRight01Icon}
                size={16}
              />
            </SlimButton>
            <div className="min-w-0">
              <h2 className="v2-heading truncate text-[var(--foreground)]">
                {ts.id}
              </h2>
              <p className="v2-caption truncate text-[var(--text-muted)]">
                {ts.frames.length} frames | {ts.angleRange[0]}° →{" "}
                {ts.angleRange[1]}°
                {hasDeleted && (
                  <span className="ml-[var(--space-2)] text-[var(--danger)]">
                    ({deletedFrames.length} deleted)
                  </span>
                )}
              </p>
            </div>
          </div>
          <Badge tone="info" variant="outline" size="sm">
            {selectedCount} / {ts.frames.length}
          </Badge>
        </div>

        {/* Expanded controls */}
        {isExpanded && (
          <div className="mt-[var(--space-3)] flex items-center justify-end gap-[var(--space-3)]">
            <div className="flex gap-[var(--space-2)]">
              <SlimButton variant="secondary" onClick={() => onSelectAll(true)}>
                All
              </SlimButton>
              <SlimButton variant="secondary" onClick={onInvert}>
                Invert
              </SlimButton>
              <SlimButton variant="ghost" onClick={onReset}>
                Reset
              </SlimButton>
            </div>
          </div>
        )}
      </div>

      {/* Frames Grid */}
      {isExpanded && (
        <div className="px-[var(--space-4)] pb-[var(--space-4)]">
          <div
            className="grid gap-[var(--space-2)] [content-visibility:auto] [contain-intrinsic-size:auto_160px]"
            style={{
              gridTemplateColumns:
                `repeat(auto-fill, minmax(${thumbSize}px, 1fr))`,
            }}
          >
            {sortedFrames.map((frame) => (
              <FrameThumbnail
                key={`${frame.zIndex}_bin${bin}`}
                tsId={ts.id}
                mdocPath={ts.mdocPath}
                frame={frame}
                bin={bin}
                thumbSize={thumbSize}
              />
            ))}
          </div>

          {/* Deleted Frames Section */}
          {showDeleted && hasDeleted && (
            <div className="mt-[var(--space-4)]">
              <div className="mb-[var(--space-2)] flex items-center gap-[var(--space-2)]">
                <div className="h-px flex-1 bg-[var(--border)]" />
                <span className="text-[length:var(--text-xs)] font-medium text-[var(--tone-rose)]">
                  Deleted Frames — check to restore on next save
                </span>
                <div className="h-px flex-1 bg-[var(--border)]" />
              </div>
              <div
                className="grid gap-[var(--space-2)]"
                style={{
                  gridTemplateColumns:
                    `repeat(auto-fill, minmax(${thumbSize}px, 1fr))`,
                }}
              >
                {deletedFrames.map((frame) => (
                  <FrameThumbnail
                    key={`deleted_${frame.zIndex}_bin${bin}`}
                    tsId={ts.id}
                    mdocPath={ts.mdocPath}
                    frame={frame}
                    bin={bin}
                    thumbSize={thumbSize}
                    deleted={true}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** Memoized: progress updates in the gallery skip unchanged cards. */
export const TiltSeriesCard = memo(TiltSeriesCardImpl);
