import { useState } from "react";
import { fmtInt } from "./Num";

/**
 * 14 or 30 tiny daily bars (2px gap, radius 1, 24px tall). Zero days are 2px --ghost stubs,
 * so sparse and all-zero data read honestly. Replaces the old line sparkline entirely.
 */
export function MiniBars({ values, labels, height = 24, color = "var(--muted)", className = "", label }: {
  values: number[]; labels?: string[]; height?: number; color?: string; className?: string; label?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(0, ...values);
  const n = values.length || 1;
  const total = values.reduce((a, b) => a + b, 0);
  return (
    <div className={`relative w-full ${className}`} style={{ height }} role="img" aria-label={label ?? `${fmtInt(total)} over ${values.length} days`}>
      <div className="absolute inset-0 grid items-end" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))`, columnGap: 2 }} onMouseLeave={() => setHover(null)}>
        {values.map((v, i) => {
          const h = v > 0 && max > 0 ? Math.max(3, Math.round((v / max) * height)) : 2;
          return (
            <span key={i} className="block h-full relative" onMouseEnter={() => setHover(i)}>
              <span
                className="absolute left-0 right-0 bottom-0 grow-bar"
                style={{
                  height: h, borderRadius: 1,
                  background: v > 0 ? color : "var(--ghost)",
                  opacity: hover == null || hover === i ? 1 : 0.45,
                  animationDelay: `${Math.min(i, 30) * 12}ms`,
                  transition: "opacity var(--t-fast) var(--ease)",
                }}
              />
            </span>
          );
        })}
      </div>
      {hover != null && (
        <span
          className="absolute -top-[22px] pointer-events-none whitespace-nowrap mono text-[11px] text-fg-2 pop-in"
          style={{ left: `${((hover + 0.5) / n) * 100}%`, transform: `translateX(${hover > n * 0.7 ? "-100%" : hover < n * 0.3 ? "0" : "-50%"})` }}
        >
          {labels?.[hover] ? <span className="text-faint">{labels[hover]} </span> : null}{fmtInt(values[hover])}
        </span>
      )}
    </div>
  );
}
