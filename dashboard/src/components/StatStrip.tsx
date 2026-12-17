import type { CSSProperties, ReactNode } from "react";
import { Info } from "@phosphor-icons/react";
import { MiniBars } from "./MiniBars";
import { Skeleton } from "./Feedback";
import { fmtRatio } from "./Num";

export interface StatItem {
  key?: string;
  label: ReactNode;
  /** formula shown verbatim in the ⓘ tooltip, e.g. "bounced ÷ sent" */
  info?: string;
  /** the big value (already formatted, rendered mono 28px) */
  value: ReactNode;
  /** the count next to the rate (mono 13px muted) */
  count?: ReactNode;
  /** the line under the value: a <Delta/>, "awaiting events", "12 of 20 needed"… */
  caption?: ReactNode;
  /** grey the value (threshold not armed yet / pending) */
  muted?: boolean;
  bars?: number[];
  barLabels?: string[];
  barColor?: string;
  /** threshold marker for bounce / complaint: ratios 0..1 */
  threshold?: { value: number | null; limit: number; label?: string };
}

function ThresholdMarker({ value, limit, label }: { value: number | null; limit: number; label?: string }) {
  const full = limit * 2;
  const v = value ?? 0;
  const p = full > 0 ? Math.min(100, (v / full) * 100) : 0;
  const tone = v >= limit ? "var(--danger)" : v >= limit / 2 ? "var(--warn)" : "var(--accent)";
  return (
    <div className="mt-2" title={label ?? `limit ${fmtRatio(limit)}`}>
      <div className="relative h-[2px] rounded-full" style={{ background: "var(--line)" }}>
        {value != null && <i className="absolute left-0 top-0 bottom-0 rounded-full" style={{ width: `${p}%`, background: tone, transition: "width var(--t-slow) var(--ease)" }} />}
        <i className="absolute top-[-3px] h-[8px] w-px" style={{ left: "50%", background: "var(--fg-2)" }} />
      </div>
      <div className="relative h-[16px] mt-1"><span className="absolute left-1/2 -translate-x-1/2 text-[11px] text-faint whitespace-nowrap">limit <span className="mono">{fmtRatio(limit)}</span></span></div>
    </div>
  );
}

/**
 * One flat row, no card borders, uneven tracks: 1.5fr then N-1 × 1fr (N = 4 or 5, never 3).
 * Below 768px: 2 columns with the first cell spanning both.
 */
export function StatStrip({ items, className = "" }: { items: StatItem[]; className?: string }) {
  const n = items.length;
  const cols = `1.5fr repeat(${Math.max(1, n - 1)}, minmax(0, 1fr))`;
  return (
    <div className={`pad ${className}`}>
      <div className="grid grid-cols-2 gap-x-8 gap-y-6 md:[grid-template-columns:var(--cols)]" style={{ ["--cols" as string]: cols } as CSSProperties}>
        {items.map((it, i) => (
          <div key={it.key ?? i} className={`min-w-0 reveal ${i === 0 ? "col-span-2 md:col-span-1" : ""}`} style={{ ["--i" as string]: i }}>
            <div className="eyebrow flex items-center gap-1 truncate">
              {it.label}
              {it.info && <span title={it.info} className="text-faint inline-flex"><Info size={11} /></span>}
            </div>
            <div className="mt-1 flex items-baseline gap-2 min-w-0">
              <span className="metric truncate" style={it.muted ? { color: "var(--muted)" } : undefined}>{it.value}</span>
              {it.count != null && <span className="mono text-[13px] text-muted truncate">{it.count}</span>}
            </div>
            {it.caption && <div className="mt-1 text-[12px] text-faint min-h-[16px]">{it.caption}</div>}
            {it.threshold && <ThresholdMarker {...it.threshold} />}
            {it.bars && <div className="mt-3"><MiniBars values={it.bars} labels={it.barLabels} color={it.barColor} /></div>}
          </div>
        ))}
      </div>
    </div>
  );
}

StatStrip.Skeleton = function StatStripSkeleton({ n = 5, bars = true }: { n?: number; bars?: boolean }) {
  const cols = `1.5fr repeat(${Math.max(1, n - 1)}, minmax(0, 1fr))`;
  return (
    <div className="pad" aria-busy="true" aria-label="Loading stats">
      <div className="grid grid-cols-2 gap-x-8 gap-y-6 md:[grid-template-columns:var(--cols)]" style={{ ["--cols" as string]: cols } as CSSProperties}>
        {Array.from({ length: n }).map((_, i) => (
          <div key={i} className={i === 0 ? "col-span-2 md:col-span-1" : ""}>
            <Skeleton w={72} h={11} i={i} />
            <Skeleton w={i === 0 ? 120 : 88} h={28} className="mt-2" i={i} />
            <Skeleton w={96} h={12} className="mt-2" i={i} />
            {bars && <Skeleton h={24} className="mt-3 w-full" i={i} />}
          </div>
        ))}
      </div>
    </div>
  );
};
