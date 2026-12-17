import { useEffect, useMemo, useRef, useState } from "react";
import { Paperclip } from "@phosphor-icons/react";
import { receivedApi, useApi, type List, type ReceivedEmail } from "../api";
import { abs, bytes, rel } from "../format";
import { PAPER_STYLE, paperHeight } from "../components/paper";
import {
  Button, CodeBlock, DataTable, Empty, ErrorState, MetaGrid, PageHeader, SearchInput, Segmented, Skeleton, Tabs, Toggle, Toolbar,
  useCursor, useQueryParam, type Col,
} from "../ui";

/* Received email (Cloudflare Email Routing -> Worker). List lives under Emails > Received; detail at #/emails/receiving/:id. */

export function EmailViewSwitch({ value }: { value: "sent" | "received" }) {
  const [, setTab] = useQueryParam("tab");
  return <Segmented label="Sent or received" value={value} onChange={(v) => setTab(v === "received" ? "received" : null)} options={[{ id: "sent", label: "Sent" }, { id: "received", label: "Received" }]} />;
}

const COLS: Col<ReceivedEmail>[] = [
  {
    id: "from", head: "From", w: "minmax(0,1.3fr)", skeleton: "70%",
    cell: (e) => (
      <div className="min-w-0 py-[6px]">
        <span className="dt-primary truncate block">{e.from || "—"}</span>
        <span className="lg:hidden dt-sub truncate block mt-[2px]">{e.subject || "(no subject)"}</span>
      </div>
    ),
  },
  { id: "subject", head: "Subject", w: "minmax(0,2fr)", hideBelow: "lg", cell: (e) => <span className="block truncate text-[13px] text-muted">{e.subject || <span className="text-faint">(no subject)</span>}</span> },
  { id: "to", head: "To", w: "minmax(0,1fr)", hideBelow: "xl", cell: (e) => <span className="block truncate text-[13px] text-muted">{e.to[0] ?? "—"}</span> },
  {
    id: "att", head: "Files", w: "56px", right: true, hideBelow: "md", skeleton: 20,
    cell: (e) => e.attachments.length ? <span className="mono text-[12px] text-fg-2 inline-flex items-center gap-1"><Paperclip size={11} />{e.attachments.length}</span> : <span className="mono text-[12px] text-faint">0</span>,
  },
  {
    id: "at", head: "Received", w: "88px", right: true, skeleton: 44,
    cell: (e) => <time className="mono text-[12px] text-muted whitespace-nowrap" title={abs(e.created_at)} dateTime={e.created_at}>{rel(e.created_at)}</time>,
  },
];

const ROUTE_STEPS = [
  "Cloudflare dashboard, your domain, Email, Email Routing. Turn it on.",
  "Routing rules, Create address. Pick an address such as support@yourdomain.com.",
  "Action: Send to a Worker. Choose this Worker (outbox).",
];

export function ReceivedList() {
  const [q, setQ] = useQueryParam("q");
  const pg = useCursor(40);
  useEffect(() => { pg.reset(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [q]);
  const list = useApi<List<ReceivedEmail>>(receivedApi.listPath({ limit: pg.limit, after: pg.after, q: q || undefined }), pg.page === 0 ? 15000 : 0);
  const rows = list.data?.data ?? [];

  return (
    <div>
      <PageHeader
        title="Emails"
        sub="Messages delivered to addresses you route to this Worker, newest first."
        actions={<EmailViewSwitch value="received" />}
      />
      <Toolbar refreshing={list.refreshing} failed={!!list.err && !!list.data}>
        <SearchInput value={q} onChange={(v) => setQ(v.trim() || null)} placeholder="Search senders and subjects…" />
      </Toolbar>
      <DataTable<ReceivedEmail>
        className="mt-2"
        rows={list.data ? rows : undefined}
        rowKey={(e) => e.id}
        cols={COLS}
        noun="received email"
        loading={list.loading}
        skeletonRows={8}
        error={list.err ?? list.error}
        errorTitle="Couldn't load received email"
        onRetry={list.reload}
        filtered={!!q}
        onClearFilters={() => setQ(null)}
        filteredEmpty={<Empty title="Nothing matches that search." description="Try a sender address or part of a subject." ghostWidths={[200, 120, 56]} />}
        empty={
          <Empty
            title="No received email yet"
            description={
              <>
                <p>Orangepost stores mail that Cloudflare Email Routing hands to this Worker, and fires an email.received webhook for each message.</p>
                <ol className="grid gap-1 mt-3 list-decimal pl-5">{ROUTE_STEPS.map((x) => <li key={x}>{x}</li>)}</ol>
                <p className="text-[12px] text-faint mt-3">Attachment contents are not stored, only their names, types and sizes.</p>
              </>
            }
            ghostWidths={[200, 120, 56]}
            action={<Button variant="ghost" size="sm" to="/webhooks?new=1">Add an email.received webhook</Button>}
          />
        }
        sparse={false}
        rowHref={(e) => `/emails/receiving/${e.id}`}
        rowLabel={(e) => `Open email from ${e.from}: ${e.subject}`}
        dim={list.refreshing && pg.page > 0}
        offset={(pg.from ?? 1) - 1}
        pagination={{
          from: pg.from, to: pg.from + rows.length - 1, hasPrev: pg.page > 0, hasNext: !!list.data?.has_more,
          onPrev: pg.prev, onNext: () => pg.next(list.data?.data[list.data.data.length - 1]?.id), pageSize: pg.limit, onPageSize: pg.setLimit,
        }}
      />
    </div>
  );
}

/* ---------- detail ---------- */

const TABS = [{ id: "preview", label: "Preview" }, { id: "text", label: "Plain text" }, { id: "headers", label: "Headers" }, { id: "files", label: "Attachments" }];

export function ReceivedDetail({ id }: { id: string }) {
  const res = useApi<ReceivedEmail>(receivedApi.getPath(id));
  const [tab, setTab] = useQueryParam("view", "preview");
  const e = res.data;
  if (res.err && !e) return <><PageHeader title="Received email" back={{ to: "/emails?tab=received", label: "Emails" }} /><div className="pad"><ErrorState title="Couldn't load this email" error={res.err} onRetry={res.reload} /></div></>;
  if (!e) return <><PageHeader.Skeleton back /><div className="pad grid gap-3 mt-2"><Skeleton h={14} w="50%" /><Skeleton h={240} /></div></>;
  return (
    <div>
      <PageHeader
        title={e.subject || "(no subject)"}
        back={{ to: "/emails?tab=received", label: "Emails" }}
        tabs={<Tabs label="View" value={tab} onChange={setTab} items={TABS.map((t) => ({ ...t, count: t.id === "files" ? e.attachments.length : null }))} />}
      />
      <div className="pad">
        <MetaGrid items={[
          { label: "From", value: e.from },
          { label: "To", value: e.to.join(", ") || null },
          { label: "Cc", value: e.cc.join(", ") || null },
          { label: "Received", value: abs(e.created_at), mono: true },
          { label: "Message ID", value: e.message_id, mono: true, copy: e.message_id ?? undefined },
          { label: "Size", value: e.size != null ? bytes(e.size) : null, mono: true },
        ]} />
        <div className="mt-6 border-t border-line pt-5">
          {tab === "text" && (e.text ? <pre className="mono text-[12.5px] whitespace-pre-wrap break-words text-fg-2 max-w-[80ch]">{e.text}</pre> : <p className="text-[13px] text-faint">No plain text part.</p>)}
          {tab === "headers" && <CodeBlock flat lang="json" code={JSON.stringify(e.headers ?? {}, null, 2)} maxHeight={480} />}
          {tab === "files" && <Files e={e} />}
          {tab !== "text" && tab !== "headers" && tab !== "files" && <Preview html={e.html ?? null} text={e.text ?? null} />}
        </div>
      </div>
    </div>
  );
}

function Files({ e }: { e: ReceivedEmail }) {
  if (!e.attachments.length) return <p className="text-[13px] text-faint">This message has no attachments.</p>;
  return (
    <div>
      <ul className="divide-y divide-line border-y border-line">
        {e.attachments.map((a) => (
          <li key={a.id} className="flex items-center gap-3 py-2 text-[13px]">
            <Paperclip size={13} className="text-faint flex-none" />
            <span className="min-w-0 flex-1 truncate">{a.filename ?? "(unnamed)"}</span>
            <span className="mono text-[12px] text-muted hidden sm:inline">{a.content_type}</span>
            <span className="mono text-[12px] text-fg-2 w-[64px] text-right">{bytes(a.size)}</span>
          </li>
        ))}
      </ul>
      <p className="text-[12px] text-faint mt-3">Orangepost keeps names, types and sizes. The attachment bytes are not stored.</p>
    </div>
  );
}

/* Inbound HTML is untrusted: no scripts, and remote images stay blocked until you ask for them (they would tell the sender you read it). */
function Preview({ html, text }: { html: string | null; text: string | null }) {
  const [remote, setRemote] = useState(false);
  const [h, setH] = useState(360);
  const frame = useRef<HTMLIFrameElement>(null);
  const doc = useMemo(() => {
    if (!html) return "";
    const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: ${remote ? "https: http:" : ""}; style-src 'unsafe-inline' ${remote ? "https:" : ""}; font-src ${remote ? "https:" : "data:"}">`;
    const head = `${csp}<base target="_blank">${PAPER_STYLE}`;
    return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + head) : head + html;
  }, [html, remote]);
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    let ro: ResizeObserver | undefined;
    const measure = () => {
      try {
        const d = el.contentDocument;
        if (!d?.body) return;
        const fit = () => setH(paperHeight(d));
        fit();
        ro?.disconnect();
        if (typeof ResizeObserver !== "undefined") { ro = new ResizeObserver(fit); ro.observe(d.body); }
      } catch { /* keep the default height */ }
    };
    el.addEventListener("load", measure);
    return () => { el.removeEventListener("load", measure); ro?.disconnect(); };
  }, [doc]);
  if (!html) return text ? <pre className="mono text-[12.5px] whitespace-pre-wrap break-words text-fg-2 max-w-[80ch]">{text}</pre> : <p className="text-[13px] text-faint">This message has no body.</p>;
  return (
    <div>
      <div className="flex items-center gap-3 mb-4 text-[12px] text-muted">
        <Toggle checked={remote} onChange={setRemote} label="Load remote images" />
        <span>Load remote images</span>
        <span className="text-faint hidden sm:inline">Off by default. Scripts never run.</span>
      </div>
      <iframe
        key={String(remote)} ref={frame} title="Received email" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" srcDoc={doc}
        className="block rounded-[8px] fade-in" style={{ width: "100%", maxWidth: 680, height: h, background: "#ffffff", border: 0 }}
      />
    </div>
  );
}
