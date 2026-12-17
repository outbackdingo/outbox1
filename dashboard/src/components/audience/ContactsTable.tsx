import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, DownloadSimple, Trash, UserMinus, UsersThree } from "@phosphor-icons/react";
import {
  Button, Callout, CodeBlock, Combobox, DataTable, Empty, ExportButton, FilterSelect, Modal, Num, SearchInput, SortMenu, StatStrip, Time, Toolbar, TypedConfirm,
  downloadCsv, fmtInt, fmtRate, setQuery, toast, useBreakpoints, useCursor, useQueryParam, type Col, type SortState,
} from "../../ui";
import {
  api, contactsApi, importsApi, qs, segmentsApi, topicsApi, useApi,
  type AudienceStats, type ContactImport, type ContactListItem, type List, type Segment, type Topic,
} from "../../api";
import { href, navigate } from "../../router";
import { ContactDrawer } from "./ContactPanel";
import { ContactStatus, contactStatus, fullName, isEmailList, Monogram, parseEmailList, pool, SegmentChips } from "./shared";

type Row = ContactListItem & { segments?: { id: string; name: string }[]; priority?: number | null; suppressed?: unknown; missing?: boolean };

const STATUS_OPTIONS = [
  { value: "subscribed", label: "Subscribed" },
  { value: "unsubscribed", label: "Unsubscribed" },
  { value: "bounced", label: "Bounced" },
  { value: "complained", label: "Complained" },
  { value: "suppressed", label: "Any suppression" },
];

/** Pasted lists: look each address up (max 100), so the table shows exactly those contacts.
 *  Only a 404 means "not a contact"; any other failure (network, 5xx) is surfaced as an error with retry. */
function useEmailLookup(emails: string[] | null) {
  const [state, setState] = useState<{ rows?: Row[]; missing: string[]; error?: unknown; failed: number; loading: boolean; key: string }>({ missing: [], failed: 0, loading: false, key: "" });
  const [tick, setTick] = useState(0);
  const key = emails?.join(",") ?? "";
  useEffect(() => {
    if (!emails?.length) { setState({ missing: [], failed: 0, loading: false, key: "" }); return; }
    let alive = true;
    setState({ missing: [], failed: 0, loading: true, key });
    const list = emails.slice(0, 100);
    void pool(list, 6, (e) => contactsApi.get(e)).then((res) => {
      if (!alive) return;
      const rows: Row[] = [];
      const missing: string[] = [];
      let error: unknown;
      let failed = 0;
      res.forEach((r, i) => {
        if (r.status === "fulfilled") rows.push(r.value as Row);
        else if ((r.reason as { status?: number } | undefined)?.status === 404) missing.push(list[i]!);
        else { failed += 1; error ??= r.reason; }
      });
      setState({ rows, missing, error, failed, loading: false, key });
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  return { ...state, retry: () => setTick((t) => t + 1) };
}

export function ContactsTable({ segmentId, showStats = true, refreshKey = 0, onEditFilter }: { segmentId?: string; showStats?: boolean; refreshKey?: number; onEditFilter?: () => void }) {
  const [q, setQ] = useQueryParam("q");
  const [segParam, setSeg] = useQueryParam("segment");
  const [status, setStatus] = useQueryParam("status");
  const [topic, setTopic] = useQueryParam("topic");
  const [drawer] = useQueryParam("drawer");
  const seg = segmentId ?? segParam;
  const pg = useCursor(40);
  const [sort, setSort] = useState<SortState | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [modal, setModal] = useState<null | "add" | "remove" | "delete">(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  const pasted = isEmailList(q) ? parseEmailList(q).valid : null;
  const filterKey = `${q}|${seg}|${status}|${topic}`;
  useEffect(() => { pg.reset(); setSelected(new Set()); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [filterKey]);

  const listPath = pasted ? null : `/contacts${qs({ limit: pg.limit, after: pg.after, segment_id: seg || undefined, status: status || undefined, topic_id: topic || undefined, search: q.trim() || undefined })}`;
  const list = useApi<List<Row>>(listPath, 30000);
  const lookup = useEmailLookup(pasted);
  const stats = useApi<AudienceStats>(showStats ? "/contacts/stats" : null, 60000);
  const segs = useApi<List<Segment>>(segmentsApi.listPath());
  const topics = useApi<List<Topic>>(topicsApi.listPath());
  const running = useApi<List<ContactImport>>(showStats ? importsApi.listPath({ limit: 5 }) : null, 5000);

  // A filter segment's members come from its rules: nobody is removed by hand, and it is never a target for "add to segment".
  const dynamicSeg = !!seg && !!segs.data?.data.find((x) => x.id === seg && x.dynamic);
  const rows: Row[] | undefined = pasted ? lookup.rows : list.data?.data;
  const filtered = !!(q || (!segmentId && seg) || status || topic);
  const drawerId = drawer.startsWith("contact:") ? drawer.slice(8) : null;
  const reloadAll = () => { list.reload(); stats.reload(); };
  // Sorting is page-local (the API has no order param), so a new page starts in server order.
  useEffect(() => { setSort(null); }, [pg.after]);
  // The parent bumps refreshKey after it creates a contact, so the new row and the stats show at once.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    list.reload(); stats.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  const sorted = useMemo(() => {
    if (!rows || !sort) return rows;
    const val = (r: Row): string | number => sort.id === "email" ? r.email : sort.id === "name" ? fullName(r).toLowerCase() : sort.id === "priority" ? r.priority ?? -1 : r.created_at;
    const d = sort.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => (val(a) < val(b) ? -d : val(a) > val(b) ? d : 0));
  }, [rows, sort]);

  const bp = useBreakpoints().has("lg");
  const cols: Col<Row>[] = [
    {
      id: "email", head: "Email", w: "minmax(200px, 1.6fr)", skeleton: "70%",
      cell: (r) => (
        <span className="flex items-center gap-[10px] min-w-0">
          <Monogram email={r.email} />
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium text-fg">{r.email}</span>
            {!bp && fullName(r) && <span className="block truncate text-[12px] text-muted">{fullName(r)}</span>}
          </span>
        </span>
      ),
    },
    { id: "name", head: "Name", w: "minmax(0, 1fr)", hideBelow: "lg", cell: (r) => (fullName(r) ? <span className="truncate block text-fg-2">{fullName(r)}</span> : <span className="text-faint">—</span>) },
    { id: "segments", head: "Segments", w: "minmax(0, 1.2fr)", hideBelow: "lg", cell: (r) => <SegmentChips segments={r.segments} /> },
    { id: "status", head: "Status", w: "minmax(112px, 0.8fr)", cell: (r) => <ContactStatus contact={r} /> },
    { id: "priority", head: "Priority", w: "80px", right: true, hideBelow: "xl", cell: (r) => (r.priority != null ? <Num className="text-[12.5px] text-fg-2">{r.priority}</Num> : <span className="text-faint">—</span>) },
    { id: "added", head: "Added", w: "96px", right: true, hideBelow: "md", cell: (r) => <Time value={r.created_at} className="text-[12px] text-muted" /> },
  ];

  const segOptions = (segs.data?.data ?? []).map((s) => ({ value: s.id, label: s.name, hint: s.contacts_count != null ? <span className="mono">{fmtInt(s.contacts_count)}</span> : undefined }));
  const topicOptions = (topics.data?.data ?? []).map((t) => ({ value: t.id, label: t.name }));
  const activeImport = (running.data?.data ?? []).find((i) => i.status === "in_progress" || i.status === "queued");

  /* ---------- bulk ---------- */
  const selectedRows = () => (sorted ?? []).filter((r) => selected.has(r.id));
  const runBulk = async (label: string, fn: (r: Row) => Promise<unknown>, rowsIn = selectedRows()) => {
    setBulkBusy(true);
    const res = await pool(rowsIn, 4, fn);
    setBulkBusy(false);
    const failed = res.filter((r) => r.status === "rejected").length;
    const ok = res.length - failed;
    if (failed) toast.error(<>{label}: <Num>{fmtInt(ok)}</Num> done, <Num>{fmtInt(failed)}</Num> failed</>, { body: String((res.find((r) => r.status === "rejected") as PromiseRejectedResult).reason?.message ?? "") });
    else toast.success(<>{label}: <Num>{fmtInt(ok)}</Num> {ok === 1 ? "contact" : "contacts"}</>);
    setSelected(new Set());
    setModal(null);
    reloadAll();
  };
  useEffect(() => {
    if (!selected.size) return;
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      // Row checkboxes keep focus after a click; they must not swallow the bulk-bar keys.
      if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !(el instanceof HTMLInputElement && el.type === "checkbox")) return;
      if (e.shiftKey && (e.key === "S" || e.key === "s")) { e.preventDefault(); setModal("add"); }
      if ((e.key === "Backspace" || e.key === "Delete") && !modal) { e.preventDefault(); setModal("delete"); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [selected.size, modal]);

  const exportCsv = (r: Row[]) => downloadCsv(`contacts-${new Date().toISOString().slice(0, 10)}.csv`, r.map((x) => ({
    email: x.email, first_name: x.first_name ?? "", last_name: x.last_name ?? "", status: contactStatus(x).status,
    segments: (x.segments ?? []).map((s) => s.name).join("; "), created_at: x.created_at,
  })));
  const [exporting, setExporting] = useState(false);
  const exportAll = async () => {
    if (pasted) { exportCsv(rows ?? []); return; }
    setExporting(true);
    try {
      const all: Row[] = [];
      let after: string | undefined;
      for (let i = 0; i < 100; i++) {
        const page = await api<List<Row>>(`/contacts${qs({ limit: 100, after, segment_id: seg || undefined, status: status || undefined, topic_id: topic || undefined, search: q.trim() || undefined })}`);
        all.push(...page.data);
        if (!page.has_more || !page.data.length) break;
        after = page.data[page.data.length - 1]!.id;
      }
      exportCsv(all);
      toast.success(<>Exported <Num>{fmtInt(all.length)}</Num> contacts</>);
    } catch (e) {
      toast.error("Export failed", { body: (e as Error).message });
    } finally { setExporting(false); }
  };

  const s = stats.data;
  const growth = s?.growth_30d ?? [];
  const n = selected.size;

  return (
    <>
      {showStats && activeImport && (
        <div className="pad mb-6">
          <Callout
            tone="neutral" title={<>Import in progress · <Num>{fmtInt(activeImport.counts.created + activeImport.counts.updated + activeImport.counts.skipped + activeImport.counts.failed)}</Num> / <Num>{fmtInt(activeImport.counts.total)}</Num></>}
            actions={<Button size="sm" to={`/audience/import?id=${activeImport.id}`} icon={<ArrowRight size={13} />}>View</Button>}
          >
            New contacts appear here as rows are processed.
          </Callout>
        </div>
      )}

      {showStats && (stats.loading ? <StatStrip.Skeleton n={4} /> : s ? (
        <StatStrip
          items={[
            { key: "all", label: "All contacts", value: fmtInt(s.all), bars: growth.length ? growth.map((g) => g.n) : undefined, barLabels: growth.map((g) => g.day.slice(5)), caption: growth.length ? <><Num>{fmtInt(growth.reduce((a, g) => a + g.n, 0))}</Num> added in 30 days</> : undefined },
            { key: "sub", label: "Subscribed", value: s.all ? fmtRate(s.subscribed, s.all) : fmtInt(0), count: s.all ? fmtInt(s.subscribed) : undefined, caption: "can receive broadcasts" },
            { key: "unsub", label: "Unsubscribed", value: fmtInt(s.unsubscribed), caption: <a className="link-muted" href={href("/audience?status=unsubscribed")}>View</a> },
            { key: "supp", label: "Suppressed", value: fmtInt(s.suppressed), caption: <a className="link-muted inline-flex items-center gap-1" href={href("/suppressions")}>Suppressions <ArrowRight size={11} /></a> },
          ]}
        />
      ) : null)}

      <Toolbar className={showStats ? "mt-6" : ""} refreshing={list.refreshing} failed={!!list.err && !!list.data}>
        <SearchInput value={q} onChange={(v) => setQ(v || null)} placeholder="Search by name or email; paste many to match all" />
        {!segmentId && <FilterSelect label="Segment" allLabel="All segments" value={seg} options={segOptions} onChange={(v) => setSeg(v || null)} width={240} />}
        <FilterSelect label="Status" allLabel="All statuses" value={status} options={STATUS_OPTIONS} onChange={(v) => setStatus(v || null)} />
        {topicOptions.length > 0 && <FilterSelect label="Topic" allLabel="Any topic" value={topic} options={topicOptions} onChange={(v) => setTopic(v || null)} width={220} />}
        <SortMenu pageOnly options={[{ id: "added", label: "Added" }, { id: "email", label: "Email" }, { id: "name", label: "Name" }, { id: "priority", label: "Priority" }]} value={sort} onChange={setSort} />
        <ExportButton onClick={() => void exportAll()} busy={exporting} label="Export contacts (CSV)" />
      </Toolbar>

      {pasted && !lookup.loading && (
        <p className="pad text-[12px] text-muted pb-2">
          Matched <Num>{fmtInt(lookup.rows?.length ?? 0)}</Num> of <Num>{fmtInt(Math.min(pasted.length, 100))}</Num> pasted addresses
          {lookup.missing.length > 0 && <> · <span className="text-warn"><Num>{fmtInt(lookup.missing.length)}</Num> not found</span> <span className="text-faint">({lookup.missing.slice(0, 3).join(", ")}{lookup.missing.length > 3 ? "…" : ""})</span></>}
          {lookup.failed > 0 && <> · <span style={{ color: "var(--danger)" }}><Num>{fmtInt(lookup.failed)}</Num> couldn't be checked</span> <button type="button" className="link" onClick={lookup.retry}>Retry</button></>}
          {pasted.length > 100 && <> · only the first <Num>100</Num> are looked up</>}
        </p>
      )}

      <DataTable<Row>
        rows={sorted}
        rowKey={(r) => r.id}
        columns={cols}
        loading={pasted ? lookup.loading : list.loading}
        error={pasted ? (lookup.failed > 0 && !lookup.rows?.length ? lookup.error : undefined) : list.err}
        errorTitle="Couldn't load contacts"
        onRetry={pasted ? lookup.retry : list.reload}
        noun="contact"
        filtered={filtered}
        onClearFilters={() => setQuery({ q: null, segment: null, status: null, topic: null })}
        filteredEmpty={
          <Empty
            title="No contacts match these filters."
            description={pasted ? "None of the pasted addresses are contacts yet." : "Try another search, or clear the filters to see everyone."}
            action={<Button size="sm" variant="ghost" onClick={() => setQuery({ q: null, segment: null, status: null, topic: null })}>Clear filters</Button>}
          />
        }
        empty={
          segmentId && dynamicSeg ? (
            <Empty title="No contacts match this filter" description="This segment is built from rules, so it fills itself as contacts match. Loosen a rule, or switch Match to Any." action={onEditFilter ? <Button variant="primary" onClick={onEditFilter}>Edit filter</Button> : undefined} />
          ) : segmentId ? (
            <Empty title="No contacts in this segment" description="Add contacts from the Contacts tab with the bulk bar, or import a CSV straight into this segment." action={<Button variant="primary" to={`/audience/import?segment=${encodeURIComponent(segmentId ?? "")}`}>Import CSV</Button>} />
          ) : (
            <Empty
              title="No contacts yet"
              description={<>Import a CSV of signups or add them with <span className="mono text-fg-2">POST /contacts</span>.</>}
              action={<Button variant="primary" to="/audience/import" icon={<DownloadSimple size={14} />}>Import CSV</Button>}
              code={<CodeBlock lang="bash" code={`curl -X POST ${window.location.origin}/contacts \\\n  -H "Authorization: Bearer $ORANGEPOST_API_KEY" \\\n  -H 'Content-Type: application/json' \\\n  -d '{"email":"ines@harbourline.co","first_name":"Inès"}'`} />}
            />
          )
        }
        sparse={{ link: <a className="link" href={href("/audience/import")}>Import more <ArrowRight size={12} /></a> }}
        onRowClick={(r) => setQuery({ drawer: `contact:${r.id}` })}
        selected={selected}
        onSelectedChange={setSelected}
        bulkActions={() => [
          { label: "Add to segment", kbd: "⇧S", icon: <UsersThree size={13} />, onClick: () => setModal("add") },
          ...(dynamicSeg ? [] : [{ label: "Remove from segment", onClick: () => setModal("remove") }]),
          { label: "Unsubscribe", icon: <UserMinus size={13} />, onClick: () => void runBulk("Unsubscribed", (r) => contactsApi.update(r.id, { unsubscribed: true })), disabled: bulkBusy },
          { label: "Export", icon: <DownloadSimple size={13} />, onClick: () => exportCsv(selectedRows()) },
          { label: "Delete", kbd: "⌫", danger: true, icon: <Trash size={13} />, onClick: () => setModal("delete") },
        ]}
        pagination={pasted ? undefined : {
          from: pg.from, hasPrev: pg.page > 0, hasNext: !!list.data?.has_more,
          onPrev: pg.prev, onNext: () => pg.next(list.data?.data[list.data.data.length - 1]?.id),
          pageSize: pg.limit, onPageSize: pg.setLimit,
        }}
      />

      <SegmentPickModal
        open={modal === "add" || modal === "remove"} mode={modal === "remove" ? "remove" : "add"} count={n} busy={bulkBusy}
        segments={(segs.data?.data ?? []).filter((x) => !x.dynamic)} preset={modal === "remove" ? segmentId ?? seg : undefined}
        onClose={() => setModal(null)}
        onPick={(sid) => void runBulk(modal === "remove" ? "Removed from segment" : "Added to segment", (r) => (modal === "remove" ? contactsApi.removeFromSegment(r.id, sid) : contactsApi.addToSegment(r.id, sid)))}
      />
      <TypedConfirm
        open={modal === "delete"} onClose={() => setModal(null)} busy={bulkBusy}
        phrase={`DELETE ${n} ${n === 1 ? "CONTACT" : "CONTACTS"}`} title={<>Delete <Num>{fmtInt(n)}</Num> {n === 1 ? "contact" : "contacts"}?</>}
        body="They are removed from every segment and topic. Sent emails and suppressions are kept, so a deleted address that bounced stays blocked."
        confirmLabel="Delete" onConfirm={() => void runBulk("Deleted", (r) => contactsApi.remove(r.id))}
      />
      <ContactDrawer id={drawerId} onClose={() => setQuery({ drawer: null })} onChanged={reloadAll} />
    </>
  );
}

function SegmentPickModal({ open, mode, count, segments, preset, busy, onClose, onPick }: {
  open: boolean; mode: "add" | "remove"; count: number; segments: Segment[]; preset?: string; busy: boolean; onClose: () => void; onPick: (id: string) => void;
}) {
  const [v, setV] = useState<string | null>(null);
  useEffect(() => { if (open) setV(preset || null); }, [open, preset]);
  const target = segments.find((s) => s.id === v);
  return (
    <Modal
      open={open} onClose={onClose}
      title={mode === "add" ? "Add to segment" : "Remove from segment"}
      sub={<><Num>{fmtInt(count)}</Num> selected {count === 1 ? "contact" : "contacts"}. {mode === "remove" ? "Contacts are kept; only the membership goes." : "Contacts already in it are left as they are."}</>}
      footer={<><Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button><Button variant={mode === "remove" ? "danger" : "primary"} disabled={!v} busy={busy} onClick={() => v && onPick(v)}>{mode === "add" ? (target ? `Add to ${target.name}` : "Add") : target ? `Remove from ${target.name}` : "Remove"}</Button></>}
    >
      {segments.length ? (
        <Combobox label="Segment" value={v} onChange={setV} placeholder="Choose a segment…" width={420} options={segments.map((s) => ({ value: s.id, label: s.name, meta: s.contacts_count != null ? fmtInt(s.contacts_count) : undefined }))} />
      ) : (
        <p className="text-[13px] text-muted">No segments yet. <button type="button" className="link" onClick={() => { onClose(); navigate("/audience/segments?new=1"); }}>Create one <ArrowRight size={12} /></button></p>
      )}
    </Modal>
  );
}

