"use client";

/**
 * CryoET Gallery logo mark: a tilt series of single-slice tomogram frames
 * fanned around a hinge (negative tilts → central 0° → positive tilts),
 * rotated clockwise 90° so the fan opens to the right.
 * Uses ARC UI tokens only.
 */
export function Logo({ className }: { className?: string }) {
  return (
    <span
      className={
        "relative inline-flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-muted)]" +
        (className ? ` ${className}` : "")
      }
      aria-hidden="true"
    >
      <svg viewBox="0 0 28 28" fill="none" className="size-6" role="presentation">
        <g transform="rotate(90 14 14)">
          {/* Fanned tilt frames, back to front */}
          <g transform="rotate(-56 14 23)">
            <rect
              x="10.4"
              y="4.6"
              width="7.2"
              height="18"
              rx="1.8"
              fill="var(--link-accent)"
              opacity="0.18"
            />
          </g>
          <g transform="rotate(-28 14 23)">
            <rect
              x="10.4"
              y="4.6"
              width="7.2"
              height="18"
              rx="1.8"
              fill="var(--link-accent)"
              opacity="0.38"
            />
          </g>
          <g transform="rotate(28 14 23)">
            <rect
              x="10.4"
              y="4.6"
              width="7.2"
              height="18"
              rx="1.8"
              fill="var(--link-accent)"
              opacity="0.38"
            />
          </g>
          <g transform="rotate(56 14 23)">
            <rect
              x="10.4"
              y="4.6"
              width="7.2"
              height="18"
              rx="1.8"
              fill="var(--link-accent)"
              opacity="0.18"
            />
          </g>
          {/* Central 0° slice */}
          <rect
            x="10.4"
            y="4.6"
            width="7.2"
            height="18"
            rx="1.8"
            fill="var(--surface)"
            stroke="var(--link-accent)"
            strokeWidth="1.5"
          />
          {/* Tomogram density spot on the central slice */}
          <circle cx="14" cy="11" r="1.7" fill="var(--link-accent)" />
          <rect
            x="13"
            y="14.5"
            width="2"
            height="4.6"
            rx="1"
            fill="var(--link-accent)"
            opacity="0.55"
          />
        </g>
      </svg>
    </span>
  );
}
