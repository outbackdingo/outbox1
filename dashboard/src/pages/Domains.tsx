import { ApiButton } from "../components/ApiDrawer";
import { useMemo, useRef, useState } from "react";
import { ArrowSquareOut, Check, Plus } from "@phosphor-icons/react";
import { domainsApi, settingsApi, useApi, type Domain, type List, type OnboardResult, type OnboardStepId, type Settings } from "../api";
import { CF_TOKEN_URL } from "../components/CloudflareConnection";
import { parseTime } from "../format";
import { navigate } from "../router";
import {
  Button, CopyButton, DataTable, Dot, Drawer, Empty, Field, Input, MiniBars, Num, PageHeader, SearchInput, Skeleton, StatusBadge, Time, Toolbar,
  fmtRatio, healthColor, useAction, useQueryParam, type CodeTab, type Col,
} from "../ui";

/* =====================================================================================
 * Shared bits for the infrastructure pages (Domains, API keys, Webhooks, Setup, Settings).
 * ===================================================================================== */

const origin = () => (typeof location === "undefined" ? "https://orangepost.example.com" : location.origin);

/** `</> API` header action: the shared drawer (components/ApiDrawer) with the same call in cURL / Node / Python. */
export { ApiButton };

/** cURL / Node / Python tabs for a plain REST call. */
export function restTabs(method: string, path: string, body?: Record<string, unknown>, sdk?: { node?: string; python?: string }): CodeTab[] {
  const url = `${origin()}${path}`;
  const json = body ? JSON.stringify(body, null, 2) : "";
  const curl = [`curl -X ${method} ${url} \\`, `  -H "Authorization: Bearer $ORANGEPOST_API_KEY"${body ? " \\" : ""}`, ...(body ? [`  -H "Content-Type: application/json" \\`, `  -d '${JSON.stringify(body)}'`] : [])].join("\n");
  const node = sdk?.node ?? [
    `const res = await fetch("${url}", {`,
    `  method: "${method}",`,
    `  headers: { Authorization: \`Bearer \${process.env.ORANGEPOST_API_KEY}\`${body ? `, "Content-Type": "application/json"` : ""} },`,
    ...(body ? [`  body: JSON.stringify(${json.replace(/\n/g, "\n  ")}),`] : []),
    `});`,
    `console.log(await res.json());`,
  ].join("\n");
  const python = sdk?.python ?? [
    `import os, requests`,
    ``,
    `res = requests.${method.toLowerCase()}(`,
    `    "${url}",`,
    `    headers={"Authorization": f"Bearer {os.environ['ORANGEPOST_API_KEY']}"},${body ? `\n    json=${JSON.stringify(body)},` : ""}`,
    `)`,
    `print(res.json())`,
  ].join("\n");
  return [
    { id: "curl", label: "cURL", code: curl, lang: "bash" },
    { id: "node", label: "Node", code: node, lang: "js" },
    { id: "python", label: "Python", code: python, lang: "python" },
  ];
}

/* =====================================================================================
 * Domains list
 * ===================================================================================== */

export function domainStatus(d: Pick<Domain, "status" | "emails" | "last_sent_at"> & { outbox?: Domain["outbox"] }): string {
  if (d.status === "verified") return "verified";
  if (d.status === "failed") return "dns_issue";
  if (d.status === "pending") return "pending";
  if ((d.emails ?? 0) > 0 || d.last_sent_at || d.outbox?.last_sent_at) return "seen";
  return "not_started";
}

const BOUNCE_LIMIT = 0.02;
const COMPLAINT_LIMIT = 0.0005;

/** `142/300` with a 64px meter. Warn past 95% of the cap. */
export function CapMeter({ sent, cap }: { sent: number; cap: number }) {
  const p = cap > 0 ? Math.min(1, sent / cap) : 0;
  const tone = p >= 0.95 ? "var(--warn)" : "var(--accent)";
  return (
    <span className="inline-flex items-center gap-2 min-w-0" title={`${sent.toLocaleString("en-US")} of ${cap.toLocaleString("en-US")} sent today`}>
      <span className="relative block h-[4px] w-[64px] flex-none rounded-full" style={{ background: "var(--line)" }}>
        <i className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${p * 100}%`, background: tone }} />
      </span>
      <Num className="text-[12px] text-muted">{sent.toLocaleString("en-US")}/{cap.toLocaleString("en-US")}</Num>
    </span>
  );
}

function WarmupCell({ d }: { d: Domain }) {
  const o = d.outbox;
  if (!o) return <span className="text-faint text-[12.5px]">—</span>;
  if (o.warmup_day == null) return <span className="text-faint text-[12.5px]">Warm</span>;
  return (
    <span className="flex items-center gap-3 min-w-0">
      <Num className="text-[12.5px] text-fg-2 whitespace-nowrap">D{o.warmup_day}{o.warmup_days ? ` / ${o.warmup_days}` : ""}</Num>
      {o.cap_today != null && <CapMeter sent={o.sent_today} cap={o.cap_today} />}
    </span>
  );
}

function rate(v: number | undefined | null, limit: number, digits?: number) {
  if (v == null) return <span className="text-faint">—</span>;
  return <Num className="text-[12.5px]" style={{ color: v > limit ? "var(--danger)" : "var(--fg-2)" }}>{fmtRatio(v, digits)}</Num>;
}

const ONBOARD_STEPS: { id: OnboardStepId; label: string; running: string }[] = [
  { id: "zone", label: "Zone found", running: "Looking for the zone" },
  { id: "sending", label: "Email Sending on", running: "Turning on Email Sending" },
  { id: "dns", label: "DNS records", running: "Reading the DNS records" },
  { id: "events", label: "Delivery events subscribed", running: "Subscribing delivery events" },
  { id: "register", label: "Added to Orangepost", running: "Adding it to Orangepost" },
];

const DOMAIN_OK = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const cleanDomain = (v: string) => v.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");

/** Live checklist for onboarding through the Cloudflare API. Each step is idempotent, so Retry resumes at the failed one. */
function OnboardChecklist({ results, running }: { results: Partial<Record<OnboardStepId, OnboardResult>>; running: OnboardStepId | null }) {
  return (
    <ol className="divide-y divide-line border-y border-line" aria-live="polite" aria-label="Onboarding steps">
      {ONBOARD_STEPS.map((st) => {
        const r = results[st.id];
        const active = running === st.id;
        const tone = r?.status === "error" ? "var(--danger)" : r?.status === "warn" ? "var(--warn)" : "var(--accent)";
        return (
          <li key={st.id} className="grid grid-cols-[16px_minmax(0,1fr)] gap-3 py-[10px] items-start">
            <span className="h-[20px] flex items-center justify-center">
              {r ? (
                r.status === "ok" ? <Check size={14} weight="bold" className="text-ok" /> : <Dot color={tone} size={8} />
              ) : active ? <Dot tone="accent" size={8} breathe /> : <Dot ring color="var(--line-strong)" size={8} />}
            </span>
            <div className="min-w-0">
              <div className={`text-[13px] leading-[20px] ${r || active ? "text-fg font-medium" : "text-faint"}`}>{st.label}</div>
              {active && !r && (
                <div className="mt-[6px]" role="status" aria-label={st.running}><Skeleton w={160} h={10} /></div>
              )}
              {r && <p className="text-[12px] leading-[1.5] mt-[2px] pop-in" style={{ color: r.status === "ok" ? "var(--muted)" : tone }}>{r.detail}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function AddDomainDrawer({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: () => void }) {
  const settings = useApi<Settings>(open ? settingsApi.path() : null);
  const cf = settings.data?.cloudflare;
  const viaApi = !!cf && cf.source !== null;
  const [name, setName] = useState("");
  const clean = cleanDomain(name);
  const valid = DOMAIN_OK.test(clean);
  const create = useAction(() => domainsApi.create(clean), {
    success: "Domain registered",
    onSuccess: () => { onAdded(); onClose(); navigate(`/domains/${encodeURIComponent(clean)}`); },
  });

  const [results, setResults] = useState<Partial<Record<OnboardStepId, OnboardResult>>>({});
  const [running, setRunning] = useState<OnboardStepId | null>(null);
  const zoneId = useRef<string | undefined>(undefined);
  const failed = ONBOARD_STEPS.find((st) => results[st.id]?.status === "error");
  const done = !running && ONBOARD_STEPS.every((st) => results[st.id] && results[st.id]!.status !== "error");
  const started = running !== null || Object.keys(results).length > 0;

  const onboard = async () => {
    // Resume at the first step that hasn't passed; finished steps are not repeated.
    const todo = ONBOARD_STEPS.filter((st) => !results[st.id] || results[st.id]!.status === "error");
    let next = { ...results };
    for (const st of todo) {
      delete next[st.id];
      setResults({ ...next });
      setRunning(st.id);
      let r: OnboardResult;
      try {
        r = await domainsApi.onboard(clean, st.id, zoneId.current);
      } catch (e) {
        r = { step: st.id, status: "error", detail: (e as Error).message || "Couldn't reach Orangepost." };
      }
      if (st.id === "zone" && r.status !== "error" && typeof r.data?.zone_id === "string") zoneId.current = r.data.zone_id;
      next = { ...next, [st.id]: r };
      setResults(next);
      if (r.status === "error") break;
      if (st.id === "register") onAdded();
    }
    setRunning(null);
  };

  const cmd = `npm run setup -- --domain ${valid ? clean : "mail.example.com"}`;
  const close = () => { if (!running) onClose(); };

  return (
    <Drawer
      open={open} onClose={close} title="Add a domain"
      sub={viaApi ? "Turns on Email Sending in Cloudflare, then tracks it here." : "Domains are onboarded in Cloudflare, then tracked here."}
      footer={
        viaApi ? (
          <>
            <Button variant="ghost" kbd="Esc" onClick={close}>{done ? "Close" : "Cancel"}</Button>
            {done ? (
              <Button variant="primary" onClick={() => { onClose(); navigate(`/domains/${encodeURIComponent(clean)}`); }}>Open domain</Button>
            ) : (
              <Button variant="primary" disabled={!valid || !!running} busy={!!running} onClick={() => void onboard()}>{failed ? "Retry" : "Onboard domain"}</Button>
            )}
          </>
        ) : (
          <>
            <Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={!valid || !settings.data} busy={create.busy} onClick={() => create.run()}>Check DNS</Button>
          </>
        )
      }
    >
      {!settings.data && !settings.err ? (
        <div className="grid gap-3" aria-busy="true"><Skeleton w="60%" h={13} /><Skeleton h={32} /><Skeleton w="80%" h={13} /></div>
      ) : viaApi ? (
        <div className="grid gap-5">
          <Field label="Domain" hint={`Added to Cloudflare Email Sending on ${cf?.account_name ?? "your account"}. Subdomains such as mail.example.com work if the parent is a zone there.`}>
            <Input
              mono placeholder="mail.example.com" value={name} autoFocus spellCheck={false} autoComplete="off" disabled={!!running}
              onChange={(e) => { setName(e.target.value); setResults({}); zoneId.current = undefined; }} invalid={!!name && !valid}
              onKeyDown={(e) => { if (e.key === "Enter" && valid && !running && !done) void onboard(); }}
            />
          </Field>
          {started ? (
            <OnboardChecklist results={results} running={running} />
          ) : (
            <ul className="text-[12px] text-muted grid gap-1">{ONBOARD_STEPS.map((st) => <li key={st.id} className="flex items-center gap-2"><Dot ring color="var(--line-strong)" size={8} />{st.label}</li>)}</ul>
          )}
          {failed && results[failed.id]?.permission && (
            <p className="text-[12px] text-muted leading-[1.5]">Add that permission to the token at <a className="link inline-flex" href={CF_TOKEN_URL} target="_blank" rel="noreferrer">Cloudflare, API tokens <ArrowSquareOut size={12} /></a>, then retry. Nothing is repeated.</p>
          )}
          {done && <p className="text-[12px] text-muted leading-[1.5]">Cloudflare can take a few minutes to publish DNS. Open the domain to re-check it.</p>}
        </div>
      ) : (
        <>
          <ol className="grid gap-5">
            {[
              { t: "Onboard it in Cloudflare", d: <>Run the setup command below, or open the Cloudflare dashboard, go to <span className="text-fg">Email Service</span> and add the domain.</> },
              { t: "Wait for the records to verify", d: <>Usually under <Num>5</Num> minutes. Add a DMARC record too: Gmail and Yahoo require one for bulk senders.</> },
              { t: "Send from it", d: <>Orangepost registers the domain on its first send and starts a warmup. To start tracking now, check its DNS below.</> },
            ].map((st, i) => (
              <li key={st.t} className="grid grid-cols-[24px_minmax(0,1fr)] gap-3">
                <Num className="text-[12px] text-faint pt-[1px]">{String(i + 1).padStart(2, "0")}</Num>
                <div>
                  <div className="text-[13px] font-semibold">{st.t}</div>
                  <p className="text-[13px] text-muted mt-1 leading-[1.55]">{st.d}</p>
                </div>
              </li>
            ))}
          </ol>
          <div className="mt-5 flex items-center gap-2 min-w-0 border-l-2 border-line-strong pl-[10px]">
            <code className="mono text-[12.5px] text-fg-2 break-all min-w-0 flex-1">{cmd}</code>
            <CopyButton text={cmd} />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-4 text-[13px]">
            <a className="link" href="#/settings?tab=advanced">Connect Cloudflare →</a>
            <a className="link-muted inline-flex items-center gap-1" href="https://dash.cloudflare.com/?to=/:account/email-service" target="_blank" rel="noreferrer">
              Open Cloudflare Email Service <ArrowSquareOut size={12} />
            </a>
          </div>
          <div className="h-px bg-line my-6" />
          <Field label="Check DNS for a domain" hint="Registers it for warmup and DNS checks. It does not create the domain in Cloudflare." error={create.field === "name" ? create.error : undefined}>
            <Input
              mono placeholder="mail.example.com" value={name} autoFocus spellCheck={false} autoComplete="off"
              onChange={(e) => setName(e.target.value)} invalid={!!name && !valid}
              onKeyDown={(e) => { if (e.key === "Enter" && valid) create.run(); }}
            />
          </Field>
        </>
      )}
    </Drawer>
  );
}

export function Domains() {
  const res = useApi<List<Domain>>(domainsApi.listPath(), 60000);
  const [q, setQ] = useQueryParam("q");
  const [adding, setAdding] = useState(false);
  const all = res.data?.data;
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n ? all?.filter((d) => d.name.toLowerCase().includes(n)) : all;
  }, [all, q]);

  const cols: Col<Domain>[] = [
    {
      id: "name", head: "Domain", w: "minmax(0, 1.4fr)", sort: (d) => d.name,
      cell: (d) => (
        <span className="flex items-center gap-[10px] min-w-0">
          <Dot square size={10} ring={d.outbox?.health === "insufficient"} color={healthColor(d.outbox?.health)} title={d.outbox?.health ? `Health: ${d.outbox.health}` : "Health not graded yet"} />
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium text-fg">{d.name}</span>
            <span className="md:hidden flex items-center gap-2 mt-[2px] text-[12px]">
              <StatusBadge status={domainStatus(d)} kind="domain" />
              <span className="text-faint">·</span>
              <Time value={d.outbox?.last_sent_at ?? d.last_sent_at} className="text-faint" />
            </span>
          </span>
        </span>
      ),
    },
    { id: "status", head: "Status", w: "120px", hideBelow: "md", sort: (d) => domainStatus(d), cell: (d) => <StatusBadge status={domainStatus(d)} kind="domain" /> },
    { id: "warmup", head: "Warmup", w: "220px", hideBelow: "lg", sort: (d) => d.outbox?.warmup_day ?? 999, cell: (d) => <WarmupCell d={d} /> },
    { id: "bounce", head: <>Bounce <span className="mono">7d</span></>, w: "88px", right: true, hideBelow: "lg", sort: (d) => d.outbox?.bounce_7d ?? -1, cell: (d) => rate(d.outbox?.bounce_7d, BOUNCE_LIMIT) },
    { id: "complaint", head: <>Complaint <span className="mono">7d</span></>, w: "104px", right: true, hideBelow: "xl", sort: (d) => d.outbox?.complaint_7d ?? -1, cell: (d) => rate(d.outbox?.complaint_7d, COMPLAINT_LIMIT, 2) },
    {
      id: "volume", head: <>Volume <span className="mono">14d</span></>, w: "120px", hideBelow: "xl", sort: (d) => d.emails ?? 0,
      cell: (d) => d.outbox?.volume_14d?.length
        ? <MiniBars values={d.outbox.volume_14d} label={`${d.name} volume, last 14 days`} />
        : <Num className="text-[12.5px] text-muted">{(d.emails ?? 0).toLocaleString("en-US")}</Num>,
    },
    {
      id: "last", head: "Last sent", w: "96px", right: true, hideBelow: "md",
      sort: (d) => parseTime(d.outbox?.last_sent_at ?? d.last_sent_at)?.getTime() ?? 0,
      cell: (d) => <Time value={d.outbox?.last_sent_at ?? d.last_sent_at} className="text-[12.5px] text-muted" />,
    },
  ];

  return (
    <div>
      <PageHeader
        title="Domains"
        sub="Sending domains configured in Cloudflare Email Service, with warmup and reputation."
        actions={
          <>
            <ApiButton title="List domains" requests={{ method: "GET", path: "/domains" }} />
            <Button icon={<Plus size={14} weight="bold" />} onClick={() => setAdding(true)}>Add domain</Button>
          </>
        }
      />
      {(all?.length ?? 0) > 0 && (
        <Toolbar refreshing={res.refreshing} failed={!!res.err && !!all}>
          <SearchInput value={q} onChange={(v) => setQ(v || null)} placeholder="Search domains" />
        </Toolbar>
      )}
      <DataTable
        rows={rows} rowKey={(d) => d.id ?? d.name} cols={cols} loading={res.loading} skeletonRows={4} noun="domain"
        error={res.err} onRetry={res.reload} errorTitle="Couldn't load domains"
        rowHref={(d) => `/domains/${encodeURIComponent(d.name)}`} rowLabel={(d) => `Open ${d.name}`}
        filtered={!!q.trim()} onClearFilters={() => setQ(null)}
        sparse={{ text: <>Add more domains in Cloudflare → Email Service.</>, link: <button type="button" className="link" onClick={() => setAdding(true)}>How it works →</button> }}
        empty={
          <Empty
            title="No sending domains yet"
            description={<>Orangepost lists a domain after you onboard it in Cloudflare Email Service and send from it. Each new domain starts a warmup at <Num>300</Num> emails a day.</>}
            action={<Button variant="primary" icon={<Plus size={14} weight="bold" />} onClick={() => setAdding(true)}>Add domain</Button>}
            secondary={<Button variant="ghost" to="/setup">Open Setup →</Button>}
          />
        }
      />
      <AddDomainDrawer open={adding} onClose={() => setAdding(false)} onAdded={res.reload} />
    </div>
  );
}

export default Domains;
