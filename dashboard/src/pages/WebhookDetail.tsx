import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowClockwise, ArrowCounterClockwise, Check, DotsThree, Eye, EyeSlash, PencilSimple, Trash, WebhooksLogo, X } from "@phosphor-icons/react";
import { webhooksApi, useApi, type Delivery, type List, type Webhook, type WebhookAttempt, type WebhookEvent } from "../api";
import { parseTime } from "../format";
import { navigate } from "../router";
import {
  Button, Callout, Chip, CodeBlock, CopyButton, Empty, ErrorState, Field, GhostRows, Input, MetaGrid, Menu, Modal, NotFound, Num,
  PageHeader, Skeleton, StatusChip, StatusTile, Tabs, Time, Toggle, fmtDuration, fmtRatio, useAction, useQueryParam, type Tone,
} from "../ui";
import { ApiButton } from "../components/ApiDrawer";
import { EndpointText, EventChecklist, eventsLabel, hookState, type HookState } from "./Webhooks";

/* ---------- normalized event row (events API, or the legacy /deliveries log) ---------- */

type EvStatus = "success" | "failed" | "pending" | "attempting";
interface Ev { id: string; type: string; created_at: string; status: EvStatus; attempts?: number; response_status?: number | null; error?: string | null; next_attempt_at?: string | null; legacy: boolean }

const fromEvent = (e: WebhookEvent): Ev => ({ id: e.id, type: e.type, created_at: e.created_at, status: e.status, next_attempt_at: e.next_attempt_at, legacy: false });
const fromDelivery = (d: Delivery): Ev => ({
  id: d.id, type: d.event_type, created_at: d.created_at, attempts: d.attempts, response_status: d.response_status, error: d.last_error, legacy: true,
  status: d.status === "succeeded" ? "success" : d.status === "failed" ? "failed" : d.attempts > 0 ? "attempting" : "pending",
});

const STATE_TONE: Record<HookState, Tone> = { enabled: "accent", disabled: "neutral", failing: "danger" };
const STATE_LABEL: Record<HookState, string> = { enabled: "Enabled", disabled: "Disabled", failing: "Failing" };

function EvGlyph({ s }: { s: EvStatus }) {
  if (s === "success") return <Check size={12} weight="bold" className="text-ok" aria-label="Delivered" />;
  if (s === "failed") return <X size={12} weight="bold" className="text-danger" aria-label="Failed" />;
  return <ArrowClockwise size={12} weight="bold" className={s === "attempting" ? "text-warn" : "text-faint"} aria-label={s === "attempting" ? "Retrying" : "Pending"} />;
}

const nextIn = (iso?: string | null) => {
  const t = parseTime(iso)?.getTime();
  if (!t) return null;
  const ms = t - Date.now();
  return ms <= 0 ? "now" : fmtDuration(ms);
};

/* ---------- selected event ---------- */

function EventPane({ hookId, ev }: { hookId: string; ev: Ev }) {
  const base = `${webhooksApi.getPath(hookId)}/events/${encodeURIComponent(ev.id)}`;
  const detail = useApi<WebhookEvent>(ev.legacy ? null : base);
  const attempts = useApi<List<WebhookAttempt>>(ev.legacy ? null : `${base}/attempts`);
  const replay = useAction(() => webhooksApi.replay(hookId, ev.id), { success: "Replay queued" });
  const list = attempts.data?.data ?? [];
  const last = list[0];
  const tries = ev.attempts ?? (attempts.data ? list.length : undefined);
  const status = last?.status ?? ev.response_status ?? null;
  const next = nextIn(detail.data?.next_attempt_at ?? ev.next_attempt_at);
  const payload = detail.data?.payload;
  const response = ev.legacy
    ? JSON.stringify({ status: ev.response_status ?? null, error: ev.error ?? null }, null, 2)
    : list.length
      ? JSON.stringify(list.map((a) => ({ at: a.created_at, status: a.status, ...(a.duration_ms != null ? { duration_ms: a.duration_ms } : {}), ...(a.error ? { error: a.error } : {}) })), null, 2)
      : "";

  return (
    <div className="min-w-0 reveal" key={ev.id}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="eyebrow">Event</div>
          <h2 className="mono text-[14px] font-semibold text-fg mt-[2px] truncate">{ev.type}</h2>
        </div>
        <Button size="sm" icon={<ArrowCounterClockwise size={13} />} busy={replay.busy} disabled={ev.legacy}
          title={ev.legacy ? "Replay needs the webhook events API on the worker" : "Send this event to the endpoint again"} onClick={() => replay.run()}>
          Replay
        </Button>
      </div>
      <MetaGrid
        className="mt-4"
        drawer
        items={[
          { label: "ID", value: <span className="mono text-[12.5px] truncate block">{ev.id}</span>, copy: ev.id },
          { label: "Created", value: <Time value={ev.created_at} absolute /> },
          {
            label: "HTTP status",
            value: status == null ? <span className="text-faint">{ev.status === "pending" ? "Not sent yet" : "—"}</span>
              : <Num style={{ color: status >= 200 && status < 300 ? "var(--fg)" : "var(--danger)" }}>{status}</Num>,
          },
          {
            label: "Attempts",
            value: attempts.loading && tries == null ? <Skeleton w={60} h={12} />
              : <><Num>{tries ?? "—"}</Num>{next && ev.status !== "success" && ev.status !== "failed" ? <span className="text-muted"> · next in <Num>{next}</Num></span> : null}</>,
          },
        ]}
      />
      {ev.status === "failed" && ev.error && <div className="mt-5"><Callout tone="danger" title="Delivery failed"><span className="mono text-[12px] break-words">{ev.error}</span></Callout></div>}
      <div className="mt-6 grid gap-4">
        {ev.legacy ? (
          <p className="text-[12px] text-muted">Payloads are kept by the webhook events API. This worker only logs delivery results.</p>
        ) : detail.loading ? (
          <Skeleton h={140} />
        ) : detail.err ? (
          <ErrorState title="Couldn't load the payload" error={detail.err} onRetry={detail.reload} ghost={false} />
        ) : (
          <CodeBlock title="Payload" code={payload === undefined ? "// not stored" : JSON.stringify(payload, null, 2)} lang="json" maxHeight={360} />
        )}
        {attempts.loading ? <Skeleton h={80} /> : response ? <CodeBlock title="Response" code={response} lang="json" maxHeight={240} /> : (
          <p className="text-[12px] text-muted">No attempts yet.</p>
        )}
      </div>
    </div>
  );
}

/* ---------- edit / rotate / delete ---------- */

function EditModal({ w, open, onClose, onSaved }: { w: Webhook; open: boolean; onClose: () => void; onSaved: (w: Webhook) => void }) {
  const [url, setUrl] = useState(w.endpoint);
  const [events, setEvents] = useState<string[]>(w.events);
  // Seed only when the modal opens; the page re-polls the hook every 30s and must not wipe what's typed.
  const latest = useRef(w);
  latest.current = w;
  useEffect(() => { if (open) { setUrl(latest.current.endpoint); setEvents(latest.current.events); } }, [open]);
  const save = useAction(() => webhooksApi.update(w.id, { endpoint: url.trim(), events }), { success: "Endpoint saved", onSuccess: (n) => { onSaved(n); onClose(); } });
  const urlOk = /^https:\/\/[^\s/]+\.[^\s]+/.test(url.trim()) || /^http:\/\/localhost(:\d+)?\//.test(url.trim());
  const dirty = url.trim() !== w.endpoint || events.join(",") !== w.events.join(",");
  return (
    <Modal open={open} onClose={onClose} title="Edit endpoint" width={560}
      footer={<><Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!dirty || !urlOk || !events.length} busy={save.busy} onClick={() => save.run()}>Save</Button></>}
    >
      <div className="grid gap-5">
        <Field label="Endpoint URL" error={url && !urlOk ? "Use a full https:// URL." : save.field === "endpoint" ? save.error : undefined}>
          <Input mono value={url} onChange={(e) => setUrl(e.target.value)} invalid={!!url && !urlOk} spellCheck={false} />
        </Field>
        <Field label="Events" error={events.length ? undefined : "Pick at least one event."}><EventChecklist value={events} onChange={setEvents} /></Field>
      </div>
    </Modal>
  );
}

function RotateModal({ id, open, onClose, onRotated }: { id: string; open: boolean; onClose: () => void; onRotated: () => void }) {
  const [secret, setSecret] = useState<string | null>(null);
  const rotate = useAction(() => webhooksApi.rotateSecret(id), { onSuccess: (r) => { setSecret(r.signing_secret); onRotated(); } });
  const close = () => { onClose(); window.setTimeout(() => setSecret(null), 200); };
  return (
    <Modal open={open} onClose={close} title={secret ? "New signing secret" : "Rotate signing secret?"} width={520}
      sub={secret ? undefined : "The old secret stops verifying immediately. Deploy the new one to your app first, or expect a few failed verifications."}
      footer={secret ? <Button variant="primary" onClick={close}>Done</Button> : <><Button variant="ghost" kbd="Esc" onClick={close}>Cancel</Button><Button variant="danger-solid" busy={rotate.busy} onClick={() => rotate.run()}>Rotate secret</Button></>}
    >
      {secret && (
        <>
          <div className="flex items-center gap-2"><Input mono readOnly value={secret} onFocus={(e) => e.currentTarget.select()} aria-label="Signing secret" /><CopyButton text={secret} label="Copy" size="md" /></div>
          <Callout flat tone="warn" className="mt-4" title="Update the webhook secret in your app.">Deliveries are signed with this secret from now on.</Callout>
        </>
      )}
    </Modal>
  );
}

/* ---------- page ---------- */

function Secret({ value }: { value?: string }) {
  const [show, setShow] = useState(false);
  if (!value) return <span className="text-faint">Not returned</span>;
  return (
    <span className="flex items-center gap-1 min-w-0">
      <span className="mono text-[12.5px] truncate">{show ? value : `whsec_${"•".repeat(16)}`}</span>
      <button type="button" className="icon-btn !w-[22px] !h-[22px] flex-none" aria-label={show ? "Hide secret" : "Reveal secret"} onClick={() => setShow((s) => !s)}>{show ? <EyeSlash size={13} /> : <Eye size={13} />}</button>
      <CopyButton text={value} className="!h-[22px] !w-[22px] flex-none" />
    </span>
  );
}

function Skel() {
  return (
    <div aria-busy="true" aria-label="Loading webhook">
      <PageHeader.Skeleton back tile />
      <div className="pad">
        <div className="grid grid-cols-1 sm:grid-cols-[1.2fr_1fr] lg:grid-cols-[1.4fr_1fr_1fr_1fr] gap-x-8 gap-y-5">
          {Array.from({ length: 4 }).map((_, i) => <div key={i}><Skeleton w={80} h={10} i={i} /><Skeleton w="70%" h={13} className="mt-2" i={i} /></div>)}
        </div>
        <div className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] mt-10">
          <div>{Array.from({ length: 7 }).map((_, i) => <Skeleton key={i} h={14} className="my-[13px]" i={i} w={`${85 - i * 5}%`} />)}</div>
          <div><Skeleton w={180} h={16} /><Skeleton h={160} className="mt-6" /></div>
        </div>
      </div>
    </div>
  );
}

export function WebhookDetail({ id }: { id: string }) {
  const hook = useApi<Webhook>(webhooksApi.getPath(id), 30000);
  const evs = useApi<List<WebhookEvent>>(webhooksApi.eventsPath(id, { limit: 50 }), 15000);
  const legacy = evs.notFound || evs.err?.status === 405;
  const dels = useApi<{ data: Delivery[] }>(legacy ? webhooksApi.deliveriesPath(id) : null, 15000);
  const [tab, setTab] = useQueryParam("tab", "all");
  const [sel, setSel] = useQueryParam("event");
  const [editing, setEditing] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const w = hook.data;

  const rows: Ev[] | undefined = legacy ? dels.data?.data.map(fromDelivery) : evs.data?.data.map(fromEvent);
  const src = legacy ? dels : evs;
  const shown = useMemo(() => (tab === "failed" ? rows?.filter((r) => r.status === "failed") : rows), [rows, tab]);
  const current = shown?.find((r) => r.id === sel) ?? shown?.[0];
  const showPane = src.loading || !!rows?.length;
  const failedN = rows?.filter((r) => r.status === "failed").length ?? 0;

  const day = Date.now() - 86400e3;
  const recent = rows?.filter((r) => (parseTime(r.created_at)?.getTime() ?? 0) >= day) ?? [];
  const okN = recent.filter((r) => r.status === "success").length;
  const badN = recent.filter((r) => r.status === "failed").length;
  const state = w ? hookState({ ...w, ok_24h: w.ok_24h ?? okN, failed_24h: w.failed_24h ?? badN }) : "enabled";

  const toggle = useAction((on: boolean) => webhooksApi.update(id, { enabled: on }), {
    success: (n) => (n.enabled ? "Endpoint enabled" : "Endpoint disabled"),
    onSuccess: (n) => hook.mutate((x) => (x ? { ...x, ...n, signing_secret: x.signing_secret } : x)),
  });
  const del = useAction(() => webhooksApi.remove(id), { success: "Endpoint deleted", onSuccess: () => navigate("/webhooks") });

  if (hook.loading) return <Skel />;
  if (hook.notFound) return <NotFound noun="Webhook" id={id} back={{ to: "/webhooks", label: "Webhooks" }} />;
  if (!w) {
    return (
      <div>
        <PageHeader title="Webhook" back={{ to: "/webhooks", label: "Webhooks" }} />
        <div className="pad"><ErrorState title="Couldn't load this endpoint" error={hook.err} onRetry={hook.reload} ghost={false} /></div>
      </div>
    );
  }

  const enabled = w.status ? w.status === "enabled" : w.enabled;
  const chips = w.events.includes("*") ? ["All events"] : w.events;

  return (
    <div>
      <PageHeader
        back={{ to: "/webhooks", label: "Webhooks" }}
        tile={<StatusTile tone={STATE_TONE[state]} icon={<WebhooksLogo size={18} />} />}
        eyebrow="Webhook"
        title={<EndpointText url={w.endpoint} className="max-w-[min(640px,80vw)]" />}
        chip={<StatusChip tone={STATE_TONE[state]}>{STATE_LABEL[state]}</StatusChip>}
        actions={
          <>
            <label className="flex items-center gap-2 text-[13px] text-muted mr-1 cursor-pointer">
              <Toggle checked={enabled} disabled={toggle.busy} onChange={(v) => toggle.run(v)} label={enabled ? "Disable endpoint" : "Enable endpoint"} />
              {enabled ? "On" : "Off"}
            </label>
            <Button icon={<PencilSimple size={14} />} onClick={() => setEditing(true)}>Edit</Button>
            <ApiButton title="List deliveries for this endpoint" requests={{ method: "GET", path: `/webhooks/${id}/events` }} />
            <Menu
              label="More actions" align="right" width={200} triggerClass="btn btn-secondary btn-icon" trigger={<DotsThree size={16} weight="bold" />}
              items={[
                { label: "Rotate secret", icon: <ArrowClockwise size={13} />, onSelect: () => setRotating(true) },
                { label: "Delete endpoint", icon: <Trash size={13} />, danger: true, separator: true, onSelect: () => setDeleting(true) },
              ]}
            />
          </>
        }
      />

      <div className="pad">
        <MetaGrid
          items={[
            {
              label: "Listening for",
              value: (
                <span className="flex flex-wrap items-center gap-1" title={w.events.join("\n")}>
                  {chips.slice(0, 3).map((e) => <Chip key={e} mono={e !== "All events"}>{e}</Chip>)}
                  {chips.length > 3 && <Chip mono>+{chips.length - 3}</Chip>}
                </span>
              ),
            },
            { label: "Signing secret", value: <Secret value={w.signing_secret} /> },
            { label: "Created", value: <Time value={w.created_at} absolute /> },
            {
              label: <>Success <span className="mono">24h</span></>,
              value: okN + badN > 0
                ? <><Num style={{ color: badN && !okN ? "var(--danger)" : undefined }}>{fmtRatio(okN / (okN + badN))}</Num> <span className="text-muted text-[12px]"><Num>{okN}</Num> of <Num>{okN + badN}</Num></span></>
                : <span className="text-faint">No deliveries</span>,
            },
          ]}
        />
        {state === "failing" && (
          <div className="mt-6">
            <Callout tone="danger" title="Every delivery in the last 24 hours failed">
              Orangepost keeps retrying with backoff. Check that the endpoint returns <Num>2xx</Num> within <Num>10</Num> seconds and verifies the signature with the current secret.
            </Callout>
          </div>
        )}
        {!enabled && <div className="mt-6"><Callout tone="neutral" title="Endpoint is off">No events are sent while it is disabled. Turn it on to resume.</Callout></div>}
      </div>

      <div className="pad mt-8 pb-12">
        <div className={`grid gap-x-10 gap-y-8 items-start ${showPane ? "lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]" : ""}`}>
          {/* events list */}
          <section aria-label="Events" className="min-w-0">
            <div className="flex items-center justify-between gap-3 mb-2">
              <Tabs label="Event filter" value={tab === "failed" ? "failed" : "all"} onChange={(v) => setTab(v === "all" ? null : v)}
                items={[{ id: "all", label: "All", count: rows?.length ?? null }, { id: "failed", label: "Failed", count: rows ? failedN : null }]} />
              <span className="text-[12px] text-faint">{src.refreshing ? "Refreshing" : src.updated ? <>Updated <Time value={new Date(src.updated).toISOString()} /></> : null}</span>
            </div>
            {src.loading ? (
              <div aria-busy="true">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-[40px] flex items-center gap-3 border-b border-line px-3"><Skeleton w={12} h={12} i={i} /><Skeleton w={`${55 - i * 4}%`} i={i} /><span className="flex-1" /><Skeleton w={44} i={i} /></div>)}</div>
            ) : src.err && !rows ? (
              <ErrorState title="Couldn't load events" error={src.err} onRetry={src.reload} />
            ) : !rows?.length ? (
              <Empty title="No events yet" ghostWidths={[140, 48]}
                description="Events appear here when something this endpoint listens for happens, for example after a test email is delivered."
                action={<Button size="sm" to="/setup">Send a test email</Button>} />
            ) : !shown?.length ? (
              <Empty title="No failed deliveries" ghostWidths={[140, 48]} description={<>None of the last <Num>{rows.length}</Num> events failed.</>}
                action={<Button size="sm" onClick={() => setTab(null)}>Show all</Button>} />
            ) : (
              <ul role="listbox" aria-label="Events">
                {shown.map((r, i) => {
                  const on = r.id === current?.id;
                  return (
                    <li key={r.id}>
                      <button
                        type="button" role="option" aria-selected={on} onClick={() => setSel(r.id)}
                        className="row-in w-full h-[40px] flex items-center gap-3 px-3 border-b border-line text-left rounded-[6px] transition-colors hover:bg-hover"
                        style={{ background: on ? "var(--active)" : undefined, ["--i" as string]: i }}
                      >
                        <EvGlyph s={r.status} />
                        <span className="mono text-[12px] text-fg-2 truncate flex-1 min-w-0">{r.type}</span>
                        {r.response_status != null && <Num className="text-[11px] text-faint">{r.response_status}</Num>}
                        <Time value={r.created_at} className="text-[11px] text-faint w-[60px] text-right flex-none" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {rows && rows.length > 0 && <p className="text-[12px] text-faint mt-3">Last <Num>{rows.length}</Num> deliveries · listening for {eventsLabel(w.events)}.</p>}
          </section>

          {/* selected event: hidden with no events; on narrow screens only after a row is picked */}
          {showPane && <section aria-label="Selected event" className={`min-w-0 lg:sticky lg:top-4 ${sel ? "" : "hidden lg:block"}`}>
            {current ? <EventPane hookId={id} ev={current} /> : src.loading ? (
              <div><Skeleton w={180} h={16} /><Skeleton h={160} className="mt-6" /></div>
            ) : (
              <div className="pt-1">
                <GhostRows rows={2} widths={[120, 60]} />
                <p className="text-[13px] text-muted px-4">Select an event to see its payload and the endpoint's response.</p>
              </div>
            )}
          </section>}
        </div>
      </div>

      <EditModal w={w} open={editing} onClose={() => setEditing(false)} onSaved={(n) => hook.mutate((x) => (x ? { ...x, ...n, signing_secret: x.signing_secret } : x))} />
      <RotateModal id={id} open={rotating} onClose={() => setRotating(false)} onRotated={() => hook.reload()} />
      <Modal open={deleting} onClose={() => setDeleting(false)} title="Delete this endpoint?"
        sub="Pending retries are dropped and no further events are sent. This can't be undone."
        footer={<><Button variant="ghost" kbd="Esc" onClick={() => setDeleting(false)}>Cancel</Button><Button variant="danger-solid" busy={del.busy} onClick={() => del.run()}>Delete endpoint</Button></>}
      >
        <EndpointText url={w.endpoint} className="text-[13px]" />
      </Modal>
    </div>
  );
}

export default WebhookDetail;

