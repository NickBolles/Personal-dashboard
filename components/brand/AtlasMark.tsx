import { useId } from "react";
import artwork from "@/lib/brand-artwork.json";

/**
 * Bearing: an open A with a curved support holding a small sky. Original Atlas artwork.
 * Decorative; the containing link/button supplies its accessible name. Geometry is shared
 * with the local SVG/PNG export generator (scripts/generate-icons.mjs).
 *
 * - tone="current" (default): one colour, inherited. Use it on the Tide orb and in buttons.
 * - tone="tide": the pine-to-sea gradient, themed through --mark-1..3.
 * - alive: the core dot is an eye that blinks and glances now and then. Calm, never a loop
 *   you notice; prefers-reduced-motion keeps it still. It says nothing about system activity.
 */
export function AtlasMark({ className, tone = "current", alive = false }: { className?: string; tone?: "current" | "tide"; alive?: boolean }) {
  const id = `atlas-tide-${useId().replace(/:/g, "")}`;
  const paint = tone === "tide" ? `url(#${id})` : "currentColor";
  const [x1, y1] = artwork.tide.from;
  const [x2, y2] = artwork.tide.to;
  return (
    <svg
      viewBox={artwork.viewBox}
      className={className}
      aria-hidden="true"
      focusable="false"
      data-atlas-mark="bearing"
      data-tone={tone}
      data-alive={alive ? "" : undefined}
    >
      {tone === "tide" ? (
        <defs>
          <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={x1} y1={y1} x2={x2} y2={y2}>
            {artwork.tide.offsets.map((offset, i) => (
              <stop key={offset} offset={offset} style={{ stopColor: `var(--mark-${i + 1}, ${artwork.tide.stops[i]})` }} />
            ))}
          </linearGradient>
        </defs>
      ) : null}
      {artwork.paths.map((d) => (
        <path key={d} d={d} fill="none" stroke={paint} strokeWidth={artwork.strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      ))}
      <g className={alive ? "atlas-eye-gaze" : undefined}>
        <circle {...artwork.core} fill={paint} className={alive ? "atlas-eye-blink" : undefined} />
      </g>
    </svg>
  );
}
