/*
 * Cloudflare API client for onboarding a sending domain from the dashboard (optional, token based).
 * Pure: no D1, no Env. `fetch` is injectable so it is unit-tested with a mock.
 *
 * ---------------------------------------------------------------------------------------------
 * Endpoints and evidence. Base: https://api.cloudflare.com/client/v4, `Authorization: Bearer <token>`.
 * Every response is the usual envelope { success, errors: [{ code, message }], result, result_info }.
 * "wrangler" = node_modules/wrangler/wrangler-dist/cli.js (4.170+). "setup.mjs" = scripts/setup.mjs.
 *
 *  Token verify
 *    GET /user/tokens/verify                          -> result { id, status }.
 *      wrangler getTokenType(): error code 1000 means the token is an ACCOUNT-owned token (no user verify),
 *      so we then rely on GET /accounts succeeding. (The account-scoped verify endpoint is not used by
 *      wrangler, so it is not called here.)
 *  Accounts
 *    GET /accounts?page=N                             -> result [{ id, name }], result_info { page, total_pages }.
 *      wrangler fetchAccountsPaged(); it also reads /memberships to drop non-member accounts; we skip that.
 *  Zone lookup (wrangler resolveDomain(), setup.mjs findZone())
 *    GET /zones?name=<candidate>&account.id=<account>  -> result [{ id, name, account: { id } }].
 *      Candidates walk the domain's labels from longest to shortest ("a.b.example.com", "b.example.com",
 *      "example.com"), never the bare TLD. First hit = longest matching parent zone.
 *  Email Sending (wrangler src/email-routing/client.ts)
 *    GET  /zones/{zone}/email/sending/subdomains                -> result [{ name, enabled, tag }] (cursor paged).
 *         `wrangler email sending list <domain>` prints exactly name / enabled / tag from this.
 *    POST /zones/{zone}/email/sending/subdomains  { name }      -> result { name, enabled, tag }.
 *         `wrangler email sending enable <domain>` is this call. `name` is the full domain, apex or subdomain.
 *    GET  /zones/{zone}/email/sending/subdomains/{tag}/dns      -> result [{ type, name, content, priority?, ttl? }].
 *         `wrangler email sending dns get <domain>` = list subdomains, find by name, read `tag`, then this call.
 *    GET  /accounts/{account}/email/sending/zones               -> zones with Email Sending (listed, not used here).
 *  DNS presence check (setup.mjs checkDns())
 *    GET /zones/{zone}/dns_records?type=<T>&name=<N>            -> result [] when the record is missing.
 *  Queue id (wrangler getQueue()). Subscriptions need the queue's id, not its name.
 *    GET /accounts/{account}/queues?page=1&name=<queue>         -> result [{ queue_id, queue_name, ... }].
 *  Event catalogue (setup.mjs eventNames(); not in the wrangler bundle, so we fall back to a fixed list)
 *    GET /accounts/{account}/event_subscriptions/sources        -> result [{ sources: [{ type, events: [{ name }] }] }].
 *  Event subscriptions (wrangler createEventSubscription() / listEventSubscriptions())
 *    GET  /accounts/{account}/event_subscriptions/subscriptions?queue_id=<id>&page=N&per_page=N
 *         -> result [{ id, name, enabled, events: [string], source: { type, zone_id, domain },
 *                      destination: { type: "queues.queue", queue_id } }].
 *    POST /accounts/{account}/event_subscriptions/subscriptions
 *         body { name, enabled: true, source: { type: "email.sending", zone_id, domain },
 *                destination: { type: "queues.queue", queue_id }, events: ["message.delivered", ...] }
 *         `wrangler queues subscription create <queue> --source email.sending --zone-id --domain --events` is this
 *         call; its default name is "<queue> <source>".
 *
 *  Not determined (needs a real account): the exact API-token permission group names shown in the dashboard,
 *  and the PATCH body for updating an existing subscription's events (so we never update one).
 *  Wrangler's OAuth scope ids that gate these calls are: zone:read, dns_records:read, email_sending:write,
 *  queues:write. No "prefilled token template" URL parameter exists in wrangler or its docs, so the dashboard
 *  links to the plain API tokens page.
 * ---------------------------------------------------------------------------------------------
 */

export const CF_API_BASE = "https://api.cloudflare.com/client/v4";
/** The queue the Worker consumes (wrangler.jsonc consumers + EVENTS_QUEUE producer binding; scripts/setup.mjs). */
export const EVENTS_QUEUE_NAME = "outbox-events";
/** Used when the event catalogue can't be read. Same list as scripts/setup.mjs. */
export const FALLBACK_EVENTS = [
  "message.delivered",
  "message.deferred",
  "message.bounced",
  "message.failed",
  "message.rejected",
  "message.complained",
] as const;

/** Human names for what a failed call needs. The wrangler scope ids are in parentheses. */
export const PERMISSIONS = {
  accounts: "Account Settings: Read",
  zone: "Zone: Read (zone:read)",
  dns: "DNS: Read (dns_records:read)",
  emailSending: "Email Sending: Write (email_sending:write)",
  queues: "Queues: Write (queues:write)",
} as const;
export type PermissionName = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export interface CfEnvelope<T> {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: T;
  result_info?: { page?: number; total_pages?: number; cursor?: string; count?: number; per_page?: number };
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** A failed Cloudflare call. `permission` is set when it looks like a missing token permission. */
export class CfApiError extends Error {
  status: number;
  code: number | null;
  permission: string | null;
  constructor(message: string, status: number, code: number | null, permission: string | null = null) {
    super(message);
    this.name = "CfApiError";
    this.status = status;
    this.code = code;
    this.permission = permission;
  }
}

/** 401/403, or the codes wrangler treats as "token can't do this" (9109, 9106, 10000). */
export function isPermissionError(status: number, code: number | null): boolean {
  return status === 401 || status === 403 || code === 9109 || code === 9106 || code === 10000;
}

/** Re-throw a permission failure with the permission to add; other errors pass through. */
export function mapPermissionError(e: unknown, permission: string): CfApiError {
  if (e instanceof CfApiError) {
    if (e.permission) return e;
    if (isPermissionError(e.status, e.code)) {
      return new CfApiError(`The token can't do this. Add the permission "${permission}" to it.`, e.status, e.code, permission);
    }
    return e;
  }
  return new CfApiError(e instanceof Error ? e.message : String(e), 0, null);
}

export interface CfClient {
  get<T>(path: string, query?: Record<string, string | number | undefined>): Promise<{ result: T; info: CfEnvelope<T>["result_info"] }>;
  post<T>(path: string, body: unknown): Promise<T>;
}

export function createCfClient(token: string, fetchImpl: FetchLike = (i, init) => fetch(i, init)): CfClient {
  const call = async <T>(method: "GET" | "POST", path: string, query?: Record<string, string | number | undefined>, body?: unknown) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) qs.set(k, String(v));
    const url = `${CF_API_BASE}${path}${qs.size ? `?${qs}` : ""}`;
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), Accept: "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      throw new CfApiError(`Couldn't reach the Cloudflare API: ${e instanceof Error ? e.message : String(e)}`, 0, null);
    }
    const env = (await res.json().catch(() => ({}))) as CfEnvelope<T>;
    if (!res.ok || env.success === false) {
      const first = env.errors?.[0];
      const msg = (env.errors ?? []).map((x) => x.message).filter(Boolean).join("; ") || `HTTP ${res.status}`;
      throw new CfApiError(msg, res.status, first?.code ?? null);
    }
    return { result: env.result as T, info: env.result_info };
  };
  return {
    get: (path, query) => call("GET", path, query),
    post: async (path, body) => (await call<unknown>("POST", path, undefined, body)).result as never,
  };
}

/* ------------------------------------------------------------------ token + accounts */

export interface CfAccount { id: string; name: string }

export interface TokenCheck {
  /** "user" tokens answer /user/tokens/verify; "account" tokens (code 1000) are proven by listing accounts. */
  kind: "user" | "account";
  accounts: CfAccount[];
}

/** Validate a token and list the accounts it can see. Throws CfApiError with a clear message. */
export async function verifyToken(cf: CfClient): Promise<TokenCheck> {
  const rejected = (e: CfApiError, extra = "") =>
    new CfApiError(`Cloudflare rejected this token. Check that you pasted all of it and that it hasn't expired or been revoked.${extra}`, e.status, e.code);
  let kind: TokenCheck["kind"] = "user";
  try {
    const { result } = await cf.get<{ status?: string }>("/user/tokens/verify");
    if (result?.status && result.status !== "active") throw new CfApiError(`The token is ${result.status}.`, 401, null);
  } catch (e) {
    if (!(e instanceof CfApiError)) throw e;
    // Code 1000 is what an account-owned token gets here, but an invalid token can get it too: /accounts decides.
    if (e.code === 1000) kind = "account";
    else if (e.status === 400 || e.status === 401 || e.status === 403) throw e.message.startsWith("The token is") ? e : rejected(e);
    else throw e;
  }
  const accounts: CfAccount[] = [];
  try {
    for (let page = 1; page <= 10; page++) {
      const { result, info } = await cf.get<CfAccount[]>("/accounts", { page });
      accounts.push(...(result ?? []).map((a) => ({ id: a.id, name: a.name })));
      if (!info?.total_pages || page >= info.total_pages) break;
    }
  } catch (e) {
    if (e instanceof CfApiError && kind === "account" && isPermissionError(e.status, e.code)) {
      throw rejected(e, ` An account-owned token also needs "${PERMISSIONS.accounts}".`);
    }
    throw mapPermissionError(e, PERMISSIONS.accounts);
  }
  if (!accounts.length) throw new CfApiError(`The token can't see any account. Add the permission "${PERMISSIONS.accounts}" and scope it to your account.`, 403, null, PERMISSIONS.accounts);
  return { kind, accounts };
}

/**
 * Read-only probes for the permissions a token needs. Write permissions can't be probed without writing,
 * so they are reported when the matching onboarding step fails. Returns the missing ones.
 */
export async function probePermissions(cf: CfClient, accountId: string): Promise<string[]> {
  const missing: string[] = [];
  const probe = async (permission: string, path: string, query?: Record<string, string | number>) => {
    try {
      await cf.get(path, query);
    } catch (e) {
      const m = mapPermissionError(e, permission);
      if (m.permission) missing.push(permission);
    }
  };
  await probe(PERMISSIONS.zone, "/zones", { "account.id": accountId, per_page: 1 });
  await probe(PERMISSIONS.emailSending, `/accounts/${accountId}/email/sending/zones`);
  await probe(PERMISSIONS.queues, `/accounts/${accountId}/queues`, { page: 1 });
  return missing;
}

/* ------------------------------------------------------------------ onboarding steps */

export interface CfZone { id: string; name: string; account_id: string | null }

/** Longest matching parent zone of `domain` on the account, or null. */
export async function findZone(cf: CfClient, domain: string, accountId: string): Promise<CfZone | null> {
  const labels = domain.toLowerCase().split(".");
  for (let i = 0; i <= labels.length - 2; i++) {
    const candidate = labels.slice(i).join(".");
    try {
      const { result } = await cf.get<{ id: string; name: string; account?: { id?: string } }[]>("/zones", { name: candidate, "account.id": accountId });
      const hit = result?.find((z) => z.name.toLowerCase() === candidate) ?? result?.[0];
      if (hit) return { id: hit.id, name: hit.name, account_id: hit.account?.id ?? null };
    } catch (e) {
      throw mapPermissionError(e, PERMISSIONS.zone);
    }
  }
  return null;
}

export interface SendingSubdomain { name: string; enabled: boolean; tag: string }

async function listSendingSubdomains(cf: CfClient, zoneId: string): Promise<SendingSubdomain[]> {
  const out: SendingSubdomain[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < 10; n++) {
    const { result, info } = await cf.get<SendingSubdomain[]>(`/zones/${zoneId}/email/sending/subdomains`, { cursor });
    out.push(...(result ?? []));
    cursor = info?.cursor;
    if (!cursor) break;
  }
  return out;
}

/** Idempotent: lists first and only POSTs when the domain isn't there. */
export async function ensureSendingEnabled(cf: CfClient, zoneId: string, domain: string): Promise<{ subdomain: SendingSubdomain; created: boolean }> {
  try {
    const name = domain.toLowerCase();
    const existing = (await listSendingSubdomains(cf, zoneId)).find((s) => s.name.toLowerCase() === name);
    if (existing) return { subdomain: existing, created: false };
    try {
      const made = await cf.post<SendingSubdomain>(`/zones/${zoneId}/email/sending/subdomains`, { name });
      return { subdomain: made, created: true };
    } catch (e) {
      // A racing retry may have created it between our list and POST; re-list before giving up.
      const again = (await listSendingSubdomains(cf, zoneId).catch(() => [])).find((s) => s.name.toLowerCase() === name);
      if (again) return { subdomain: again, created: false };
      throw e;
    }
  } catch (e) {
    throw mapPermissionError(e, PERMISSIONS.emailSending);
  }
}

export interface DnsExpectation { type: string; name: string; content: string; priority?: number; ttl?: number | string; present: boolean | null }

/**
 * Records Cloudflare wants for the sending domain, each marked present/absent in the zone.
 * `present` is null when the zone's DNS can't be read (token lacks DNS read): that is a warning, not an error.
 */
export async function getSendingDns(cf: CfClient, zoneId: string, tag: string): Promise<{ records: DnsExpectation[]; dnsReadable: boolean }> {
  let raw: { type?: string; name?: string; content?: string; priority?: number; ttl?: number | string }[];
  try {
    raw = (await cf.get<typeof raw>(`/zones/${zoneId}/email/sending/subdomains/${tag}/dns`)).result ?? [];
  } catch (e) {
    throw mapPermissionError(e, PERMISSIONS.emailSending);
  }
  const records: DnsExpectation[] = raw.map((r) => ({
    type: r.type ?? "DNS",
    name: r.name ?? "",
    content: r.content ?? "",
    ...(r.priority !== undefined ? { priority: r.priority } : {}),
    ...(r.ttl !== undefined ? { ttl: r.ttl } : {}),
    present: null,
  }));
  let dnsReadable = true;
  const seen = new Map<string, boolean>();
  for (const rec of records) {
    const key = `${rec.type} ${rec.name}`;
    if (!seen.has(key)) {
      try {
        const { result } = await cf.get<unknown[]>(`/zones/${zoneId}/dns_records`, { type: rec.type, name: rec.name });
        seen.set(key, (result ?? []).length > 0);
      } catch {
        dnsReadable = false;
        break;
      }
    }
    rec.present = seen.get(key) ?? null;
  }
  if (!dnsReadable) for (const r of records) r.present = null;
  return { records, dnsReadable };
}

/** Event names from Cloudflare's own catalogue so they stay correct as it changes; falls back to the fixed list. */
export async function eventNames(cf: CfClient, accountId: string): Promise<string[]> {
  try {
    const { result } = await cf.get<{ sources?: { type: string; events?: { name: string }[] }[] }[]>(`/accounts/${accountId}/event_subscriptions/sources`);
    for (const g of result ?? []) {
      for (const s of g.sources ?? []) {
        if (s.type === "email.sending" && s.events?.length) return s.events.map((e) => e.name);
      }
    }
  } catch {
    /* fall through */
  }
  return [...FALLBACK_EVENTS];
}

export async function getQueueId(cf: CfClient, accountId: string, queueName: string = EVENTS_QUEUE_NAME): Promise<string> {
  let queues: { queue_id: string; queue_name?: string }[];
  try {
    queues = (await cf.get<typeof queues>(`/accounts/${accountId}/queues`, { page: 1, name: queueName })).result ?? [];
  } catch (e) {
    throw mapPermissionError(e, PERMISSIONS.queues);
  }
  const hit = queues.find((q) => q.queue_name === queueName) ?? queues[0];
  if (!hit) throw new CfApiError(`The queue "${queueName}" doesn't exist on this account. Deploy Orangepost first (npm run deploy), which creates it.`, 404, null);
  return hit.queue_id;
}

export interface CfSubscription {
  id: string;
  name?: string;
  enabled?: boolean;
  events?: string[];
  source?: { type?: string; zone_id?: string; domain?: string };
}

/** Does this subscription already deliver email.sending events for the domain? */
export function matchesSubscription(s: CfSubscription, zoneId: string, domain: string): boolean {
  return s.source?.type === "email.sending" && (s.source.domain ?? "").toLowerCase() === domain.toLowerCase() && (!s.source.zone_id || s.source.zone_id === zoneId);
}

/**
 * Idempotent: lists the queue's subscriptions and only POSTs when none covers this zone + domain.
 * An existing one is left alone (its events are reported as `missing_events` so the UI can say so).
 */
export async function ensureSubscription(
  cf: CfClient,
  accountId: string,
  queueId: string,
  zoneId: string,
  domain: string,
  events: string[],
): Promise<{ subscription: CfSubscription; created: boolean; missing_events: string[] }> {
  try {
    const perPage = 50;
    for (let page = 1; page <= 10; page++) {
      const { result } = await cf.get<CfSubscription[]>(`/accounts/${accountId}/event_subscriptions/subscriptions`, { queue_id: queueId, page, per_page: perPage });
      const list = result ?? [];
      const hit = list.find((s) => matchesSubscription(s, zoneId, domain));
      if (hit) return { subscription: hit, created: false, missing_events: events.filter((e) => !(hit.events ?? []).includes(e)) };
      if (list.length < perPage) break;
    }
    const made = await cf.post<CfSubscription>(`/accounts/${accountId}/event_subscriptions/subscriptions`, {
      name: `${EVENTS_QUEUE_NAME} email.sending`,
      enabled: true,
      source: { type: "email.sending", zone_id: zoneId, domain },
      destination: { type: "queues.queue", queue_id: queueId },
      events,
    });
    return { subscription: made, created: true, missing_events: [] };
  } catch (e) {
    throw mapPermissionError(e, PERMISSIONS.queues);
  }
}

/* ------------------------------------------------------------------ token helpers */

export const last4 = (token: string) => token.slice(-4);

/** Public view of the Cloudflare connection. Never contains the token. Pure, so the redaction is unit-tested. */
export interface CloudflareView {
  connected: boolean;
  source: "secret" | "dashboard" | null;
  token_last4: string | null;
  account_id: string | null;
  account_name: string | null;
  verified_at: string | null;
  missing_permissions: string[];
  /** Set when the token sees several accounts and none is chosen yet. */
  accounts: CfAccount[] | null;
  events_queue: string;
}

export interface StoredCloudflareStatus {
  token_last4: string;
  account_id: string | null;
  account_name: string | null;
  verified_at: string;
  missing_permissions: string[];
  accounts: CfAccount[];
}

export function cloudflareView(input: { token: string | null; source: "secret" | "dashboard" | null; status: StoredCloudflareStatus | null }): CloudflareView {
  const { token, source, status } = input;
  // A status verified for another token (the secret was rotated) no longer counts.
  const fresh = token && status && status.token_last4 === last4(token) ? status : null;
  const needsAccount = !!fresh && !fresh.account_id && fresh.accounts.length > 1;
  return {
    connected: !!fresh && !!fresh.account_id,
    source: token ? source : null,
    token_last4: token ? last4(token) : null,
    account_id: fresh?.account_id ?? null,
    account_name: fresh?.account_name ?? null,
    verified_at: fresh?.verified_at ?? null,
    missing_permissions: fresh?.missing_permissions ?? [],
    accounts: needsAccount ? fresh!.accounts : null,
    events_queue: EVENTS_QUEUE_NAME,
  };
}
