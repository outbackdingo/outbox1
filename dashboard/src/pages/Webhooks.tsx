import { useEffect, useMemo, useState } from "react";
import { MagnifyingGlass, Plus } from "@phosphor-icons/react";
import { WEBHOOK_EVENTS, webhooksApi, useApi, type Webhook } from "../api";
import { parseTime } from "../format";
import { navigate } from "../router";
import {
  Button, Callout, Checkbox, CodeBlock, CopyButton, DataTable, Empty, Field, Input, Modal, Num, PageHeader, SearchInput, StatusBadge,
  Time, Toolbar, useAction, useQueryParam, type Col,
} from "../ui";
import { ApiButton } from "../components/ApiDrawer";

/* ---------- shared ---------- */

export const VERIFY_SNIPPET = `// npm i svix
import { Webhook } from "svix";

export async function POST(req: Request) {
  const body = await req.text();
  const event = new Webhook(process.env.ORANGEPOST_WEBHOOK_SECRET!).verify(body, {
    "svix-id": req.headers.get("svix-id")!,
    "svix-timestamp": req.headers.get("svix-timestamp")!,
    "svix-signature": req.headers.get("svix-signature")!,
  }) as { type: string; data: Record<string, unknown> };

  if (event.type === "email.bounced") {
    // mark the address as undeliverable in your app
  }
  return new Response(null, { status: 204 });
}`;

/** "https://app.example.com/hooks/email" → host in fg, path in muted. */
export function EndpointText({ url, className = "" }: { url: string; className?: string }) {
  let host = url, path = "";
  try { const u = new URL(url); host = u.host; path = `${u.pathname === "/" ? "" : u.pathname}${u.search}`; } catch { /* not a URL */ }
  return (
    <span className={`block truncate ${className}`} title={url}>
      <span className="text-fg">{host}</span><span className="text-muted">{path}</span>
    </span>
  );
}

export type HookState = "enabled" | "disabled" | "failing";
export function hookState(w: Pick<Webhook, "enabled" | "status" | "ok_24h" | "failed_24h">): HookState {
  const on = w.status ? w.status === "enabled" : w.enabled;
  if (!on) return "disabled";
  if ((w.failed_24h ?? 0) > 0 && (w.ok_24h ?? 0) === 0) return "failing";
  return "enabled";
}
export function HookBadge({ state }: { state: HookState }) {
  if (state === "failing") return <StatusBadge status="failed" kind="email" label="Failing" />;
  return <StatusBadge status={state} kind="generic" />;
}

const GROUPS: { id: string; label: string }[] = [
  { id: "email", label: "Email" },
  { id: "contact", label: "Contact" },
  { id: "domain", label: "Domain" },
  { id: "suppression", label: "Suppression" },
  { id: "broadcast", label: "Broadcast" },
];
const ALL_EVENTS = WEBHOOK_EVENTS.filter((e) => e !== "*");

/** Searchable checklist grouped Email / Contact / Domain / Suppression / Broadcast, with "Select all" (= "*"). */
export function EventChecklist({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [q, setQ] = useState("");
  const all = value.includes("*");
  const picked = all ? new Set(ALL_EVENTS) : new Set(value);
  const n = q.trim().toLowerCase();
  const set = (next: Set<string>) => onChange(next.size === ALL_EVENTS.length ? ["*"] : ALL_EVENTS.filter((e) => next.has(e)));
  const toggle = (ev: string, on: boolean) => { const s = new Set(picked); if (on) s.add(ev); else s.delete(ev); set(s); };
  const groups = GROUPS.map((g) => ({ ...g, events: ALL_EVENTS.filter((e) => e.split(".")[0] === g.id && (!n || e.includes(n))) })).filter((g) => g.events.length);
  return (
    <div>
      <div className="flex items-center gap-3">
        <label className="relative flex items-center flex-1 min-w-0">
          <MagnifyingGlass size={14} className="absolute left-[10px] text-muted pointer-events-none" />
          <input className="input !pl-[30px]" placeholder="Filter events" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter events" />
        </label>
        <label className="flex items-center gap-2 text-[13px] text-fg-2 whitespace-nowrap cursor-pointer">
          <Checkbox checked={all} indeterminate={!all && picked.size > 0} onChange={(v) => onChange(v ? ["*"] : [])} label="Select all events" />
          Select all
        </label>
      </div>
      <div className="mt-3 max-h-[260px] overflow-y-auto thin-scroll pr-1">
        {groups.length === 0 && <p className="text-[13px] text-muted py-3">No event matches <span className="mono text-fg-2">{q}</span>.</p>}
        {groups.map((g) => {
          const on = g.events.filter((e) => picked.has(e)).length;
          return (
            <div key={g.id} className="mb-3 last:mb-0">
              <label className="flex items-center gap-2 h-[28px] cursor-pointer">
                <Checkbox checked={on === g.events.length} indeterminate={on > 0 && on < g.events.length} label={`All ${g.label} events`}
                  onChange={(v) => { const s = new Set(picked); g.events.forEach((e) => (v ? s.add(e) : s.delete(e))); set(s); }} />
                <span className="eyebrow">{g.label}</span>
                <Num className="text-[11px] text-faint">{on}/{g.events.length}</Num>
              </label>
              <div className="grid sm:grid-cols-2 gap-x-4">
                {g.events.map((e) => (
                  <label key={e} className="flex items-center gap-2 h-[28px] pl-6 cursor-pointer min-w-0">
                    <Checkbox checked={picked.has(e)} onChange={(v) => toggle(e, v)} label={e} />
                    <span className="mono text-[12px] text-fg-2 truncate">{e}</span>
                  </label>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function eventsLabel(events: string[]) {
  return events.includes("*") ? <>All events</> : <><Num>{events.length}</Num> {events.length === 1 ? "event" : "events"}</>;
}

/* ---------- create ---------- */

function CreateHookModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["*"]);
  const [made, setMade] = useState<Webhook | null>(null);
  const create = useAction(() => webhooksApi.create({ endpoint: url.trim(), events }), { onSuccess: (w) => { setMade(w); onCreated(); } });
  const close = () => { onClose(); window.setTimeout(() => { setUrl(""); setEvents(["*"]); setMade(null); create.reset(); }, 200); };
  const urlOk = /^https:\/\/[^\s/]+\.[^\s]+/.test(url.trim()) || /^http:\/\/localhost(:\d+)?\//.test(url.trim());
  const valid = urlOk && events.length > 0;

  if (made) {
    return (
      <Modal open={open} onClose={close} title="Endpoint added" width={560}
        sub={<EndpointText url={made.endpoint} />}
        footer={<><Button variant="ghost" onClick={() => { close(); navigate(`/webhooks/${made.id}`); }}>Open endpoint</Button><Button variant="primary" onClick={close}>Done</Button></>}
      >
        {made.signing_secret ? (
          <>
            <Field label="Signing secret">
              <div className="flex items-center gap-2">
                <Input mono readOnly value={made.signing_secret} onFocus={(e) => e.currentTarget.select()} aria-label="Signing secret" />
                <CopyButton text={made.signing_secret} label="Copy" size="md" />
              </div>
            </Field>
            <Callout flat tone="warn" className="mt-4" title="You won't see this again here.">Store it as <span className="mono text-fg-2">ORANGEPOST_WEBHOOK_SECRET</span>. You can rotate it later from the endpoint page.</Callout>
          </>
        ) : (
          <Callout flat tone="neutral">The API did not return a signing secret. Open the endpoint to reveal or rotate it.</Callout>
        )}
        <div className="mt-5"><CodeBlock flat code={VERIFY_SNIPPET} lang="ts" title="Verify each delivery" /></div>
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={close} title="Add endpoint" sub="Orangepost POSTs signed JSON to it and retries failures with backoff." width={560}
      footer={<><Button variant="ghost" kbd="Esc" onClick={close}>Cancel</Button><Button variant="primary" disabled={!valid} busy={create.busy} onClick={() => create.run()}>Add endpoint</Button></>}
    >
      <div className="grid gap-5">
        <Field label="Endpoint URL" hint="Must be https." error={(create.field === "endpoint" ? create.error : undefined) ?? (url && !urlOk ? "Use a full https:// URL." : undefined)}>
          <Input mono autoFocus placeholder="https://app.example.com/hooks/outbox" value={url} onChange={(e) => setUrl(e.target.value)} invalid={!!url && !urlOk} spellCheck={false} autoComplete="off" />
        </Field>
        <Field label="Events" error={events.length === 0 ? "Pick at least one event." : create.field === "events" ? create.error : undefined}>
          <EventChecklist value={events} onChange={setEvents} />
        </Field>
      </div>
    </Modal>
  );
}

/* ---------- page ---------- */

export function Webhooks() {
  const res = useApi<{ data: Webhook[] }>(webhooksApi.listPath(), 30000);
  const [q, setQ] = useQueryParam("q");
  const [creating, setCreating] = useState(false);
  // ⌘K "Add webhook" lands here with ?new=1.
  const [newParam, setNewParam] = useQueryParam("new");
  useEffect(() => { if (newParam === "1") { setCreating(true); setNewParam(null); } }, [newParam, setNewParam]);
  const all = res.data?.data;
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n ? all?.filter((w) => `${w.endpoint} ${w.events.join(" ")}`.toLowerCase().includes(n)) : all;
  }, [all, q]);

  const counts = (w: Webhook) => (
    <span className="mono text-[12.5px] whitespace-nowrap">
      <span className="text-fg-2">{(w.ok_24h ?? 0).toLocaleString("en-US")} ✓</span>
      <span className="text-faint"> · </span>
      <span style={{ color: (w.failed_24h ?? 0) > 0 ? "var(--danger)" : "var(--faint)" }}>{(w.failed_24h ?? 0).toLocaleString("en-US")} ✕</span>
    </span>
  );

  const cols: Col<Webhook>[] = [
    {
      id: "endpoint", head: "Endpoint", w: "minmax(0, 1.6fr)", sort: (w) => w.endpoint,
      cell: (w) => (
        <span className="min-w-0 block">
          <EndpointText url={w.endpoint} className="text-[13px] font-medium" />
          <span className="md:hidden flex items-center gap-2 mt-[2px] text-[12px]"><HookBadge state={hookState(w)} /><span className="text-faint">·</span>{counts(w)}</span>
        </span>
      ),
    },
    { id: "status", head: "Status", w: "104px", hideBelow: "md", sort: (w) => hookState(w), cell: (w) => <HookBadge state={hookState(w)} /> },
    {
      id: "events", head: "Events", w: "104px", hideBelow: "lg", sort: (w) => (w.events.includes("*") ? 999 : w.events.length),
      cell: (w) => w.events.includes("*")
        ? <span className="text-[12.5px] text-fg-2">All</span>
        : <span className="text-[12.5px] text-fg-2" title={w.events.join("\n")}><Num>{w.events.length}</Num> {w.events.length === 1 ? "event" : "events"}</span>,
    },
    { id: "24h", head: "24h", w: "120px", right: true, hideBelow: "md", sort: (w) => (w.failed_24h ?? 0) * 1e6 + (w.ok_24h ?? 0), cell: counts },
    { id: "created", head: "Created", w: "96px", right: true, hideBelow: "lg", sort: (w) => parseTime(w.created_at)?.getTime() ?? 0, cell: (w) => <Time value={w.created_at} className="text-[12.5px] text-muted" /> },
  ];

  const add = <Button variant="primary" icon={<Plus size={14} weight="bold" />} onClick={() => setCreating(true)}>Add endpoint</Button>;

  return (
    <div>
      <PageHeader
        title="Webhooks"
        sub="Svix-signed events, compatible with Resend's webhook verifier."
        actions={<><ApiButton title="Create a webhook" requests={{ method: "POST", path: "/webhooks", body: { endpoint: "https://app.example.com/hooks/outbox", events: ["email.delivered", "email.bounced"] } }} />{add}</>}
      />
      {(all?.length ?? 0) > 0 && (
        <Toolbar refreshing={res.refreshing} failed={!!res.err && !!all}>
          <SearchInput value={q} onChange={(v) => setQ(v || null)} placeholder="Search endpoints or events" />
        </Toolbar>
      )}
      <DataTable
        rows={rows} rowKey={(w) => w.id} cols={cols} loading={res.loading} skeletonRows={3} noun="endpoint"
        error={res.err} onRetry={res.reload} errorTitle="Couldn't load webhooks"
        rowHref={(w) => `/webhooks/${w.id}`} rowLabel={(w) => `Open ${w.endpoint}`}
        filtered={!!q.trim()} onClearFilters={() => setQ(null)}
        sparse={{ link: <button type="button" className="link" onClick={() => setCreating(true)}>Add another →</button> }}
        empty={
          <Empty
            title="No endpoints"
            description={<>Get <span className="mono text-fg-2">email.delivered</span>, <span className="mono text-fg-2">email.bounced</span> and broadcast events posted to your app.</>}
            action={add}
            code={<CodeBlock code={VERIFY_SNIPPET} lang="ts" title="Verify a delivery with svix" />}
          />
        }
      />
      <CreateHookModal open={creating} onClose={() => setCreating(false)} onCreated={res.reload} />
    </div>
  );
}

export default Webhooks;
