import { useMemo } from "react";
import { usageApi, useApi, type Usage as UsageT, type UsageDay } from "../api";
import { dayLabel } from "../Chart";
import { DataTable, ErrorState, Legend, Num, PageHeader, Section, Skeleton, StatStrip, VolumeChart, fmtInt, type Col, type StatItem } from "../ui";

/* Usage: the last 30 days (UTC) from emails, delivery events and request logs, plus the current month. */

const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

const COLS: Col<UsageDay>[] = [
  { id: "day", head: "Day", w: "88px", mono: true, skeleton: 48, cell: (d) => <span className="text-[12px] text-fg-2">{dayLabel(d.day)}</span> },
  { id: "sent", head: "Sent", w: "minmax(64px,1fr)", right: true, mono: true, cell: (d) => <Cell v={d.sent} /> },
  { id: "tx", head: "Transactional", w: "minmax(64px,1fr)", right: true, mono: true, hideBelow: "md", cell: (d) => <Cell v={d.transactional} /> },
  { id: "bc", head: "Broadcast", w: "minmax(64px,1fr)", right: true, mono: true, hideBelow: "md", cell: (d) => <Cell v={d.broadcast} /> },
  { id: "del", head: "Delivered", w: "minmax(64px,1fr)", right: true, mono: true, cell: (d) => <Cell v={d.delivered} /> },
  { id: "bnc", head: "Bounced", w: "minmax(64px,1fr)", right: true, mono: true, hideBelow: "md", cell: (d) => <Cell v={d.bounced} bad /> },
  { id: "cmp", head: "Complained", w: "minmax(64px,1fr)", right: true, mono: true, hideBelow: "md", cell: (d) => <Cell v={d.complained} bad /> },
  { id: "req", head: "Requests", w: "minmax(64px,1fr)", right: true, mono: true, cell: (d) => <Cell v={d.requests} /> },
];

function Cell({ v, bad }: { v: number; bad?: boolean }) {
  return <span className="text-[12px]" style={{ color: v === 0 ? "var(--faint)" : bad ? "var(--danger)" : "var(--fg-2)" }}>{fmtInt(v)}</span>;
}

export function Usage() {
  const usage = useApi<UsageT>(usageApi.path(), 60000);
  const d = usage.data;
  const items = useMemo<StatItem[]>(() => {
    if (!d) return [];
    const m = d.month;
    const bars = (k: keyof UsageDay) => d.series.map((x) => x[k] as number);
    const labels = d.series.map((x) => dayLabel(x.day));
    return [
      { key: "sent", label: "Sent", value: <Num value={m.sent} />, caption: <><Num value={m.transactional} /> transactional, <Num value={m.broadcast} /> broadcast</>, bars: bars("sent"), barLabels: labels, barColor: "var(--accent)" },
      { key: "delivered", label: "Delivered", value: <Num value={m.delivered} />, bars: bars("delivered"), barLabels: labels },
      { key: "bounced", label: "Bounced", value: <Num value={m.bounced} />, bars: bars("bounced"), barLabels: labels, barColor: "var(--danger)" },
      { key: "complained", label: "Complained", value: <Num value={m.complained} />, bars: bars("complained"), barLabels: labels, barColor: "var(--danger)" },
      { key: "requests", label: "API requests", value: <Num value={m.requests} />, bars: bars("requests"), barLabels: labels },
    ];
  }, [d]);
  const rows = useMemo(() => (d ? [...d.series].reverse() : undefined), [d]);

  return (
    <div>
      <PageHeader title="Usage" sub={d ? <>{monthName(d.month.month)} so far, with the last 30 days underneath. Days are UTC.</> : "Month to date, with the last 30 days underneath. Days are UTC."} />
      {usage.err && !d ? (
        <div className="pad"><ErrorState title="Couldn't load usage" error={usage.err} onRetry={usage.reload} /></div>
      ) : !d ? (
        <><StatStrip.Skeleton n={5} /><Section title="Last 30 days"><Skeleton h={200} /></Section></>
      ) : (
        <>
          <StatStrip items={items} className="mt-2" />
          <Section title="Last 30 days" actions={<span className="hidden md:block"><Legend items={[
            { label: "Sent", color: "var(--st-sent)", opacity: 0.4 }, { label: "Delivered", color: "var(--accent)", opacity: 0.85 }, { label: "Bounced", color: "var(--danger)" }, { label: "Complained", hatch: true },
          ]} /></span>}>
            <VolumeChart series={d.series} days={30} />
          </Section>
          <Section title="By day">
            <DataTable<UsageDay> rows={rows} rowKey={(x) => x.day} cols={COLS} noun="day" compact sparse={false} skeletonRows={10} />
          </Section>
        </>
      )}
    </div>
  );
}
export default Usage;
