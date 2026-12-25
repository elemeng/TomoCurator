"use client";

import { forwardRef } from "react";

interface SlimCheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  "aria-label": string;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Lightweight native checkbox for dense grids (hundreds of frame thumbnails).
 * Renders a single <input type="checkbox"> with ARC tokens; no Motion/Radix
 * per-item overhead, so large tilt-series projects stay GC-friendly in
 * Firefox. Correct keyboard and screen-reader behaviour comes for free.
 */
export const SlimCheckbox = forwardRef<HTMLInputElement, SlimCheckboxProps>(
  function SlimCheckbox({ checked, onCheckedChange, className, style, ...props }, ref) {
    return (
      <input
        ref={ref}
        type="checkbox"
        checked={checked}
        onChange={(e) => {
          e.stopPropagation();
          onCheckedChange(e.target.checked);
        }}
        onClick={(e) => e.stopPropagation()}
        className={
          "m-0 size-[18px] shrink-0 cursor-pointer appearance-none rounded-[5px] border border-[var(--border-strong)] bg-[var(--surface)] align-middle transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] checked:border-[var(--control-on)] checked:bg-[var(--control-on)] " +
          "checked:bg-[url('data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 18 18%27%3E%3Cpath d=%27M4.25 9.25 7.25 12.25 13.75 5.75%27 fill=%27none%27 stroke=%27var(--control-glyph)%27 stroke-width=%271.75%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27/%3E%3C/svg%3E')] checked:bg-contain checked:bg-center checked:bg-no-repeat " +
          (className ?? "")
        }
        style={style}
        {...props}
      />
    );
  },
);
