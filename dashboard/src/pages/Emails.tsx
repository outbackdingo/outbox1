import { useEffect, useMemo, useRef, useState } from "react";
import { CaretDown, CaretUp, PaperPlaneTilt } from "@phosphor-icons/react";
import {
  apiKeysApi, broadcastsApi, domainsApi, emailsApi, statsApi, suppressionsApi, useApi,
  type ApiKey, type BroadcastListItem, type Domain, type Email, type EmailList, type EmailListParams, type List, type SetupStatus, type Stats,
} from "../api";
import { EmailsTable } from "../EmailsTable";
import { parseTime } from "../format";
import { navigate } from "../router";
import { ApiButton, type ApiRequest } from "../components/ApiDrawer";
import { EmailViewSwitch, ReceivedList } from "./Received";
import {
  Button, CodeBlock, DateRange, Empty, ExportButton, Field, FilterSelect, Input, Modal, Num, PageHeader, SearchInput, SortMenu, Tabs, Textarea, Toolbar, TypedConfirm,
  downloadCsv, presetRange, setQuery, toast, useAction, useCursor, useQueryParam, type DateRangeValue, type SortState,
} from "../ui";

/* Emails list (DESIGN_SPEC §5.2): header + Send test, status tabs with range counts, toolbar
   (search · domain · API key · broadcast · date range · sort · export), table, bulk bar, pager. */

export function firstEmailCurl(base: string) {
  return `curl -X POST ${base}/emails \\
  -H "Authorization: Bearer $ORANGEPOST_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "from": "Acme <hello@yourdomain.com>",
    "to": ["you@example.com"],
    "subject": "Hello from Orangepost",
    "html": "<p>It works.</p>"
  }'`;
}
/** Kept for pages/Setup.tsx. */
export const FIRST_EMAIL_CURL = firstEmailCurl(typeof location !== "undefined" ? location.origin : "https://orangepost.example.com");

export function usePublicBase(): string {
  const setup = useApi<SetupStatus>(statsApi.setupPath());
  return setup.data?.public_url?.replace(/\/+$/, "") || (typeof location !== "undefined" ? location.origin : "");
}

const TABS: { id: string; label: string; count?: (t: Stats["totals"]) => number | undefined }[] = [
  { id: "", label: "All" },
  { id: "delivered", label: "Delivered", count: (t) => t.delivered },
  { id: "opened", label: "Opened", count: (t) => t.opened },
  { id: "bounced", label: "Bounced", count: (t) => t.bounced },
  { id: "complained", label: "Complained", count: (t) => t.complained },
  { id: "scheduled", label: "Scheduled", count: (t) => t.scheduled },
  { id: "failed", label: "Failed", count: (t) => t.failed },
];

const SORTS = [{ id: "sent", label: "Sent" }, { id: "recipient", label: "Recipient" }, { id: "status", label: "Status" }, { id: "opened", label: "Opened" }];
const DAY = 86400e3;

function parseSort(v: string): SortState | null {
  const [id, dir] = v.split(":");
  return id && SORTS.some((s) => s.id === id) ? { id, dir: dir === "asc" ? "asc" : "desc" } : null;
}

function sortRows(rows: Email[], s: SortState | null): Email[] {
  if (!s) return rows;
  const t = (v?: string | null) => parseTime(v)?.getTime() ?? 0;
  const key: Record<string, (e: Email) => string | number> = {
    sent: (e) => t(e.sent_at ?? e.created_at),
    recipient: (e) => (e.to[0] ?? "").toLowerCase(),
    status: (e) => e.status,
    opened: (e) => t(e.opened_at),
  };
  const k = key[s.id];
  if (!k) return rows;
  const dir = s.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => { const x = k(a), y = k(b); return (x < y ? -1 : x > y ? 1 : 0) * dir; });
}

async function copyIds(ids: string[]) {
  try {
    if (!navigator.clipboard) throw new Error("Clipboard unavailable");
    await navigator.clipboard.writeText(ids.join("\n"));
    toast.success(<>Copied <Num value={ids.length} /> {ids.length === 1 ? "ID" : "IDs"}</>);
  } catch {
    toast.error("Couldn't copy", { body: "The browser blocked clipboard access." });
  }
}

export function Emails() {
  const [tab] = useQueryParam("tab");
  return tab === "received" ? <ReceivedList /> : <SentEmails />;
}

function SentEmails() {
  const [status, setStatus] = useQueryParam("status");
  const [q, setQ] = useQueryParam("q");
  const [domain, setDomain] = useQueryParam("domain");
  const [key, setKey] = useQueryParam("key");
  const [bc, setBc] = useQueryParam("broadcast");
  const [range] = useQueryParam("range", "14d");
  const [from] = useQueryParam("from");
  const [to] = useQueryParam("to");
  const [sortRaw, setSortRaw] = useQueryParam("sort");
  const sort = parseSort(sortRaw);
  const [testOpen, setTestOpen] = useState(false);
  const base = usePublicBase();

  const dr: DateRangeValue | null = from && to ? { from, to } : range === "all" ? null : presetRange(range);
  const pg = useCursor(40);
  const filterKey = [status, q, domain, key, bc, dr?.from, dr?.to].join("|");
  useEffect(() => { pg.reset(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [filterKey]);

  const params: EmailListParams = {
    limit: pg.limit, after: pg.after, status: status || undefined, q: q || undefined, domain: domain || undefined,
    api_key_id: key || undefined, broadcast_id: bc || undefined,
    from: dr?.from, to: dr?.to,
  };
  const list = useApi<EmailList>(emailsApi.listPath(params), pg.page === 0 ? 15000 : 0);

  const rangeDays = dr ? Math.min(90, Math.max(1, Math.floor((Date.now() - new Date(dr.from + "T00:00:00").getTime()) / DAY) + 1)) : 90;
  const stats = useApi<Stats>(statsApi.path({ days: rangeDays, domain: domain || undefined }), 60000);
  const domains = useApi<List<Domain>>(domainsApi.listPath());
  const keys = useApi<{ data: ApiKey[] }>(apiKeysApi.listPath());
  const bcasts = useApi<List<BroadcastListItem>>(broadcastsApi.listPath({ limit: 20 }));

  const rows = useMemo(() => sortRows(list.data?.data ?? [], sort), [list.data, sort]);
  const filtered = !!(status || q || domain || key || bc || from || (range && range !== "14d"));
  const clearAll = () => setQuery({ status: null, q: null, domain: null, key: null, broadcast: null, range: null, from: null, to: null });
  const totals = stats.data?.totals;

  const setRange = (v: DateRangeValue | null) => {
    if (!v) setQuery({ range: "all", from: null, to: null });
    else if (v.preset) setQuery({ range: v.preset === "14d" ? null : v.preset, from: null, to: null });
    else setQuery({ range: null, from: v.from, to: v.to });
  };

  const requests: ApiRequest[] = [
    { method: "GET", path: emailsApi.listPath({ ...params, after: pg.after }), label: "This list" },
    { method: "GET", path: statsApi.path({ days: rangeDays }), label: "Tab counts" },
    { method: "POST", path: "/emails", label: "Send", body: { from: "Acme <hello@yourdomain.com>", to: ["you@example.com"], subject: "Hello from Orangepost", html: "<p>It works.</p>" } },
  ];

  const cancel = useAction(async (ids: string[]) => { await Promise.all(ids.map((id) => emailsApi.cancel(id))); return ids.length; }, {
    success: (n) => <>Canceled <Num value={n} /> scheduled {n === 1 ? "email" : "emails"}</>, onSuccess: () => list.reload(),
  });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [toSuppress, setToSuppress] = useState<string[] | null>(null);
  const suppress = useAction((emails: string[]) => suppressionsApi.addBatch(emails), {
    success: (r) => <>Added <Num value={r.data?.length ?? 0} /> to suppressions</>,
    onSuccess: () => { setToSuppress(null); setSelected(new Set()); list.reload(); },
  });
  // Sorting reorders the loaded page only; a new page starts in server order.
  const pageAfter = pg.after;
  const firstPage = useRef(true);
  useEffect(() => {
    if (firstPage.current) { firstPage.current = false; return; }
    if (sortRaw) setSortRaw(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageAfter]);

  const exportRows = (r: Email[]) => downloadCsv(`orangepost-emails-${new Date().toISOString().slice(0, 10)}.csv`, r.map((e) => ({
    id: e.id, created_at: e.created_at, sent_at: e.sent_at ?? "", from: e.from, to: e.to.join("; "), subject: e.subject, status: e.status, opened_at: e.opened_at ?? "", broadcast_id: e.broadcast_id ?? "",
  })));

  return (
    <div>
      <PageHeader
        title="Emails"
        sub="Every message sent through the API, newest first."
        actions={
          <>
            <EmailViewSwitch value="sent" />
            <ApiButton requests={requests} title="Emails API" />
            <Button variant="primary" icon={<PaperPlaneTilt size={14} />} onClick={() => setTestOpen(true)}>Send test</Button>
          </>
        }
        tabs={
          <Tabs
            label="Filter by status" value={status}
            onChange={(id) => setStatus(id || null)}
            items={TABS.map((t) => ({ id: t.id, label: t.label, count: t.count && totals ? t.count(totals) ?? 0 : null }))}
          />
        }
      />

      <Toolbar refreshing={list.refreshing} failed={!!list.err && !!list.data}>
        <SearchInput value={q} onChange={(v) => setQ(v.trim() || null)} placeholder="Search recipients, subjects, ids…" />
        <FilterSelect
          label="Domain" allLabel="All domains" value={domain} onChange={(v) => setDomain(v || null)} width={240}
          options={(domains.data?.data ?? []).map((d) => ({ value: d.name, label: d.name }))}
        />
        <span className="hidden md:inline-flex">
          <FilterSelect
            label="API key" allLabel="All API keys" value={key} onChange={(v) => setKey(v || null)} width={240}
            options={(keys.data?.data ?? []).map((k) => ({ value: k.id, label: k.name, hint: <span className="mono">{k.prefix}</span> }))}
          />
        </span>
        <span className="hidden md:inline-flex">
          <FilterSelect
            label="Broadcast" allLabel="All sources" value={bc} onChange={(v) => setBc(v || null)} width={260}
            options={[{ value: "none", label: "Transactional only" }, ...(bcasts.data?.data ?? []).map((b) => ({ value: b.id, label: b.name || "Untitled" }))]}
          />
        </span>
        <DateRange value={dr} onChange={setRange} />
        <SortMenu pageOnly options={SORTS} value={sort} onChange={(s) => setSortRaw(s ? `${s.id}:${s.dir}` : null)} />
        <ExportButton onClick={() => exportRows(rows)} label="Export this page as CSV" />
      </Toolbar>

      <EmailsTable
        className="mt-2"
        rows={list.data ? rows : undefined}
        loading={list.loading}
        skeletonRows={12}
        error={list.err ?? list.error}
        errorTitle="Couldn't load emails"
        onRetry={list.reload}
        filtered={filtered}
        onClearFilters={clearAll}
        filteredEmpty={
          <Empty
            title="No emails match these filters."
            description={<>Nothing in {dr ? <>this range</> : <>any range</>} matches. Widen the dates or clear the filters.</>}
            action={<Button variant="ghost" size="sm" onClick={clearAll}>Clear filters</Button>}
            ghostWidths={[200, 120, 56]}
          />
        }
        empty={
          <Empty
            title="No emails yet"
            description="Send one with any Resend SDK pointed at this deployment, or send a test from here."
            action={<Button variant="primary" size="sm" icon={<PaperPlaneTilt size={13} />} onClick={() => setTestOpen(true)}>Send a test</Button>}
            secondary={<Button variant="ghost" size="sm" to="/api-keys">Create an API key</Button>}
            ghostWidths={[200, 120, 56]}
            code={<CodeBlock code={firstEmailCurl(base)} lang="bash" title="POST /emails" />}
          />
        }
        sparse={{ text: <>That's all <Num value={rows.length} /> {rows.length === 1 ? "email" : "emails"}{filtered ? " for these filters" : ""}.</>, link: <button type="button" className="link" onClick={() => setTestOpen(true)}>Send a test →</button> }}
        sort={sort}
        onSortChange={(s) => setSortRaw(s ? `${s.id}:${s.dir}` : null)}
        selected={selected}
        onSelectedChange={setSelected}
        dim={list.refreshing && pg.page > 0}
        offset={(pg.from ?? 1) - 1}
        pagination={{
          from: pg.from, to: pg.from + rows.length - 1,
          hasPrev: pg.page > 0, hasNext: !!list.data?.has_more,
          onPrev: pg.prev, onNext: () => pg.next(list.data?.data[list.data.data.length - 1]?.id),
          pageSize: pg.limit, onPageSize: pg.setLimit,
        }}
        bulkActions={(ids, sel) => {
          const allScheduled = sel.length > 0 && sel.every((e) => e.status === "scheduled");
          return [
            { label: "Copy IDs", onClick: () => { void copyIds(ids); } },
            { label: "Export", onClick: () => exportRows(sel) },
            ...(allScheduled ? [{ label: "Cancel scheduled", onClick: () => { void cancel.run(ids); }, disabled: cancel.busy }] : []),
            { label: "Add to suppressions", danger: true, onClick: () => setToSuppress([...new Set(sel.flatMap((e) => e.to.map((t) => t.toLowerCase())))]), disabled: suppress.busy },
          ];
        }}
      />

      {toSuppress && toSuppress.length > 10 ? (
        <TypedConfirm
          open onClose={() => setToSuppress(null)} onConfirm={() => void suppress.run(toSuppress)} busy={suppress.busy}
          phrase={`SUPPRESS ${toSuppress.length}`} title={<>Suppress <Num value={toSuppress.length} /> addresses?</>} confirmLabel="Add to suppressions"
          body={<>Every future send to these recipients is skipped, from the API and from broadcasts. You can remove them later under Suppressions.</>}
        />
      ) : (
        <Modal
          open={!!toSuppress} onClose={() => setToSuppress(null)}
          title={<>Suppress <Num value={toSuppress?.length ?? 0} /> {toSuppress?.length === 1 ? "address" : "addresses"}?</>}
          sub="Every future send to them is skipped, from the API and from broadcasts. You can remove them later under Suppressions."
          footer={<><Button variant="ghost" kbd="Esc" onClick={() => setToSuppress(null)}>Cancel</Button><Button variant="danger-solid" busy={suppress.busy} onClick={() => toSuppress && void suppress.run(toSuppress)}>Add to suppressions</Button></>}
        >
          <ul className="mono text-[12.5px] text-fg-2 grid gap-1">{(toSuppress ?? []).map((a) => <li key={a} className="truncate">{a}</li>)}</ul>
        </Modal>
      )}

      <SendTestModal open={testOpen} onClose={() => setTestOpen(false)} onSent={(id) => { list.reload(); stats.reload(); navigate(`/emails/${id}`); }} />
    </div>
  );
}

/* ---------- Send test ---------- */

export function SendTestModal({ open, onClose, onSent }: { open: boolean; onClose: () => void; onSent?: (id: string) => void }) {
  const [to, setTo] = useState("");
  const [from, setFrom] = useState("");
  const [custom, setCustom] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [fieldErr, setFieldErr] = useState<string | null>(null);
  useEffect(() => { if (open) setFieldErr(null); }, [open]);

  const send = useAction(async () => {
    if (custom) {
      return emailsApi.send({ from: from.trim(), to: to.trim(), subject: subject.trim() || "Test from Orangepost", text: body || "Test from Orangepost.", html: body ? `<p>${body.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!).replace(/\n/g, "<br>")}</p>` : undefined });
    }
    return statsApi.testEmail({ to: to.trim(), from: from.trim() || undefined });
  }, {
    success: <>Test email queued</>,
    onSuccess: (r) => { onClose(); setSubject(""); setBody(""); if (r?.id) onSent?.(r.id); },
  });

  const submit = () => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.trim())) { setFieldErr("Enter a valid email address."); return; }
    if (custom && !from.trim()) { setFieldErr(null); return; }
    setFieldErr(null);
    void send.run();
  };

  return (
    <Modal
      open={open} onClose={onClose} title="Send a test email"
      sub={custom ? "Sends your message through POST /emails." : "Sends the standard “Orangepost is working” message from your first known domain."}
      footer={
        <>
          <Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={send.busy} kbd="⌘↵" onClick={submit} disabled={custom && !from.trim()}>Send</Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => { e.preventDefault(); submit(); }}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } }}
      >
        <Field label="To" htmlFor="test-to" error={fieldErr ?? (send.field === "to" ? send.error : null)}>
          <Input id="test-to" type="email" autoFocus placeholder="you@example.com" value={to} onChange={(e) => setTo(e.target.value)} invalid={!!fieldErr} />
        </Field>
        <Field label="From" htmlFor="test-from" optional={!custom} hint={custom ? "Required for a custom message. Use an address on a domain you send from." : "Leave empty to use hello@ on your first sending domain."} error={send.field === "from" ? send.error : null}>
          <Input id="test-from" placeholder="Acme <hello@yourdomain.com>" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <button type="button" className="link-muted text-[12.5px] self-start inline-flex items-center gap-1" onClick={() => setCustom((c) => !c)} aria-expanded={custom}>
          {custom ? <CaretUp size={11} /> : <CaretDown size={11} />} {custom ? "Use the standard test message" : "Write a custom message"}
        </button>
        {custom && (
          <div className="flex flex-col gap-4 pop-in">
            <Field label="Subject" htmlFor="test-subject">
              <Input id="test-subject" placeholder="Test from Orangepost" value={subject} onChange={(e) => setSubject(e.target.value)} />
            </Field>
            <Field label="Message" htmlFor="test-body">
              <Textarea id="test-body" rows={4} placeholder="Plain text. Line breaks are kept." value={body} onChange={(e) => setBody(e.target.value)} />
            </Field>
          </div>
        )}
        {send.error && !send.field && <p className="field-error">{send.error}</p>}
      </form>
    </Modal>
  );
}
