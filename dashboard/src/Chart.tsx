import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Pause } from "@phosphor-icons/react";
import type { HealthLevel, RampDay, RampProjection, Stats } from "./api";
import { Skeleton } from "./components/Feedback";
import { fmtCompact, fmtInt, fmtRatio } from "./components/Num";

/* Hand-rolled SVG charts (DESIGN_SPEC §4.8). No plot box, dashed 3-level grid, y axis on the right,
   mono 11px ticks, Resend-style tooltip with a 3px coloured left bar per series. */

/* ---------- helpers ---------- */

export function lastDays(n: number): string[] {
  const out: string[] = [];
  const now = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}
export function niceMax(v: number) {
  if (v <= 4) return 4;
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * pow >= v) return m * pow;
  return v;
}
/** "Dec 2" from "2026-12-02" (UTC day). */
export function dayLabel(day: string) {
  const d = new Date(day + "T00:00:00Z");
  return isNaN(d.getTime()) ? day : d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function useWidth(fallback = 720) {
  // Callback ref: the chart swaps between its empty-state div and the svg wrapper, so re-observe whichever is mounted.
  // Width starts at 0 and is measured before paint; charts draw nothing until it is known.
  const [w, setW] = useState(0);
  const roRef = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    roRef.current?.disconnect();
    roRef.current = null;
    if (!el) return;
    if (typeof ResizeObserver === "undefined") { setW(Math.max(240, el.clientWidth || fallback)); return; }
    setW(Math.max(240, Math.floor(el.clientWidth)));
    const ro = new ResizeObserver(([e]) => e && setW(Math.max(240, Math.floor(e.contentRect.width))));
    ro.observe(el);
    roRef.current = ro;
  }, [fallback]);
  return { ref, w };
}

export interface TipRow { color: string; label: string; value: ReactNode; hatch?: boolean }

export function ChartTooltip({ title, rows, left, top = 0, width = 184 }: { title: ReactNode; rows: TipRow[]; left: number; top?: number; width?: number }) {
  return (
    <div
      className="absolute pointer-events-none pop-in rounded-[8px] border border-line bg-raised px-3 py-2 text-[12px] z-10"
      style={{ left, top, width, boxShadow: "var(--shadow-pop)" }}
    >
      <div className="mono text-faint mb-1">{title}</div>
      {rows.map((r) => (
        <div key={r.label} className="flex items-center justify-between gap-3 leading-[20px]">
          <span className="flex items-center gap-2 text-muted min-w-0">
            <i className={`inline-block w-[3px] h-[12px] rounded-[1px] flex-none ${r.hatch ? "hatch-danger" : ""}`} style={{ background: r.hatch ? undefined : r.color }} />
            <span className="truncate">{r.label}</span>
          </span>
          <span className="mono text-fg">{r.value}</span>
        </div>
      ))}
    </div>
  );
}

function HatchDefs({ id }: { id: string }) {
  return (
    <defs>
      <pattern id={id} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="4" height="4" fill="var(--danger)" opacity="0.25" />
        <line x1="0" y1="0" x2="0" y2="4" stroke="var(--danger)" strokeWidth="2" opacity="0.7" />
      </pattern>
      <pattern id={`${id}-warn`} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="4" stroke="var(--warn)" strokeWidth="1.5" opacity="0.6" />
      </pattern>
    </defs>
  );
}

/* ---------- VolumeChart ---------- */

export interface VolumePoint { day: string; sent: number; delivered: number; bounced: number; complained: number }

/**
 * Daily stacked bars: undelivered sent (--st-sent 28%), delivered (accent 85%), bounced (danger),
 * complained (danger 50% + hatch). Height 200. An empty range collapses to a 56px sentence.
 */
export function VolumeChart({ stats, days = 14, series, height = 200 }: { stats?: Stats; days?: number; series?: VolumePoint[]; height?: number }) {
  const { ref, w } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const hatch = useMemo(() => `hatch-${Math.random().toString(36).slice(2, 8)}`, []);

  const pts: VolumePoint[] = useMemo(() => {
    if (series) return series;
    const byDay = new Map((stats?.series ?? []).map((r) => [r.day, r]));
    return lastDays(days).map((day) => {
      const r = byDay.get(day);
      return { day, sent: r?.sent ?? 0, delivered: r?.delivered ?? 0, bounced: (r?.bounced ?? 0) + (r?.failed ?? 0), complained: r?.complained ?? 0 };
    });
  }, [stats, days, series]);

  const empty = pts.every((p) => p.sent + p.delivered + p.bounced + p.complained === 0);
  if (empty) {
    return (
      <div ref={ref} className="h-[56px] flex items-center border-y border-line text-[13px] text-muted fade-in">
        No sends between <span className="mono text-fg-2 mx-1">{dayLabel(pts[0]?.day ?? "")}</span> and <span className="mono text-fg-2 ml-1">{dayLabel(pts[pts.length - 1]?.day ?? "")}</span>.
      </div>
    );
  }

  const H = height, m = { l: 0, r: 36, t: 8, b: 24 };
  const iw = w - m.l - m.r, ih = H - m.t - m.b;
  const total = (p: VolumePoint) => Math.max(p.sent, p.delivered + p.bounced + p.complained);
  const max = niceMax(Math.max(1, ...pts.map(total)));
  const band = iw / pts.length;
  const bw = Math.max(3, Math.min(40, band - 4));
  const x = (i: number) => m.l + band * i + (band - bw) / 2;
  const y = (v: number) => m.t + ih - (v / max) * ih;
  const ticks = [0, max / 2, max];
  const labelEvery = Math.ceil(pts.length / Math.max(2, Math.floor(iw / 56)));

  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(Math.min(pts.length - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * pts.length))));
  };
  const hp = hover != null ? pts[hover] : null;
  const tipW = 184;
  const tipLeft = hover != null ? Math.min(w - tipW - 4, Math.max(0, x(hover) + bw / 2 - tipW / 2)) : 0;

  return (
    <div ref={ref} className="relative select-none">
      {w > 0 ? (<svg width={w} height={H} role="img" aria-label={`Email volume, ${pts.length} days`} className="block overflow-visible">
        <HatchDefs id={hatch} />
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={m.l} x2={w - m.r + 4} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeDasharray={i === 0 ? undefined : "3 4"} />
            <text x={w} y={y(t) + 3.5} textAnchor="end" className="mono" fontSize="11" fill="var(--faint)">{fmtCompact(t)}</text>
          </g>
        ))}
        {pts.map((p, i) => {
          const del = p.delivered, b = p.bounced, c = p.complained;
          const rest = Math.max(0, total(p) - del - b - c);
          const segs: { v: number; fill: string; op?: number }[] = [
            { v: rest, fill: "var(--st-sent)", op: 0.28 },
            { v: del, fill: "var(--chart-orange)", op: 0.85 },
            { v: b, fill: "var(--danger)" },
            { v: c, fill: `url(#${hatch})` },
          ];
          let acc = 0;
          const dim = hover != null && hover !== i ? 0.5 : 1;
          return (
            <g key={p.day} className="grow-bar" style={{ animationDelay: `${Math.min(i, 30) * 12}ms`, opacity: dim, transition: "opacity var(--t-fast) var(--ease)" }}>
              {segs.map((s, si) => {
                if (s.v <= 0) return null;
                const y0 = y(acc + s.v), hgt = y(acc) - y(acc + s.v);
                acc += s.v;
                return <rect key={si} x={x(i)} y={y0} width={bw} height={Math.max(1, hgt)} fill={s.fill} opacity={s.op} />;
              })}
              {total(p) === 0 && <rect x={x(i)} y={y(0) - 2} width={bw} height={2} fill="var(--ghost)" />}
            </g>
          );
        })}
        {pts.map((p, i) => (i % labelEvery === (pts.length - 1) % labelEvery ? (
          <text key={p.day} x={x(i) + bw / 2} y={H - 6} textAnchor="middle" className="mono" fontSize="11" fill={hover === i ? "var(--fg)" : "var(--faint)"}>{dayLabel(p.day)}</text>
        ) : null))}
        {hover != null && <line x1={x(hover) + bw / 2} x2={x(hover) + bw / 2} y1={m.t} y2={y(0)} stroke="var(--line-strong)" />}
        <rect x={m.l} y={0} width={iw} height={H - m.b} fill="transparent" onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(null)} style={{ touchAction: "pan-y" }} />
      </svg>) : <div style={{ height: H }} />}
      {hp && (
        <ChartTooltip
          title={dayLabel(hp.day)} left={tipLeft} width={tipW}
          rows={[
            { color: "var(--st-sent)", label: "Sent", value: fmtInt(hp.sent) },
            { color: "var(--chart-orange)", label: "Delivered", value: fmtInt(hp.delivered) },
            { color: "var(--danger)", label: "Bounced", value: fmtInt(hp.bounced) },
            { color: "var(--danger)", label: "Complained", value: fmtInt(hp.complained), hatch: true },
          ]}
        />
      )}
    </div>
  );
}

export function Legend({ items }: { items?: { label: string; color?: string; hatch?: boolean; opacity?: number }[] }) {
  const list = items ?? [
    { label: "Sent", color: "var(--st-sent)", opacity: 0.4 },
    { label: "Delivered", color: "var(--chart-orange)", opacity: 0.85 },
    { label: "Bounced", color: "var(--danger)" },
    { label: "Complained", hatch: true },
  ];
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      {list.map((it) => (
        <span key={it.label} className="flex items-center gap-[6px] text-[12px] text-muted">
          <i className={`inline-block w-[8px] h-[8px] rounded-[2px] ${it.hatch ? "hatch-danger" : ""}`} style={{ background: it.hatch ? undefined : it.color, opacity: it.opacity }} />
          {it.label}
        </span>
      ))}
    </div>
  );
}

/* ---------- AreaChart ---------- */

/**
 * Single-series area (audience growth, rates over time). Linear interpolation, accent line + 14%
 * fill. With fewer than 3 non-zero points it draws bars instead of an invented curve.
 */
export function AreaChart({ points, height = 160, label = "Series", format = fmtInt, color = "var(--accent)" }: {
  points: { day: string; value: number }[]; height?: number; label?: string; format?: (n: number) => string; color?: string;
}) {
  const { ref, w } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const nonZero = points.filter((p) => p.value > 0).length;
  if (!points.length || nonZero === 0) {
    return <div ref={ref} className="h-[56px] flex items-center border-y border-line text-[13px] text-muted">No data in this range yet.</div>;
  }
  const H = height, m = { l: 0, r: 36, t: 8, b: 24 };
  const iw = w - m.l - m.r, ih = H - m.t - m.b;
  const max = niceMax(Math.max(1, ...points.map((p) => p.value)));
  const n = points.length;
  const x = (i: number) => m.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v: number) => m.t + ih - (v / max) * ih;
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const area = `${line} L${x(n - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z`;
  const ticks = [0, max / 2, max];
  const labelEvery = Math.ceil(n / Math.max(2, Math.floor(iw / 56)));
  const bars = nonZero < 3;
  const band = iw / n;
  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const f = (e.clientX - r.left) / r.width;
    setHover(Math.min(n - 1, Math.max(0, bars ? Math.floor(f * n) : Math.round(f * (n - 1)))));
  };
  const hx = hover != null ? (bars ? m.l + band * hover + band / 2 : x(hover)) : 0;
  return (
    <div ref={ref} className="relative select-none">
      {w > 0 ? (<svg width={w} height={H} role="img" aria-label={label} className="block overflow-visible">
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={m.l} x2={w - m.r + 4} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeDasharray={i === 0 ? undefined : "3 4"} />
            <text x={w} y={y(t) + 3.5} textAnchor="end" className="mono" fontSize="11" fill="var(--faint)">{fmtCompact(t)}</text>
          </g>
        ))}
        {bars ? points.map((p, i) => (
          <rect key={p.day} className="grow-bar" x={m.l + band * i + 2} y={p.value ? y(p.value) : y(0) - 2} width={Math.max(2, band - 4)} height={p.value ? y(0) - y(p.value) : 2} rx={1} fill={p.value ? color : "var(--ghost)"} opacity={p.value ? 0.85 : 1} />
        )) : (
          <g className="fade-in">
            <path d={area} fill={color} opacity={0.14} />
            <path d={line} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
            {hover != null && <circle cx={x(hover)} cy={y(points[hover]!.value)} r={3.5} fill="var(--bg)" stroke={color} strokeWidth={1.5} />}
          </g>
        )}
        {points.map((p, i) => (i % labelEvery === (n - 1) % labelEvery ? (
          <text key={p.day} x={bars ? m.l + band * i + band / 2 : x(i)} y={H - 6} textAnchor={!bars && i === 0 ? "start" : "middle"} className="mono" fontSize="11" fill="var(--faint)">{dayLabel(p.day)}</text>
        ) : null))}
        {hover != null && <line x1={hx} x2={hx} y1={m.t} y2={y(0)} stroke="var(--line-strong)" />}
        <rect x={m.l} y={0} width={iw} height={H - m.b} fill="transparent" onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(null)} style={{ touchAction: "pan-y" }} />
      </svg>) : <div style={{ height: H }} />}
      {hover != null && (
        <ChartTooltip title={dayLabel(points[hover]!.day)} left={Math.min(w - 164, Math.max(0, hx - 80))} width={160} rows={[{ color, label, value: format(points[hover]!.value) }]} />
      )}
    </div>
  );
}

/* ---------- TrendChart ---------- */

function niceCeil(v: number) {
  if (v <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * pow >= v * 0.999) return m * pow;
  return 10 * pow;
}

/**
 * Daily rate line for the selected Overview metric. Current period: line + soft fill. Previous period: dashed
 * faint line on the same x positions. Optional limit: dashed danger rule with a label. Days with no denominator
 * are gaps, never zeros.
 */
export function TrendChart({ points, prev, limit, height = 240, label, format, color = "var(--accent)", zoom = false }: {
  points: { day: string; value: number | null }[]; prev?: (number | null)[]; limit?: number; height?: number; label: string;
  format: (v: number) => string; color?: string; zoom?: boolean;
}) {
  const { ref, w } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const gid = useMemo(() => `tg-${Math.random().toString(36).slice(2, 8)}`, []);
  const vals = points.map((p) => p.value).filter((v): v is number => v != null);
  if (!vals.length) {
    return <div ref={ref} className="h-[56px] flex items-center border-y border-line text-[13px] text-muted fade-in">Nothing to chart in this range yet.</div>;
  }
  const pv = (prev ?? []).filter((v): v is number => v != null);
  const hi = Math.max(...vals, ...pv, limit != null ? limit * 1.25 : 0);
  const max = niceCeil(hi);
  const lo = zoom ? Math.max(0, Math.floor((Math.min(...vals, ...pv) - max * 0.05) / (max / 10)) * (max / 10)) : 0;
  const H = height, m = { l: 0, r: 44, t: 12, b: 24 };
  const iw = w - m.l - m.r, ih = H - m.t - m.b;
  const n = points.length;
  const x = (i: number) => m.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v: number) => m.t + ih - ((Math.max(lo, v) - lo) / (max - lo || 1)) * ih;
  const path = (arr: (number | null)[]) => {
    let d = "", pen = false;
    arr.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const cur = points.map((p) => p.value);
  const line = path(cur);
  // fill only under contiguous runs
  const runs: string[] = [];
  let start = -1;
  cur.forEach((v, i) => {
    if (v != null && start < 0) start = i;
    if ((v == null || i === n - 1) && start >= 0) {
      const end = v == null ? i - 1 : i;
      const seg = cur.slice(start, end + 1) as number[];
      const d = seg.map((sv, k) => `${k ? "L" : "M"}${x(start + k).toFixed(1)},${y(sv).toFixed(1)}`).join(" ");
      runs.push(`${d} L${x(end).toFixed(1)},${y(lo)} L${x(start).toFixed(1)},${y(lo)} Z`);
      start = -1;
    }
  });
  const prevLine = prev?.length ? path(prev.slice(-n)) : "";
  const ticks = [lo, lo + (max - lo) / 2, max];
  const labelEvery = Math.ceil(n / Math.max(2, Math.floor(iw / 64)));
  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(Math.min(n - 1, Math.max(0, Math.round(((e.clientX - r.left) / r.width) * (n - 1)))));
  };
  const hv = hover != null ? cur[hover] : null;
  const hp = hover != null && prev?.length ? prev.slice(-n)[hover] ?? null : null;
  const tipW = 188;
  const tipLeft = hover != null ? Math.min(w - tipW - 4, Math.max(0, x(hover) - tipW / 2)) : 0;
  const lastIdx = (() => { for (let i = n - 1; i >= 0; i--) if (cur[i] != null) return i; return -1; })();
  return (
    <div ref={ref} className="relative select-none">
      {w > 0 ? (
        <svg width={w} height={H} role="img" aria-label={label} className="block overflow-visible">
          <defs>
            <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.22} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          {ticks.map((t, i) => (
            <g key={i}>
              <line x1={m.l} x2={w - m.r + 4} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeDasharray={i === 0 ? undefined : "3 4"} />
              <text x={w} y={y(t) + 3.5} textAnchor="end" className="mono" fontSize="11" fill="var(--faint)">{format(t)}</text>
            </g>
          ))}
          {limit != null && limit <= max && (
            <g>
              <line x1={m.l} x2={w - m.r + 4} y1={y(limit)} y2={y(limit)} stroke="var(--danger)" strokeDasharray="4 4" opacity={0.7} />
              <text x={m.l + 2} y={y(limit) - 5} className="mono" fontSize="11" fill="var(--danger)">limit {format(limit)}</text>
            </g>
          )}
          {prevLine && <path d={prevLine} fill="none" stroke="var(--faint)" strokeWidth={1.25} strokeDasharray="3 4" className="fade-in" />}
          <g className="fade-in">
            {runs.map((d, i) => <path key={i} d={d} fill={`url(#${gid})`} />)}
            <path d={line} fill="none" stroke={color} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" className="draw-line" pathLength={1} />
            {lastIdx >= 0 && hover == null && <circle cx={x(lastIdx)} cy={y(cur[lastIdx]!)} r={3} fill={color} />}
            {hover != null && hv != null && <circle cx={x(hover)} cy={y(hv)} r={4} fill="var(--bg)" stroke={color} strokeWidth={1.75} />}
            {hover != null && hp != null && <circle cx={x(hover)} cy={y(hp)} r={3} fill="var(--bg)" stroke="var(--faint)" strokeWidth={1.25} />}
          </g>
          {points.map((p, i) => (i % labelEvery === (n - 1) % labelEvery ? (
            <text key={p.day} x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"} className="mono" fontSize="11" fill={hover === i ? "var(--fg)" : "var(--faint)"}>{dayLabel(p.day)}</text>
          ) : null))}
          {hover != null && <line x1={x(hover)} x2={x(hover)} y1={m.t} y2={y(lo)} stroke="var(--line-strong)" />}
          <rect x={m.l} y={0} width={iw} height={H - m.b} fill="transparent" onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(null)} style={{ touchAction: "pan-y" }} />
        </svg>
      ) : <div style={{ height: H }} />}
      {hover != null && (
        <ChartTooltip
          title={dayLabel(points[hover]!.day)} left={tipLeft} width={tipW}
          rows={[
            { color, label, value: hv == null ? "—" : format(hv) },
            ...(prev?.length ? [{ color: "var(--faint)", label: "Previous period", value: hp == null ? "—" : format(hp) }] : []),
            ...(limit != null ? [{ color: "var(--danger)", label: "Limit", value: format(limit) }] : []),
          ]}
        />
      )}
    </div>
  );
}

/* ---------- RampChart ---------- */

function shortDate(iso: string) {
  const d = new Date(iso.length <= 10 ? iso + "T00:00:00" : iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

/** Default headline: "All 533 contacts reached by Thu Dec 12 · day 3". */
export function rampHeadline(p: RampProjection, noun = "contacts"): ReactNode {
  const today = p.days.find((d) => d.status === "today" || d.status === "paused");
  return (
    <>
      All <span className="mono text-fg">{fmtInt(p.total)}</span> {noun}{" "}
      {p.reached_all_on ? <>reached by <span className="mono text-fg">{shortDate(p.reached_all_on)}</span></> : "queued"}
      {today && <> · day <span className="mono text-fg">{today.day}</span></>}
      {!today && p.days.length > 0 && <> · <span className="mono text-fg">{p.days.length}</span> {p.days.length === 1 ? "day" : "days"}</>}
    </>
  );
}

/**
 * One bar per ramp day. Planned: outline + mono label. Done: accent 85% (+ danger cap for bounces).
 * Today: outline to planned, filled to sent, "142 / 150". Paused: warn outline + Pause glyph.
 * A domain cap lower than the plan draws a dashed warn line and a hatched overflow.
 */
export function RampChart({ projection, height = 180, headline, noun = "contacts" }: {
  projection: RampProjection; height?: number; headline?: ReactNode | false; noun?: string;
}) {
  const { ref, w } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const hatch = useMemo(() => `rh-${Math.random().toString(36).slice(2, 8)}`, []);
  const days = projection.days;
  const H = height, m = { t: 22, b: 22, r: 36 };
  const ih = H - m.t - m.b;
  const max = niceMax(Math.max(1, ...days.map((d) => Math.max(d.planned, d.sent ?? 0))));
  const y = (v: number) => m.t + ih - (v / max) * ih;
  const avail = Math.max(120, w - m.r);
  const gap = 10;
  const bw = Math.max(8, Math.min(28, (avail - gap * (days.length - 1)) / Math.max(1, days.length)));
  const x = (i: number) => i * (bw + gap);
  const capped = days.findIndex((d) => d.cap_domain != null && d.cap_domain < d.planned);
  const hd = hover != null ? days[hover] : null;

  const bar = (d: RampDay, i: number) => {
    const cap = d.cap_domain != null && d.cap_domain < d.planned ? d.cap_domain : null;
    const plannedTop = y(cap ?? d.planned);
    const base = y(0);
    const sent = d.sent ?? 0;
    const label = d.status === "today"
      ? <tspan fill="var(--fg)">{fmtCompact(sent)} / {fmtCompact(d.planned)}</tspan>
      : <tspan fill="var(--faint)">{fmtCompact(d.status === "done" ? sent : d.planned)}</tspan>;
    const dim = hover != null && hover !== i ? 0.55 : 1;
    return (
      <g key={d.day} style={{ opacity: dim, transition: "opacity var(--t-fast) var(--ease)" }}>
        {d.status === "done" ? (
          <g className="grow-bar" style={{ animationDelay: `${Math.min(i, 30) * 12}ms` }}>
            <rect x={x(i)} y={y(sent)} width={bw} height={Math.max(1, base - y(sent))} rx={4} fill="var(--accent)" opacity={0.85} />
            {(d.bounced ?? 0) > 0 && sent > 0 && (
              <rect x={x(i)} y={y(sent)} width={bw} height={Math.max(2, (base - y(sent)) * Math.min(1, (d.bounced ?? 0) / sent))} rx={2} fill="var(--danger)" />
            )}
          </g>
        ) : (
          <>
            <rect x={x(i) + 0.5} y={plannedTop + 0.5} width={bw - 1} height={Math.max(1, base - plannedTop - 1)} rx={4} fill="none" stroke={d.status === "paused" ? "var(--warn)" : "var(--line-strong)"} />
            {(d.status === "today" || d.status === "paused") && sent > 0 && (
              <rect className="grow-bar" x={x(i) + 1} y={y(Math.min(sent, cap ?? d.planned))} width={bw - 2} height={Math.max(1, base - y(Math.min(sent, cap ?? d.planned)))} rx={3} fill="var(--accent)" opacity={0.85} />
            )}
            {cap != null && (
              <rect x={x(i)} y={y(d.planned)} width={bw} height={Math.max(1, plannedTop - y(d.planned))} rx={2} fill={`url(#${hatch}-warn)`} />
            )}
          </>
        )}
        {d.status === "paused" ? (
          <foreignObject x={x(i) + bw / 2 - 7} y={plannedTop - 18} width={14} height={14}><Pause size={14} weight="bold" color="var(--warn)" /></foreignObject>
        ) : (
          <text x={x(i) + bw / 2} y={(d.status === "done" ? y(sent) : y(d.planned)) - 6} textAnchor="middle" className="mono" fontSize="11">{label}</text>
        )}
        <text x={x(i) + bw / 2} y={H - 6} textAnchor="middle" className="mono" fontSize="11" fill={d.status === "today" ? "var(--fg)" : "var(--faint)"}>D{d.day}</text>
      </g>
    );
  };

  return (
    <div className="select-none min-w-0">
      {headline !== false && <p className="text-[13px] text-fg-2 mb-3">{headline ?? rampHeadline(projection, noun)}</p>}
      <div ref={ref} className="relative min-w-0">
        {days.length === 0 ? (
          <div className="h-[56px] flex items-center border-y border-line text-[13px] text-muted">No ramp yet. Pick a segment and a warmup mode to project it.</div>
        ) : (
          <svg width={w} height={H} role="img" aria-label="Ramp by day" className="block overflow-visible">
            <HatchDefs id={hatch} />
            {[0, max / 2, max].map((t, i) => (
              <g key={i}>
                <line x1={0} x2={w - m.r + 4} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeDasharray={i === 0 ? undefined : "3 4"} />
                <text x={w} y={y(t) + 3.5} textAnchor="end" className="mono" fontSize="11" fill="var(--faint)">{fmtCompact(t)}</text>
              </g>
            ))}
            {capped >= 0 && days[capped]!.cap_domain != null && (
              <g>
                <line x1={0} x2={w - m.r + 4} y1={y(days[capped]!.cap_domain!)} y2={y(days[capped]!.cap_domain!)} stroke="var(--warn)" strokeDasharray="4 4" />
                <text x={w - m.r} y={y(days[capped]!.cap_domain!) - 4} textAnchor="end" fontSize="11" fill="var(--warn)">domain cap <tspan className="mono">{fmtInt(days[capped]!.cap_domain!)}</tspan></text>
              </g>
            )}
            {days.map(bar)}
            {days.map((d, i) => (
              <rect key={`h${d.day}`} x={x(i) - gap / 2} y={0} width={bw + gap} height={H} fill="transparent" onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)} />
            ))}
          </svg>
        )}
        {hd && hover != null && (
          <ChartTooltip
            title={<>D{hd.day} · {shortDate(hd.date)}</>} left={Math.min(w - 188, Math.max(0, x(hover) + bw / 2 - 92))} width={184}
            rows={[
              { color: "var(--line-strong)", label: "Planned", value: fmtInt(hd.planned) },
              ...(hd.cap_domain != null ? [{ color: "var(--warn)", label: "Domain cap", value: fmtInt(hd.cap_domain) }] : []),
              ...(hd.sent != null ? [{ color: "var(--accent)", label: "Sent", value: fmtInt(hd.sent) }] : []),
              ...(hd.delivered != null ? [{ color: "var(--chart-orange)", label: "Delivered", value: fmtInt(hd.delivered) }] : []),
              ...(hd.bounced ? [{ color: "var(--danger)", label: "Bounced", value: fmtInt(hd.bounced) }] : []),
              ...(hd.complained ? [{ color: "var(--danger)", label: "Complained", value: fmtInt(hd.complained), hatch: true }] : []),
            ]}
          />
        )}
      </div>
    </div>
  );
}

RampChart.Skeleton = function RampChartSkeleton({ bars = 8, height = 180 }: { bars?: number; height?: number }) {
  const hs = [0.25, 0.4, 0.55, 0.7, 0.85, 1, 1, 0.6, 0.9, 0.5];
  return (
    <div aria-busy="true" aria-label="Loading ramp">
      <Skeleton w={280} h={13} className="mb-3" />
      <div className="flex items-end gap-[10px]" style={{ height }}>
        {Array.from({ length: bars }).map((_, i) => (
          <span key={i} className="w-[24px] rounded-[4px]" style={{ height: `${(hs[i % hs.length] ?? 0.5) * 80}%`, boxShadow: "inset 0 0 0 1px var(--ghost)" }} />
        ))}
      </div>
    </div>
  );
};

/* ---------- HealthLadder ---------- */

const LADDER: { id: Exclude<HealthLevel, "quiet" | "insufficient">; label: string; tone: string; bounce: string; complaint: string }[] = [
  { id: "healthy", label: "Healthy", tone: "var(--ok)", bounce: "<2%", complaint: "<0.05%" },
  { id: "warning", label: "Warning", tone: "var(--warn)", bounce: "2–3%", complaint: "0.05–0.08%" },
  { id: "flagged", label: "Flagged", tone: "var(--warn)", bounce: "3–5%", complaint: "0.08–0.1%" },
  { id: "critical", label: "Critical", tone: "var(--danger)", bounce: "5–6%", complaint: "0.1–0.15%" },
  { id: "suspended", label: "Suspended", tone: "var(--danger)", bounce: "≥6%", complaint: "≥0.15%" },
];
const BOUNCE_EDGES = [0, 0.02, 0.03, 0.05, 0.06, 0.09];
const COMPLAINT_EDGES = [0, 0.0005, 0.0008, 0.001, 0.0015, 0.0025];

function caretPos(rate: number, edges: number[]) {
  for (let i = 0; i < 5; i++) {
    const lo = edges[i]!, hi = edges[i + 1]!;
    if (rate < hi || i === 4) return (i + Math.min(1, (rate - lo) / (hi - lo))) / 5;
  }
  return 1;
}

/**
 * 5-segment ladder (Healthy → Suspended). Below the minimum sample (200 sent for bounce, 1,000
 * delivered for complaint) that dimension shows no caret and a "not enough volume" caption.
 */
export function HealthLadder({ level, bounceRate, complaintRate, sent7d, delivered7d, minBounceSample = 200, minComplaintSample = 1000 }: {
  level: HealthLevel; bounceRate: number | null; complaintRate: number | null; sent7d?: number; delivered7d?: number;
  minBounceSample?: number; minComplaintSample?: number;
}) {
  const bounceArmed = bounceRate != null && (sent7d == null || sent7d >= minBounceSample);
  const complaintArmed = complaintRate != null && (delivered7d == null || delivered7d >= minComplaintSample);
  const idx = LADDER.findIndex((l) => l.id === level);
  const armed = idx >= 0 && (bounceArmed || complaintArmed);
  const carets: { pos: number; label: string }[] = [];
  if (bounceArmed) carets.push({ pos: caretPos(bounceRate!, BOUNCE_EDGES), label: `bounce ${fmtRatio(bounceRate)}` });
  if (complaintArmed) carets.push({ pos: caretPos(complaintRate!, COMPLAINT_EDGES), label: `complaint ${fmtRatio(complaintRate, 2)}` });
  return (
    <div>
      <div className="relative">
        <div className="grid gap-[2px]" style={{ gridTemplateColumns: "repeat(5, minmax(0, 1fr))" }}>
          {LADDER.map((l, i) => (
            <span key={l.id} className="h-[8px] rounded-[2px]" style={{ boxShadow: "inset 0 0 0 1px var(--line-strong)", background: armed && i === idx ? l.tone : undefined }} />
          ))}
        </div>
        {carets.map((c) => (
          <span key={c.label} className="absolute -top-[7px] w-0 h-0" title={c.label} style={{ left: `${c.pos * 100}%`, borderLeft: "4px solid transparent", borderRight: "4px solid transparent", borderTop: "5px solid var(--fg)", transform: "translateX(-4px)" }} />
        ))}
      </div>
      <div className="grid gap-[2px] mt-2" style={{ gridTemplateColumns: "repeat(5, minmax(0, 1fr))" }}>
        {LADDER.map((l, i) => (
          <div key={l.id} className="min-w-0">
            <div className="text-[11px] truncate" title={l.label} style={{ color: armed && i === idx ? "var(--fg)" : "var(--muted)" }}>{l.label}</div>
            {/* phones: only the current rung's thresholds, so five columns of numbers don't run together */}
            <div className={`mono text-[10.5px] text-faint leading-[1.4] break-words pr-1 ${i === (idx >= 0 ? idx : 0) ? "" : "hidden sm:block"}`}>
              <span className="block truncate" title={`bounce ${l.bounce}`}>{l.bounce}</span>
              <span className="block truncate" title={`complaint ${l.complaint}`}>{l.complaint}</span>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2 text-[12px] text-muted">
        Bounce <span className="mono text-fg-2">{fmtRatio(bounceRate)}</span> · Complaint <span className="mono text-fg-2">{fmtRatio(complaintRate, 2)}</span>
        {!bounceArmed && sent7d != null && <span className="block mt-1">Not enough volume to grade bounces (<span className="mono">{fmtInt(sent7d)}</span> of <span className="mono">{fmtInt(minBounceSample)}</span> sent).</span>}
        {!complaintArmed && delivered7d != null && <span className="block mt-1">Not enough volume to grade complaints (<span className="mono">{fmtInt(delivered7d)}</span> of <span className="mono">{fmtInt(minComplaintSample)}</span> delivered).</span>}
      </div>
    </div>
  );
}

/* ---------- Funnel ---------- */

/** Recipients → Sent → Delivered → Opened → Clicked. Mono 20px numbers, 12px muted percentages. No shapes. */
export function Funnel({ steps }: { steps: { label: string; value: number; of?: number; info?: string }[] }) {
  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
      {steps.map((s, i) => (
        <div key={s.label} className="flex items-end gap-4">
          {i > 0 && <span className="text-faint text-[14px] pb-[3px]" aria-hidden>→</span>}
          <div title={s.info}>
            <div className="eyebrow">{s.label}</div>
            <div className="flex items-baseline gap-2 mt-1">
              <span className="mono text-[20px] leading-[28px] font-medium text-fg">{fmtInt(s.value)}</span>
              {s.of != null && <span className="mono text-[12px] text-muted">{s.of > 0 ? fmtRatio(s.value / s.of) : "—"}</span>}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
