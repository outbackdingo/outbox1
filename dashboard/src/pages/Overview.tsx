import { useMemo, useState, type ReactNode } from "react";
import { ArrowRight, CaretDown, Check, Key, PaperPlaneTilt, Pulse } from "@phosphor-icons/react";
import {
  broadcastsApi, domainsApi, emailsApi, statsApi, useApi,
  type ApiState, type BroadcastListItem, type Domain, type Email, type EmailList, type HealthLevel, type HealthStats, type List, type SetupStatus, type Stats, type Totals,
} from "../api";
import { abs, rel } from "../format";
import { href } from "../router";
import { ApiButton } from "../components/ApiDrawer";
import {
  BroadcastBadge, Button, Callout, CodeBlock, Dot, ErrorState, HealthLadder, Legend, Num, PageHeader, Progress, RefreshEdge,
  Segmented, Skeleton, StatStrip, TrendChart, VolumeChart, change, Delta, dayLabel, fmtCompact, fmtInt, fmtRatio, healthColor, lastDays, statusDef, TONE_COLOR, type StatItem, type Tone,
} from "../ui";
import { firstEmailCurl, SendTestModal, usePublicBase } from "./Emails";

type Range = "24h" | "7d" | "14d" | "30d";
const SPAN: Record<Range, number> = { "24h": 1, "7d": 7, "14d": 14, "30d": 30 };
const RANGES: { id: Range; label: string }[] = [{ id: "24h", label: "24h" }, { id: "7d", label: "7d" }, { id: "14d", label: "14d" }, { id: "30d", label: "30d" }];
const RANGE_KEY = "outbox.overview.range";

/* Account context thresholds (FEATURE_PLAN lib/safety.ts): Healthy ceiling, min samples. */
const BOUNCE_LIMIT = 0.02;
const COMPLAINT_LIMIT = 0.0005;
const MIN_SENT = 200;
const MIN_DELIVERED = 1000;
const BOUNCE_EDGES = [0.02, 0.03, 0.05, 0.06];
const COMPLAINT_EDGES = [0.0005, 0.0008, 0.001, 0.0015];
const LEVELS: HealthLevel[] = ["healthy", "warning", "flagged", "critical", "suspended"];

const LEVEL_TONE: Record<HealthLevel, Tone> = { healthy: "accent", warning: "warn", flagged: "warn", critical: "danger", suspended: "danger", quiet: "muted", insufficient: "muted" };
const LEVEL_LABEL: Record<HealthLevel, string> = { healthy: "Healthy", warning: "Warning", flagged: "Flagged", critical: "Critical", suspended: "Suspended", quiet: "Quiet", insufficient: "Low volume" };

function sum(rows: Totals[], k: keyof Totals) { return rows.reduce((a, r) => a + (r[k] ?? 0), 0); }

function grade(rate: number, edges: number[]) { let i = 0; while (i < edges.length && rate >= edges[i]!) i++; return i; }

/** Client-side fallback for /stats/health while the endpoint is not deployed. */
function localHealth(series: Totals[]): HealthStats {
  const sent = sum(series, "sent"), delivered = sum(series, "delivered"), bounced = sum(series, "bounced"), complained = sum(series, "complained");
  const b = sent ? bounced / sent : null, c = delivered ? complained / delivered : null;
  let idx = 0, armed = 0;
  if (sent >= MIN_SENT && b != null) { idx = Math.max(idx, grade(b, BOUNCE_EDGES)); armed++; }
  if (delivered >= MIN_DELIVERED && c != null) { idx = Math.max(idx, grade(c, COMPLAINT_EDGES)); armed++; }
  const level: HealthLevel = sent === 0 ? "quiet" : armed === 0 ? "insufficient" : LEVELS[idx]!;
  return { level, bounce_rate_7d: b, complaint_rate_7d: c, sent_7d: sent, delivered_7d: delivered, thresholds: {}, history: [] };
}


/** Rate change in percentage points ("▲ 0.3 pts"). Lower is better for bounce/complaint. */
function PtsDelta({ cur, prev, lowerIsBetter, digits = 1 }: { cur: number | null; prev: number | null; lowerIsBetter?: boolean; digits?: number }) {
  if (cur == null || prev == null) return null;
  const d = (cur - prev) * 100;
  if (Math.abs(d) < Math.pow(10, -digits) / 2) return <span className="mono text-[12px] text-faint">no change</span>;
  const good = lowerIsBetter ? d < 0 : d > 0;
  return (
    <span className="mono text-[12px]" style={{ color: good ? "var(--ok)" : "var(--danger)" }}>
      {d > 0 ? "▲" : "▼"} {Math.abs(d).toFixed(digits)} pts
    </span>
  );
}

export function Overview() {
  const [range, setRangeState] = useState<Range>(() => {
    try { const v = localStorage.getItem(RANGE_KEY) as Range | null; return v && v in SPAN ? v : "14d"; } catch { return "14d"; }
  });
  const setRange = (r: Range) => { setRangeState(r); try { localStorage.setItem(RANGE_KEY, r); } catch { /* storage unavailable */ } };
  const span = SPAN[range];
  const days = useMemo(() => lastDays(span), [span]);
  const prevDays = useMemo(() => lastDays(span * 2).slice(0, span), [span]);
  const [testOpen, setTestOpen] = useState(false);
  const base = usePublicBase();

  const stats = useApi<Stats>(statsApi.path({ days: span * 2 }), 30000);
  const health = useApi<HealthStats>(statsApi.healthPath(), 60000);
  const week = useApi<Stats>(health.err ? statsApi.path({ days: 7 }) : null, 60000);
  const recent = useApi<EmailList>(emailsApi.listPath({ limit: 8 }), 15000);
  const bcasts = useApi<List<BroadcastListItem>>(broadcastsApi.listPath({ state: ["running", "paused"] }), 15000);
  const domains = useApi<List<Domain>>(domainsApi.listPath(), 60000);
  const setup = useApi<SetupStatus>(statsApi.setupPath(), 60000);

  const series = stats.data?.series ?? [];
  const cur = series.slice(-span);
  const prev = series.length > span ? series.slice(0, series.length - span) : [];
  const t = useMemo(() => ({
    sent: sum(cur, "sent"), delivered: sum(cur, "delivered"), bounced: sum(cur, "bounced"), complained: sum(cur, "complained"), opened: sum(cur, "opened"), suppressed: sum(cur, "suppressed"),
  }), [cur]);
  const p = useMemo(() => ({ sent: sum(prev, "sent"), delivered: sum(prev, "delivered"), bounced: sum(prev, "bounced"), complained: sum(prev, "complained"), opened: sum(prev, "opened") }), [prev]);
  const hasPrev = p.sent > 0;

  const hs: HealthStats | undefined = health.data ?? (week.data ? localHealth(week.data.series) : undefined);
  const level: HealthLevel | undefined = hs?.level;
  const neverSent = recent.data != null && recent.data.data.length === 0;
  const paused = (bcasts.data?.data ?? []).filter((b) => b.outbox?.state === "paused");
  const autoPaused = paused.filter((b) => b.outbox?.pause?.kind && b.outbox.pause.kind !== "manual");

  const requests = [
    { method: "GET" as const, path: statsApi.path({ days: span * 2 }), label: "Volume + rates" },
    { method: "GET" as const, path: statsApi.healthPath(), label: "Reputation" },
    { method: "GET" as const, path: emailsApi.listPath({ limit: 8 }), label: "Recent emails" },
    { method: "GET" as const, path: broadcastsApi.listPath({ state: ["running", "paused"] }), label: "Active broadcasts" },
  ];

  return (
    <div>
      <PageHeader
        title="Overview"
        actions={
          <>
            <Segmented label="Range" options={RANGES} value={range} onChange={setRange} />
            <ApiButton requests={requests} title="Overview API" />
          </>
        }
      />
      <div className="pad -mt-2 mb-2"><RefreshEdge loading={stats.refreshing} error={!!stats.err && !!stats.data} /></div>

      {neverSent ? (
        <EmptyOverview setup={setup.data} base={base} onTest={() => setTestOpen(true)} />
      ) : (
        <>
          <HealthCallouts level={level} hs={hs} autoPaused={autoPaused} />

          {stats.err && !stats.data ? (
            <div className="pad"><ErrorState title="Couldn't load stats" error={stats.err} onRetry={stats.reload} ghost={false} /></div>
          ) : (
            <MetricBoard items={statItems(t, p, hasPrev)} stats={stats.data} days={days} prevDays={prevDays} loading={stats.loading} />
          )}

          <div className="pad mt-10 grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
            <RecentEmails list={recent} />
            <div className="min-w-0 flex flex-col gap-10">
              <Reputation hs={hs} loading={health.loading || week.loading} err={health.err ?? week.err} retry={() => { health.reload(); week.reload(); }}
                autoPaused={autoPaused.length} suppressedToday={sum(series.slice(-1), "suppressed")} />
              <ActiveBroadcasts list={bcasts} />
              <DomainList list={domains} />
            </div>
          </div>
        </>
      )}

      <SendTestModal open={testOpen} onClose={() => setTestOpen(false)} onSent={() => { recent.reload(); setup.reload(); }} />
    </div>
  );
}

/* ---------- stat strip ---------- */

function statItems(t: { sent: number; delivered: number; bounced: number; complained: number; opened: number }, p: typeof t, hasPrev: boolean): StatItem[] {
  const rate = (n: number, d: number) => (d > 0 ? n / d : null);
  const dr = rate(t.delivered, t.sent), br = rate(t.bounced, t.sent), cr = rate(t.complained, t.delivered), or = rate(t.opened, t.delivered);
  const prevRate = (n: number, d: number) => (hasPrev && d > 0 ? n / d : null);
  const lowSample = (d: number, min: number, noun: string): ReactNode => (d > 0 && d < min ? <><Num value={d} /> of <Num value={min} /> {noun} needed</> : null);
  return [
    {
      key: "sent", label: "Sent", info: `${fmtInt(t.sent)} emails sent`,
      value: fmtCompact(t.sent),
      caption: hasPrev ? <Delta value={change(t.sent, p.sent)} suffix=" vs prev" /> : null,
    },
    {
      key: "delivered", label: "Delivered", info: "delivered ÷ sent",
      value: t.sent > 0 && t.delivered === 0 ? "—" : fmtRatio(dr),
      count: fmtInt(t.delivered),
      caption: t.sent > 0 && t.delivered === 0 ? "awaiting events" : <PtsDelta cur={dr} prev={prevRate(p.delivered, p.sent)} />,
    },
    {
      key: "bounce", label: "Bounce rate", info: "bounced ÷ sent",
      value: fmtRatio(br), count: fmtInt(t.bounced),
      muted: t.sent > 0 && t.sent < MIN_SENT,
      caption: lowSample(t.sent, MIN_SENT, "sent") ?? <PtsDelta cur={br} prev={prevRate(p.bounced, p.sent)} lowerIsBetter />,
      threshold: { value: br, limit: BOUNCE_LIMIT, label: "Healthy ceiling 2%" },
    },
    {
      key: "complaint", label: "Complaint rate", info: "complained ÷ delivered",
      value: t.sent > 0 && t.delivered === 0 ? "—" : fmtRatio(cr, 2), count: fmtInt(t.complained),
      muted: t.delivered > 0 && t.delivered < MIN_DELIVERED,
      caption: t.sent > 0 && t.delivered === 0 ? "awaiting events" : lowSample(t.delivered, MIN_DELIVERED, "delivered") ?? <PtsDelta cur={cr} prev={prevRate(p.complained, p.delivered)} lowerIsBetter digits={2} />,
      threshold: { value: cr, limit: COMPLAINT_LIMIT, label: "Healthy ceiling 0.05%" },
    },
    {
      key: "open", label: "Open rate", info: "unique human opens ÷ delivered",
      value: t.delivered === 0 ? "—" : fmtRatio(or), count: fmtInt(t.opened),
      caption: t.delivered > 0 && t.opened === 0 ? <span>no opens recorded · tracking may be off</span> : <PtsDelta cur={or} prev={prevRate(p.opened, p.delivered)} />,
    },
  ];
}

/* ---------- header pill + callouts ---------- */

function HealthCallouts({ level, hs, autoPaused }: { level?: HealthLevel; hs?: HealthStats; autoPaused: BroadcastListItem[] }) {
  const out: ReactNode[] = [];
  if (level && hs && (level === "warning" || level === "flagged" || level === "critical" || level === "suspended")) {
    const severe = level === "critical" || level === "suspended";
    out.push(
      <Callout
        key="health" tone={severe ? "danger" : "warn"}
        title={severe ? `Reputation is ${LEVEL_LABEL[level]}. Broadcasts are paused.` : `Reputation is ${LEVEL_LABEL[level]}.`}
        actions={<a href="#health" onClick={(e) => { e.preventDefault(); const panel = document.querySelector<HTMLDetailsElement>("#health details"); if (panel) { panel.open = true; panel.scrollIntoView({ block: "nearest" }); } }} className="link text-[13px]">Review <ArrowRight size={12} /></a>}
      >
        Bounce rate is <Num>{fmtRatio(hs.bounce_rate_7d)}</Num> and complaint rate <Num>{fmtRatio(hs.complaint_rate_7d, 2)}</Num> over <Num>7</Num> days. Healthy is under <Num>2%</Num> and <Num>0.05%</Num>.
        {severe ? " Resume is refused until the rates recover." : " Clean the list before the next broadcast."}
      </Callout>,
    );
  }
  if (autoPaused.length) {
    const b = autoPaused[0]!;
    out.push(
      <Callout
        key="paused" tone="danger"
        title={autoPaused.length === 1 ? `${b.name || "A broadcast"} was paused automatically` : <><Num value={autoPaused.length} /> broadcasts were paused automatically</>}
        actions={<a href={href(`/broadcasts/${b.id}`)} className="link text-[13px]">Review <ArrowRight size={12} /></a>}
      >
        {b.outbox?.pause?.reason ?? "A safety threshold was crossed."}
      </Callout>,
    );
  }
  if (!out.length) return null;
  return <div className="pad flex flex-col gap-2 mb-6">{out}</div>;
}

/* ---------- metric board: the stat row doubles as tabs for one large chart ---------- */

type MetricKey = "sent" | "delivered" | "bounce" | "complaint" | "open";
const METRIC_KEY = "outbox.overview.metric";

const pct = (digits: number) => (v: number) => `${(v * 100).toFixed(digits)}%`;
const METRIC: Record<Exclude<MetricKey, "sent">, { label: string; num: keyof Totals; den: keyof Totals; limit?: number; good: boolean; digits: number; zoom?: boolean }> = {
  delivered: { label: "Delivered", num: "delivered", den: "sent", good: true, digits: 1, zoom: true },
  bounce: { label: "Bounce rate", num: "bounced", den: "sent", limit: BOUNCE_LIMIT, good: false, digits: 1 },
  complaint: { label: "Complaint rate", num: "complained", den: "delivered", limit: COMPLAINT_LIMIT, good: false, digits: 2 },
  open: { label: "Human opens", num: "opened", den: "delivered", good: true, digits: 1 },
};

function MetricBoard({ items, stats, days, prevDays, loading }: { items: StatItem[]; stats?: Stats; days: string[]; prevDays: string[]; loading: boolean }) {
  const [sel, setSelState] = useState<MetricKey>(() => {
    try { const v = localStorage.getItem(METRIC_KEY) as MetricKey | null; return v && items.some((i) => i.key === v) ? v : "sent"; } catch { return "sent"; }
  });
  const setSel = (k: MetricKey) => { setSelState(k); try { localStorage.setItem(METRIC_KEY, k); } catch { /* storage unavailable */ } };
  const byDay = useMemo(() => new Map((stats?.series ?? []).map((r) => [r.day, r])), [stats]);
  const rateSeries = (ds: string[], k: Exclude<MetricKey, "sent">) => ds.map((d) => {
    const r = byDay.get(d), m = METRIC[k];
    const den = (r?.[m.den] as number | undefined) ?? 0;
    // Sent but no delivery or bounce events yet (today, usually): a gap, not a fake drop to 0%.
    if (k === "delivered" && ((r?.delivered ?? 0) + (r?.bounced ?? 0) + (r?.failed ?? 0)) === 0) return null;
    return den > 0 ? ((r?.[m.num] as number | undefined) ?? 0) / den : null;
  });
  const onKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = items[(i + (e.key === "ArrowRight" ? 1 : items.length - 1)) % items.length]!;
    setSel(next.key as MetricKey);
    (e.currentTarget.parentElement?.children[items.indexOf(next)] as HTMLElement | undefined)?.focus();
  };

  const selected = items.find((it) => it.key === sel)!;
  const current = sel === "sent" ? [] : rateSeries(days, sel);
  const previous = sel === "sent" ? [] : rateSeries(prevDays, sel);
  const rows = stats?.series.slice(-days.length) ?? [];
  const volumeLegend = [
    { label: "Delivered", color: "var(--chart-orange)", opacity: 0.85, show: rows.some(r => r.delivered) },
    { label: "Pending", color: "var(--st-sent)", opacity: 0.4, show: rows.some(r => (r.sent ?? 0) > (r.delivered ?? 0) + (r.bounced ?? 0) + (r.failed ?? 0) + (r.complained ?? 0)) },
    { label: "Bounced", color: "var(--danger)", show: rows.some(r => r.bounced || r.failed) },
    { label: "Complained", hatch: true, show: rows.some(r => r.complained) },
  ].filter(item => item.show);

  return (
    <section className="pad mt-2" aria-label="Delivery metrics">
      {loading ? <MetricBoardSkeleton /> : (
        <>
          <div role="tablist" aria-label="Metric" className={METRIC_GRID}>
            {items.map((it, i) => {
              const on = it.key === sel;
              return (
                <button
                  key={it.key} type="button" role="tab" aria-selected={on} tabIndex={on ? 0 : -1}
                  onClick={() => setSel(it.key as MetricKey)} onKeyDown={(e) => onKey(e, i)}
                  className="metric-tab reveal flex flex-col gap-1 text-left rounded-[10px] px-2 sm:px-3 py-2.5 min-w-0"
                  title={it.info} aria-controls="metric-chart" id={`metric-${it.key}`}
                  data-on={on || undefined} style={{ ["--i" as string]: i }}
                >
                  <span className={`text-[12px] sm:text-[13px] font-medium ${on ? "text-fg" : "text-muted"}`}>{it.label}</span>
                  <span className="mono text-[21px] sm:text-[24px] xl:text-[28px] font-medium tracking-[-0.035em] leading-tight" style={it.muted ? { color: "var(--muted)" } : it.threshold && it.threshold.value != null && it.threshold.value >= it.threshold.limit ? { color: "var(--danger)" } : undefined}>{it.value}</span>
                </button>
              );
            })}
          </div>

          <div className="mt-5" key={sel} role="tabpanel" id="metric-chart" aria-labelledby={`metric-${sel}`}>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-3 text-[12px] text-muted">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                {sel === "sent" ? (
                  <span className="mono">{dayLabel(days[0]!)}{days.length > 1 && ` – ${dayLabel(days[days.length - 1]!)}`}</span>
                ) : (
                  <span><Num>{selected.count}</Num> {sel === "bounce" ? "bounces" : sel === "complaint" ? "complaints" : METRIC[sel].label.toLowerCase()}</span>
                )}
                {selected.caption}
              </div>
              {sel === "sent" ? <Legend items={volumeLegend} /> : (
                <span className="flex flex-wrap items-center gap-4">
                  <span className="flex items-center gap-[6px]"><i className="inline-block w-[12px] h-[2px] rounded-full" style={{ background: METRIC[sel].good ? "var(--accent)" : "var(--fg-2)" }} />This period</span>
                  {previous.some(v => v != null) && <span className="flex items-center gap-[6px]"><i className="inline-block w-[12px] border-t border-dashed" style={{ borderColor: "var(--faint)" }} />Previous</span>}
                  {selected.threshold && <span className="flex items-center gap-[6px]"><i className="inline-block w-[12px] border-t border-dashed" style={{ borderColor: "var(--danger)" }} />Limit <Num>{fmtRatio(selected.threshold.limit, sel === "complaint" ? 2 : 0)}</Num></span>}
                </span>
              )}
            </div>
            {sel === "sent" ? (
              <VolumeChart stats={stats} days={days.length} height={208} />
            ) : (
              <TrendChart height={208}
                points={days.map((d, i) => ({ day: d, value: current[i] ?? null }))}
                prev={previous}
                limit={METRIC[sel].limit}
                label={METRIC[sel].label}
                format={pct(METRIC[sel].digits)}
                color={METRIC[sel].good ? "var(--accent)" : "var(--fg-2)"}
                zoom={METRIC[sel].zoom}
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}

const METRIC_GRID = "grid grid-cols-2 gap-1 -mx-2 sm:-mx-3 sm:grid-cols-5 max-sm:[&>:first-child]:col-span-2";

function MetricBoardSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading metrics">
      <div className={METRIC_GRID}>
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="py-3 px-2 sm:px-3">
            <Skeleton w={72} h={12} i={i} /><Skeleton w={85} h={28} className="mt-2" i={i} />
          </div>
        ))}
      </div>
      <div className="mt-12 h-[208px] flex items-end gap-[4px]">
        {Array.from({ length: 14 }).map((_, i) => <Skeleton key={i} i={i} h={`${30 + ((i * 37) % 60)}%`} className="flex-1" />)}
      </div>
    </div>
  );
}

/* ---------- reputation (compact, right column) ---------- */

function Reputation({ hs, loading, err, retry, autoPaused, suppressedToday }: {
  hs?: HealthStats; loading: boolean; err: unknown; retry: () => void; autoPaused: number; suppressedToday: number;
}) {
  const tone = hs ? LEVEL_TONE[hs.level] : "muted";
  return (
    <section id="health" className="min-w-0 scroll-mt-6">
      {hs ? (
        <details className="group border-b border-line">
          <summary className="flex items-center gap-2 pb-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
            <h2 className="t-h2 mr-auto">Reputation</h2>
            <span className="flex items-center gap-2 text-[12.5px] font-medium" style={{ color: tone === "muted" ? "var(--fg-2)" : TONE_COLOR[tone] }}>
              <Dot tone={tone} />{LEVEL_LABEL[hs.level]}
            </span>
            <CaretDown size={13} className="text-muted group-open:rotate-180" />
          </summary>
          <p className="text-[12px] text-muted mb-4">Last <Num>7</Num> days</p>
          <HealthLadder level={hs.level} bounceRate={hs.bounce_rate_7d} complaintRate={hs.complaint_rate_7d} sent7d={hs.sent_7d} delivered7d={hs.delivered_7d} />
          <p className="my-3 text-[12px] text-muted flex flex-wrap gap-x-2 gap-y-1">
            <span><Num className="text-fg-2" value={autoPaused} /> auto-paused</span><span>·</span>
            <span><Num className="text-fg-2" value={suppressedToday} /> suppressed today</span><span>·</span>
            <span>broadcasts stop at Critical</span>
          </p>
        </details>
      ) : loading ? (
        <div aria-busy="true"><Skeleton h={8} className="w-full" /><Skeleton h={11} w={260} className="mt-3" /><Skeleton h={12} w={200} className="mt-3" /></div>
      ) : (
        <ErrorState title="Couldn't load reputation" error={err} onRetry={retry} ghost={false} />
      )}
    </section>
  );
}

/* ---------- recent emails ---------- */

const RECENT_GRID = "grid grid-cols-[16px_minmax(0,1fr)_auto] sm:grid-cols-[16px_minmax(0,1fr)_minmax(0,1.3fr)_64px] items-center gap-x-3";

function RecentEmails({ list }: { list: ApiState<EmailList> }) {
  const rows = list.data?.data ?? [];
  return (
    <section className="min-w-0">
      <div className="flex items-end justify-between gap-4 mb-2">
        <h2 className="t-h2">Recent emails</h2>
        <a href={href("/emails")} className="link text-[12.5px]">View all <ArrowRight size={12} /></a>
      </div>
      <div className="border-t border-line">
        {list.loading ? Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className={`${RECENT_GRID} h-[36px] border-b border-line px-1`} aria-hidden>
            <Skeleton w={8} h={8} i={i} style={{ borderRadius: 99 }} />
            <Skeleton w={`${55 + ((i * 13) % 30)}%`} i={i} />
            <Skeleton w="70%" i={i} className="hidden sm:block" />
            <Skeleton w={36} i={i} className="ml-auto" />
          </div>
        )) : list.err && !list.data ? (
          <div className="pt-1"><ErrorState title="Couldn't load recent emails" error={list.err} onRetry={list.reload} /></div>
        ) : rows.length === 0 ? (
          <p className="py-4 text-[13px] text-muted">No emails yet.</p>
        ) : (
          <>
            {rows.map((e, i) => <RecentRow key={e.id} e={e} i={i} />)}
            {rows.length < 5 && (
              <p className="h-[36px] flex items-center px-1 text-[12px] text-faint border-b border-line">
                That's all <Num value={rows.length} className="mx-1" /> {rows.length === 1 ? "email" : "emails"} so far.
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function RecentRow({ e, i }: { e: Email; i: number }) {
  const def = statusDef(e.status);
  const I = def.icon;
  const v = e.sent_at ?? e.created_at;
  return (
    <a href={href(`/emails/${e.id}`)} className={`${RECENT_GRID} h-[36px] border-b border-line px-1 row-in hover:bg-hover transition-colors`} style={{ ["--i" as string]: i }}>
      <span className="inline-flex" title={def.label}><I size={12} weight="bold" style={{ color: TONE_COLOR[def.tone] }} /></span>
      <span className="text-[13px] font-medium text-fg truncate">{e.to?.[0] ?? "—"}{e.to.length > 1 && <span className="mono text-[11px] text-faint ml-1">+{e.to.length - 1}</span>}</span>
      <span className="hidden sm:block text-[13px] text-muted truncate">{e.subject || <span className="text-faint">(no subject)</span>}</span>
      <time className="mono text-[12px] text-faint text-right whitespace-nowrap" title={abs(v)}>{rel(v).replace(" ago", "")}</time>
    </a>
  );
}

/* ---------- active broadcasts ---------- */

function ActiveBroadcasts({ list }: { list: ApiState<List<BroadcastListItem>> }) {
  const rows = [...(list.data?.data ?? [])].sort((a, b) => Number(b.outbox?.state === "paused") - Number(a.outbox?.state === "paused"));
  return (
    <section className="min-w-0">
      <div className="flex items-end justify-between gap-4 mb-2">
        <h2 className="t-h2">Active broadcasts</h2>
        <a href={href("/broadcasts")} className="link text-[12.5px]">All broadcasts <ArrowRight size={12} /></a>
      </div>
      <div className="border-t border-line">
        {list.loading ? [0, 1].map((i) => (
          <div key={i} className="h-[56px] border-b border-line flex flex-col justify-center gap-2" aria-hidden>
            <Skeleton w="50%" i={i} /><Skeleton h={4} className="w-full" i={i} />
          </div>
        )) : list.err && !list.data ? (
          <p className="py-3 text-[13px] text-muted">Couldn't load broadcasts. <button type="button" className="link" onClick={list.reload}>Retry</button></p>
        ) : rows.length === 0 ? (
          <p className="h-[56px] flex items-center text-[13px] text-muted border-b border-line">
            No broadcasts sending.&nbsp;<a href={href("/broadcasts/new")} className="link">New broadcast <ArrowRight size={12} /></a>
          </p>
        ) : rows.map((b) => <BroadcastRow key={b.id} b={b} />)}
      </div>
    </section>
  );
}

function BroadcastRow({ b }: { b: BroadcastListItem }) {
  const o = b.outbox;
  const c = o?.counts;
  const total = c?.total ?? 0;
  const sent = c?.sent ?? 0;
  const isPaused = o?.state === "paused";
  const auto = isPaused && !!o?.pause?.kind && o.pause.kind !== "manual";
  const ramp = o?.ramp;
  return (
    <a href={href(`/broadcasts/${b.id}`)} className="block py-[10px] border-b border-line hover:bg-hover transition-colors -mx-1 px-1">
      <div className="flex items-center justify-between gap-3 min-w-0">
        <span className="text-[13px] font-medium truncate">{b.name || "Untitled"}</span>
        <BroadcastBadge state={o?.state ?? "running"} pauseKind={o?.pause?.kind} nextAt={o?.next_batch_at} started={sent > 0} />
      </div>
      <Progress className="mt-2" value={sent} max={total || 1} tone={isPaused ? (auto ? "danger" : "warn") : "accent"} live={o?.state === "running"} label={`${sent} of ${total} sent`} />
      <div className="mt-[6px] flex items-center justify-between gap-3 text-[12px]">
        {isPaused ? (
          <span className="truncate" style={{ color: auto ? "var(--danger)" : "var(--warn)" }}>{o?.pause?.reason ?? "Paused"} · <span className="text-fg">Review →</span></span>
        ) : (
          <span className="text-muted truncate">
            {ramp && ramp.mode !== "none" ? <>day <Num value={ramp.day} />{ramp.days_total ? <> of <Num value={ramp.days_total} /></> : null}</> : "sending"}
            {(c?.failed ?? 0) > 0 && <span className="text-danger"> · <Num value={c!.failed} /> failed</span>}
          </span>
        )}
        <span className="mono text-fg-2 flex-none">{fmtInt(sent)} / {fmtInt(total)}</span>
      </div>
    </a>
  );
}

/* ---------- domains ---------- */

function DomainList({ list }: { list: ApiState<List<Domain>> }) {
  const rows = list.data?.data ?? [];
  return (
    <section className="min-w-0">
      <div className="flex items-end justify-between gap-4 mb-2">
        <h2 className="t-h2">Domains</h2>
        {rows.length > 5 && <a href={href("/domains")} className="link text-[12.5px]">View all <Num value={rows.length} /> <ArrowRight size={12} /></a>}
      </div>
      <div className="border-t border-line">
        {list.loading ? [0, 1].map((i) => (
          <div key={i} className="h-[36px] border-b border-line flex items-center gap-3" aria-hidden><Skeleton w={10} h={10} i={i} /><Skeleton w="40%" i={i} /><span className="flex-1" /><Skeleton w={40} i={i} /></div>
        )) : list.err && !list.data ? (
          <p className="py-3 text-[13px] text-muted">Couldn't load domains. <button type="button" className="link" onClick={list.reload}>Retry</button></p>
        ) : rows.length === 0 ? (
          <p className="h-[36px] flex items-center text-[13px] text-muted border-b border-line">No sending domains yet. They appear after the first send.</p>
        ) : rows.slice(0, 5).map((d) => {
          const o = d.outbox;
          return (
            <a key={d.name} href={href(`/domains/${encodeURIComponent(d.name)}`)} className="h-[36px] border-b border-line flex items-center gap-3 hover:bg-hover transition-colors -mx-1 px-1 min-w-0">
              <Dot square size={10} ring={o?.health === "insufficient"} color={healthColor(o?.health)} title={o?.health ? LEVEL_LABEL[o.health] : "No health data"} />
              <span className="text-[13px] truncate min-w-0 flex-1">{d.name}</span>
              {o?.warmup_day != null && (
                <span className="hidden sm:flex items-center gap-2 flex-none text-[12px] text-muted">
                  <span className="mono">D{o.warmup_day} · {fmtInt(o.sent_today)}/{o.cap_today != null ? fmtInt(o.cap_today) : "∞"}</span>
                  {o.cap_today ? <Progress value={o.sent_today} max={o.cap_today} style={{ width: 40 }} tone={o.sent_today >= o.cap_today ? "warn" : "accent"} /> : null}
                </span>
              )}
              <span className="mono text-[12px] text-fg-2 w-[64px] text-right flex-none" title={o ? "Bounce rate, 7 days" : "Emails sent"}>
                {o ? fmtRatio(o.bounce_7d) : fmtInt(d.emails)}
              </span>
            </a>
          );
        })}
      </div>
    </section>
  );
}

/* ---------- empty account ---------- */

function EmptyOverview({ setup, base, onTest }: { setup?: SetupStatus; base: string; onTest: () => void }) {
  const ok = (id: string) => !!setup?.checks.find((c) => c.id === id)?.ok;
  const steps: { id: string; title: string; body: ReactNode; action: ReactNode; icon: ReactNode }[] = [
    { id: "api_key", title: "Create an API key", body: "Your app authenticates with it. Scope it to one domain if you like.", icon: <Key size={14} />, action: <Button size="sm" to="/api-keys">Create key</Button> },
    { id: "sent", title: "Send a test email", body: "Proves Cloudflare Email Service accepts mail from your domain.", icon: <PaperPlaneTilt size={14} />, action: <Button size="sm" variant="primary" onClick={onTest}>Send test</Button> },
    { id: "events", title: "Subscribe the events queue", body: <>Delivery, bounce and complaint events flow in through <span className="mono">outbox-events</span>.</>, icon: <Pulse size={14} />, action: <Button size="sm" to="/setup">Open setup</Button> },
  ];
  const dash: StatItem[] = ["Sent", "Delivered", "Bounce rate", "Complaint rate", "Human open rate"].map((l) => ({ key: l, label: l, value: <span style={{ color: "var(--ghost)" }}>—</span> }));
  return (
    <>
      <StatStrip items={dash} className="mt-2" />
      <section className="pad mt-10 grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="min-w-0">
          <h2 className="t-h2">Send your first email</h2>
          <p className="text-[13px] text-muted mt-1 max-w-[52ch]">Nothing has gone out yet. Three steps and this page fills with delivery, reputation and warmup data.</p>
          <ol className="mt-5 border-t border-line">
            {steps.map((s, i) => (
              <li key={s.id} className="py-4 border-b border-line flex items-start gap-4 reveal" style={{ ["--i" as string]: i }}>
                <span className="mono text-[12px] w-[22px] flex-none pt-[2px]" style={{ color: ok(s.id) ? "var(--ok)" : "var(--faint)" }}>
                  {ok(s.id) ? <Check size={13} weight="bold" /> : String(i + 1).padStart(2, "0")}
                </span>
                <div className="min-w-0 flex-1">
                  <div className={`text-[13px] font-medium ${ok(s.id) ? "text-muted" : "text-fg"}`}>{s.title}</div>
                  <div className="text-[12.5px] text-muted mt-[2px] leading-[1.5]">{s.body}</div>
                </div>
                <div className="flex-none">{ok(s.id) ? <span className="text-[12px] text-faint">Done</span> : s.action}</div>
              </li>
            ))}
          </ol>
        </div>
        <div className="min-w-0">
          <h2 className="t-h2 mb-3">Or call the API</h2>
          <CodeBlock code={firstEmailCurl(base)} lang="bash" title="POST /emails" />
        </div>
      </section>
    </>
  );
}
