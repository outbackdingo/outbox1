/* Cloudflare API client tests with a mocked fetch. Run: node --experimental-strip-types --test src/worker/lib/cloudflare-api.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CfApiError, EVENTS_QUEUE_NAME, FALLBACK_EVENTS, PERMISSIONS, cloudflareView, createCfClient, ensureSendingEnabled, ensureSubscription, eventNames,
  findZone, getQueueId, getSendingDns, isPermissionError, mapPermissionError, probePermissions, verifyToken, type FetchLike, type StoredCloudflareStatus,
} from "./cloudflare-api.ts";

interface Call { method: string; path: string; query: Record<string, string>; body: unknown; auth: string | null }

/** Routes "METHOD /path" (query stripped) to a handler returning { result } or { status, errors }. */
function mock(routes: Record<string, (call: Call) => { result?: unknown; info?: unknown; status?: number; errors?: { code?: number; message?: string }[] } | undefined>) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const u = new URL(input);
    const call: Call = {
      method: init?.method ?? "GET",
      path: u.pathname.replace("/client/v4", ""),
      query: Object.fromEntries(u.searchParams),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init?.headers).get("authorization"),
    };
    calls.push(call);
    const h = routes[`${call.method} ${call.path}`];
    const r = h?.(call) ?? { status: 404, errors: [{ code: 7003, message: "No route" }] };
    const status = r.status ?? 200;
    const ok = status < 400;
    return new Response(JSON.stringify({ success: ok, errors: r.errors ?? [], result: r.result ?? null, result_info: r.info }), { status });
  };
  return { cf: createCfClient("tok_test_1234567890abcd", fetchImpl), calls };
}

const forbidden = () => ({ status: 403, errors: [{ code: 10000, message: "Authentication error" }] });

test("requests carry the bearer token and JSON bodies", async () => {
  const { cf, calls } = mock({ "POST /zones/z1/email/sending/subdomains": () => ({ result: { name: "mail.example.com", enabled: true, tag: "t1" } }), "GET /zones/z1/email/sending/subdomains": () => ({ result: [] }) });
  await ensureSendingEnabled(cf, "z1", "Mail.Example.com");
  assert.equal(calls[0]!.auth, "Bearer tok_test_1234567890abcd");
  assert.deepEqual(calls[1]!.body, { name: "mail.example.com" });
});

test("findZone walks from the full domain to the parent and stops at the longest match", async () => {
  const seen: string[] = [];
  const { cf, calls } = mock({
    "GET /zones": (c) => {
      seen.push(c.query.name!);
      return { result: c.query.name === "example.com" ? [{ id: "z-ex", name: "example.com", account: { id: "acc1" } }] : [] };
    },
  });
  const z = await findZone(cf, "a.mail.example.com", "acc1");
  assert.deepEqual(seen, ["a.mail.example.com", "mail.example.com", "example.com"]);
  assert.deepEqual(z, { id: "z-ex", name: "example.com", account_id: "acc1" });
  assert.equal(calls[0]!.query["account.id"], "acc1");
});

test("findZone prefers the subdomain zone when it exists, never queries the bare TLD, and returns null when nothing matches", async () => {
  const a = mock({ "GET /zones": (c) => ({ result: c.query.name === "mail.example.com" ? [{ id: "z-sub", name: "mail.example.com" }] : [{ id: "z-ex", name: "example.com" }] }) });
  assert.equal((await findZone(a.cf, "mail.example.com", "acc"))?.id, "z-sub");
  const names: string[] = [];
  const b = mock({ "GET /zones": (c) => { names.push(c.query.name!); return { result: [] }; } });
  assert.equal(await findZone(b.cf, "mail.example.com", "acc"), null);
  assert.deepEqual(names, ["mail.example.com", "example.com"]);
});

test("findZone maps a 403 to the Zone read permission", async () => {
  const { cf } = mock({ "GET /zones": forbidden });
  await assert.rejects(findZone(cf, "mail.example.com", "acc"), (e: CfApiError) => e.permission === PERMISSIONS.zone && /Zone: Read/.test(e.message));
});

test("ensureSendingEnabled is idempotent: an existing subdomain is never POSTed again", async () => {
  const { cf, calls } = mock({ "GET /zones/z1/email/sending/subdomains": () => ({ result: [{ name: "mail.example.com", enabled: true, tag: "tag1" }] }) });
  const r1 = await ensureSendingEnabled(cf, "z1", "mail.example.com");
  const r2 = await ensureSendingEnabled(cf, "z1", "mail.example.com");
  assert.equal(r1.created, false);
  assert.equal(r2.subdomain.tag, "tag1");
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
});

test("ensureSendingEnabled recovers when a racing retry created it between list and POST", async () => {
  let lists = 0;
  const { cf } = mock({
    "GET /zones/z1/email/sending/subdomains": () => (++lists === 1 ? { result: [] } : { result: [{ name: "mail.example.com", enabled: true, tag: "t" }] }),
    "POST /zones/z1/email/sending/subdomains": () => ({ status: 409, errors: [{ code: 1, message: "already exists" }] }),
  });
  const r = await ensureSendingEnabled(cf, "z1", "mail.example.com");
  assert.equal(r.created, false);
});

test("ensureSendingEnabled maps a permission failure to Email Sending write", async () => {
  const { cf } = mock({ "GET /zones/z1/email/sending/subdomains": forbidden });
  await assert.rejects(ensureSendingEnabled(cf, "z1", "mail.example.com"), (e: CfApiError) => e.permission === PERMISSIONS.emailSending);
});

test("getSendingDns marks records present or missing from the zone's dns_records", async () => {
  const { cf, calls } = mock({
    "GET /zones/z1/email/sending/subdomains/tag1/dns": () => ({ result: [{ type: "MX", name: "mail.example.com", content: "x", priority: 10, ttl: 1 }, { type: "TXT", name: "cf._domainkey.mail.example.com", content: "k" }] }),
    "GET /zones/z1/dns_records": (c) => ({ result: c.query.type === "MX" ? [{ id: "r" }] : [] }),
  });
  const { records, dnsReadable } = await getSendingDns(cf, "z1", "tag1");
  assert.equal(dnsReadable, true);
  assert.deepEqual(records.map((r) => r.present), [true, false]);
  assert.equal(records[0]!.priority, 10);
  assert.equal(calls.find((c) => c.path.endsWith("dns_records"))!.query.name, "mail.example.com");
});

test("getSendingDns degrades to unknown (not an error) when DNS read is forbidden", async () => {
  const { cf } = mock({
    "GET /zones/z1/email/sending/subdomains/tag1/dns": () => ({ result: [{ type: "MX", name: "m", content: "x" }] }),
    "GET /zones/z1/dns_records": forbidden,
  });
  const r = await getSendingDns(cf, "z1", "tag1");
  assert.equal(r.dnsReadable, false);
  assert.deepEqual(r.records.map((x) => x.present), [null]);
});

test("eventNames reads the email.sending catalogue and falls back to the fixed list", async () => {
  const a = mock({ "GET /accounts/acc/event_subscriptions/sources": () => ({ result: [{ sources: [{ type: "kv" }, { type: "email.sending", events: [{ name: "message.delivered" }, { name: "message.opened" }] }] }] }) });
  assert.deepEqual(await eventNames(a.cf, "acc"), ["message.delivered", "message.opened"]);
  const b = mock({});
  assert.deepEqual(await eventNames(b.cf, "acc"), [...FALLBACK_EVENTS]);
});

test("getQueueId looks the queue up by name and says so when it is missing", async () => {
  const { cf, calls } = mock({ "GET /accounts/acc/queues": () => ({ result: [{ queue_id: "q-dlq", queue_name: "outbox-events-dlq" }, { queue_id: "q1", queue_name: "outbox-events" }] }) });
  assert.equal(await getQueueId(cf, "acc"), "q1");
  assert.equal(calls[0]!.query.name, EVENTS_QUEUE_NAME);
  const none = mock({ "GET /accounts/acc/queues": () => ({ result: [] }) });
  await assert.rejects(getQueueId(none.cf, "acc"), /doesn't exist/);
});

const EVENTS = ["message.delivered", "message.bounced"];
const subHit = { id: "s1", enabled: true, events: EVENTS, source: { type: "email.sending", zone_id: "z1", domain: "mail.example.com" } };

test("ensureSubscription creates the subscription with the wrangler request shape", async () => {
  const { cf, calls } = mock({
    "GET /accounts/acc/event_subscriptions/subscriptions": () => ({ result: [{ id: "other", source: { type: "kv" }, events: [] }] }),
    "POST /accounts/acc/event_subscriptions/subscriptions": () => ({ result: { id: "new" } }),
  });
  const r = await ensureSubscription(cf, "acc", "q1", "z1", "mail.example.com", EVENTS);
  assert.equal(r.created, true);
  const post = calls.find((c) => c.method === "POST")!;
  assert.deepEqual(post.body, {
    name: "outbox-events email.sending",
    enabled: true,
    source: { type: "email.sending", zone_id: "z1", domain: "mail.example.com" },
    destination: { type: "queues.queue", queue_id: "q1" },
    events: EVENTS,
  });
  assert.equal(calls[0]!.query.queue_id, "q1");
});

test("ensureSubscription is idempotent: an existing zone + domain subscription is not duplicated", async () => {
  const { cf, calls } = mock({ "GET /accounts/acc/event_subscriptions/subscriptions": () => ({ result: [subHit] }) });
  const r = await ensureSubscription(cf, "acc", "q1", "z1", "Mail.Example.com", EVENTS);
  assert.equal(r.created, false);
  assert.deepEqual(r.missing_events, []);
  assert.equal(calls.some((c) => c.method === "POST"), false);
});

test("ensureSubscription reports events an existing subscription lacks, without editing it", async () => {
  const { cf, calls } = mock({ "GET /accounts/acc/event_subscriptions/subscriptions": () => ({ result: [{ ...subHit, events: ["message.delivered"] }] }) });
  const r = await ensureSubscription(cf, "acc", "q1", "z1", "mail.example.com", EVENTS);
  assert.deepEqual(r.missing_events, ["message.bounced"]);
  assert.equal(calls.some((c) => c.method !== "GET"), false);
});

test("ensureSubscription ignores another domain's subscription and finds a match on a later page", async () => {
  const filler = Array.from({ length: 50 }, (_, i) => ({ id: `f${i}`, events: [], source: { type: "email.sending", zone_id: "z1", domain: `d${i}.example.com` } }));
  const { cf, calls } = mock({ "GET /accounts/acc/event_subscriptions/subscriptions": (c) => ({ result: c.query.page === "1" ? filler : [subHit] }) });
  const r = await ensureSubscription(cf, "acc", "q1", "z1", "mail.example.com", EVENTS);
  assert.equal(r.created, false);
  assert.equal(calls.filter((c) => c.method === "GET").length, 2);
});

test("ensureSubscription maps a 403 to Queues write", async () => {
  const { cf } = mock({ "GET /accounts/acc/event_subscriptions/subscriptions": () => ({ result: [] }), "POST /accounts/acc/event_subscriptions/subscriptions": forbidden });
  await assert.rejects(ensureSubscription(cf, "acc", "q1", "z1", "mail.example.com", EVENTS), (e: CfApiError) => e.permission === PERMISSIONS.queues);
});

test("permission mapping: only auth-ish failures become permission errors", () => {
  assert.equal(isPermissionError(403, 10000), true);
  assert.equal(isPermissionError(200, 9109), true);
  assert.equal(isPermissionError(500, null), false);
  assert.equal(mapPermissionError(new CfApiError("boom", 500, null), "X").permission, null);
  assert.equal(mapPermissionError(new CfApiError("denied", 403, null), "X").permission, "X");
  assert.equal(mapPermissionError(new Error("net"), "X").message, "net");
});

test("verifyToken: a user token passes, accounts are listed and paged", async () => {
  const { cf } = mock({
    "GET /user/tokens/verify": () => ({ result: { id: "t", status: "active" } }),
    "GET /accounts": (c) => ({ result: [{ id: `a${c.query.page}`, name: `Acct ${c.query.page}` }], info: { page: Number(c.query.page), total_pages: 2 } }),
  });
  const r = await verifyToken(cf);
  assert.equal(r.kind, "user");
  assert.deepEqual(r.accounts.map((a) => a.id), ["a1", "a2"]);
});

test("verifyToken: error 1000 on user verify means an account token, proven by /accounts", async () => {
  const { cf } = mock({
    "GET /user/tokens/verify": () => ({ status: 401, errors: [{ code: 1000, message: "Invalid API Token" }] }),
    "GET /accounts": () => ({ result: [{ id: "a1", name: "Mine" }], info: { page: 1, total_pages: 1 } }),
  });
  assert.equal((await verifyToken(cf)).kind, "account");
});

test("verifyToken: a garbage token gets one clear message", async () => {
  const bad = { status: 401, errors: [{ code: 1000, message: "Invalid API Token" }] };
  const { cf } = mock({ "GET /user/tokens/verify": () => bad, "GET /accounts": () => bad });
  await assert.rejects(verifyToken(cf), /rejected this token/);
  const expired = mock({ "GET /user/tokens/verify": () => ({ status: 400, errors: [{ code: 6003, message: "Invalid request headers" }] }) });
  await assert.rejects(verifyToken(expired.cf), /rejected this token/);
  const inactive = mock({ "GET /user/tokens/verify": () => ({ result: { status: "expired" } }) });
  await assert.rejects(verifyToken(inactive.cf), /token is expired/);
});

test("verifyToken: no visible account names the permission", async () => {
  const { cf } = mock({ "GET /user/tokens/verify": () => ({ result: { status: "active" } }), "GET /accounts": () => ({ result: [], info: { total_pages: 1 } }) });
  await assert.rejects(verifyToken(cf), (e: CfApiError) => e.permission === PERMISSIONS.accounts);
});

test("probePermissions lists only the read probes that were forbidden", async () => {
  const { cf } = mock({ "GET /zones": () => ({ result: [] }), "GET /accounts/acc/email/sending/zones": forbidden, "GET /accounts/acc/queues": forbidden });
  assert.deepEqual(await probePermissions(cf, "acc"), [PERMISSIONS.emailSending, PERMISSIONS.queues]);
});

const status = (over: Partial<StoredCloudflareStatus> = {}): StoredCloudflareStatus => ({
  token_last4: "abcd", account_id: "acc", account_name: "Acme", verified_at: "2026-01-01T00:00:00.000Z", missing_permissions: [], accounts: [{ id: "acc", name: "Acme" }], ...over,
});

test("cloudflareView never contains the token, only its last 4", () => {
  const token = "SECRET_TOKEN_VALUE_1234567890abcd";
  for (const source of ["secret", "dashboard"] as const) {
    const v = cloudflareView({ token, source, status: status() });
    const text = JSON.stringify(v);
    assert.equal(text.includes(token), false);
    assert.equal(text.includes("SECRET_TOKEN"), false);
    assert.equal(v.token_last4, "abcd");
    assert.equal(v.connected, true);
    assert.equal(v.source, source);
    assert.equal(v.account_name, "Acme");
  }
});

test("cloudflareView: no token, stale status and unchosen account", () => {
  assert.deepEqual(cloudflareView({ token: null, source: null, status: status() }), {
    connected: false, source: null, token_last4: null, account_id: null, account_name: null, verified_at: null, missing_permissions: [], accounts: null, events_queue: "outbox-events",
  });
  // The secret was rotated: a status verified for another token must not count.
  const stale = cloudflareView({ token: "x".repeat(30) + "wxyz", source: "secret", status: status() });
  assert.equal(stale.connected, false);
  assert.equal(stale.token_last4, "wxyz");
  assert.equal(stale.verified_at, null);
  const two = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
  const pick = cloudflareView({ token: "y".repeat(30) + "abcd", source: "dashboard", status: status({ account_id: null, account_name: null, accounts: two }) });
  assert.equal(pick.connected, false);
  assert.deepEqual(pick.accounts, two);
});
