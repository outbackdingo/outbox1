import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight, Check, Clock, CloudArrowUp, Desktop, DeviceMobile, DotsThree, EnvelopeSimple, HardDrives, Moon, Paperclip, PaperPlaneTilt, Prohibit, Sun, Warning, X,
} from "@phosphor-icons/react";
import { broadcastsApi, emailsApi, suppressionsApi, useApi, type ApiState, type Broadcast, type Email, type EmailEvent, type List, type Suppression } from "../api";
import { abs, bytes, parseTime, toLocalInput } from "../format";
import { href, navigate } from "../router";
import { ApiButton, type ApiRequest } from "../components/ApiDrawer";
import { PAPER_STYLE, paperHeight } from "../components/paper";
import {
  Button, Callout, Chip, CodeBlock, CopyButton, DataTable, Drawer, Empty, ErrorState, Field, Input, MetaGrid, Menu, Modal, NotFound, Num, PageHeader,
  Popover, Segmented, Skeleton, StatusBadge, StatusChipFor, StatusTile, Tabs, statusDef, toast, useAction, useCopy, useQueryParam, type MetaItem, type Tone,
} from "../ui";

/* Email detail (DESIGN_SPEC §5.3): back link, tile + recipient + status chip, flat MetaGrid,
   suppression / failure / schedule callouts, DeliveryTrace (Orangepost → Cloudflare → recipient),
   then pill tabs Preview · Plain text · HTML · Insights · Headers · Events. */

const asList = (v?: string[] | string | null): string[] => (Array.isArray(v) ? v : v ? [v] : []);
const LIVE: Email["status"][] = ["queued", "sent", "scheduled", "delivery_delayed"];

function midTrunc(s: string, head = 14, tail = 10) {
  return s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`;
}
function stamp(v?: string | null) {
  const d = parseTime(v);
  if (!d) return "";
  const date = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return `${date} · ${time}`;
}
const tz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return "local time"; } };

export function EmailDetail({ id }: { id: string }) {
  const email = useApi<Email>(emailsApi.getPath(id));
  const e = email.data;
  const live = !!e && LIVE.includes(e.status);
  const events = useApi<{ data: EmailEvent[] }>(emailsApi.eventsPath(id), live ? 10000 : 0);
  const rcpt = e?.to?.[0];
  // A list query (empty when not suppressed) instead of GET /suppressions/:email, which 404s for most recipients.
  const supp = useApi<List<Suppression>>(rcpt ? suppressionsApi.listPath({ email: rcpt, limit: 10 }) : null);
  const suppressed = (!supp.err && supp.data?.data.find((s) => s.email.toLowerCase() === rcpt!.toLowerCase())) || null;
  const bcast = useApi<Broadcast>(e?.broadcast_id ? broadcastsApi.getPath(e.broadcast_id) : null);
  const [tab, setTab] = useQueryParam("tab", "preview");
  const [modal, setModal] = useState<"reschedule" | "cancel" | null>(null);
  const reload = () => { email.reload(); events.reload(); };

  // While the email is in flight, re-read its status when new events land.
  const evCount = events.data?.data.length ?? 0;
  const lastCount = useRef(evCount);
  const reloadEmail = email.reload;
  useEffect(() => { if (evCount !== lastCount.current) { lastCount.current = evCount; reloadEmail(); } }, [evCount, reloadEmail]);

  const addSupp = useAction((addr: string) => suppressionsApi.add(addr), { success: "Added to suppressions", onSuccess: () => supp.reload() });
  const removeSupp = useAction((addr: string) => suppressionsApi.remove(addr), { success: "Suppression removed", onSuccess: () => supp.reload() });

  if (email.notFound) return <NotFound noun="Email" id={id} back={{ to: "/emails", label: "Emails" }} />;
  if (email.loading || (!e && !email.err)) return <DetailSkeleton />;
  if (!e) {
    return (
      <div className="pad pt-6">
        <a href={href("/emails")} className="link-muted text-[12px]">← Emails</a>
        <div className="mt-4"><ErrorState title="Couldn't load this email" error={email.err} onRetry={email.reload} ghost={false} /></div>
      </div>
    );
  }

  const more = Math.max(0, e.to.length - 1);
  const requests: ApiRequest[] = [
    { method: "GET", path: `/emails/${e.id}`, label: "Retrieve email" },
    { method: "GET", path: `/emails/${e.id}/events`, label: "Delivery events" },
    ...(e.status === "scheduled" ? [
      { method: "PATCH" as const, path: `/emails/${e.id}`, label: "Reschedule", body: { scheduled_at: e.scheduled_at ?? new Date(Date.now() + 3600e3).toISOString() } },
      { method: "POST" as const, path: `/emails/${e.id}/cancel`, label: "Cancel" },
    ] : []),
  ];

  return (
    <div>
      <PageHeader
        back={{ to: "/emails", label: "Emails" }}
        tile={<StatusTile status={e.status} size={40} />}
        eyebrow="Email"
        title={<>{rcpt ?? "No recipient"}{more > 0 && <span className="mono text-[14px] text-faint font-normal ml-2">+{more}</span>}</>}
        chip={<StatusChipFor status={e.status} />}
        actions={
          <>
            <ApiButton requests={requests} title="Email API" />
            <Menu
              label="More actions" align="right" width={220}
              triggerClass="btn btn-secondary btn-icon"
              trigger={<DotsThree size={16} weight="bold" />}
              items={[
                { label: "Copy ID", onSelect: () => copyText(e.id, "Email ID copied") },
                ...(e.message_id ? [{ label: "Copy message ID", onSelect: () => copyText(e.message_id!, "Message ID copied") }] : []),
                ...(rcpt ? [{ label: "View contact", onSelect: () => navigate(`/contacts/${encodeURIComponent(rcpt)}`) }] : []),
                ...(e.status === "scheduled" ? [
                  { label: "Reschedule", icon: <Clock size={13} />, separator: true, onSelect: () => setModal("reschedule") },
                  { label: "Cancel send", icon: <X size={13} />, danger: true, onSelect: () => setModal("cancel") },
                ] : []),
                ...(rcpt && !suppressed ? [{ label: "Add to suppressions", icon: <Prohibit size={13} />, danger: true, separator: e.status !== "scheduled", onSelect: () => { void addSupp.run(rcpt); } }] : []),
              ]}
            />
          </>
        }
      />

      <div className="pad">
        <MetaGrid items={metaItems(e, bcast.data?.name || null)} />

        {(e.attachments?.length ?? 0) > 0 && (
          <div className="mt-6">
            <div className="eyebrow mb-1">Attachments</div>
            <ul className="divide-y divide-line border-y border-line max-w-[720px]">
              {e.attachments!.map((a, i) => (
                <li key={i} className="flex items-center gap-3 h-[36px] min-w-0">
                  <Paperclip size={13} className="text-faint flex-none" />
                  <span className="truncate flex-1 text-[13px]">{a.filename}</span>
                  {a.inline && <Chip>inline</Chip>}
                  <span className="mono text-[12px] text-faint hidden sm:inline">{a.content_type}</span>
                  <span className="mono text-[12px] text-muted w-[64px] text-right">{bytes(a.size)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-col gap-2 mt-6 empty:hidden">
          {e.error && (
            <Callout tone="danger" title="Sending failed">
              <span className="mono text-[12px] break-words">{e.error}</span>
            </Callout>
          )}
          {suppressed && (
            <Callout
              tone="warn"
              title="This address is suppressed"
              actions={
                <>
                  <Button size="sm" busy={removeSupp.busy} onClick={() => removeSupp.run(suppressed.email)}>Remove suppression</Button>
                  <a href={href(`/suppressions?q=${encodeURIComponent(suppressed.email)}`)} className="link text-[13px]">View <ArrowRight size={12} /></a>
                </>
              }
            >
              {suppressionReason(suppressed)} on <Num>{abs(suppressed.created_at).split(" · ")[0]}</Num>. Future sends to it are skipped.
            </Callout>
          )}
          {e.status === "scheduled" && (
            <Callout
              tone="neutral" icon={<Clock size={14} />}
              title={<>Scheduled for <Num>{abs(e.scheduled_at)}</Num></>}
              actions={
                <>
                  <Button size="sm" onClick={() => setModal("reschedule")}>Reschedule</Button>
                  <Button size="sm" variant="danger" onClick={() => setModal("cancel")}>Cancel send</Button>
                </>
              }
            >
              It stays in the queue until then. The cron sends due emails every minute.
            </Callout>
          )}
        </div>

        <section className="mt-8">
          <div className="flex items-end justify-between gap-4 mb-2">
            <h2 className="t-h2">Delivery trace</h2>
            {live && <span className="text-[12px] text-faint">Live · refreshes every <Num>10s</Num></span>}
          </div>
          {events.loading ? <TraceSkeleton /> : events.err && !events.data ? (
            <ErrorState title="Couldn't load delivery events" error={events.err} onRetry={events.reload} ghost={false} />
          ) : (
            <DeliveryTrace email={e} events={events.data?.data ?? []} suppressedOrigin={suppressed?.origin} />
          )}
        </section>
      </div>

      <ContentTabs e={e} events={events} tab={tab} setTab={(t) => setTab(t === "preview" ? null : t)} />

      <RescheduleModal open={modal === "reschedule"} email={e} onClose={() => setModal(null)} onDone={reload} />
      <CancelModal open={modal === "cancel"} email={e} onClose={() => setModal(null)} onDone={reload} />
    </div>
  );
}

function suppressionReason(s: Suppression) {
  switch (s.origin) {
    case "bounce": return "Hard bounce";
    case "complaint": return "Spam complaint";
    case "invalid": return "Marked invalid";
    default: return "Added manually";
  }
}

async function copyText(text: string, ok: string) {
  try {
    if (!navigator.clipboard) throw new Error("Clipboard unavailable");
    await navigator.clipboard.writeText(text);
    toast.success(ok);
  } catch {
    toast.error("Couldn't copy", { body: "The browser blocked clipboard access." });
  }
}

/** Tags the page already shows elsewhere (Broadcast row). */
const INTERNAL_TAGS = new Set(["broadcast_id"]);

function metaItems(e: Email, broadcastName?: string | null): MetaItem[] {
  const items: MetaItem[] = [
    { label: "From", value: e.from },
    { label: "To", value: e.to.join(", ") },
    { label: "Subject", value: e.subject || <span className="text-faint">(no subject)</span>, span: true },
    { label: "Created", value: abs(e.created_at), mono: true },
    { label: "ID", value: <span title={e.id}>{midTrunc(e.id, 13, 8)}</span>, mono: true, copy: e.id },
    { label: "Message ID", value: e.message_id ? <span title={e.message_id}>{midTrunc(e.message_id)}</span> : null, mono: true, copy: e.message_id ?? undefined },
  ];
  if (e.sent_at) items.push({ label: "Sent", value: abs(e.sent_at), mono: true });
  if (e.scheduled_at && e.status === "scheduled") items.push({ label: "Scheduled", value: abs(e.scheduled_at), mono: true });
  if (asList(e.cc).length) items.push({ label: "Cc", value: asList(e.cc).join(", ") });
  if (asList(e.bcc).length) items.push({ label: "Bcc", value: asList(e.bcc).join(", ") });
  if (asList(e.reply_to).length) items.push({ label: "Reply-to", value: asList(e.reply_to).join(", ") });
  if (e.broadcast_id) {
    items.push({
      label: "Broadcast",
      value: broadcastName
        ? <a href={href(`/broadcasts/${e.broadcast_id}`)} className="link text-[13px]" title={e.broadcast_id}>{broadcastName} <ArrowRight size={11} /></a>
        : <a href={href(`/broadcasts/${e.broadcast_id}`)} className="link mono text-[12.5px]" title={e.broadcast_id}>{midTrunc(e.broadcast_id, 8, 6)} <ArrowRight size={11} /></a>,
    });
  }
  const tags = (e.tags ?? []).filter((t) => !(e.broadcast_id && INTERNAL_TAGS.has(t.name)));
  if (tags.length) {
    items.push({
      label: "Tags", span: tags.length > 2,
      value: (
        <span className="flex flex-wrap gap-1 min-w-0">
          {tags.map((t, i) => {
            const full = `${t.name}:${t.value}`;
            return <span key={i} title={full} className="mono text-[11px] min-h-[20px] py-[2px] px-[6px] inline-flex items-center rounded-[4px] bg-active text-fg-2 max-w-full break-all">{full.length > 48 ? midTrunc(full, 28, 14) : full}</span>;
          })}
        </span>
      ),
    });
  }
  return items;
}

/* =====================================================================================
 * DeliveryTrace
 * ===================================================================================== */

interface TraceNode { key: string; label: ReactNode; at?: string | null; tone: Tone; icon: ReactNode; detail?: ReactNode; pending?: boolean; bounce?: EmailEvent }
interface Hop { id: string; name: string; sub?: ReactNode; nodes: TraceNode[] }

function evDetail(ev: EmailEvent): string | undefined {
  const d = ev.data ?? {};
  const smtp = d.smtpResponse ?? d.delivery?.smtpResponse;
  const link = d.click?.link ?? d.link;
  const reason = d.failed?.reason ?? d.suppressed?.message ?? d.bounce?.message;
  if (ev.type === "email.clicked" && link) return String(link);
  if (ev.type === "email.opened" && d.machine) return "machine open (prefetch)";
  if (typeof d.deliveryTimeMs === "number") return `${(d.deliveryTimeMs / 1000).toFixed(1)}s · ${smtp ?? ""}`.replace(/ · $/, "");
  return (smtp ?? reason) ? String(smtp ?? reason) : undefined;
}

function nodeFor(ev: EmailEvent): TraceNode {
  const type = ev.type.replace(/^email\./, "");
  const def = statusDef(type);
  const I = def.icon;
  const labels: Record<string, string> = { delivered: "Delivered", delivery_delayed: "Delayed", bounced: "Bounced", complained: "Marked as spam", opened: "Opened", clicked: "Clicked", failed: "Rejected", suppressed: "Skipped: suppressed", canceled: "Canceled", scheduled: "Scheduled", sent: "Handed off" };
  return { key: ev.id, label: labels[type] ?? def.label, at: ev.created_at, tone: def.tone, icon: <I size={15} />, detail: evDetail(ev), bounce: type === "bounced" ? ev : undefined };
}

function buildHops(e: Email, events: EmailEvent[]): Hop[] {
  const by = (t: string) => events.filter((x) => x.type === `email.${t}`);
  const outbox: TraceNode[] = [{ key: "created", label: "Accepted by API", at: e.created_at, tone: "neutral", icon: <EnvelopeSimple size={15} /> }];
  const sched = by("scheduled")[0];
  if (sched || e.scheduled_at) outbox.push({ key: "scheduled", label: "Scheduled", at: sched?.created_at ?? e.scheduled_at, tone: "muted", icon: <Clock size={15} />, detail: e.scheduled_at ? `for ${stamp(e.scheduled_at)}` : undefined });
  for (const ev of [...by("suppressed"), ...by("canceled")]) outbox.push(nodeFor(ev));
  const sentEv = by("sent")[0];
  const handed = !!(sentEv || e.sent_at);
  if (handed) outbox.push({ key: "sent", label: "Handed off", at: sentEv?.created_at ?? e.sent_at, tone: "neutral", icon: <PaperPlaneTilt size={15} /> });
  else if (e.status === "queued") outbox.push({ key: "q", label: "In the send queue", tone: "muted", icon: <Clock size={15} />, pending: true });

  const cf: TraceNode[] = [];
  const failed = by("failed");
  if (handed) cf.push({ key: "cf", label: "Accepted", at: e.sent_at ?? sentEv?.created_at, tone: "accent", icon: <CloudArrowUp size={15} />, detail: e.message_id ? midTrunc(e.message_id, 12, 8) : undefined });
  for (const ev of failed) cf.push(nodeFor(ev));
  if (!handed && !failed.length && !["canceled", "suppressed"].includes(e.status)) cf.push({ key: "cf-wait", label: e.status === "scheduled" ? "Waits for the schedule" : "Not handed off yet", tone: "muted", icon: <CloudArrowUp size={15} />, pending: true });

  const rcptTypes = ["delivered", "delivery_delayed", "bounced", "complained", "opened", "clicked"];
  const rcptEvents = events.filter((x) => rcptTypes.includes(x.type.replace(/^email\./, "")));
  const rcpt: TraceNode[] = rcptEvents.map(nodeFor);
  if (!rcpt.length && handed && !failed.length) rcpt.push({ key: "await", label: "Awaiting delivery event", tone: "muted", icon: <HardDrives size={15} />, pending: true, detail: "Cloudflare reports it through the outbox-events queue" });

  const provider = events.map((x) => x.data?.provider ?? x.data?.delivery?.provider).find(Boolean) as string | undefined;
  const domain = e.to[0]?.split("@")[1];
  return [
    { id: "outbox", name: "Orangepost", sub: "API · queue · cron", nodes: outbox },
    { id: "cf", name: "Cloudflare Email Service", sub: e.message_id ? <span className="mono">{midTrunc(e.message_id, 10, 6)}</span> : "send binding", nodes: cf },
    { id: "rcpt", name: "Recipient server", sub: provider ? <span className="mono">{provider}</span> : domain ? <span>{domain}</span> : undefined, nodes: rcpt },
  ];
}

export function DeliveryTrace({ email, events, suppressedOrigin }: { email: Email; events: EmailEvent[]; suppressedOrigin?: Suppression["origin"] }) {
  const hops = useMemo(() => buildHops(email, events), [email, events]);
  const zone = tz();
  return (
    <div className="relative py-5">
      <div className="dot-grid absolute inset-0 pointer-events-none" aria-hidden />
      <div className="relative grid gap-y-6 gap-x-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.3fr)]">
        <span className="hidden md:block absolute left-[4px] right-0 top-[4px] h-px bg-line-strong" aria-hidden />
        {hops.map((h) => (
          <div key={h.id} className="min-w-0">
            <span className="relative hidden md:block h-[9px] w-[9px] rounded-full bg-bg" style={{ boxShadow: "inset 0 0 0 1px var(--fg-2)" }} aria-hidden />
            <div className="min-w-0 md:mt-3">
              <div className="eyebrow truncate">{h.name}</div>
              {h.sub && <div className="text-[12px] text-faint truncate">{h.sub}</div>}
            </div>
            <ol className="mt-4 flex flex-col gap-3">
              {h.nodes.length === 0 && <li className="text-[12px] text-faint pl-[2px]">Nothing reached this hop.</li>}
              {h.nodes.map((n, i) => {
                const body = (
                  <div className="flex items-start gap-3 min-w-0 text-left">
                    {n.pending ? (
                      <span className="h-[32px] w-[32px] rounded-[8px] grid place-items-center flex-none text-faint" style={{ boxShadow: "inset 0 0 0 1px var(--line-strong)", borderRadius: 8 }}>{n.icon}</span>
                    ) : (
                      <StatusTile size={32} tone={n.tone} icon={n.icon} />
                    )}
                    <div className="min-w-0 pt-[1px]">
                      <div className={`text-[12px] font-medium ${n.pending ? "text-muted" : "text-fg"}`}>{n.label}</div>
                      {n.at ? <time className="mono text-[11px] text-faint block" title={`${abs(n.at)} (${zone})`} dateTime={n.at}>{stamp(n.at)}</time> : n.pending ? <span className="text-[11px] text-faint block">pending</span> : null}
                      {n.detail && <div className="mono text-[11px] text-muted truncate mt-[2px]" title={typeof n.detail === "string" ? n.detail : undefined}>{n.detail}</div>}
                    </div>
                  </div>
                );
                return (
                  <li key={n.key} className="relative">
                    {i < h.nodes.length - 1 && <span className="absolute left-[15.5px] top-[34px] -bottom-[10px] w-px bg-line-strong" aria-hidden />}
                    {n.bounce ? <div className="min-w-0 *:!block *:w-full"><BounceNode ev={n.bounce} suppressedOrigin={suppressedOrigin}>{body}</BounceNode></div> : body}
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
      </div>
    </div>
  );
}

function BounceNode({ ev, children, suppressedOrigin }: { ev: EmailEvent; children: ReactNode; suppressedOrigin?: Suppression["origin"] }) {
  const b = ev.data?.bounce ?? {};
  const permanent = b.type !== "Transient";
  const smtp = ev.data?.smtpResponse ?? ev.data?.delivery?.smtpResponse;
  const code = ev.data?.smtpStatusCode ?? ev.data?.delivery?.smtpStatusCode;
  return (
    <Popover
      width={320}
      className="max-w-[calc(100vw-32px)]"
      trigger={({ open, toggle }) => (
        <button type="button" onClick={toggle} aria-expanded={open} className="block w-full min-w-0 overflow-hidden rounded-[8px] transition-opacity hover:opacity-90" title="Bounce details">
          {children}
        </button>
      )}
    >
      <div className="p-3">
        <div className="border-l-2 border-danger pl-3">
          <div className="text-[13px] font-semibold">{permanent ? "Permanent" : "Transient"}{b.subType ? <> · <span className="font-normal text-fg-2">{String(b.subType).replace(/_/g, " ")}</span></> : null}</div>
          {b.message && String(b.message).toLowerCase() !== String(b.subType ?? "").replace(/_/g, " ").toLowerCase() && <p className="text-[12.5px] text-fg-2 mt-1 leading-[1.5]">{String(b.message)}</p>}
          {(smtp || code) && <p className="mono text-[11.5px] text-muted mt-2 break-words">{[code, smtp].filter(Boolean).join(" ")}</p>}
        </div>
        <p className="text-[12px] text-muted mt-3 flex items-center justify-between gap-3">
          <span>{permanent ? (suppressedOrigin ? "Suppressed automatically" : "Suppressed automatically on hard bounce") : "Not suppressed. Retries may still deliver."}</span>
          <a href={href("/suppressions")} className="link text-[12px]">Suppressions <ArrowRight size={11} /></a>
        </p>
      </div>
    </Popover>
  );
}

function TraceSkeleton() {
  return (
    <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.3fr)] py-5" aria-busy="true" aria-label="Loading delivery trace">
      {[0, 1, 2].map((c) => (
        <div key={c}>
          <Skeleton w={120} h={11} i={c} />
          <div className="mt-5 flex flex-col gap-4">
            {Array.from({ length: c === 2 ? 1 : 2 }).map((_, r) => (
              <div key={r} className="flex items-center gap-3"><Skeleton w={32} h={32} i={c + r} style={{ borderRadius: 8 }} /><div><Skeleton w={80} h={11} i={c + r} /><Skeleton w={110} h={10} className="mt-[6px]" i={c + r} /></div></div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/* =====================================================================================
 * content tabs
 * ===================================================================================== */

function ContentTabs({ e, events, tab, setTab }: { e: Email; events: ApiState<{ data: EmailEvent[] }>; tab: string; setTab: (t: string) => void }) {
  const lint = useMemo(() => lintEmail(e), [e]);
  const issues = lint.filter((r) => !r.ok).length;
  const items = [
    { id: "preview", label: "Preview" },
    { id: "text", label: "Plain text" },
    { id: "html", label: "HTML" },
    { id: "insights", label: "Insights", count: issues || null },
    { id: "headers", label: "Headers" },
    { id: "events", label: "Events", count: events.data?.data.length ?? null },
  ];
  const cur = items.some((i) => i.id === tab) ? tab : "preview";
  return (
    <section className="pad mt-10">
      <Tabs label="Email content" items={items} value={cur} onChange={setTab} />
      <div className="mt-4">
        {cur === "preview" && <Preview e={e} />}
        {cur === "text" && (e.text
          ? <CodeBlock code={e.text} wrap title="text/plain" maxHeight={560} />
          : <p className="text-[13px] text-faint py-4">No text part. Orangepost generates one from HTML when sending.</p>)}
        {cur === "html" && (e.html
          ? <CodeBlock code={e.html} lang="html" wrap title={<>text/html · <Num>{bytes(new Blob([e.html]).size)}</Num></>} maxHeight={560} />
          : <p className="text-[13px] text-faint py-4">No HTML part. This email was sent as plain text.</p>)}
        {cur === "insights" && <Insights rules={lint} />}
        {cur === "headers" && <Headers e={e} />}
        {cur === "events" && <EventsTable events={events} />}
      </div>
    </section>
  );
}

/* ---------- Preview ---------- */

const DARK_CSS = `<style>html{background:#121214!important;filter:invert(1) hue-rotate(180deg)}img,picture,video,[style*="background-image"]{filter:invert(1) hue-rotate(180deg)}</style>`;

function Preview({ e }: { e: Email }) {
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [h, setH] = useState(480);
  const frame = useRef<HTMLIFrameElement>(null);
  const doc = useMemo(() => {
    if (!e.html) return "";
    const head = `<base target="_blank"><meta name="viewport" content="width=device-width,initial-scale=1">${PAPER_STYLE}${theme === "dark" ? DARK_CSS : ""}`;
    return /<head[^>]*>/i.test(e.html) ? e.html.replace(/<head[^>]*>/i, (m) => m + head) : head + e.html;
  }, [e.html, theme]);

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
      } catch { /* cross-origin: keep the default height */ }
    };
    el.addEventListener("load", measure);
    return () => { el.removeEventListener("load", measure); ro?.disconnect(); };
  }, [doc, device]);

  if (!e.html) {
    return (
      <Empty
        ghost={false}
        title="No HTML part"
        description="This email was sent as plain text only. Its content is on the Plain text tab."
        action={<Button size="sm" onClick={() => setQueryTab("text")}>Show plain text</Button>}
      />
    );
  }
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <Segmented label="Device" value={device} onChange={setDevice} options={[{ id: "desktop", label: <span className="inline-flex items-center gap-1"><Desktop size={13} /> Desktop</span> }, { id: "mobile", label: <span className="inline-flex items-center gap-1"><DeviceMobile size={13} /> Mobile</span> }]} />
        <Segmented label="Theme" value={theme} onChange={setTheme} options={[{ id: "light", label: <span className="inline-flex items-center gap-1"><Sun size={13} /> Light</span> }, { id: "dark", label: <span className="inline-flex items-center gap-1"><Moon size={13} /> Dark</span>, title: "Simulates a client's forced dark mode" }]} />
        <span className="text-[12px] text-faint ml-1 hidden sm:inline">Images load from their source. Scripts never run.</span>
      </div>
      <iframe
        key={`${device}-${theme}`}
        ref={frame}
        title="Email preview"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={doc}
        className="block rounded-[8px] fade-in"
        style={{ width: "100%", maxWidth: device === "mobile" ? 375 : 680, height: h, background: theme === "dark" ? "#121214" : "#ffffff", border: 0 }}
      />
    </div>
  );
}

function setQueryTab(t: string) {
  const raw = window.location.hash.replace(/^#/, "");
  const [path = "/", qs = ""] = raw.split("?");
  const p = new URLSearchParams(qs);
  p.set("tab", t);
  window.location.hash = `${path}?${p}`;
}

/* ---------- Insights ---------- */

interface LintRule { id: string; ok: boolean; title: ReactNode; detail: ReactNode }

const SHORTENERS = /https?:\/\/(bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|buff\.ly|rebrand\.ly|cutt\.ly|shorturl\.at)\//i;

function visibleText(html: string) {
  return html.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

export function lintEmail(e: Email): LintRule[] {
  const html = e.html ?? "";
  const subject = e.subject ?? "";
  const rules: LintRule[] = [];
  const size = html ? new Blob([html]).size : 0;

  rules.push(e.text?.trim()
    ? { id: "text", ok: true, title: "Has a plain-text part", detail: "Multipart messages render everywhere and score better with spam filters." }
    : { id: "text", ok: false, title: "No plain-text part", detail: "Some clients and filters prefer multipart mail. Orangepost generates text from HTML on new sends; pass text yourself to control it." });

  if (html) {
    rules.push(size > 102 * 1024
      ? { id: "size", ok: false, title: <>HTML is <Num>{bytes(size)}</Num>, over Gmail's <Num>102 KB</Num> clip</>, detail: "Gmail truncates the message and hides the rest behind a link, including your footer and unsubscribe link." }
      : { id: "size", ok: true, title: <>HTML is <Num>{bytes(size)}</Num></>, detail: <>Under Gmail's <Num>102 KB</Num> clipping limit.</> });
  }

  const letters = subject.replace(/[^A-Za-z]/g, "");
  const caps = letters.length ? letters.replace(/[^A-Z]/g, "").length / letters.length : 0;
  if (!subject.trim()) rules.push({ id: "subject", ok: false, title: "Empty subject", detail: "Messages without a subject are more likely to be filtered and rarely get opened." });
  else if (letters.length >= 8 && caps > 0.4) rules.push({ id: "subject", ok: false, title: <>Subject is <Num>{Math.round(caps * 100)}%</Num> capitals</>, detail: <>Shouting subjects trip spam filters. Keep capitals under <Num>40%</Num>.</> });
  else if (subject.length > 78) rules.push({ id: "subject", ok: false, title: <>Subject is <Num>{subject.length}</Num> characters</>, detail: <>Mobile clients show about <Num>40</Num>. Put the point first.</> });
  else rules.push({ id: "subject", ok: true, title: <>Subject reads well (<Num>{subject.length}</Num> characters)</>, detail: "Short, not shouting, fits on a phone." });

  if (html) {
    const http = (html.match(/href\s*=\s*["']http:\/\//gi) ?? []).length;
    rules.push(http
      ? { id: "http", ok: false, title: <><Num value={http} /> {http === 1 ? "link uses" : "links use"} plain http</>, detail: "Use https. Some clients warn on insecure links and filters treat them as a signal." }
      : { id: "http", ok: true, title: "All links use https", detail: "No insecure links found." });

    const short = SHORTENERS.test(html);
    rules.push(short
      ? { id: "short", ok: false, title: "Uses a link shortener", detail: "Shortened links hide the destination and are common in spam. Link to your own domain." }
      : { id: "short", ok: true, title: "No link shorteners", detail: "Every link shows its real destination." });

    const imgs = html.match(/<img\b[^>]*>/gi) ?? [];
    const noAlt = imgs.filter((t) => !/\balt\s*=/.test(t)).length;
    if (imgs.length) {
      rules.push(noAlt
        ? { id: "alt", ok: false, title: <><Num value={noAlt} /> of <Num value={imgs.length} /> images have no alt text</>, detail: "Many clients block images by default. Alt text keeps the message readable and accessible." }
        : { id: "alt", ok: true, title: "Every image has alt text", detail: "Readable with images blocked." });
      const words = visibleText(html).length;
      rules.push(words < 200
        ? { id: "imgonly", ok: false, title: "Mostly images, little text", detail: <>Only <Num value={words} /> characters of text. Image-only mail is a classic spam pattern; add real copy.</> }
        : { id: "imgonly", ok: true, title: "Healthy text-to-image balance", detail: "Enough real text for filters to read." });
    }
  }

  if (e.broadcast_id) {
    const unsub = /unsubscribe|\{\{\{?\s*RESEND_UNSUBSCRIBE_URL|\/u\//i.test(html + (e.text ?? ""));
    rules.push(unsub
      ? { id: "unsub", ok: true, title: "Has an unsubscribe link", detail: "Required for bulk mail by Gmail and Yahoo, alongside the List-Unsubscribe header Orangepost adds." }
      : { id: "unsub", ok: false, title: "No unsubscribe link in the body", detail: "Bulk senders must offer one-click unsubscribe. Add {{{RESEND_UNSUBSCRIBE_URL}}} or let Orangepost append its footer." });
  }
  return rules;
}

function Insights({ rules }: { rules: LintRule[] }) {
  const bad = rules.filter((r) => !r.ok), good = rules.filter((r) => r.ok);
  return (
    <div className="max-w-[760px] flex flex-col gap-8">
      <p className="text-[12px] text-muted">Checks run in your browser against this message, using the same rules as broadcast preflight.</p>
      {bad.length > 0 && <RuleGroup title={<>Needs attention · <Num value={bad.length} /></>} rules={bad} />}
      {good.length > 0 && <RuleGroup title={<>Doing well · <Num value={good.length} /></>} rules={good} />}
    </div>
  );
}

function RuleGroup({ title, rules }: { title: ReactNode; rules: LintRule[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div>
      <div className="eyebrow mb-1">{title}</div>
      <ul className="border-t border-line">
        {rules.map((r) => {
          const on = open === r.id;
          return (
            <li key={r.id} className="border-b border-line">
              <button type="button" className="w-full flex items-center gap-3 h-[40px] text-left hover:bg-hover transition-colors px-1" aria-expanded={on} onClick={() => setOpen(on ? null : r.id)}>
                {r.ok ? <Check size={13} weight="bold" className="text-ok flex-none" /> : <Warning size={13} weight="bold" className="text-warn flex-none" />}
                <span className="text-[13px] flex-1 min-w-0 truncate">{r.title}</span>
                <span className="text-[12px] text-faint flex-none">{on ? "Hide" : "Why"}</span>
              </button>
              {on && <p className="pop-in text-[12.5px] text-muted leading-[1.55] pl-[30px] pr-2 pb-3 max-w-[64ch]">{r.detail}</p>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ---------- Headers ---------- */

function Headers({ e }: { e: Email }) {
  const rows: [string, string][] = [
    ["From", e.from],
    ["To", e.to.join(", ")],
    ...(asList(e.cc).length ? [["Cc", asList(e.cc).join(", ")] as [string, string]] : []),
    ...(asList(e.bcc).length ? [["Bcc", asList(e.bcc).join(", ")] as [string, string]] : []),
    ...(asList(e.reply_to).length ? [["Reply-To", asList(e.reply_to).join(", ")] as [string, string]] : []),
    ["Subject", e.subject ?? ""],
    ["Date", (parseTime(e.sent_at ?? e.created_at) ?? new Date()).toUTCString()],
    ...(e.message_id ? [["Message-ID", `<${e.message_id.replace(/^<|>$/g, "")}>`] as [string, string]] : []),
    ["X-Outbox-Email-Id", e.id],
    ...(e.broadcast_id ? [["X-Outbox-Broadcast-Id", e.broadcast_id] as [string, string]] : []),
    ...(e.tags?.length ? [["X-Outbox-Tags", e.tags.map((t) => `${t.name}=${t.value}`).join("; ")] as [string, string]] : []),
  ];
  return (
    <div className="max-w-[900px]">
      <p className="text-[12px] text-muted mb-3">Headers Orangepost recorded for this message. The raw MIME is not stored.</p>
      <dl className="border-t border-line">
        {rows.map(([k, v]) => (
          <div key={k} className="grid grid-cols-1 sm:grid-cols-[200px_minmax(0,1fr)] gap-x-4 py-[9px] border-b border-line group">
            <dt className="mono text-[12px] text-muted">{k}</dt>
            <dd className="mono text-[12.5px] text-fg-2 break-all flex items-start gap-2 min-w-0">
              <span className="min-w-0 flex-1">{v}</span>
              <span className="opacity-0 group-hover:opacity-100 transition-opacity flex-none"><CopyButton text={v} className="!h-[20px] !w-[20px]" /></span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/* ---------- Events ---------- */

function EventsTable({ events }: { events: ApiState<{ data: EmailEvent[] }> }) {
  const [open, setOpen] = useState<EmailEvent | null>(null);
  const { done, copy } = useCopy();
  const rows = events.data?.data;
  return (
    <div className="-mx-[var(--gut)]">
      <DataTable<EmailEvent>
        rows={rows}
        rowKey={(ev) => ev.id}
        loading={events.loading}
        skeletonRows={4}
        compact
        noun="event"
        error={events.err}
        errorTitle="Couldn't load events"
        onRetry={events.reload}
        onRowClick={(ev) => setOpen(ev)}
        empty={<Empty title="No events yet" description="Delivery events appear here once Cloudflare reports them through the outbox-events queue." ghostWidths={[120, 160, 60]} />}
        sparse={false}
        cols={[
          { id: "type", head: "Type", w: "minmax(0,1fr)", cell: (ev) => <StatusBadge status={ev.type.replace(/^email\./, "")} label={<span className="mono text-[12px]">{ev.type}</span>} /> },
          { id: "detail", head: "Detail", w: "minmax(0,1.6fr)", hideBelow: "md", cell: (ev) => <span className="mono text-[12px] text-muted truncate block">{evDetail(ev) ?? (ev.recipient ?? "")}</span> },
          { id: "time", head: "Time", w: "156px", right: true, cell: (ev) => <time className="mono text-[12px] text-fg-2 whitespace-nowrap" title={abs(ev.created_at)}>{stamp(ev.created_at)}</time> },
        ]}
      />
      <Drawer
        open={!!open} onClose={() => setOpen(null)} width={640}
        tile={open ? <StatusTile size={28} status={open.type.replace(/^email\./, "")} /> : undefined}
        title={open ? <span className="mono">{open.type}</span> : ""}
        sub={open ? <span className="mono">{abs(open.created_at)}</span> : undefined}
        footer={open ? <Button size="sm" onClick={() => copy(JSON.stringify(open, null, 2))}>{done ? "Copied" : "Copy JSON"}</Button> : undefined}
      >
        {open && <CodeBlock flat code={JSON.stringify(open, null, 2)} lang="json" title="Event payload" />}
      </Drawer>
    </div>
  );
}

/* ---------- modals ---------- */

function RescheduleModal({ open, email, onClose, onDone }: { open: boolean; email: Email; onClose: () => void; onDone: () => void }) {
  const cur = parseTime(email.scheduled_at);
  const [when, setWhen] = useState(() => toLocalInput(cur ?? new Date(Date.now() + 3600e3)));
  useEffect(() => { if (open) setWhen(toLocalInput(parseTime(email.scheduled_at) ?? new Date(Date.now() + 3600e3))); }, [open, email.scheduled_at]);
  const past = !!when && new Date(when).getTime() <= Date.now();
  const save = useAction(() => emailsApi.update(email.id, { scheduled_at: new Date(when).toISOString() }), {
    success: "Rescheduled", onSuccess: () => { onClose(); onDone(); },
  });
  return (
    <Modal
      open={open} onClose={onClose} title="Reschedule email" sub={<>Currently <Num>{abs(email.scheduled_at)}</Num></>}
      footer={<><Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button><Button variant="accent" busy={save.busy} disabled={!when || past} onClick={() => save.run()}>Save</Button></>}
    >
      <Field label="New send time" htmlFor="resched" hint={<>Your time zone: {tz()}</>} error={past ? "Pick a time in the future." : save.error}>
        <Input id="resched" type="datetime-local" mono value={when} onChange={(ev) => setWhen(ev.target.value)} invalid={past} />
      </Field>
    </Modal>
  );
}

function CancelModal({ open, email, onClose, onDone }: { open: boolean; email: Email; onClose: () => void; onDone: () => void }) {
  const cancel = useAction(() => emailsApi.cancel(email.id), { success: "Send canceled", onSuccess: () => { onClose(); onDone(); } });
  return (
    <Modal
      open={open} onClose={onClose} title="Cancel this scheduled email?"
      sub={<>It was going out <Num>{abs(email.scheduled_at)}</Num> to {email.to[0]}. This can't be undone.</>}
      footer={<><Button variant="ghost" kbd="Esc" onClick={onClose}>Keep it</Button><Button variant="danger-solid" busy={cancel.busy} onClick={() => cancel.run()}>Cancel send</Button></>}
    />
  );
}

/* ---------- skeleton ---------- */

function DetailSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading email">
      <PageHeader.Skeleton back tile />
      <div className="pad">
        <div className="grid grid-cols-1 sm:grid-cols-[1.2fr_1fr] lg:grid-cols-[1.4fr_1fr_1fr_1fr] gap-x-8 gap-y-5">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className={i === 2 ? "sm:col-span-2" : ""}><Skeleton w={56} h={11} i={i} /><Skeleton w={i === 2 ? "70%" : "60%"} h={13} className="mt-2" i={i} /></div>
          ))}
        </div>
        <div className="mt-8"><Skeleton w={120} h={14} /><TraceSkeleton /></div>
        <div className="mt-8 flex gap-2">{[64, 72, 48, 64].map((w, i) => <Skeleton key={i} w={w} h={28} style={{ borderRadius: 999 }} i={i} />)}</div>
        <Skeleton h={360} className="mt-4 w-full max-w-[680px]" style={{ borderRadius: 8 }} />
      </div>
    </div>
  );
}
