import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowRight, Copy, Pause, Plus, Prohibit, Trash, UploadSimple } from "@phosphor-icons/react";
import {
  broadcastsApi, contactsApi, segmentsApi, useApi,
  type BroadcastListItem, type BroadcastOutbox, type BroadcastState, type ContactListItem, type List, type Segment,
} from "../api";
import { navigate } from "../router";
import {
  BroadcastBadge, Button, Countdown, DataTable, Empty, FilterSelect, GhostRows, MergeText, Num, PageHeader, Progress, SearchInput, SortMenu, Tabs, Time, Toolbar,
  TypedConfirm, overlayOpen, useAction, useQueryParam, type Col, type SortState,
} from "../ui";
import { fmtClock, pctStr, statPct } from "../components/broadcast/delivery";
import { ApiButton } from "../components/ApiDrawer";

/* Broadcasts list (DESIGN_SPEC §5.4). Tabs filter on the native outbox.state via ?state=. */

type Row = BroadcastListItem & { outbox?: NonNullable<BroadcastListItem["outbox"]> & Partial<Pick<BroadcastOutbox, "next_batch_at" | "window" | "cap_today" | "sent_today">> };

const TABS: { id: string; label: string; states: BroadcastState[]; empty: string }[] = [
  { id: "", label: "All", states: [], empty: "No broadcasts yet." },
  { id: "draft", label: "Drafts", states: ["draft"], empty: "No drafts." },
  { id: "scheduled", label: "Scheduled", states: ["scheduled"], empty: "No scheduled broadcasts." },
  { id: "running", label: "Sending", states: ["running"], empty: "Nothing is sending right now." },
  { id: "paused", label: "Paused", states: ["paused"], empty: "No paused broadcasts." },
  { id: "completed", label: "Sent", states: ["completed"], empty: "No sent broadcasts yet." },
  { id: "canceled", label: "Canceled", states: ["canceled", "aborted"], empty: "No canceled broadcasts." },
];

const stateOf = (b: Row): BroadcastState => b.outbox?.state ?? (b.status === "queued" ? "running" : b.status === "sent" ? "completed" : (b.status as BroadcastState));
const dateOf = (b: Row) => {
  const s = stateOf(b);
  if (s === "scheduled") return b.scheduled_at ?? b.created_at;
  if (s === "running" || s === "paused" || s === "completed") return b.sent_at ?? b.created_at;
  return b.created_at;
};
const rate = (n: number, d: number) => (d > 0 ? statPct(n / d) : <span className="text-faint font-sans">—</span>);

export default function Broadcasts() {
  const [tab, setTab] = useQueryParam("state");
  const [q, setQ] = useQueryParam("q");
  const [seg, setSeg] = useQueryParam("segment");
  const [sort, setSort] = useState<SortState | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState<string[] | null>(null);

  const current = TABS.find((t) => t.id === tab) ?? TABS[0]!;
  const all = useApi<List<Row>>(broadcastsApi.listPath(), 15000);
  const scoped = useApi<List<Row>>(current.states.length ? broadcastsApi.listPath({ state: current.states }) : null, 15000);
  const src = current.states.length ? scoped : all;
  const segments = useApi<List<Segment>>(segmentsApi.listPath());
  const contacts = useApi<List<ContactListItem>>(contactsApi.listPath({ limit: 1 }));
  const noContacts = contacts.data != null && contacts.data.data.length === 0;
  const segName = useMemo(() => new Map((segments.data?.data ?? []).map((s) => [s.id, s.name])), [segments.data]);

  // N → new broadcast
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key.toLowerCase() !== "n" || e.metaKey || e.ctrlKey || e.altKey || overlayOpen()) return;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      navigate("/broadcasts/new");
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const b of all.data?.data ?? []) {
      const s = stateOf(b);
      const t = TABS.find((x) => x.states.includes(s));
      if (t) c[t.id] = (c[t.id] ?? 0) + 1;
    }
    c[""] = all.data?.data.length ?? 0;
    return c;
  }, [all.data]);

  const active = useMemo(
    () => (all.data?.data ?? []).filter((b) => ["running", "paused"].includes(stateOf(b))).sort((a, b) => (stateOf(a) === "paused" ? -1 : 0) - (stateOf(b) === "paused" ? -1 : 0)),
    [all.data],
  );

  const rows = useMemo(() => {
    if (!src.data) return undefined;
    const n = q.trim().toLowerCase();
    let r = src.data.data.filter((b) => (!n || `${b.name} ${b.subject ?? ""}`.toLowerCase().includes(n)) && (!seg || b.segment_id === seg || b.audience_id === seg || !!b.segment_ids?.includes(seg)));
    if (sort) {
      const val = (b: Row): string | number => {
        const c = b.outbox?.counts;
        switch (sort.id) {
          case "name": return b.name.toLowerCase();
          case "recipients": return c?.total ?? 0;
          case "delivered": return c && c.sent ? c.delivered / c.sent : -1;
          case "opened": return c && c.delivered ? c.opened / c.delivered : -1;
          default: return dateOf(b) ?? "";
        }
      };
      const dir = sort.dir === "asc" ? 1 : -1;
      r = [...r].sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * dir; });
    }
    return r;
  }, [src.data, q, seg, sort]);

  const refresh = () => { all.reload(); if (current.states.length) scoped.reload(); };
  const duplicate = useAction(async (ids: string[]) => { for (const id of ids) await broadcastsApi.duplicate(id); return ids.length; },
    { success: (n) => <>Duplicated <Num>{n}</Num> {n === 1 ? "broadcast" : "broadcasts"}</>, onSuccess: () => { setSelected(new Set()); refresh(); } });
  const remove = useAction(async (ids: string[]) => { for (const id of ids) await broadcastsApi.remove(id); return ids.length; },
    { success: (n) => <>Deleted <Num>{n}</Num> {n === 1 ? "broadcast" : "broadcasts"}</>, onSuccess: () => { setConfirmDelete(null); setSelected(new Set()); refresh(); } });
  const unschedule = useAction(async (ids: string[]) => { for (const id of ids) await broadcastsApi.cancel(id); return ids.length; },
    { success: (n) => <>Moved <Num>{n}</Num> back to drafts</>, onSuccess: () => { setSelected(new Set()); refresh(); } });

  const cols: Col<Row>[] = [
    {
      id: "name", head: "Name", w: "minmax(0, 2fr)", sortable: true, skeleton: "70%",
      cell: (b) => (
        <div className="min-w-0 py-2">
          <div className="dt-primary truncate">{b.name || "Untitled"}</div>
          <div className="dt-sub truncate hidden md:block">{b.subject ? <MergeText text={b.subject} /> : <span className="text-faint">No subject</span>}</div>
          {/* narrow: status folds under the name so the name keeps the width */}
          <div className="md:hidden mt-[2px]"><BroadcastBadge state={stateOf(b)} pauseKind={b.outbox?.pause?.kind} nextAt={b.outbox?.next_batch_at} started={(b.outbox?.counts?.sent ?? 0) > 0} /></div>
        </div>
      ),
    },
    { id: "status", head: "Status", w: "168px", hideBelow: "md", cell: (b) => <BroadcastBadge state={stateOf(b)} pauseKind={b.outbox?.pause?.kind} title={b.outbox?.pause?.reason ?? undefined} nextAt={b.outbox?.next_batch_at} started={(b.outbox?.counts?.sent ?? 0) > 0} /> },
    { id: "segment", head: "Segment", w: "minmax(0, 1fr)", hideBelow: "lg", cell: (b) => {
      const ids = b.segment_ids?.length ? b.segment_ids : [b.segment_id || b.audience_id];
      const names = ids.map((id) => segName.get(id)).filter(Boolean);
      return <span className="text-fg-2 truncate block">{names.length ? names.join(", ") : <span className="text-faint font-sans">—</span>}</span>;
    } },
    { id: "recipients", head: "Recipients", w: "96px", right: true, mono: true, hideBelow: "md", sortable: true, cell: (b) => (b.outbox?.counts.total ? b.outbox.counts.total.toLocaleString("en-US") : <span className="text-faint font-sans">—</span>) },
    { id: "delivered", head: "Delivered", w: "88px", right: true, mono: true, hideBelow: "md", sortable: true, cell: (b) => rate(b.outbox?.counts.delivered ?? 0, b.outbox?.counts.sent ?? 0) },
    { id: "opened", head: "Opened", w: "80px", right: true, mono: true, hideBelow: "xl", sortable: true, cell: (b) => rate(b.outbox?.counts.opened ?? 0, b.outbox?.counts.delivered ?? 0) },
    { id: "date", head: "Date", w: "92px", right: true, sortable: true, cell: (b) => <Time value={dateOf(b)} className="text-[12px] text-faint" /> },
  ];

  const filtered = !!q || !!seg || !!current.states.length;
  const searchEmpty = !!q || !!seg;

  return (
    <div>
      <PageHeader
        title="Broadcasts"
        sub="One message to a segment, sent gradually or all at once."
        actions={<>
          <ApiButton title="Broadcasts API" requests={[
            { method: "GET", path: "/broadcasts", label: "List broadcasts" },
            { method: "POST", path: "/broadcasts", label: "Create a broadcast", body: { segment_id: "seg_…", from: "News <news@example.com>", subject: "Hello {{{contact.first_name|there}}}", html: "<p>Hi {{{contact.first_name|there}}}</p>", name: "December notes" } },
          ]} />
          <Button variant="primary" icon={<Plus size={14} weight="bold" />} kbd="N" to="/broadcasts/new">New broadcast</Button>
        </>}
        tabs={<Tabs label="Broadcast state" value={current.id} onChange={(id) => { setSelected(new Set()); setTab(id || null); }} items={TABS.map((t) => ({ id: t.id, label: t.label, count: all.data ? counts[t.id] ?? 0 : null }))} />}
      />

      {active.length > 0 && !current.states.length && (
        <section className="pad pb-6" aria-label="Active broadcasts">
          <div className="border-t border-line">
            {active.map((b) => <ActiveRow key={b.id} b={b} segment={segName.get(b.segment_id || b.audience_id)} onChange={refresh} />)}
          </div>
        </section>
      )}

      <Toolbar refreshing={src.refreshing} failed={!!src.err && !!src.data}>
        <SearchInput value={q} onChange={(v) => setQ(v || null)} placeholder="Search names and subjects…" />
        <FilterSelect label="Segment" allLabel="All segments" value={seg} onChange={(v) => setSeg(v || null)} options={(segments.data?.data ?? []).map((s) => ({ value: s.id, label: s.name, hint: s.contacts_count != null ? <span className="mono">{s.contacts_count.toLocaleString("en-US")}</span> : undefined }))} />
        <SortMenu value={sort} onChange={setSort} options={[{ id: "date", label: "Date" }, { id: "name", label: "Name" }, { id: "recipients", label: "Recipients" }, { id: "delivered", label: "Delivered" }, { id: "opened", label: "Opened" }]} />
      </Toolbar>

      <DataTable<Row>
        noun="broadcast"
        rows={rows}
        rowKey={(b) => b.id}
        cols={cols}
        loading={src.loading}
        error={src.err}
        errorTitle="Couldn't load broadcasts"
        onRetry={src.reload}
        sort={sort}
        onSortChange={setSort}
        rowHref={(b) => (stateOf(b) === "draft" ? `/broadcasts/${b.id}/edit` : `/broadcasts/${b.id}`)}
        rowLabel={(b) => `Open ${b.name || "broadcast"}`}
        selected={selected}
        onSelectedChange={setSelected}
        filtered={filtered}
        sparse={{ text: <>That's all <Num>{rows?.length ?? 0}</Num> {rows?.length === 1 ? "broadcast" : "broadcasts"}.</>, link: <a href="#/broadcasts/new" className="inline-flex items-center gap-1 hover:text-fg transition-colors">New broadcast <ArrowRight size={11} /></a> }}
        filteredEmpty={searchEmpty ? (
          <Empty title="No broadcasts match" description="Try a different search or clear the filters." action={<Button size="sm" onClick={() => { setQ(null); setSeg(null); }}>Clear filters</Button>} />
        ) : (
          <div className="reveal"><GhostRows /><p className="px-4 text-[13px] text-muted">{current.empty}</p></div>
        )}
        empty={
          <Empty
            title="No broadcasts yet"
            description="Write one email, pick a segment, and Orangepost ramps the volume so a new domain stays out of spam."
            action={noContacts
              ? <Button variant="primary" icon={<UploadSimple size={14} />} to="/audience/import">Import contacts</Button>
              : <Button variant="primary" icon={<Plus size={14} weight="bold" />} to="/broadcasts/new">New broadcast</Button>}
            secondary={noContacts
              ? <Button to="/broadcasts/new">New broadcast</Button>
              : <Button icon={<UploadSimple size={14} />} to="/audience/import">Import contacts</Button>}
          />
        }
        bulkActions={(ids, picked) => {
          const deletable = picked.filter((b) => ["draft", "scheduled"].includes(stateOf(b)));
          const scheduled = picked.filter((b) => stateOf(b) === "scheduled");
          return [
            { label: "Duplicate", icon: <Copy size={13} />, onClick: () => void duplicate.run(ids) },
            ...(scheduled.length ? [{ label: "Cancel schedule", icon: <Prohibit size={13} />, onClick: () => void unschedule.run(scheduled.map((b) => b.id)) }] : []),
            { label: "Delete", icon: <Trash size={13} />, danger: true, disabled: deletable.length !== picked.length, onClick: () => setConfirmDelete(deletable.map((b) => b.id)) },
          ];
        }}
      />

      <TypedConfirm
        open={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        phrase={`DELETE ${confirmDelete?.length ?? 0} ${confirmDelete?.length === 1 ? "BROADCAST" : "BROADCASTS"}`}
        title="Delete broadcasts"
        body={<>Drafts are removed; scheduled broadcasts are canceled first. This can't be undone.</>}
        busy={remove.busy}
        onConfirm={() => confirmDelete && void remove.run(confirmDelete)}
      />
    </div>
  );
}

/* ---------- active block row ---------- */

function ActiveRow({ b, segment, onChange }: { b: Row; segment?: string; onChange: () => void }) {
  const o = b.outbox;
  const c = o?.counts;
  const state = stateOf(b);
  const paused = state === "paused";
  const kind = o?.pause?.kind ?? null;
  const pause = useAction(() => broadcastsApi.pause(b.id), { success: "Paused", onSuccess: onChange });
  const resume = useAction(() => broadcastsApi.resume(b.id, {}), { success: "Resumed", onSuccess: onChange });
  const needsReview = paused && (kind === "hard_stop" || kind === "health" || kind === "no_events");
  const next = o?.next_batch_at ? new Date(o.next_batch_at) : null;
  const facts: ReactNode[] = [];
  if (c) facts.push(<><Num className="text-fg-2">{c.sent.toLocaleString("en-US")}</Num> / <Num>{c.total.toLocaleString("en-US")}</Num> sent</>);
  if (o?.ramp && o.ramp.mode !== "none") facts.push(<>day <Num>{o.ramp.day}</Num>{o.ramp.days_total ? <> of <Num>{o.ramp.days_total}</Num></> : null}</>);
  if (o?.rates) facts.push(<>bounce <Num>{o.rates.bounce != null ? pctStr(o.rates.bounce) : "—"}</Num></>);
  if (!paused && next && !Number.isNaN(next.getTime())) facts.push(<>next batch <Num>{fmtClock(next, o?.window?.tz)}</Num> <Countdown at={o?.next_batch_at} prefix="(in " suffix=")" /></>);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 items-center py-3 border-b border-line">
      <a href={`#/broadcasts/${b.id}`} className="min-w-0 group">
        <div className="flex items-center gap-x-3 gap-y-1 flex-wrap min-w-0">
          <span className="text-[14px] font-semibold text-fg truncate group-hover:text-fg max-w-full">{b.name || "Untitled"}</span>
          <BroadcastBadge state={state} pauseKind={kind} nextAt={o?.next_batch_at} started={(c?.sent ?? 0) > 0} />
          {segment && <span className="text-[12px] text-muted truncate">{segment}</span>}
        </div>
      </a>
      <div className="flex items-center gap-2 row-span-1">
        {paused ? (
          needsReview
            ? <Button size="sm" to={`/broadcasts/${b.id}`}>Review <ArrowRight size={12} /></Button>
            : <Button size="sm" variant="accent" busy={resume.busy} onClick={() => void resume.run()}>Resume</Button>
        ) : (
          <Button size="sm" icon={<Pause size={12} weight="bold" />} busy={pause.busy} onClick={() => void pause.run()}>Pause</Button>
        )}
      </div>
      <div className="col-span-2 grid grid-cols-[minmax(0,1fr)] gap-2 min-w-0">
        <Progress value={c?.sent ?? 0} max={c?.total || 1} live={!paused} tone={paused ? "warn" : "accent"} label={`${b.name} progress`} />
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted">
          {facts.map((f, i) => <span key={i} className="inline-flex items-center gap-2">{i > 0 && <span className="text-faint" aria-hidden>·</span>}{f}</span>)}
          {paused && o?.pause?.reason && (
            <span className="inline-flex items-center gap-2 min-w-0 max-w-full" style={{ color: kind && kind !== "manual" ? "var(--danger)" : "var(--warn)" }}>
              <span className="text-faint" aria-hidden>·</span><span className="truncate">{o.pause.reason}</span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

