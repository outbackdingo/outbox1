import { useEffect, useMemo, useRef, useState } from "react";
import { BracketsAngle } from "@phosphor-icons/react";
import { statsApi, useApi, type SetupStatus } from "../api";
import { Button } from "./Button";
import { CodeBlock } from "./CodeBlock";
import { Drawer, overlayOpen } from "./Overlay";
import { Callout } from "./Layout";
import { StatusTile } from "./Status";

/* =====================================================================================
 * "</> API" button + right drawer (DESIGN_SPEC §3.4).
 * Shows the exact request behind the current screen in cURL · Node · Python. The Node tab uses
 * the official `resend` SDK with `baseUrl` pointed at this deployment ("Resend-compatible").
 * Usage: <ApiButton requests={[{ method: "GET", path: `/emails/${id}` }]} />
 * One ApiButton per page owns the `A` shortcut (the most recently mounted one wins).
 * ===================================================================================== */

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface ApiRequest {
  method: HttpMethod;
  /** path with real ids and query filled in, e.g. "/emails?limit=40&status=bounced" */
  path: string;
  body?: unknown;
  /** short description shown in the request list ("List emails") */
  label?: string;
  /** override the generated SDK calls when the mapping below does not fit */
  node?: string;
  python?: string;
}

const KEY_ENV = "ORANGEPOST_API_KEY";

/* ---------- SDK mapping ---------- */

const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
function camelize(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(camelize);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [camel(k), camelize(x)]));
  return v;
}
function jsLit(v: unknown, indent = 0): string {
  const json = JSON.stringify(v, null, 2) ?? "undefined";
  const unquoted = json.replace(/"([A-Za-z_$][\w$]*)":/g, "$1:");
  return indent ? unquoted.replace(/\n/g, "\n" + " ".repeat(indent)) : unquoted;
}
function pyLit(v: unknown, indent = 0): string {
  const json = (JSON.stringify(v, null, 2) ?? "None").replace(/\btrue\b/g, "True").replace(/\bfalse\b/g, "False").replace(/\bnull\b/g, "None");
  return indent ? json.replace(/\n/g, "\n" + " ".repeat(indent)) : json;
}
function queryObj(qs: string): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  new URLSearchParams(qs).forEach((v, k) => { out[k] = /^\d+$/.test(v) ? Number(v) : v; });
  return out;
}

interface SdkCall { node: string; python: string }

/** Map a REST call to the official SDKs. Returns null for Orangepost-only endpoints (they get a fetch snippet). */
function sdkCall(r: ApiRequest): SdkCall | null {
  const [rawPath = "", rawQs = ""] = r.path.split("?");
  const segs = rawPath.split("/").filter(Boolean).map(decodeURIComponent);
  const q = queryObj(rawQs);
  const hasQ = Object.keys(q).length > 0;
  const body = r.body ?? {};
  const s = (v: string) => JSON.stringify(v);
  const [res, id, sub] = segs;
  const m = r.method;

  const nodeArgs = (o: unknown) => (o && typeof o === "object" && Object.keys(o).length ? jsLit(camelize(o)) : "");
  const pyArgs = (o: unknown) => (o && typeof o === "object" && Object.keys(o).length ? pyLit(o) : "");

  switch (res) {
    case "emails": {
      if (!id && m === "GET") return { node: `resend.emails.list(${nodeArgs(q)})`, python: `resend.Emails.list(${hasQ ? pyArgs(q) : ""})` };
      if (!id && m === "POST") return { node: `resend.emails.send(${nodeArgs(body)})`, python: `resend.Emails.send(${pyArgs(body)})` };
      if (id === "batch" && m === "POST") return { node: `resend.batch.send(${jsLit(camelize(body))})`, python: `resend.Batch.send(${pyLit(body)})` };
      if (id && !sub && m === "GET") return { node: `resend.emails.get(${s(id)})`, python: `resend.Emails.get(email_id=${s(id)})` };
      if (id && !sub && m === "PATCH") return { node: `resend.emails.update(${jsLit(camelize({ id, ...(body as object) }))})`, python: `resend.Emails.update(${pyLit({ id, ...(body as object) })})` };
      if (id && sub === "cancel" && m === "POST") return { node: `resend.emails.cancel(${s(id)})`, python: `resend.Emails.cancel(email_id=${s(id)})` };
      return null;
    }
    case "broadcasts": {
      if (!id && m === "GET") return { node: `resend.broadcasts.list()`, python: `resend.Broadcasts.list()` };
      if (!id && m === "POST") return { node: `resend.broadcasts.create(${nodeArgs(body)})`, python: `resend.Broadcasts.create(${pyArgs(body)})` };
      if (id && !sub && m === "GET") return { node: `resend.broadcasts.get(${s(id)})`, python: `resend.Broadcasts.get(id=${s(id)})` };
      if (id && !sub && m === "PATCH") return { node: `resend.broadcasts.update(${s(id)}, ${jsLit(camelize(body))})`, python: `resend.Broadcasts.update(${pyLit({ broadcast_id: id, ...(body as object) })})` };
      if (id && !sub && m === "DELETE") return { node: `resend.broadcasts.remove(${s(id)})`, python: `resend.Broadcasts.remove(id=${s(id)})` };
      if (id && sub === "send" && m === "POST") return { node: `resend.broadcasts.send(${s(id)}${nodeArgs(body) ? `, ${nodeArgs(body)}` : ""})`, python: `resend.Broadcasts.send(${pyLit({ broadcast_id: id, ...(body as object) })})` };
      return null;
    }
    case "contacts": {
      if (!id && m === "GET") return { node: `resend.contacts.list(${nodeArgs(q)})`, python: `resend.Contacts.list(${pyArgs(q)})` };
      if (!id && m === "POST") return { node: `resend.contacts.create(${nodeArgs(body)})`, python: `resend.Contacts.create(${pyArgs(body)})` };
      if (id && !sub && m === "GET") return { node: `resend.contacts.get(${jsLit(id.includes("@") ? { email: id } : { id })})`, python: `resend.Contacts.get(${id.includes("@") ? `email=${s(id)}` : `id=${s(id)}`})` };
      if (id && !sub && m === "PATCH") return { node: `resend.contacts.update(${jsLit(camelize({ ...(id.includes("@") ? { email: id } : { id }), ...(body as object) }))})`, python: `resend.Contacts.update(${pyLit({ ...(id.includes("@") ? { email: id } : { id }), ...(body as object) })})` };
      if (id && !sub && m === "DELETE") return { node: `resend.contacts.remove(${jsLit(id.includes("@") ? { email: id } : { id })})`, python: `resend.Contacts.remove(${id.includes("@") ? `email=${s(id)}` : `id=${s(id)}`})` };
      return null;
    }
    case "segments": {
      if (!id && m === "GET") return { node: `resend.segments.list()`, python: `resend.Segments.list()` };
      if (!id && m === "POST") return { node: `resend.segments.create(${nodeArgs(body)})`, python: `resend.Segments.create(${pyArgs(body)})` };
      if (id && !sub && m === "GET") return { node: `resend.segments.get(${s(id)})`, python: `resend.Segments.get(id=${s(id)})` };
      if (id && !sub && m === "DELETE") return { node: `resend.segments.remove(${s(id)})`, python: `resend.Segments.remove(id=${s(id)})` };
      return null;
    }
    case "domains": {
      if (!id && m === "GET") return { node: `resend.domains.list()`, python: `resend.Domains.list()` };
      if (!id && m === "POST") return { node: `resend.domains.create(${nodeArgs(body)})`, python: `resend.Domains.create(${pyArgs(body)})` };
      if (id && !sub && m === "GET") return { node: `resend.domains.get(${s(id)})`, python: `resend.Domains.get(domain_id=${s(id)})` };
      if (id && sub === "verify" && m === "POST") return { node: `resend.domains.verify(${s(id)})`, python: `resend.Domains.verify(domain_id=${s(id)})` };
      if (id && !sub && m === "DELETE") return { node: `resend.domains.remove(${s(id)})`, python: `resend.Domains.remove(domain_id=${s(id)})` };
      return null;
    }
    case "api-keys": {
      if (!id && m === "GET") return { node: `resend.apiKeys.list()`, python: `resend.ApiKeys.list()` };
      if (!id && m === "POST") return { node: `resend.apiKeys.create(${nodeArgs(body)})`, python: `resend.ApiKeys.create(${pyArgs(body)})` };
      if (id && m === "DELETE") return { node: `resend.apiKeys.remove(${s(id)})`, python: `resend.ApiKeys.remove(api_key_id=${s(id)})` };
      return null;
    }
    case "webhooks": {
      if (!id && m === "GET") return { node: `resend.webhooks.list()`, python: `resend.Webhooks.list()` };
      if (!id && m === "POST") return { node: `resend.webhooks.create(${nodeArgs(body)})`, python: `resend.Webhooks.create(${pyArgs(body)})` };
      if (id && !sub && m === "GET") return { node: `resend.webhooks.get(${s(id)})`, python: `resend.Webhooks.get(webhook_id=${s(id)})` };
      return null;
    }
    case "templates": {
      if (!id && m === "GET") return { node: `resend.templates.list()`, python: `resend.Templates.list()` };
      if (id && !sub && m === "GET") return { node: `resend.templates.get(${s(id)})`, python: `resend.Templates.get(template_id=${s(id)})` };
      if (id && sub === "publish" && m === "POST") return { node: `resend.templates.publish(${s(id)})`, python: `resend.Templates.publish(template_id=${s(id)})` };
      return null;
    }
    case "topics": {
      if (!id && m === "GET") return { node: `resend.topics.list()`, python: `resend.Topics.list()` };
      if (id && !sub && m === "GET") return { node: `resend.topics.get(${s(id)})`, python: `resend.Topics.get(id=${s(id)})` };
      return null;
    }
    default:
      return null;
  }
}

/* ---------- snippet builders ---------- */

function curl(r: ApiRequest, base: string): string {
  const lines = [`curl${r.method === "GET" ? "" : ` -X ${r.method}`} "${base}${r.path}"`, `  -H "Authorization: Bearer $${KEY_ENV}"`];
  if (r.body !== undefined) {
    lines.push(`  -H "Content-Type: application/json"`);
    const json = JSON.stringify(r.body, null, 2).replace(/'/g, "'\\''");
    lines.push(`  -d '${json.replace(/\n/g, "\n  ")}'`);
  }
  return lines.join(" \\\n");
}

function node(r: ApiRequest, base: string): string {
  const call = r.node ?? sdkCall(r)?.node;
  if (call) {
    return [
      `import { Resend } from "resend";`,
      ``,
      `// Any Resend SDK works: point baseUrl at this Orangepost deployment.`,
      `const resend = new Resend(process.env.${KEY_ENV}, {`,
      `  baseUrl: ${JSON.stringify(base)},`,
      `});`,
      ``,
      `const { data, error } = await ${call};`,
    ].join("\n");
  }
  // Orangepost extension: not in the Resend SDK, so call it directly.
  const init: string[] = [];
  if (r.method !== "GET") init.push(`  method: "${r.method}",`);
  init.push(`  headers: {`, `    Authorization: \`Bearer \${process.env.${KEY_ENV}}\`,`);
  if (r.body !== undefined) init.push(`    "Content-Type": "application/json",`);
  init.push(`  },`);
  if (r.body !== undefined) init.push(`  body: JSON.stringify(${jsLit(r.body, 2)}),`);
  return [
    `// Orangepost extension (not part of the Resend SDK): plain fetch.`,
    `const res = await fetch(${JSON.stringify(base + r.path)}, {`,
    ...init,
    `});`,
    `const data = await res.json();`,
  ].join("\n");
}

function python(r: ApiRequest, base: string): string {
  const call = r.python ?? sdkCall(r)?.python;
  if (call) {
    return [
      `import os`,
      `import resend`,
      ``,
      `resend.api_key = os.environ["${KEY_ENV}"]`,
      `resend.api_url = ${JSON.stringify(base)}  # this Orangepost deployment`,
      ``,
      `data = ${call}`,
    ].join("\n");
  }
  const args = [`    ${JSON.stringify(base + r.path)},`, `    headers={"Authorization": f"Bearer {os.environ['${KEY_ENV}']}"},`];
  if (r.body !== undefined) args.push(`    json=${pyLit(r.body, 4)},`);
  return [
    `# Orangepost extension (not part of the Resend SDK): plain HTTP.`,
    `import os`,
    `import requests`,
    ``,
    `res = requests.${r.method.toLowerCase()}(`,
    ...args,
    `)`,
    `data = res.json()`,
  ].join("\n");
}

/* ---------- base URL ---------- */

function useBaseUrl(enabled: boolean): { base: string; fromSetup: boolean } {
  const setup = useApi<SetupStatus>(enabled ? statsApi.setupPath() : null);
  const pub = setup.data?.public_url?.replace(/\/+$/, "");
  if (pub) return { base: pub, fromSetup: true };
  const origin = typeof window !== "undefined" ? window.location.origin : "https://orangepost.example.com";
  return { base: origin, fromSetup: false };
}

/* ---------- shortcut ownership ---------- */

const owners: symbol[] = [];

function useAShortcut(onFire: () => void) {
  const fire = useRef(onFire);
  fire.current = onFire;
  useEffect(() => {
    const me = Symbol("api-button");
    owners.push(me);
    const key = (e: KeyboardEvent) => {
      if (owners[owners.length - 1] !== me) return;
      if (e.key !== "a" && e.key !== "A") return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (overlayOpen() || document.querySelector("[aria-label='Command palette']")) return;
      e.preventDefault();
      fire.current();
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      const i = owners.lastIndexOf(me);
      if (i >= 0) owners.splice(i, 1);
    };
  }, []);
}

/* ---------- components ---------- */

const methodColor = (m: HttpMethod) => (m === "DELETE" ? "var(--danger)" : m === "GET" ? "var(--fg-2)" : "var(--accent)");

/** Secondary header button `</> API  A` that opens the drawer. */
export function ApiButton({ requests, title = "API", size = "md", shortcut = true }: {
  requests: ApiRequest | ApiRequest[]; title?: string; size?: "md" | "sm"; shortcut?: boolean;
}) {
  const [open, setOpen] = useState(false);
  useAShortcut(() => { if (shortcut) setOpen((o) => !o); });
  return (
    <>
      <Button size={size} icon={<BracketsAngle size={14} />} kbd={shortcut ? "A" : undefined} onClick={() => setOpen(true)} aria-label="Show API request" title="Show the API request for this screen (A)">
        API
      </Button>
      <ApiDrawer open={open} onClose={() => setOpen(false)} requests={requests} title={title} />
    </>
  );
}

/** The drawer on its own (for pages that open it from a menu). */
export function ApiDrawer({ open, onClose, requests, title = "API" }: { open: boolean; onClose: () => void; requests: ApiRequest | ApiRequest[]; title?: string }) {
  const list = useMemo(() => (Array.isArray(requests) ? requests : [requests]).map((r) => ({ ...r, path: r.path.replace(/%2C/gi, ",") })), [requests]);
  const [idx, setIdx] = useState(0);
  const { base, fromSetup } = useBaseUrl(open);
  useEffect(() => { if (idx >= list.length) setIdx(0); }, [idx, list.length]);
  const r = list[Math.min(idx, list.length - 1)];
  const tabs = useMemo(() => (r ? [
    { id: "curl", label: "cURL", code: curl(r, base), lang: "bash" },
    { id: "node", label: "Node", code: node(r, base), lang: "js" },
    { id: "python", label: "Python", code: python(r, base), lang: "python" },
  ] : []), [r, base]);

  return (
    <Drawer
      open={open} onClose={onClose} width={560} label="API request"
      tile={<StatusTile size={28} tone="neutral" icon={<BracketsAngle size={15} />} />}
      title={title}
      sub={<span>Resend-compatible · <span className="mono">{base.replace(/^https?:\/\//, "")}</span></span>}
    >
      {r && (
        <div className="flex flex-col gap-5">
          {list.length > 1 ? (
            <div role="tablist" aria-label="Requests" className="flex flex-col -mx-2">
              {list.map((x, i) => (
                <button
                  key={`${x.method} ${x.path}`} type="button" role="tab" aria-selected={i === idx} onClick={() => setIdx(i)}
                  className={`flex items-center gap-3 h-[34px] px-2 rounded-[8px] text-left transition-colors ${i === idx ? "bg-active text-fg" : "text-fg-2 hover:bg-hover"}`}
                >
                  <span className="mono text-[11px] w-[44px] flex-none" style={{ color: methodColor(x.method) }}>{x.method}</span>
                  <span className="mono text-[12px] truncate flex-1 min-w-0">{x.path}</span>
                  {x.label && <span className="text-[12px] text-faint flex-none hidden sm:inline">{x.label}</span>}
                </button>
              ))}
            </div>
          ) : (
            <div className="min-w-0">
              {r.label && <div className="eyebrow mb-1">{r.label}</div>}
              <div className="flex items-baseline gap-3 min-w-0">
                <span className="mono text-[12px] flex-none" style={{ color: methodColor(r.method) }}>{r.method}</span>
                <span className="mono text-[13px] text-fg break-all">{r.path}</span>
              </div>
            </div>
          )}
          <CodeBlock key={`${r.method} ${r.path}`} flat wrap tabs={tabs} />
          {!fromSetup && (
            <Callout flat tone="neutral" title="Base URL is this browser's origin">
              Set the public URL on the Setup page so snippets point at the address your apps use.
            </Callout>
          )}
          <p className="text-[12px] text-muted leading-[1.55]">
            Create a key on the API keys page and export it as <span className="mono text-fg-2">{KEY_ENV}</span>. The Node and Python tabs use the official Resend SDKs; only the base URL changes.
          </p>
        </div>
      )}
    </Drawer>
  );
}
