import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, DotsThree, DownloadSimple, Plus, Trash, UploadSimple } from "@phosphor-icons/react";
import {
  Button, DataTable, DateRange, Empty, ExportButton, Field, FilterSelect, Menu, Modal, Num, PageHeader, SearchInput, Skeleton, StatusBadge, Tabs, Textarea, Time, Toolbar, TypedConfirm,
  downloadCsv, fmtInt, setQuery, toast, useAction, useCursor, useQueryParam, type Col, type DateRangeValue,
} from "../ui";
import { qs, suppressionsApi, useApi, type List, type Suppression } from "../api";
import { href } from "../router";
import { decodeUtf8, parseCsv } from "../components/audience/csv";
import { ApiButton, parseEmailList, pool } from "../components/audience/shared";

/* #/suppressions. DESIGN_SPEC §5.10. Unsubscribes are a contact flag, never a suppression (no tab for them). */

type Row = Suppression & { source_broadcast_id?: string | null };
interface SupStats { total: number; bounce: number; complaint: number; manual: number; invalid: number; added_7d: number; unsubscribed_contacts: number }

const ORIGIN: Record<Row["origin"], { status: string; label: string }> = {
  bounce: { status: "bounced", label: "Bounce" },
  complaint: { status: "complained", label: "Complaint" },
  manual: { status: "sent", label: "Manual" },
  invalid: { status: "suppressed", label: "Invalid" },
};

const TAB_IDS = ["", "bounce", "complaint", "manual", "invalid"] as const;

function localDay(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function Suppressions() {
  const [tab, setTab] = useQueryParam("origin");
  const [q, setQ] = useQueryParam("q");
  const [source, setSource] = useQueryParam("source");
  const [fromQ] = useQueryParam("from");
  const [toQ] = useQueryParam("to");
  const [presetQ] = useQueryParam("range");
  const range: DateRangeValue | null = fromQ && toQ ? { from: fromQ, to: toQ, preset: presetQ || undefined } : null;
  const origin = (TAB_IDS as readonly string[]).includes(tab) ? tab : "";
  const pg = useCursor(40);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState<null | "text" | "file">(null);
  const [removing, setRemoving] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);

  const key = `${origin}|${q}|${source}`;
  useEffect(() => { pg.reset(); setSelected(new Set()); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [key]);

  const list = useApi<List<Row>>(`/suppressions${qs({ limit: pg.limit, after: pg.after, origin: origin || undefined, email: q.trim() || undefined, source: source || undefined })}`, 30000);
  const stats = useApi<SupStats>("/suppressions/stats", 30000);
  const reload = () => { list.reload(); stats.reload(); };

  // Date range filters the loaded page (the API has no date filter yet).
  const rows = useMemo(() => {
    const d = list.data?.data;
    if (!d || !range) return d;
    // Picker days are local; compare each row's local calendar day, not its UTC date.
    return d.filter((r) => { const day = localDay(r.created_at); return day >= range.from && day <= range.to; });
  }, [list.data, range]);

  const s = stats.data;
  const filtered = !!(q || source || range);

  const removeRows = async (rs: Row[]) => {
    setBusy(true);
    const res = await pool(chunk(rs.map((r) => r.email), 100), 2, (emails) => suppressionsApi.removeBatch({ emails }));
    setBusy(false);
    const failed = res.filter((r) => r.status === "rejected");
    if (failed.length) toast.error("Some removals failed", { body: String((failed[0] as PromiseRejectedResult).reason?.message ?? "") });
    else toast.success(<>Removed <Num>{fmtInt(rs.length)}</Num> {rs.length === 1 ? "address" : "addresses"}. Orangepost will send to {rs.length === 1 ? "it" : "them"} again.</>);
    setRemoving(null);
    setSelected(new Set());
    reload();
  };

  const cols: Col<Row>[] = [
    { id: "email", head: "Email", w: "minmax(0, 2fr)", skeleton: "70%", cell: (r) => <span className="block truncate text-[13px] font-medium text-fg">{r.email}</span> },
    { id: "origin", head: "Origin", w: "120px", cell: (r) => <StatusBadge status={ORIGIN[r.origin]?.status ?? "suppressed"} label={ORIGIN[r.origin]?.label ?? r.origin} /> },
    {
      id: "source", head: "Source", w: "minmax(0, 1fr)", hideBelow: "md",
      cell: (r) => r.source_broadcast_id
        ? <a href={href(`/broadcasts/${r.source_broadcast_id}`)} className="link-muted text-[12.5px] inline-flex items-center gap-1">Broadcast <ArrowRight size={11} /></a>
        : r.source_id
          ? <a href={href(`/emails/${r.source_id}`)} className="link-muted text-[12.5px] inline-flex items-center gap-1">Email <span className="mono text-faint">{r.source_id.slice(0, 8)}</span></a>
          : <span className="text-[12.5px] text-faint">Manual</span>,
    },
    { id: "added", head: "Added", w: "96px", right: true, hideBelow: "md", cell: (r) => <Time value={r.created_at} className="text-[12px] text-muted" /> },
    {
      id: "menu", head: "", w: "44px", right: true,
      cell: (r) => <Menu label={`Actions for ${r.email}`} triggerClass="icon-btn" align="right" width={180} trigger={<DotsThree size={16} weight="bold" />} items={[{ label: "Remove", icon: <Trash size={13} />, danger: true, onSelect: () => setRemoving([r]) }]} />,
    },
  ];

  const tabCount = (k: string) => (s ? (k === "" ? s.total : (s as unknown as Record<string, number>)[k] ?? 0) : null);
  const complaintsIn = removing?.filter((r) => r.origin === "complaint").length ?? 0;

  // ⌫ / Delete with rows selected opens the remove confirm (the bulk bar shows the hint).
  useEffect(() => {
    if (!selected.size) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Backspace" && e.key !== "Delete") return;
      const el = e.target as HTMLElement | null;
      if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !(el instanceof HTMLInputElement && el.type === "checkbox")) return;
      if (el?.closest?.("[role=dialog]") || removing) return;
      e.preventDefault();
      setRemoving((rows ?? []).filter((r) => selected.has(r.id ?? r.email)));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [selected, rows, removing]);

  return (
    <>
      <PageHeader
        title="Suppressions"
        back={{ to: "/audience", label: "Audience" }}
        sub="Addresses Orangepost will not send to. Hard bounces and complaints are added automatically."
        actions={
          <>
            <ApiButton title="Suppressions API" calls={[
              { method: "GET", path: `/suppressions${qs({ origin: origin || undefined })}` },
              { method: "POST", path: "/suppressions", body: { email: "old-list@example.com" } },
              { method: "POST", path: "/suppressions/batch/remove", body: { emails: ["old-list@example.com"] } },
            ]} />
            <Button icon={<UploadSimple size={14} />} onClick={() => setAdding("file")}>Import CSV</Button>
            <Button variant="primary" icon={<Plus size={14} weight="bold" />} onClick={() => setAdding("text")}>Add addresses</Button>
          </>
        }
        tabs={
          <Tabs
            label="Origin" value={origin} onChange={(v) => setTab(v || null)}
            items={[
              { id: "", label: "All", count: tabCount("") },
              { id: "bounce", label: "Bounced", count: tabCount("bounce") },
              { id: "complaint", label: "Complained", count: tabCount("complaint") },
              { id: "manual", label: "Manual", count: tabCount("manual") },
              { id: "invalid", label: "Invalid", count: tabCount("invalid") },
            ]}
          />
        }
      />

      <div className="pad -mt-1 mb-5 grid gap-1">
        {stats.loading ? <Skeleton w={320} h={12} /> : s ? (
          <>
            <p className="text-[12.5px] text-fg-2">
              <Num>{fmtInt(s.total)}</Num> suppressed · <Num>{fmtInt(s.added_7d)}</Num> added this week
            </p>
            {s.unsubscribed_contacts > 0 && (
              <p className="text-[12.5px] text-muted">
                <Num>{fmtInt(s.unsubscribed_contacts)}</Num> {s.unsubscribed_contacts === 1 ? "contact" : "contacts"} unsubscribed from broadcasts.{" "}
                <a className="link" href={href("/audience?status=unsubscribed")}>View in Contacts <ArrowRight size={12} /></a>
              </p>
            )}
          </>
        ) : null}
      </div>

      <Toolbar refreshing={list.refreshing} failed={!!list.err && !!list.data}>
        <SearchInput value={q} onChange={(v) => setQ(v || null)} placeholder="Search an address" />
        <FilterSelect
          label="Source" allLabel="Any source" value={source} onChange={(v) => setSource(v || null)}
          options={[{ value: "broadcast", label: "Broadcast" }, { value: "transactional", label: "Transactional" }, { value: "manual", label: "Manual" }]}
        />
        <DateRange value={range} onChange={(v) => setQuery({ from: v?.from ?? null, to: v?.to ?? null, range: v?.preset ?? null })} />
        <ExportButton label="Export suppressions (CSV)" onClick={() => downloadCsv(`suppressions-${new Date().toISOString().slice(0, 10)}.csv`, (rows ?? []).map((r) => ({ email: r.email, origin: r.origin, source_email_id: r.source_id ?? "", source_broadcast_id: r.source_broadcast_id ?? "", created_at: r.created_at })))} />
      </Toolbar>
      {range && list.data?.has_more && <p className="pad text-[12px] text-faint pb-2">The date range filters this page only.</p>}

      <DataTable<Row>
        rows={rows} rowKey={(r) => r.id ?? r.email} columns={cols} loading={list.loading} error={list.err} onRetry={list.reload} errorTitle="Couldn't load suppressions" noun="suppression"
        filtered={filtered || !!origin}
        onClearFilters={() => setQuery({ q: null, source: null, from: null, to: null, range: null, origin: null })}
        filteredEmpty={
          <Empty
            title={origin && !filtered ? `No ${ORIGIN[origin as Row["origin"]]?.label.toLowerCase()} suppressions.` : "No suppressions match these filters."}
            description={origin === "complaint" && !filtered ? "Nobody has marked your mail as spam." : "Try another address or clear the filters."}
            action={filtered ? <Button size="sm" variant="ghost" onClick={() => setQuery({ q: null, source: null, from: null, to: null, range: null })}>Clear filters</Button> : undefined}
          />
        }
        empty={<Empty title="Nothing suppressed" description="Good sign. Bounced and complaining addresses will appear here and be skipped on every send." action={<Button onClick={() => setAdding("text")} icon={<Plus size={14} />}>Add addresses</Button>} />}
        selected={selected} onSelectedChange={setSelected}
        bulkActions={(_, picked) => [
          { label: "Export", icon: <DownloadSimple size={13} />, onClick: () => downloadCsv("suppressions-selected.csv", picked.map((r) => ({ email: r.email, origin: r.origin, created_at: r.created_at }))) },
          { label: "Remove", icon: <Trash size={13} />, danger: true, kbd: "⌫", onClick: () => setRemoving(picked) },
        ]}
        pagination={{ from: pg.from, hasPrev: pg.page > 0, hasNext: !!list.data?.has_more, onPrev: pg.prev, onNext: () => pg.next(list.data?.data[list.data.data.length - 1]?.id), pageSize: pg.limit, onPageSize: pg.setLimit }}
      />

      <AddModal mode={adding} onClose={() => setAdding(null)} onDone={reload} />

      {removing && complaintsIn > 0 ? (
        <TypedConfirm
          open onClose={() => setRemoving(null)} busy={busy} onConfirm={() => void removeRows(removing)}
          phrase="REMOVE COMPLAINT" confirmLabel="Remove"
          title={removing.length === 1 ? "Remove a complaint suppression?" : <>Remove <Num>{fmtInt(removing.length)}</Num> suppressions?</>}
          body={<>{complaintsIn === 1 ? "This person" : <><Num>{complaintsIn}</Num> people</>} marked your mail as spam. Sending to them again hurts your domain's reputation with every mailbox provider. Only remove it if they asked to be added back.</>}
        />
      ) : (
        <Modal
          open={!!removing} onClose={() => setRemoving(null)}
          title={removing?.length === 1 ? "Remove this suppression?" : <>Remove <Num>{fmtInt(removing?.length ?? 0)}</Num> suppressions?</>}
          sub="Orangepost will send to these addresses again. A hard bounce re-adds them automatically."
          footer={<><Button variant="ghost" kbd="Esc" onClick={() => setRemoving(null)}>Cancel</Button><Button variant="danger-solid" busy={busy} onClick={() => removing && void removeRows(removing)}>Remove</Button></>}
        >
          {removing && removing.length <= 5 && <ul className="grid gap-1">{removing.map((r) => <li key={r.email} className="text-[13px] text-fg-2 truncate">{r.email}</li>)}</ul>}
        </Modal>
      )}
    </>
  );
}

function chunk<T>(a: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
}

/** Add addresses: a textarea (newline or comma separated) with a live parsed count, or a CSV whose email column is read. */
function AddModal({ mode, onClose, onDone }: { mode: null | "text" | "file"; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState("");
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (mode) { setText(""); setFileNote(null); setFileErr(null); } if (mode === "file") window.setTimeout(() => fileRef.current?.click(), 60); }, [mode]);
  const parsed = useMemo(() => parseEmailList(text), [text]);

  const save = useAction(async (emails: string[]) => {
    const res = await pool(chunk(emails, 100), 2, (c) => suppressionsApi.addBatch(c));
    const bad = res.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
    if (bad) throw bad.reason;
    return emails.length;
  }, { success: (n) => <>Suppressed <Num>{fmtInt(n)}</Num> {n === 1 ? "address" : "addresses"}</>, onSuccess: () => { onDone(); onClose(); } });

  const readFile = async (f: File) => {
    setFileErr(null);
    if (!/\.csv$/i.test(f.name) && f.type !== "text/csv" && f.type !== "text/plain") { setFileErr(`${f.name} is not a CSV.`); return; }
    const t = decodeUtf8(await f.arrayBuffer());
    if (t === null) { setFileErr("Save as UTF-8 and try again."); return; }
    try {
      const rows = parseCsv(t);
      const head = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
      let col = head.findIndex((h) => /^(e-?mail|mail|email address)$/.test(h));
      const body = col >= 0 ? rows.slice(1) : rows;
      if (col < 0) col = 0;
      const emails = body.map((r) => r[col] ?? "").filter(Boolean);
      setText(emails.join("\n"));
      setFileNote(`${f.name} · ${emails.length.toLocaleString("en-US")} rows`);
    } catch (e) {
      setFileErr((e as Error).message);
    }
  };

  return (
    <Modal
      open={!!mode} onClose={onClose} title="Add addresses" sub="Suppressed addresses are skipped on every send, transactional and broadcast."
      footer={
        <>
          <Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!parsed.valid.length} busy={save.busy} onClick={() => void save.run(parsed.valid)}>
            {parsed.valid.length ? <>Suppress <Num>{fmtInt(parsed.valid.length)}</Num></> : "Suppress"}
          </Button>
        </>
      }
    >
      <Field
        label="Emails" htmlFor="sup-text" error={fileErr}
        aside={text.trim() ? <><Num className={parsed.valid.length ? "text-accent" : ""}>{fmtInt(parsed.valid.length)}</Num> valid{parsed.invalid.length > 0 && <> · <Num className="text-danger">{fmtInt(parsed.invalid.length)}</Num> invalid</>}</> : undefined}
        hint={fileNote ?? "One per line, or separated by commas."}
      >
        <Textarea id="sup-text" mono autoFocus={mode === "text"} value={text} onChange={(e) => setText(e.target.value)} placeholder={"old-list@example.com\nbounced-twice@example.com"} className="!min-h-[160px] !text-[12.5px]" />
      </Field>
      {parsed.invalid.length > 0 && (
        <p className="text-[12px] text-muted mt-2 break-words">Skipped: <span className="mono text-danger">{parsed.invalid.slice(0, 4).join(", ")}{parsed.invalid.length > 4 ? "…" : ""}</span></p>
      )}
      <div className="mt-3">
        <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void readFile(f); e.target.value = ""; }} />
        <Button size="sm" variant="ghost" icon={<UploadSimple size={13} />} onClick={() => fileRef.current?.click()}>Read from a CSV</Button>
      </div>
    </Modal>
  );
}
