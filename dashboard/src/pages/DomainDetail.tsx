import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CaretDown, CaretUp, Copy, DotsThree, Globe } from "@phosphor-icons/react";
import {
  domainsApi, statsApi, useApi,
  type DnsRecord, type Domain, type DomainDetail as DomainDetailT, type DomainWarmup, type HealthLevel, type HealthStats, type List,
} from "../api";
import { niceMax } from "../Chart";
import { navigate } from "../router";
import {
  Button, ChartTooltip, Chip, ErrorState, Field, HealthLadder, Input, MetaGrid, Menu, Modal, NotFound, Num, PageHeader, RampChart,
  Section, Segmented, SettingRow, Skeleton, StatusBadge, StatusChipFor, StatusTile, Tabs, Time, Toggle, TypedConfirm, Callout, CommandLine,
  fmtInt, fmtRatio, toast, useAction, useBreakpoints, useCopy, useQueryParam, type Tone,
} from "../ui";
import { ApiButton } from "../components/ApiDrawer";
import { domainStatus } from "./Domains";

/* ---------- helpers ---------- */

function healthTone(h?: HealthLevel | null): Tone {
  switch (h) {
    case "healthy": return "accent";
    case "warning": case "flagged": return "warn";
    case "critical": case "suspended": return "danger";
    default: return "neutral";
  }
}

const POLICY_LABEL: Record<string, string> = { enforce: "Enforce", warn: "Warn", bypass: "Bypass caps" };

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(640);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth || 640);
    const ro = new ResizeObserver(([e]) => { if (e) setW(Math.max(200, Math.floor(e.contentRect.width))); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, w };
}

const dayFmt = (iso: string) => {
  const d = new Date(iso.length <= 10 ? `${iso}T00:00:00Z` : iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
};
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const todayUtc = () => new Date().toISOString().slice(0, 10);

/** Days from day 1 until the cap reaches max (multiplier growth). */
function planLength(start: number, growth: number, max: number) {
  if (start <= 0 || growth <= 1 || max <= start) return 1;
  return Math.ceil(Math.log(max / start) / Math.log(growth)) + 1;
}

/* ---------- WarmupChart: sends vs the daily cap ---------- */

interface WarmDay { day: number; date: string; cap: number | null; sent: number | null; bounced: number; complained: number; kind: "past" | "today" | "future" }

/** Accent bars for actual sends (warn past 95% of the cap), the cap as a 1px stepped --fg-2 line (dashed when projected). */
function WarmupChart({ days, height = 180, dates = false }: { days: WarmDay[]; height?: number; dates?: boolean }) {
  const { ref, w } = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = height, m = { t: 22, b: 22, r: 40 };
  const ih = H - m.t - m.b;
  const iw = Math.max(120, w - m.r);
  const max = niceMax(Math.max(1, ...days.map((d) => Math.max(d.cap ?? 0, d.sent ?? 0))));
  const y = (v: number) => m.t + ih - (v / max) * ih;
  const n = Math.max(1, days.length);
  const band = iw / n;
  const bw = Math.max(4, Math.min(28, band - Math.min(10, band * 0.35)));
  const bx = (i: number) => i * band + (band - bw) / 2;
  const labelEvery = Math.ceil(n / Math.max(2, Math.floor(iw / (dates ? 56 : 44))));

  // stepped cap line, split into a solid (actual) and a dashed (projected) path
  const step = (pred: (d: WarmDay) => boolean) => {
    let p = "";
    days.forEach((d, i) => {
      if (d.cap == null || !pred(d)) return;
      const prev = days[i - 1];
      const yy = y(d.cap).toFixed(1);
      const x0 = (i * band).toFixed(1), x1 = ((i + 1) * band).toFixed(1);
      p += prev && prev.cap != null && pred(prev) ? ` V${yy} H${x1}` : ` M${x0},${yy} H${x1}`;
    });
    return p.trim();
  };
  const solid = step((d) => d.kind !== "future");
  const dashed = step((d) => d.kind !== "past");
  const hd = hover != null ? days[hover] : null;

  return (
    <div ref={ref} className="relative select-none">
      <svg width={w} height={H} role="img" aria-label="Daily sends against the warmup cap" className="block overflow-visible">
        {[0, max / 2, max].map((t, i) => (
          <g key={i}>
            <line x1={0} x2={iw + 4} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeDasharray={i === 0 ? undefined : "3 4"} />
            <text x={w} y={y(t) + 3.5} textAnchor="end" className="mono" fontSize="11" fill="var(--faint)">{t >= 10000 ? `${Math.round(t / 1000)}k` : fmtInt(t)}</text>
          </g>
        ))}
        {days.map((d, i) => {
          if (d.kind === "future" || !d.sent) {
            return d.kind !== "future" ? <rect key={d.day} x={bx(i)} y={y(0) - 2} width={bw} height={2} rx={1} fill="var(--ghost)" /> : null;
          }
          const over = d.cap != null && d.sent > d.cap * 0.95;
          const top = y(d.sent);
          return (
            <g key={d.day} className="grow-bar" style={{ animationDelay: `${Math.min(i, 30) * 12}ms`, opacity: hover != null && hover !== i ? 0.55 : 1, transition: "opacity var(--t-fast) var(--ease)" }}>
              <rect x={bx(i)} y={top} width={bw} height={Math.max(1, y(0) - top)} rx={Math.min(4, bw / 3)} fill={over ? "var(--warn)" : "var(--accent)"} opacity={0.85} />
              {d.bounced > 0 && <rect x={bx(i)} y={top} width={bw} height={Math.max(2, (y(0) - top) * Math.min(1, d.bounced / d.sent))} rx={2} fill="var(--danger)" />}
            </g>
          );
        })}
        {solid && <path d={solid} fill="none" stroke="var(--fg-2)" strokeWidth={1} />}
        {dashed && <path d={dashed} fill="none" stroke="var(--fg-2)" strokeWidth={1} strokeDasharray="3 3" opacity={0.7} />}
        {days.map((d, i) => d.kind === "today" && d.cap != null ? (
          <text key={`t${d.day}`} x={bx(i) + bw / 2} y={Math.min(y(d.cap), y(d.sent ?? 0)) - 6} textAnchor="middle" className="mono" fontSize="11" fill="var(--fg)">
            {fmtInt(d.sent ?? 0)} / {fmtInt(d.cap)}
          </text>
        ) : null)}
        {days.map((d, i) => (i % labelEvery === (n - 1) % labelEvery || d.kind === "today" ? (
          <text key={`x${d.day}`} x={bx(i) + bw / 2} y={H - 6} textAnchor="middle" className="mono" fontSize="11" fill={d.kind === "today" ? "var(--fg)" : "var(--faint)"}>{dates ? dayFmt(d.date) : `D${d.day}`}</text>
        ) : null))}
        {days.map((d, i) => (
          <rect key={`h${d.day}`} x={i * band} y={0} width={band} height={H} fill="transparent" onPointerEnter={() => setHover(i)} onPointerDown={() => setHover(i)} onPointerLeave={() => setHover(null)} />
        ))}
      </svg>
      {hd && hover != null && (
        <ChartTooltip
          title={<>D{hd.day} · {dayFmt(hd.date)}{hd.kind === "future" ? " · projected" : hd.kind === "today" ? " · today" : ""}</>}
          left={Math.min(w - 180, Math.max(0, hover * band + band / 2 - 88))} width={176}
          rows={[
            { color: "var(--fg-2)", label: "Cap", value: hd.cap == null ? "none" : fmtInt(hd.cap) },
            ...(hd.sent != null ? [{ color: "var(--accent)", label: "Sent", value: fmtInt(hd.sent) }] : []),
            ...(hd.bounced ? [{ color: "var(--danger)", label: "Bounced", value: fmtInt(hd.bounced) }] : []),
            ...(hd.complained ? [{ color: "var(--danger)", label: "Complained", value: fmtInt(hd.complained), hatch: true }] : []),
          ]}
        />
      )}
    </div>
  );
}

function buildWarmDays(w: DomainWarmup, span: number): WarmDay[] {
  const today = todayUtc();
  const hist = [...(w.history ?? [])].sort((a, b) => a.day - b.day);
  const out: WarmDay[] = hist.map((h) => ({
    day: h.day, date: h.date, cap: h.cap, sent: h.sent, bounced: h.bounced, complained: h.complained,
    kind: h.date.slice(0, 10) === today ? "today" : h.date.slice(0, 10) > today ? "future" : "past",
  }));
  if (!out.some((d) => d.kind === "today")) {
    out.push({ day: w.day, date: today, cap: w.cap_today, sent: w.sent_today, bounced: 0, complained: 0, kind: "today" });
  }
  // project future caps while the warmup is running
  if (w.cap_today != null) {
    // Continue numbering from the last bar shown: history counts calendar days even when a gated day didn't grow the cap.
    let cap = w.cap_today, day = Math.max(w.day, ...out.map((d) => d.day)), date = today, ahead = 0;
    while (out.length < span && cap < w.max_cap && ahead < 4) {
      ahead += 1;
      cap = Math.min(w.max_cap, Math.round(cap * w.growth));
      day += 1; date = addDays(date, 1);
      out.push({ day, date, cap, sent: null, bounced: 0, complained: 0, kind: "future" });
    }
  }
  return out.slice(-span);
}

/* ---------- RateLine: one 30-day rate with a threshold ---------- */

function RateLine({ label, points, limit, digits, height = 96, axis }: {
  label: string; points: { day: string; value: number | null }[]; limit: number; digits?: number; height?: number; axis?: boolean;
}) {
  const { ref, w } = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = height + (axis ? 20 : 4), m = { t: 8, r: 44 };
  const iw = Math.max(80, w - m.r);
  const vals = points.map((p) => p.value ?? 0);
  const max = Math.max(limit * 1.5, ...vals) || limit * 1.5;
  const y = (v: number) => m.t + (height - m.t) - (v / max) * (height - m.t);
  const n = points.length;
  const x = (i: number) => (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  let d = "";
  points.forEach((p, i) => { if (p.value == null) return; d += `${d && points[i - 1]?.value != null ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)} `; });
  const labelEvery = Math.ceil(n / Math.max(2, Math.floor(iw / 60)));
  const hp = hover != null ? points[hover] : null;
  return (
    <div>
      <div className="flex items-baseline justify-between mb-1">
        <span className="eyebrow">{label}</span>
        <span className="text-[12px] text-muted">7-day rate, last <Num>{n}</Num> days</span>
      </div>
      <div ref={ref} className="relative select-none">
        <svg width={w} height={H} role="img" aria-label={`${label} over ${n} days`} className="block overflow-visible">
          <line x1={0} x2={iw + 4} y1={y(0)} y2={y(0)} stroke="var(--line)" />
          <line x1={0} x2={iw + 4} y1={y(limit)} y2={y(limit)} stroke="var(--line-strong)" />
          <text x={w} y={y(limit) + 3.5} textAnchor="end" className="mono" fontSize="11" fill="var(--muted)">{fmtRatio(limit, digits)}</text>
          {d && <path d={d.trim()} fill="none" stroke="var(--danger)" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" className="fade-in" />}
          {hp?.value != null && hover != null && (
            <>
              <line x1={x(hover)} x2={x(hover)} y1={m.t} y2={y(0)} stroke="var(--line-strong)" />
              <circle cx={x(hover)} cy={y(hp.value)} r={3} fill="var(--bg)" stroke="var(--danger)" strokeWidth={1.5} />
            </>
          )}
          {axis && points.map((p, i) => (i % labelEvery === (n - 1) % labelEvery ? (
            <text key={p.day} x={x(i)} y={H - 4} textAnchor={i === 0 ? "start" : "middle"} className="mono" fontSize="11" fill="var(--faint)">{dayFmt(p.day)}</text>
          ) : null))}
          <rect x={0} y={0} width={iw} height={height} fill="transparent" style={{ touchAction: "pan-y" }}
            onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setHover(Math.min(n - 1, Math.max(0, Math.round(((e.clientX - r.left) / r.width) * (n - 1))))); }}
            onPointerLeave={() => setHover(null)} />
        </svg>
        {hp && hover != null && (
          <ChartTooltip title={dayFmt(hp.day)} left={Math.min(w - 164, Math.max(0, x(hover) - 80))} top={-8} width={160}
            rows={[{ color: "var(--danger)", label, value: fmtRatio(hp.value, digits) }]} />
        )}
      </div>
    </div>
  );
}

/* ---------- DNS table ---------- */

function midTrunc(s: string, n = 56) {
  if (s.length <= n) return s;
  const k = Math.floor((n - 1) / 2);
  return `${s.slice(0, k)}…${s.slice(-k)}`;
}

const DNS_STATUS: Record<DnsRecord["status"], { status: string; kind: "domain" | "generic"; label: string }> = {
  verified: { status: "verified", kind: "domain", label: "Found" },
  pending: { status: "dns_issue", kind: "domain", label: "Missing" },
  not_started: { status: "dns_issue", kind: "domain", label: "Missing" },
  failed: { status: "failed", kind: "domain", label: "Mismatch" },
};

function DnsRow({ r, wide }: { r: DnsRecord; wide: boolean }) {
  const [open, setOpen] = useState(false);
  const { done, copy } = useCopy();
  const s = DNS_STATUS[r.status] ?? DNS_STATUS.pending;
  const grid = wide ? "64px minmax(0,1.1fr) minmax(0,2fr) 64px 104px 28px" : "52px minmax(0,1fr) 92px 28px";
  return (
    <>
      <div className="dt-row" role="row" style={{ gridTemplateColumns: grid }}>
        <div className="dt-cell mono text-[12px] text-fg-2" role="cell">{r.type}</div>
        {wide && <div className="dt-cell mono text-[12px] text-fg-2 min-w-0" role="cell"><span className="truncate" title={r.name}>{r.name}</span></div>}
        <div className="dt-cell min-w-0" role="cell">
          <span className="min-w-0 block">
            {!wide && <span className="block mono text-[11.5px] text-faint truncate">{r.name}</span>}
            <button type="button" className="mono text-[12px] text-fg-2 hover:text-fg transition-colors truncate block max-w-full text-left" title={done ? "Copied" : "Copy full value"} onClick={() => copy(r.value)}>
              {done ? <span className="text-accent">Copied</span> : midTrunc(r.value, wide ? 64 : 30)}
            </button>
          </span>
        </div>
        {wide && <div className="dt-cell mono text-[12px] text-muted" role="cell">{r.ttl}</div>}
        <div className="dt-cell" role="cell"><StatusBadge status={s.status} kind={s.kind} label={s.label} /></div>
        <div className="dt-cell r" role="cell">
          <button type="button" className="icon-btn !w-[24px] !h-[24px]" aria-expanded={open} aria-label={open ? "Collapse value" : "Show full value"} onClick={() => setOpen((o) => !o)}>
            {open ? <CaretUp size={12} /> : <CaretDown size={12} />}
          </button>
        </div>
      </div>
      {open && (
        <div className="py-3 border-b border-line pop-in" style={{ paddingInline: 12 }}>
          {!wide && <div className="text-[12px] text-muted mb-2">Name <span className="mono text-fg-2">{r.name}</span> · TTL <span className="mono text-fg-2">{r.ttl}</span>{r.priority != null && <> · priority <Num className="text-fg-2">{r.priority}</Num></>}</div>}
          <CommandLine command={r.value} />
        </div>
      )}
    </>
  );
}

function DnsTable({ records }: { records: DnsRecord[] }) {
  const bp = useBreakpoints();
  const wide = bp.has("md");
  const required = records.filter((r) => r.record !== "DMARC");
  const policy = records.filter((r) => r.record === "DMARC");
  const head = wide ? "64px minmax(0,1.1fr) minmax(0,2fr) 64px 104px 28px" : "52px minmax(0,1fr) 92px 28px";
  const group = (title: string, chip: string, list: DnsRecord[], first: boolean) => (
    <div className={first ? "" : "mt-5"}>
      <div className="flex items-center gap-2 mb-2">
        <span className="text-[13px] font-medium text-fg">{title}</span>
        <Chip>{chip}</Chip>
      </div>
      {list.length ? list.map((r) => <DnsRow key={`${r.record}-${r.name}-${r.type}`} r={r} wide={wide} />) : (
        <div className="h-[36px] flex items-center border-b border-line text-[12.5px] text-faint" style={{ paddingInline: 12 }}>No records in this group.</div>
      )}
    </div>
  );
  return (
    <div className="dt" data-compact role="table" aria-label="DNS records">
      <div className="dt-head" role="row" style={{ gridTemplateColumns: head }}>
        <div className="dt-cell" role="columnheader">Type</div>
        {wide && <div className="dt-cell" role="columnheader">Name</div>}
        <div className="dt-cell" role="columnheader">Value</div>
        {wide && <div className="dt-cell" role="columnheader">TTL</div>}
        <div className="dt-cell" role="columnheader">Status</div>
        <div className="dt-cell" role="columnheader"><span className="sr-only">Expand</span></div>
      </div>
      <div className="pt-3">
        {group("Authentication", "Required", required, true)}
        {group("Policy", "Recommended", policy, false)}
      </div>
    </div>
  );
}

/* ---------- warmup plan editor ---------- */

const GROWTH = [1.1, 1.25, 1.5, 2] as const;

function WarmupPlan({ w, domainId, onSaved }: { w: DomainWarmup; domainId: string; onSaved: (n: DomainWarmup) => void }) {
  const [start, setStart] = useState(String(w.start_cap));
  const [growth, setGrowth] = useState(String(w.growth));
  const [max, setMax] = useState(String(w.max_cap));
  const [gate, setGate] = useState(w.gate_on_health);
  const [ending, setEnding] = useState(false);
  useEffect(() => { setStart(String(w.start_cap)); setGrowth(String(w.growth)); setMax(String(w.max_cap)); setGate(w.gate_on_health); }, [w.start_cap, w.growth, w.max_cap, w.gate_on_health]);
  const s = Number(start), mx = Number(max), g = Number(growth);
  const valid = Number.isInteger(s) && s >= 1 && Number.isInteger(mx) && mx >= s && g >= 1;
  const dirty = s !== w.start_cap || mx !== w.max_cap || g !== w.growth || gate !== w.gate_on_health;
  const save = useAction(() => domainsApi.updateWarmup(domainId, { start_cap: s, growth: g, max_cap: mx, gate_on_health: gate }), { success: "Warmup plan saved", onSuccess: onSaved });
  const end = useAction(() => domainsApi.updateWarmup(domainId, { end: true }), { success: "Warmup ended", onSuccess: (n) => { setEnding(false); onSaved(n); } });
  const growthOpts = GROWTH.some((x) => x === w.growth) ? GROWTH : [...GROWTH, w.growth].sort((a, b) => a - b);
  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-end gap-x-5 gap-y-4">
        <Field label="Start cap" className="w-[112px]" error={save.field === "start_cap" ? save.error : undefined}>
          <Input mono inputMode="numeric" value={start} onChange={(e) => setStart(e.target.value.replace(/[^\d]/g, ""))} invalid={!(s >= 1)} aria-label="Start cap" />
        </Field>
        <Field label="Growth per healthy day">
          <Segmented label="Growth" value={growth} onChange={setGrowth} options={growthOpts.map((x) => ({ id: String(x), label: <span className="mono">×{x}</span> }))} />
        </Field>
        <Field label="Max cap" className="w-[128px]" error={save.field === "max_cap" ? save.error : undefined}>
          <Input mono inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value.replace(/[^\d]/g, ""))} invalid={!(mx >= s)} aria-label="Max cap" />
        </Field>
      </div>
      <label className="flex items-start gap-3 mt-4 max-w-[64ch] cursor-pointer">
        <span className="pt-[2px]"><Toggle checked={gate} onChange={setGate} label="Gate growth on health" /></span>
        <span className="text-[13px] text-fg-2 leading-[1.5]">
          Only grow when yesterday's bounce rate is under <Num>2%</Num> and complaints are under <Num>0.05%</Num>.
          <span className="block text-[12px] text-muted mt-[2px]">Reaches <Num>{fmtInt(valid ? mx : w.max_cap)}</Num> a day after about <Num>{planLength(valid ? s : w.start_cap, valid ? g : w.growth, valid ? mx : w.max_cap)}</Num> healthy days.</span>
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-2 mt-5">
        <Button disabled={!dirty || !valid} busy={save.busy} onClick={() => save.run()}>Save plan</Button>
        {dirty && <Button variant="ghost" onClick={() => { setStart(String(w.start_cap)); setGrowth(String(w.growth)); setMax(String(w.max_cap)); setGate(w.gate_on_health); }}>Reset</Button>}
        <span className="flex-1" />
        {w.cap_today != null && <Button variant="ghost" onClick={() => setEnding(true)}>End warmup</Button>}
      </div>
      <Modal
        open={ending} onClose={() => setEnding(false)} title="End warmup?"
        sub="Orangepost stops capping this domain's daily volume. Broadcast ramps still apply."
        footer={<><Button variant="ghost" kbd="Esc" onClick={() => setEnding(false)}>Cancel</Button><Button variant="danger-solid" busy={end.busy} onClick={() => end.run()}>End warmup</Button></>}
      >
        <p className="text-[13px] text-fg-2 leading-[1.55]">
          Day <Num>{w.day}</Num>, cap today <Num>{fmtInt(w.cap_today ?? 0)}</Num>. Ending early on a young domain raises the chance of throttling at Gmail and Outlook.
        </p>
      </Modal>
    </div>
  );
}

/* ---------- page ---------- */

function DetailSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading domain">
      <PageHeader.Skeleton back tile />
      <div className="pad">
        <div className="grid grid-cols-1 sm:grid-cols-[1.2fr_1fr] lg:grid-cols-[1.4fr_1fr_1fr_1fr] gap-x-8 gap-y-5">
          {Array.from({ length: 6 }).map((_, i) => <div key={i}><Skeleton w={72} h={10} i={i} /><Skeleton w="60%" h={13} className="mt-2" i={i} /></div>)}
        </div>
        <div className="mt-10"><Skeleton w={80} h={14} className="mb-4" /><RampChart.Skeleton bars={14} /></div>
      </div>
    </div>
  );
}

export function DomainDetail({ id }: { id: string; name?: string }) {
  const detail = useApi<DomainDetailT>(domainsApi.getPath(id), 60000);
  const list = useApi<List<Domain>>(domainsApi.listPath());
  const row = list.data?.data.find((d) => d.name === id || d.id === id);
  const d = detail.data;
  const name = d?.name ?? row?.name ?? id;
  const domainId = d?.id ?? row?.id ?? id;
  const warm = useApi<DomainWarmup>(d || row ? domainsApi.warmupPath(domainId) : null, 60000);
  const health = useApi<HealthStats>(d || row ? statsApi.healthPath(`domain:${name}`) : null, 120000);
  const [span, setSpan] = useState<"14" | "30">("14");
  const [removing, setRemoving] = useState(false);
  const [tabQ, setTabQ] = useQueryParam("tab");
  const tab = ["warmup", "reputation", "dns", "settings"].includes(tabQ) ? tabQ : "warmup";

  const outbox = d?.outbox ?? row?.outbox;
  const records = useMemo<DnsRecord[]>(() => {
    const r = d?.records ?? [];
    if (!r.length || r.some((x) => x.record === "DMARC")) return r;
    return [...r, { record: "DMARC", type: "TXT", name: `_dmarc.${d?.name ?? id}`, ttl: "Auto", status: "not_started", value: `v=DMARC1; p=none; rua=mailto:dmarc@${d?.name ?? id}` }];
  }, [d?.records, d?.name, id]);
  const level: HealthLevel = health.data?.level ?? outbox?.health ?? "quiet";

  const verify = useAction(async () => (d ? domainsApi.verify(domainId) : domainsApi.create(name)), {
    success: "DNS checked", onSuccess: () => { detail.reload(); list.reload(); },
  });
  const policy = useAction((p: string) => domainsApi.update(domainId, { transactional_policy: p }), {
    success: "Policy saved", onSuccess: () => detail.reload(),
  });
  /* Per-domain tracking: optimistic, rolled back if the PATCH fails. */
  const [trackBusy, setTrackBusy] = useState<null | "open_tracking" | "click_tracking">(null);
  const setTracking = async (key: "open_tracking" | "click_tracking", on: boolean) => {
    if (!d || trackBusy) return;
    setTrackBusy(key);
    detail.mutate((x) => (x ? { ...x, [key]: on } : x));
    try {
      await domainsApi.update(domainId, { [key]: on });
      toast.success(key === "open_tracking" ? `Open tracking ${on ? "on" : "off"}` : `Click tracking ${on ? "on" : "off"}`);
      detail.reload();
    } catch (e) {
      detail.mutate((x) => (x ? { ...x, [key]: !on } : x));
      toast.error("Couldn't save tracking", { body: (e as Error).message });
    } finally { setTrackBusy(null); }
  };
  const remove = useAction(() => domainsApi.remove(domainId), { success: "Domain removed from Orangepost", onSuccess: () => navigate("/domains") });
  const { copy } = useCopy();

  const warmDays = useMemo(() => (warm.data ? buildWarmDays(warm.data, Number(span)) : []), [warm.data, span]);
  const histPoints = useMemo(() => {
    const h = (health.data?.history ?? []).slice(-30);
    return {
      bounce: h.map((p) => ({ day: p.day, value: p.bounce_rate_7d })),
      complaint: h.map((p) => ({ day: p.day, value: p.complaint_rate_7d })),
    };
  }, [health.data]);

  if (!d && !row) {
    if (detail.loading || list.loading) return <DetailSkeleton />;
    if (detail.notFound && !list.err) return <NotFound noun="Domain" id={id} back={{ to: "/domains", label: "Domains" }} />;
    return (
      <div>
        <PageHeader title={id} back={{ to: "/domains", label: "Domains" }} eyebrow="Domain" />
        <div className="pad"><ErrorState title="Couldn't load this domain" error={detail.err ?? list.err} onRetry={() => { detail.reload(); list.reload(); }} ghost={false} /></div>
      </div>
    );
  }

  const status = domainStatus({ status: d?.status ?? row?.status, emails: row?.emails ?? 0, last_sent_at: row?.last_sent_at, outbox });
  const dmarc = (d?.records ?? []).find((r) => r.record === "DMARC");
  const dmarcBad = d != null && (!dmarc || dmarc.status !== "verified");
  const dnsFailing = records.some((r) => r.record !== "DMARC" && r.status === "failed");
  const dmarcValue = dmarc?.value || `v=DMARC1; p=none; rua=mailto:dmarc@${name}`;
  const vol30 = warm.data?.history?.slice(-30).reduce((a, h) => a + h.sent, 0);
  const pol = d?.transactional_policy ?? "warn";
  const w = warm.data;
  const warmLen = outbox?.warmup_days ?? (w ? planLength(w.start_cap, w.growth, w.max_cap) : null);

  const repDot = level === "critical" || level === "suspended" ? "danger" : level === "warning" || level === "flagged" ? "warn" : null;
  const tabDot = (tone: "warn" | "danger") => <span className="inline-block w-[6px] h-[6px] rounded-full ml-[6px] align-middle" style={{ background: `var(--${tone})` }} aria-label={tone === "danger" ? "Needs attention" : "Warning"} />;
  const tabItems = [
    { id: "warmup", label: "Warmup" },
    { id: "reputation", label: <>Reputation{repDot && tabDot(repDot)}</> },
    { id: "dns", label: <>DNS records{dnsFailing && tabDot("warn")}</> },
    { id: "settings", label: "Settings" },
  ];

  const callout: ReactNode = (() => {
    if (level === "critical" || level === "suspended") {
      return <Callout tone="danger" title={`Reputation ${level}`}>Running broadcasts from {name} are paused{level === "suspended" ? " and new launches are blocked" : ""} until the 7-day rates fall. Check recent bounces and complaints before sending again.</Callout>;
    }
    if (dnsFailing) return <Callout tone="danger" title="DNS records don't match">Mail from {name} may be rejected or land in spam. Compare the records below with your DNS provider, then run Check DNS.</Callout>;
    if (level === "warning" || level === "flagged") {
      return <Callout tone="warn" title={`Reputation ${level}`}>Bounce or complaint rates are above the Healthy ceiling (<Num>2%</Num> · <Num>0.05%</Num>). Warmup growth is on hold while it lasts.</Callout>;
    }
    if (dmarcBad) {
      return (
        <Callout tone="warn" title="DMARC record missing" actions={<Button size="sm" icon={<Copy size={13} />} onClick={() => { copy(dmarcValue); toast.success("DMARC record copied"); }}>Copy record</Button>}>
          Gmail and Yahoo require one for bulk senders. Add a TXT record at <span className="mono text-fg">_dmarc.{name}</span>.
        </Callout>
      );
    }
    return null;
  })();

  return (
    <div>
      <PageHeader
        back={{ to: "/domains", label: "Domains" }}
        tile={<StatusTile tone={healthTone(level)} icon={<Globe size={18} />} title={`Health: ${level}`} />}
        eyebrow="Domain" title={name} chip={<StatusChipFor status={status} kind="domain" />}
        meta={detail.refreshing ? "Refreshing" : undefined}
        actions={
          <>
            <ApiButton title="Get this domain" requests={{ method: "GET", path: `/domains/${encodeURIComponent(name)}` }} />
            <Menu
              label="More actions" align="right" width={200}
              triggerClass="btn btn-secondary btn-icon"
              trigger={<DotsThree size={16} weight="bold" />}
              items={[
                { label: "Copy domain ID", icon: <Copy size={13} />, onSelect: () => { copy(domainId); toast.success("Domain ID copied"); } },
                { label: "Stop tracking…", danger: true, separator: true, disabled: !d, onSelect: () => setRemoving(true) },
              ]}
            />
          </>
        }
      />

      <div className="pad">
        <MetaGrid
          items={[
            { label: "First seen", value: d?.created_at ? <Time value={d.created_at} absolute /> : <span className="text-faint">—</span> },
            { label: "Last sent", value: <Time value={outbox?.last_sent_at ?? row?.last_sent_at} /> },
            vol30 != null
              ? { label: "30d volume", value: <Num>{fmtInt(vol30)}</Num> }
              : { label: "Sent, all time", value: <Num>{fmtInt(row?.emails ?? 0)}</Num> },
            { label: "Health", value: <StatusBadge status={level} kind="domain" /> },
            { label: "Transactional policy", value: d ? POLICY_LABEL[pol] ?? pol : <span className="text-faint">—</span> },
          ]}
        />
        {detail.err && !detail.notFound && d && <div className="mt-6"><ErrorState title="Couldn't refresh this domain" error={detail.err} onRetry={detail.reload} ghost={false} /></div>}
        {callout && <div className="mt-6">{callout}</div>}
      </div>

      <div className="pad mt-6 mb-1">
        <Tabs label="Domain sections" value={tab} onChange={(v) => setTabQ(v === "warmup" ? null : v)} items={tabItems} />
      </div>

      {/* ---------- Warmup ---------- */}
      {tab === "warmup" && <Section
        title="Warmup"
        actions={w && warmDays.length > 0 ? <Segmented label="Range" value={span} onChange={setSpan} options={[{ id: "14", label: <span className="mono">14d</span> }, { id: "30", label: <span className="mono">30d</span> }]} /> : undefined}
      >
        {warm.loading ? (
          <RampChart.Skeleton bars={14} />
        ) : w ? (
          <>
            <p className="text-[13px] text-fg-2 mb-4">
              {w.cap_today != null ? (
                <>Day <Num className="text-fg">{w.day}</Num>{warmLen ? <> of <Num className="text-fg">{warmLen}</Num></> : null} · cap today <Num className="text-fg">{fmtInt(w.cap_today)}</Num> · sent today <Num className="text-fg">{fmtInt(w.sent_today)}</Num> · resets <Num className="text-fg">00:00</Num> UTC</>
              ) : (
                <>Warm. No daily cap applies. Sent today <Num className="text-fg">{fmtInt(w.sent_today)}</Num>.</>
              )}
            </p>
            <WarmupChart days={warmDays} dates={w.cap_today == null} />
            <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-[12px] text-muted">
              <span className="flex items-center gap-[6px]"><i className="inline-block w-[8px] h-[8px] rounded-[2px]" style={{ background: "var(--accent)", opacity: 0.85 }} />Sent</span>
              {w.cap_today != null && (
                <>
                  <span className="flex items-center gap-[6px]"><i className="inline-block w-[8px] h-[8px] rounded-[2px]" style={{ background: "var(--warn)", opacity: 0.85 }} />Over <Num>95%</Num> of cap</span>
                  <span className="flex items-center gap-[6px]"><i className="inline-block w-[12px] h-px" style={{ background: "var(--fg-2)" }} />Daily cap</span>
                </>
              )}
            </div>
            {w.cap_today != null && <WarmupPlan w={w} domainId={domainId} onSaved={(n) => { if (n && typeof n === "object" && "day" in n) warm.mutate(() => n); warm.reload(); list.reload(); }} />}
          </>
        ) : (
          <div className="border-y border-line py-4 text-[13px] text-muted max-w-[72ch] leading-[1.55]">
            {outbox && outbox.warmup_day == null
              ? <>This domain is warm. No daily cap applies.</>
              : warm.err && !warm.notFound
                ? <>Couldn't load the warmup ledger: <span className="mono text-fg-2">{warm.err.message}</span> <button type="button" className="link ml-1" onClick={warm.reload}>Retry</button></>
                : <>Warmup starts on this domain's first send: <Num>300</Num> a day, growing <Num>×1.25</Num> per healthy day up to <Num>10,000</Num>.</>}
          </div>
        )}
      </Section>}

      {/* ---------- Reputation ---------- */}
      {tab === "reputation" && <Section title="Reputation" sub="Health ladder for this domain. Orangepost enforces its own thresholds, not Resend's account limits.">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] items-start">
          {health.loading && !outbox ? (
            <div><Skeleton h={8} /><Skeleton w="70%" h={11} className="mt-3" /><Skeleton w="50%" h={11} className="mt-2" /></div>
          ) : (
            <HealthLadder
              level={level}
              bounceRate={health.data?.bounce_rate_7d ?? outbox?.bounce_7d ?? null}
              complaintRate={health.data?.complaint_rate_7d ?? outbox?.complaint_7d ?? null}
              sent7d={health.data?.sent_7d} delivered7d={health.data?.delivered_7d}
            />
          )}
          <div className="min-w-0">
            {health.loading ? (
              <div className="grid gap-6"><Skeleton h={96} /><Skeleton h={96} /></div>
            ) : histPoints.bounce.length > 1 ? (
              <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
                <RateLine label="Bounce rate" points={histPoints.bounce} limit={0.02} />
                <RateLine label="Complaint rate" points={histPoints.complaint} limit={0.0005} digits={2} axis />
              </div>
            ) : (
              <div className="min-h-[56px] py-3 flex items-center border-y border-line text-[13px] text-muted">
                {health.err && !health.notFound
                  ? <span>Couldn't load reputation history. <button type="button" className="link ml-1" onClick={health.reload}>Retry</button></span>
                  : <span>No history yet. A snapshot is taken every <Num>15</Num> minutes once mail goes out.</span>}
              </div>
            )}
          </div>
        </div>
      </Section>}

      {/* ---------- DNS ---------- */}
      {tab === "dns" && <Section title="DNS records" sub="Looked up over DNS-over-HTTPS. Click a value to copy it." actions={<Button size="sm" busy={verify.busy} onClick={() => verify.run()}>Check DNS</Button>}>
        {detail.loading ? (
          <div className="grid gap-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} h={28} i={i} />)}</div>
        ) : records.length ? (
          <DnsTable records={records} />
        ) : (
          <div className="border-y border-line py-4">
            <div className="text-[13px] font-semibold">{status === "verified" ? "Verified in Cloudflare. Records not looked up yet" : "DNS hasn't been checked yet"}</div>
            <p className="text-[13px] text-muted mt-1 leading-[1.55] max-w-[72ch]">Use Check DNS to look up SPF, DKIM, DMARC and the return-path MX for {name}. Cloudflare manages SPF and DKIM when the zone is on Cloudflare.</p>
          </div>
        )}
      </Section>}

      {/* ---------- Settings ---------- */}
      {tab === "settings" && <Section title="Settings" className="pb-12">
        <div className="divide-y divide-line border-t border-line">
          <SettingRow title="Transactional cap policy" description="What happens to transactional mail once the warmup cap is reached. Warn keeps OTPs flowing even past the warmup cap.">
            <div className="flex md:justify-end">
              <Segmented
                label="Transactional cap policy" value={pol}
                onChange={(v) => { if (!d) return; detail.mutate((x) => (x ? { ...x, transactional_policy: v } : x)); void policy.run(v); }}
                options={[{ id: "enforce", label: "Enforce", disabled: !d }, { id: "warn", label: "Warn", disabled: !d }, { id: "bypass", label: "Bypass", disabled: !d }]}
              />
            </div>
          </SettingRow>
        </div>
        <h3 className="eyebrow mt-8 mb-2">Advanced</h3>
        <div className="divide-y divide-line border-t border-line">
          <SettingRow title="Open tracking" description={<>Adds a tracking pixel to mail sent from this domain. This overrides the global default (<span className="mono text-fg-2">TRACK_OPENS</span>).</>}>
            <div className="flex items-center gap-3 md:justify-end"><span className="text-[12px] text-faint">{d?.open_tracking ? "On" : "Off"}</span><Toggle checked={!!d?.open_tracking} onChange={(v) => void setTracking("open_tracking", v)} label="Open tracking" disabled={!d || trackBusy !== null} /></div>
          </SettingRow>
          <SettingRow title="Click tracking" description={<>Rewrites links through <span className="mono text-fg-2">/t</span> for mail sent from this domain. This overrides the global default (<span className="mono text-fg-2">TRACK_CLICKS</span>).</>}>
            <div className="flex items-center gap-3 md:justify-end"><span className="text-[12px] text-faint">{d?.click_tracking ? "On" : "Off"}</span><Toggle checked={!!d?.click_tracking} onChange={(v) => void setTracking("click_tracking", v)} label="Click tracking" disabled={!d || trackBusy !== null} /></div>
          </SettingRow>
        </div>
      </Section>}

      <TypedConfirm
        open={removing} onClose={() => setRemoving(false)} onConfirm={() => remove.run()} busy={remove.busy}
        phrase={`REMOVE ${name}`} title="Stop tracking this domain?" confirmLabel="Stop tracking"
        body={<>This deletes the warmup ledger and usage history for {name}. The domain stays onboarded in Cloudflare, and Orangepost registers it again on its next send.</>}
      />
    </div>
  );
}

export default DomainDetail;
