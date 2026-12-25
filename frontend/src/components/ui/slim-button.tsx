"use client";

import { forwardRef } from "react";

interface SlimButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "secondary" | "ghost" | "primary";
  size?: "sm" | "md";
}

const VARIANTS: Record<string, string> = {
  secondary:
    "border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-muted)]",
  ghost:
    "border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--foreground)]",
  primary:
    "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-foreground)] hover:opacity-90",
};

const SIZES: Record<string, string> = {
  sm: "h-7 rounded-[var(--radius-control)] px-2 text-[length:var(--text-xs)]",
  md: "h-8 rounded-[var(--radius-control)] px-2.5 text-[length:var(--text-sm)]",
};

/**
 * Lightweight native button for repeated controls (one per tilt-series card,
 * frame grid items). Same look as the ARC Button, but without Motion /
 * AnimatePresence overhead — with dozens of tilt series × tens of frames the
 * per-instance observers and springs dominate mount time and GC in Firefox.
 */
export const SlimButton = forwardRef<HTMLButtonElement, SlimButtonProps>(
  function SlimButton(
    { variant = "secondary", size = "sm", className, type = "button", ...props },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type={type}
        className={
          `inline-flex shrink-0 cursor-pointer items-center justify-center gap-[var(--space-1)] border font-medium whitespace-nowrap transition-colors select-none outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50 ` +
          `${VARIANTS[variant]} ${SIZES[size]} ` +
          (className ?? "")
        }
        {...props}
      />
    );
  },
);
