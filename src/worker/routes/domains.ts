import { Hono } from "hono";
import { listPage, mapPage, parseListParams } from "../lib/paginate";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { ApiError } from "../errors";
import {
  CfApiError, EVENTS_QUEUE_NAME, PERMISSIONS, ensureSendingEnabled, ensureSubscription, eventNames, findZone, getQueueId, getSendingDns,
} from "../lib/cloudflare-api";
import { connectedClient } from "../lib/cloudflare-config";
import { emitWebhook } from "../lib/events";
import { healthLevel, type HealthLevel } from "../lib/safety";
import { json, now } from "../lib/util";

/**
 * Domains (FEATURE_PLAN §5.6). POST /domains does not create the domain in Cloudflare: a row here registers a
 * domain for DNS checks (DoH), the warmup cap and health. Rows are also discovered from sent mail.
 * With a Cloudflare API token connected (Settings, Advanced, or the CF_API_TOKEN secret), POST /domains/onboard
 * also enables Email Sending and the delivery-event queue subscription (lib/cloudflare-api.ts).
 */
export const domains = new Hono<AppEnv>();

const DAY_MS = 86_400_000;
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

interface DomainRow {
  id: string;
  name: string;
  status: string;
  region: string;
  dns: string | null;
  dns_checked_at: string | null;
  open_tracking: number | null;
  click_tracking: number | null;
  transactional_policy: string;
  created_at: string;
  updated_at: string;
}
interface WarmupRow {
  domain_id: string;
  start_cap: number;
  growth: number;
  max_cap: number;
  cap_today: number;
  day: number;
  gate_on_health: number;
  started_at: string;
  ended_at: string | null;
}
interface UsageRow {
  domain: string;
  day: string;
  sent: number;
  delivered: number;
  bounced: number;
  complained: number;
}
type RecordStatus = "verified" | "pending" | "failed" | "not_started";
interface DnsRecord {
  record: "SPF" | "DKIM" | "DMARC" | "MX";
  name: string;
  type: string;
  ttl: string | number;
  status: RecordStatus;
  value: string;
  found?: string | null;
  priority?: number;
}

/** Make sure every domain we have actually sent from has a row (the 0007 seed only covered mail sent before it ran). */
async function discoverDomains(env: Env): Promise<void> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO domains (id, name, status, created_at, updated_at)
     SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-'
              || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
            d, 'verified', MIN(created_at), MIN(created_at) FROM (
       SELECT lower(rtrim(substr(from_addr, instr(from_addr, '@') + 1), '> ')) AS d, created_at
         FROM emails WHERE sent_at IS NOT NULL AND instr(from_addr, '@') > 0
     ) WHERE d IS NOT NULL AND d <> '' GROUP BY d`,
  ).run();
}

async function findDomain(env: Env, idOrName: string): Promise<DomainRow> {
  const d = await env.DB.prepare("SELECT * FROM domains WHERE id = ? OR name = lower(?)").bind(idOrName, idOrName).first<DomainRow>();
  if (!d) throw new ApiError(404, "not_found", "Domain not found");
  return d;
}

/** Days needed for a warmup to reach max_cap from day 1 (assuming every day is healthy). */
function warmupDays(w: WarmupRow): number {
  if (w.growth <= 1 || w.start_cap >= w.max_cap) return 1;
  return Math.ceil(Math.log(w.max_cap / Math.max(1, w.start_cap)) / Math.log(w.growth)) + 1;
}

/** The planned cap on warmup day `n` (1-based), ignoring held days. */
const plannedCap = (w: Pick<WarmupRow, "start_cap" | "growth" | "max_cap">, n: number) =>
  Math.min(w.max_cap, Math.round(w.start_cap * Math.pow(w.growth, Math.max(0, n - 1))));

interface DomainStats {
  week: { sent: number; delivered: number; bounced: number; complained: number };
  sentToday: number;
  volume14: number[];
}

async function usageByDomain(env: Env): Promise<Map<string, DomainStats>> {
  const today = ymd(Date.now());
  const since = ymd(Date.now() - 13 * DAY_MS);
  const since7 = ymd(Date.now() - 6 * DAY_MS);
  const { results } = await env.DB.prepare("SELECT domain, day, sent, delivered, bounced, complained FROM domain_usage WHERE day >= ?")
    .bind(since)
    .all<UsageRow>();
  const out = new Map<string, DomainStats>();
  const days = Array.from({ length: 14 }, (_, i) => ymd(Date.now() - (13 - i) * DAY_MS));
  for (const r of results) {
    let s = out.get(r.domain);
    if (!s) out.set(r.domain, (s = { week: { sent: 0, delivered: 0, bounced: 0, complained: 0 }, sentToday: 0, volume14: days.map(() => 0) }));
    const i = days.indexOf(r.day);
    if (i >= 0) s.volume14[i] = r.sent;
    if (r.day === today) s.sentToday = r.sent;
    if (r.day >= since7) {
      s.week.sent += r.sent;
      s.week.delivered += r.delivered;
      s.week.bounced += r.bounced;
      s.week.complained += r.complained;
    }
  }
  return out;
}

function outboxBlock(d: DomainRow, w: WarmupRow | undefined, u: DomainStats | undefined, lastSent: string | null) {
  const week = u?.week ?? { sent: 0, delivered: 0, bounced: 0, complained: 0 };
  const h = healthLevel(week);
  const level: HealthLevel | "quiet" = week.sent === 0 ? "quiet" : h.level;
  const warming = w && !w.ended_at;
  return {
    health: level,
    bounce_7d: week.sent ? week.bounced / week.sent : 0,
    complaint_7d: week.delivered ? week.complained / week.delivered : 0,
    sent_7d: week.sent,
    sent_today: u?.sentToday ?? 0,
    cap_today: warming ? w.cap_today : null,
    warmup_day: warming ? w.day : null,
    warmup_days: warming ? warmupDays(w) : null,
    last_sent_at: lastSent,
    volume_14d: u?.volume14 ?? Array.from({ length: 14 }, () => 0),
    transactional_policy: d.transactional_policy,
  };
}

async function lastSentMap(env: Env): Promise<Map<string, { last: string; emails: number }>> {
  const { results } = await env.DB.prepare(
    `SELECT lower(rtrim(substr(from_addr, instr(from_addr, '@') + 1), '> ')) AS d, MAX(created_at) AS last, COUNT(*) AS emails
       FROM emails WHERE instr(from_addr, '@') > 0 GROUP BY d`,
  ).all<{ d: string; last: string; emails: number }>();
  return new Map(results.map((r) => [r.d, { last: r.last, emails: r.emails }]));
}

async function warmupMap(env: Env): Promise<Map<string, WarmupRow>> {
  const { results } = await env.DB.prepare("SELECT * FROM domain_warmup").all<WarmupRow>();
  return new Map(results.map((w) => [w.domain_id, w]));
}

function serializeDomain(d: DomainRow, w: WarmupRow | undefined, u: DomainStats | undefined, last: { last: string; emails: number } | undefined) {
  return {
    object: "domain" as const,
    id: d.id,
    name: d.name,
    status: d.status,
    region: d.region,
    created_at: d.created_at,
    // legacy top-level fields kept for older dashboards
    emails: last?.emails ?? 0,
    last_sent_at: last?.last ?? null,
    outbox: outboxBlock(d, w, u, last?.last ?? null),
  };
}

// ---------------------------------------------------------------- DNS (DoH)

const SPF_INCLUDE = "include:_spf.mx.cloudflare.net";

async function doh(name: string, type: "TXT" | "MX"): Promise<{ data: string; ttl: number }[] | null> {
  try {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { Answer?: { data: string; TTL: number }[] };
    return (body.Answer ?? []).map((a) => ({ data: a.data.replace(/^"|"$/g, "").replace(/"\s*"/g, ""), ttl: a.TTL }));
  } catch {
    return null;
  }
}

/** Expected records with their DoH results. A lookup that fails (offline) leaves the record `not_started`. */
async function checkDns(name: string): Promise<DnsRecord[]> {
  const [spf, dkim, dmarc] = await Promise.all([doh(name, "TXT"), doh(`cf2024-1._domainkey.${name}`, "TXT"), doh(`_dmarc.${name}`, "TXT")]);
  const pick = (answers: { data: string }[] | null, re: RegExp) => answers?.find((a) => re.test(a.data))?.data ?? null;

  const spfFound = pick(spf, /^v=spf1/i);
  const dkimFound = pick(dkim, /p=/i);
  const dmarcFound = pick(dmarc, /^v=DMARC1/i);
  const status = (answers: unknown[] | null, found: string | null, ok: boolean): RecordStatus =>
    answers === null ? "not_started" : !found ? "pending" : ok ? "verified" : "failed";

  return [
    {
      record: "SPF",
      name,
      type: "TXT",
      ttl: "Auto",
      value: `v=spf1 ${SPF_INCLUDE} ~all`,
      found: spfFound,
      status: status(spf, spfFound, !!spfFound && spfFound.includes(SPF_INCLUDE)),
    },
    {
      record: "DKIM",
      name: `cf2024-1._domainkey.${name}`,
      type: "TXT",
      ttl: "Auto",
      value: "v=DKIM1; h=sha256; k=rsa; p=… (added by Cloudflare Email Service)",
      found: dkimFound,
      status: status(dkim, dkimFound, !!dkimFound),
    },
    {
      record: "DMARC",
      name: `_dmarc.${name}`,
      type: "TXT",
      ttl: "Auto",
      value: `v=DMARC1; p=none; rua=mailto:dmarc@${name}`,
      found: dmarcFound,
      status: status(dmarc, dmarcFound, !!dmarcFound),
    },
  ];
}

function domainStatusFrom(records: DnsRecord[], previous: string): string {
  const required = records.filter((r) => r.record !== "DMARC");
  if (required.every((r) => r.status === "not_started")) return previous; // DoH unreachable: keep what we had
  if (required.every((r) => r.status === "verified")) return "verified";
  if (required.some((r) => r.status === "failed")) return "failed";
  return previous === "verified" ? "verified" : "pending"; // mail already flows through Cloudflare
}

async function runVerify(env: Env, d: DomainRow): Promise<DnsRecord[]> {
  const records = await checkDns(d.name);
  const status = domainStatusFrom(records, d.status);
  const ts = now();
  await env.DB.prepare("UPDATE domains SET dns = ?, dns_checked_at = ?, status = ?, updated_at = ? WHERE id = ?")
    .bind(JSON.stringify(records), ts, status, ts, d.id)
    .run();
  if (status !== d.status) await emitWebhook(env, "domain.updated", { id: d.id, name: d.name, status, previous_status: d.status });
  return records;
}

// ---------------------------------------------------------------- routes

domains.get("/", async (c) => {
  await discoverDomains(c.env);
  // Resend returns every domain unless `limit` is given.
  const [page, warm, usage, last] = await Promise.all([
    listPage<DomainRow>(c.env.DB, "domains", { ...parseListParams((k) => c.req.query(k)), defaultAll: true }),
    warmupMap(c.env),
    usageByDomain(c.env),
    lastSentMap(c.env),
  ]);
  return c.json(mapPage(page, (d) => serializeDomain(d, warm.get(d.id), usage.get(d.name), last.get(d.name))));
});

const createSchema = z.object({
  name: z.string().min(3).max(253),
  open_tracking: z.boolean().optional(),
  click_tracking: z.boolean().optional(),
  warmup: z.boolean().optional(),
});

/** Insert the row, start warmup, check DNS and emit domain.created. Caller has checked it doesn't exist. */
async function createDomainRow(env: Env, name: string, opts: { open_tracking?: boolean; click_tracking?: boolean; warmup?: boolean } = {}) {
  const id = crypto.randomUUID();
  const ts = now();
  const ot = opts.open_tracking === undefined ? null : opts.open_tracking ? 1 : 0;
  const ct = opts.click_tracking === undefined ? null : opts.click_tracking ? 1 : 0;
  await env.DB.prepare(
    "INSERT INTO domains (id, name, status, region, open_tracking, click_tracking, created_at, updated_at) VALUES (?, ?, 'not_started', 'cloudflare', ?, ?, ?, ?)",
  )
    .bind(id, name, ot, ct, ts, ts)
    .run();
  // New domains start warming up by default (300/day, ×1.25 per healthy day, up to 10k).
  if (opts.warmup !== false) await env.DB.prepare("INSERT OR IGNORE INTO domain_warmup (domain_id, started_at) VALUES (?, ?)").bind(id, ts).run();
  const d = await findDomain(env, id);
  const records = await runVerify(env, d);
  const fresh = await findDomain(env, id);
  await emitWebhook(env, "domain.created", { id, name, status: fresh.status, created_at: ts });
  return { object: "domain" as const, id, name, status: fresh.status, region: fresh.region, created_at: ts, records };
}

domains.post("/", async (c) => {
  const parsed = createSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(422, "validation_error", parsed.error.issues[0]!.message);
  const name = parsed.data.name.trim().toLowerCase();
  if (!DOMAIN_RE.test(name)) throw new ApiError(422, "validation_error", "name must be a domain like example.com");
  const exists = await c.env.DB.prepare("SELECT id FROM domains WHERE name = ?").bind(name).first();
  if (exists) throw new ApiError(409, "validation_error", `Domain ${name} already exists`);
  return c.json(await createDomainRow(c.env, name, parsed.data), 201);
});

// ---------------------------------------------------------------- onboarding via the Cloudflare API (optional)

const ONBOARD_STEPS = ["zone", "sending", "dns", "events", "register"] as const;
type OnboardStep = (typeof ONBOARD_STEPS)[number];
export interface OnboardResult {
  step: OnboardStep;
  status: "ok" | "warn" | "error";
  /** Short plain sentence for the checklist row. */
  detail: string;
  /** Set when the token lacks a permission, so the UI can name it. */
  permission?: string;
  data?: Record<string, unknown>;
}

const onboardSchema = z.object({
  name: z.string().min(3).max(253),
  /** Run one step (the dashboard ticks its checklist step by step). Omitted: run all, stop at the first error. */
  step: z.enum(ONBOARD_STEPS).optional(),
  /** Result of the `zone` step, passed back so later steps skip the lookup. */
  zone_id: z.string().regex(/^[0-9a-f]{32}$/).optional(),
});

export const setupCommand = (name: string) => `npm run setup -- --domain ${name}`;

async function runOnboardStep(env: Env, step: OnboardStep, name: string, zoneIdIn: string | undefined, conn: NonNullable<Awaited<ReturnType<typeof connectedClient>>>): Promise<OnboardResult> {
  const { cf, accountId } = conn;
  try {
    const zone = async () => {
      if (zoneIdIn) return { id: zoneIdIn, name: "" };
      const z = await findZone(cf, name, accountId);
      if (!z) throw new CfApiError(`No Cloudflare zone for ${name} on this account. Add the domain (or its parent) to Cloudflare first.`, 404, null);
      return z;
    };
    switch (step) {
      case "zone": {
        const z = await zone();
        return { step, status: "ok", detail: `Zone ${z.name || name} found.`, data: { zone_id: z.id, zone_name: z.name } };
      }
      case "sending": {
        const z = await zone();
        const r = await ensureSendingEnabled(cf, z.id, name);
        return {
          step,
          status: "ok",
          detail: r.created ? "Email Sending turned on." : r.subdomain.enabled ? "Email Sending already on." : "Email Sending is set up but marked disabled in Cloudflare.",
          data: { tag: r.subdomain.tag, enabled: r.subdomain.enabled, created: r.created },
        };
      }
      case "dns": {
        const z = await zone();
        const { subdomain } = await ensureSendingEnabled(cf, z.id, name);
        const { records, dnsReadable } = await getSendingDns(cf, z.id, subdomain.tag);
        const missing = records.filter((r) => r.present === false);
        const data = { records: records.map((r) => ({ type: r.type, name: r.name, present: r.present })) };
        if (!records.length) return { step, status: "warn", detail: "Cloudflare hasn't published the DNS records yet. Retry in a minute.", data };
        if (!dnsReadable) return { step, status: "warn", detail: `${records.length} records expected. Add "${PERMISSIONS.dns}" to the token to check them here.`, permission: PERMISSIONS.dns, data };
        if (missing.length) return { step, status: "warn", detail: `${missing.length} of ${records.length} records not in the zone yet. Cloudflare usually adds them within a minute or two. Retry to check again.`, data };
        return { step, status: "ok", detail: `${records.length} DNS records present.`, data };
      }
      case "events": {
        const z = await zone();
        const [queueId, events] = await Promise.all([getQueueId(cf, accountId), eventNames(cf, accountId)]);
        const r = await ensureSubscription(cf, accountId, queueId, z.id, name, events);
        if (r.created) return { step, status: "ok", detail: `Subscribed ${EVENTS_QUEUE_NAME} to ${events.length} delivery events.`, data: { created: true, events } };
        if (r.missing_events.length)
          return { step, status: "warn", detail: `Already subscribed, but without ${r.missing_events.join(", ")}. Edit it in the dashboard under Queues, ${EVENTS_QUEUE_NAME}, Subscriptions.`, data: { created: false, missing_events: r.missing_events } };
        return { step, status: "ok", detail: "Already subscribed to delivery events.", data: { created: false } };
      }
      case "register": {
        const existing = await env.DB.prepare("SELECT id FROM domains WHERE name = ?").bind(name).first<{ id: string }>();
        if (existing) {
          await runVerify(env, await findDomain(env, existing.id));
          return { step, status: "ok", detail: "Already in Orangepost. DNS re-checked.", data: { id: existing.id, created: false } };
        }
        const d = await createDomainRow(env, name);
        return { step, status: "ok", detail: "Added to Orangepost with a warmup.", data: { id: d.id, created: true, status: d.status } };
      }
    }
  } catch (e) {
    const m = e instanceof CfApiError ? e : null;
    return {
      step,
      status: "error",
      detail: m ? m.message : e instanceof Error ? e.message : "Something went wrong.",
      ...(m?.permission ? { permission: m.permission } : {}),
    };
  }
}

// POST /domains/onboard {name, step?, zone_id?}. Idempotent: every step checks before it changes anything.
domains.post("/onboard", async (c) => {
  const parsed = onboardSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(422, "validation_error", parsed.error.issues[0]!.message);
  const name = parsed.data.name.trim().toLowerCase();
  if (!DOMAIN_RE.test(name)) throw new ApiError(422, "validation_error", "name must be a domain like example.com");
  const conn = await connectedClient(c.env);
  if (!conn)
    throw new ApiError(409, "cloudflare_not_connected", `Cloudflare isn't connected. Connect a token in Settings, Advanced, or run: ${setupCommand(name)}`);
  if (parsed.data.step) return c.json({ object: "domain_onboarding", name, steps: [await runOnboardStep(c.env, parsed.data.step, name, parsed.data.zone_id, conn)] });
  const steps: OnboardResult[] = [];
  let zoneId = parsed.data.zone_id;
  for (const step of ONBOARD_STEPS) {
    const r = await runOnboardStep(c.env, step, name, zoneId, conn);
    steps.push(r);
    if (r.status === "error") break;
    if (step === "zone") zoneId = String(r.data?.zone_id ?? "") || zoneId;
  }
  return c.json({ object: "domain_onboarding", name, ok: steps.length === ONBOARD_STEPS.length && steps.every((r) => r.status !== "error"), steps });
});

domains.get("/:id", async (c) => {
  await discoverDomains(c.env);
  const d = await findDomain(c.env, c.req.param("id"));
  const [warm, usage, last] = await Promise.all([warmupMap(c.env), usageByDomain(c.env), lastSentMap(c.env)]);
  const base = serializeDomain(d, warm.get(d.id), usage.get(d.name), last.get(d.name));
  const records = d.dns ? json<DnsRecord[]>(d.dns, []) : [];
  return c.json({
    ...base,
    records,
    dns_checked_at: d.dns_checked_at,
    open_tracking: d.open_tracking === null ? c.env.TRACK_OPENS === "true" : !!d.open_tracking,
    click_tracking: d.click_tracking === null ? c.env.TRACK_CLICKS === "true" : !!d.click_tracking,
    transactional_policy: d.transactional_policy,
  });
});

domains.post("/:id/verify", async (c) => {
  const d = await findDomain(c.env, c.req.param("id"));
  const records = await runVerify(c.env, d);
  return c.json({ object: "domain", id: d.id, records });
});

const patchSchema = z.object({
  open_tracking: z.boolean().nullable().optional(),
  click_tracking: z.boolean().nullable().optional(),
  transactional_policy: z.enum(["enforce", "warn", "bypass"]).optional(),
});

domains.patch("/:id", async (c) => {
  const parsed = patchSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(422, "validation_error", parsed.error.issues[0]!.message);
  const d = await findDomain(c.env, c.req.param("id"));
  const bit = (v: boolean | null | undefined, cur: number | null) => (v === undefined ? cur : v === null ? null : v ? 1 : 0);
  await c.env.DB.prepare("UPDATE domains SET open_tracking = ?, click_tracking = ?, transactional_policy = ?, updated_at = ? WHERE id = ?")
    .bind(bit(parsed.data.open_tracking, d.open_tracking), bit(parsed.data.click_tracking, d.click_tracking), parsed.data.transactional_policy ?? d.transactional_policy, now(), d.id)
    .run();
  await emitWebhook(c.env, "domain.updated", { id: d.id, name: d.name });
  return c.json({ object: "domain", id: d.id });
});

domains.delete("/:id", async (c) => {
  const d = await findDomain(c.env, c.req.param("id"));
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM domain_warmup WHERE domain_id = ?").bind(d.id),
    c.env.DB.prepare("DELETE FROM domain_usage WHERE domain = ?").bind(d.name),
    c.env.DB.prepare("DELETE FROM domains WHERE id = ?").bind(d.id),
  ]);
  await emitWebhook(c.env, "domain.deleted", { id: d.id, name: d.name });
  return c.json({ object: "domain", id: d.id, deleted: true });
});

async function warmupView(env: Env, d: DomainRow) {
  const w = await env.DB.prepare("SELECT * FROM domain_warmup WHERE domain_id = ?").bind(d.id).first<WarmupRow>();
  const today = ymd(Date.now());
  const since = w ? w.started_at.slice(0, 10) : ymd(Date.now() - 13 * DAY_MS);
  const { results } = await env.DB.prepare("SELECT * FROM domain_usage WHERE domain = ? AND day >= ? ORDER BY day ASC")
    .bind(d.name, since)
    .all<UsageRow>();
  const sentToday = results.find((r) => r.day === today)?.sent ?? 0;
  if (!w) {
    return {
      domain_id: d.id,
      active: false,
      day: 0,
      cap_today: null,
      sent_today: sentToday,
      start_cap: 300,
      growth: 1.25,
      max_cap: 10000,
      gate_on_health: true,
      started_at: null,
      ended_at: null,
      warmup_days: null,
      history: results.map((r, i) => ({ day: i + 1, date: r.day, cap: null, sent: r.sent, bounced: r.bounced, complained: r.complained })),
    };
  }
  const startMs = Date.parse(`${since}T00:00:00Z`);
  const byDay = new Map(results.map((r) => [r.day, r]));
  const span = Math.max(1, Math.floor((Date.parse(`${today}T00:00:00Z`) - startMs) / DAY_MS) + 1);
  const history = Array.from({ length: Math.min(span, 120) }, (_, i) => {
    const date = ymd(startMs + i * DAY_MS);
    const u = byDay.get(date);
    const isToday = date === today;
    return { day: i + 1, date, cap: isToday ? w.cap_today : plannedCap(w, i + 1), sent: u?.sent ?? 0, bounced: u?.bounced ?? 0, complained: u?.complained ?? 0 };
  });
  return {
    domain_id: d.id,
    active: !w.ended_at,
    day: w.day,
    cap_today: w.ended_at ? null : w.cap_today,
    sent_today: sentToday,
    start_cap: w.start_cap,
    growth: w.growth,
    max_cap: w.max_cap,
    gate_on_health: !!w.gate_on_health,
    started_at: w.started_at,
    ended_at: w.ended_at,
    warmup_days: warmupDays(w),
    history,
  };
}

domains.get("/:id/warmup", async (c) => {
  const d = await findDomain(c.env, c.req.param("id"));
  return c.json(await warmupView(c.env, d));
});

const warmupSchema = z.object({
  start_cap: z.number().int().min(1).max(1_000_000).optional(),
  growth: z.number().min(1).max(5).optional(),
  max_cap: z.number().int().min(1).max(10_000_000).optional(),
  gate_on_health: z.boolean().optional(),
  end: z.literal(true).optional(),
  restart: z.literal(true).optional(),
});

domains.patch("/:id/warmup", async (c) => {
  const parsed = warmupSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(422, "validation_error", parsed.error.issues[0]!.message);
  const d = await findDomain(c.env, c.req.param("id"));
  const p = parsed.data;
  const ts = now();
  let w = await c.env.DB.prepare("SELECT * FROM domain_warmup WHERE domain_id = ?").bind(d.id).first<WarmupRow>();
  if (!w || p.restart) {
    await c.env.DB.prepare("INSERT OR REPLACE INTO domain_warmup (domain_id, start_cap, cap_today, started_at) VALUES (?, ?, ?, ?)")
      .bind(d.id, p.start_cap ?? 300, p.start_cap ?? 300, ts)
      .run();
    w = (await c.env.DB.prepare("SELECT * FROM domain_warmup WHERE domain_id = ?").bind(d.id).first<WarmupRow>())!;
  }
  const next = {
    start_cap: p.start_cap ?? w.start_cap,
    growth: p.growth ?? w.growth,
    max_cap: p.max_cap ?? w.max_cap,
    gate_on_health: p.gate_on_health === undefined ? w.gate_on_health : p.gate_on_health ? 1 : 0,
  };
  if (next.max_cap < next.start_cap) throw new ApiError(422, "validation_error", "max_cap must be at least start_cap");
  // Changing start_cap on day 1 moves today's cap with it; later days keep the earned cap (clamped to max).
  const capToday = Math.min(next.max_cap, w.day <= 1 && p.start_cap !== undefined ? next.start_cap : w.cap_today);
  await c.env.DB.prepare(
    "UPDATE domain_warmup SET start_cap = ?, growth = ?, max_cap = ?, gate_on_health = ?, cap_today = ?, ended_at = ? WHERE domain_id = ?",
  )
    .bind(next.start_cap, next.growth, next.max_cap, next.gate_on_health, capToday, p.end ? ts : w.ended_at, d.id)
    .run();
  return c.json(await warmupView(c.env, d));
});
