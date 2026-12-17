import type { CSSProperties, ReactNode } from "react";
import { ArrowDown, ArrowUp } from "@phosphor-icons/react";

/* Rule 9: every number is mono. <Num> is the only way numbers get into sans text. */

export type NumFormat = "int" | "compact" | "pct" | "ratio" | "bytes" | "duration" | "raw";

const intFmt = new Intl.NumberFormat("en-US");
const compactFmt = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export function fmtInt(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return intFmt.format(Math.round(n));
}
export function fmtCompact(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return Math.abs(n) < 10000 ? intFmt.format(Math.round(n)) : compactFmt.format(n);
}
/** `value` is already a percentage (12.5 → "12.5%"). */
export function fmtPct(value: number | null | undefined, digits?: number): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const d = digits ?? (value === 0 || Math.abs(value) >= 10 ? 1 : Math.abs(value) >= 1 ? 1 : 2);
  return value.toFixed(d) + "%";
}
/** `value` is a 0..1 ratio (0.125 → "12.5%"). */
export function fmtRatio(value: number | null | undefined, digits?: number): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return fmtPct(value * 100, digits);
}
/** n ÷ d as a percentage, "—" when d is 0. */
export function fmtRate(n: number, d: number, digits?: number): string {
  if (!d) return "—";
  return fmtPct((n / d) * 100, digits);
}
export function fmtBytes(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
export function fmtDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60 ? `${m % 60}m` : ""}`.trim();
  return `${Math.round(h / 24)}d`;
}

export function formatNum(value: number | null | undefined, format: NumFormat = "int", digits?: number): string {
  switch (format) {
    case "compact": return fmtCompact(value);
    case "pct": return fmtPct(value, digits);
    case "ratio": return fmtRatio(value, digits);
    case "bytes": return fmtBytes(value);
    case "duration": return fmtDuration(value);
    case "raw": return value == null ? "—" : String(value);
    default: return fmtInt(value);
  }
}

/**
 * Mono number. `<Num value={533} />` → "533"; `<Num value={0.031} format="ratio" />` → "3.1%".
 * With children it just wraps them: `<Num>D3</Num>`.
 */
export function Num({ value, format = "int", digits, className = "", style, title, children }: {
  value?: number | null; format?: NumFormat; digits?: number; className?: string; style?: CSSProperties; title?: string; children?: ReactNode;
}) {
  return (
    <span className={`mono ${className}`} style={style} title={title}>
      {children ?? formatNum(value, format, digits)}
    </span>
  );
}

/**
 * Inline change vs the previous period. Renders nothing when there is no prior period.
 * `value` is a percentage change; `good` decides the tone (accent good, danger bad).
 */
export function Delta({ value, good, suffix = "", className = "" }: { value: number | null | undefined; good?: boolean; suffix?: ReactNode; className?: string }) {
  if (value == null || !Number.isFinite(value)) return null;
  const up = value > 0;
  const flat = value === 0;
  const tone = flat ? "var(--faint)" : (good ?? up) ? "var(--ok)" : "var(--danger)";
  const I = up ? ArrowUp : ArrowDown;
  return (
    <span className={`mono inline-flex items-center gap-[3px] text-[12px] ${className}`} style={{ color: tone }}>
      {!flat && <I size={10} weight="bold" aria-hidden />}
      {fmtPct(Math.abs(value))}
      {suffix && <span className="text-faint font-sans">{suffix}</span>}
    </span>
  );
}

/** Percentage change between two period totals, null when there is no previous data. */
export function change(cur: number, prev: number): number | null {
  if (!prev) return null;
  return ((cur - prev) / prev) * 100;
}
