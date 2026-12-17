import type { Env } from "../env";
import { contactSegments } from "./contacts";
import * as eventsLib from "./events";
import { base64ToBytes, base64Url, hmac, now, safeEqual } from "./util";

// Resend unsubscribe semantics (FEATURE_PLAN decision 3, §4.3):
// - An unsubscribe is a contact flag: global (`contacts.unsubscribed`) or per topic (`contact_topics` opt_out).
//   It blocks broadcasts only, and it NEVER writes to `suppressions`.
// - `suppressions` holds bounce | complaint | manual | invalid and blocks every send.
// - Only an explicit action clears `unsubscribed` (resubscribeContact): never an upsert or an import.

export interface UnsubPayload {
  e: string; // lowercase email
  a?: string; // audience/segment id (legacy, informational)
  b?: string; // broadcast id: unsubscribes are counted on it
  t?: string; // topic id: one-click unsubscribes from this topic only
  x?: 1; // test token (from a test send): the page renders, nothing changes
}

/** The address the dashboard's preference-page preview token is signed for. Treated like a test token. */
export const PREVIEW_EMAIL = "preview@outbox.local";

const enc = new TextEncoder();
const dec = new TextDecoder();

const legacyKey = (adminToken: string) => hmac(adminToken, "outbox-unsub-v1");

/** What signs and verifies unsubscribe tokens. A string is the admin token (legacy callers, tests). */
export type UnsubKeySource = string | Pick<Env, "DB" | "ADMIN_TOKEN" | "UNSUB_SECRET">;

let cachedKeys: { sign: Uint8Array; verify: Uint8Array[]; secret: string | null } | null = null;
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));

/**
 * Signing key independent of ADMIN_TOKEN, so rotating the dashboard token never breaks delivered unsubscribe links:
 * env.UNSUB_SECRET when set, else a random secret generated once and kept in settings['unsub_secret'].
 * Verification also accepts the pre-0008 admin-token key, frozen in settings['unsub_legacy_key'] the first time
 * this runs (so links signed before the upgrade keep working after a later rotation), and the current one.
 */
async function unsubKeys(src: UnsubKeySource): Promise<{ sign: Uint8Array; verify: Uint8Array[]; secret: string | null }> {
  if (typeof src === "string") {
    const k = await legacyKey(src);
    return { sign: k, verify: [k], secret: null };
  }
  if (cachedKeys) return cachedKeys;
  const current = src.ADMIN_TOKEN ? await legacyKey(src.ADMIN_TOKEN) : null;
  let secret = src.UNSUB_SECRET?.trim() || null;
  let frozenLegacy: Uint8Array | null = null;
  try {
    const ts = now();
    const fresh = new Uint8Array(32);
    crypto.getRandomValues(fresh);
    await src.DB.batch([
      src.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('unsub_secret', ?, ?) ON CONFLICT(key) DO NOTHING").bind(b64(fresh), ts),
      ...(current
        ? [src.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('unsub_legacy_key', ?, ?) ON CONFLICT(key) DO NOTHING").bind(b64(current), ts)]
        : []),
    ]);
    const { results } = await src.DB.prepare("SELECT key, value FROM settings WHERE key IN ('unsub_secret', 'unsub_legacy_key')").all<{ key: string; value: string }>();
    for (const r of results) {
      if (r.key === "unsub_secret" && !secret) secret = r.value;
      if (r.key === "unsub_legacy_key") frozenLegacy = base64ToBytes(r.value);
    }
  } catch {
    // settings table missing: fall back to the admin-token key below
  }
  const sign = secret ? await hmac(secret, "outbox-unsub-v2") : current;
  if (!sign) throw new Error("No unsubscribe signing key: set ADMIN_TOKEN or UNSUB_SECRET");
  const verify = [sign, ...(frozenLegacy ? [frozenLegacy] : []), ...(current ? [current] : [])];
  const keys = { sign, verify, secret };
  if (secret) cachedKeys = keys;
  return keys;
}

/**
 * Independent signing material for other link types (click tracking), derived from the same stored secret as
 * unsubscribe links with its own domain-separation `label`. Null when no independent secret is available.
 */
export async function derivedSecretKey(src: Pick<Env, "DB" | "ADMIN_TOKEN" | "UNSUB_SECRET">, label: string): Promise<Uint8Array | null> {
  const { secret } = await unsubKeys(src);
  return secret ? hmac(secret, label) : null;
}

function fromBase64Url(str: string): Uint8Array {
  const norm = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  return base64ToBytes(norm + pad);
}

/** Create a stateless HMAC-SHA256 signed token for one-click unsubscribe links. */
export async function signUnsubToken(keySource: UnsubKeySource, payload: UnsubPayload): Promise<string> {
  const normalized: UnsubPayload = {
    e: payload.e.trim().toLowerCase(),
    ...(payload.a ? { a: payload.a } : {}),
    ...(payload.b ? { b: payload.b } : {}),
    ...(payload.t ? { t: payload.t } : {}),
    ...(payload.x ? { x: 1 as const } : {}),
  };
  const body = base64Url(enc.encode(JSON.stringify(normalized)));
  const { sign } = await unsubKeys(keySource);
  const sig = base64Url(await hmac(sign, body)).slice(0, 22);
  return `${body}.${sig}`;
}

/** Verify an unsubscribe token and return its payload, or null if tampered/malformed. Old `{e,a,b}` tokens still verify. */
export async function verifyUnsubToken(keySource: UnsubKeySource, token: string): Promise<UnsubPayload | null> {
  if (!keySource || !token || token.length > 2048) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  let keys: { verify: Uint8Array[] };
  try {
    keys = await unsubKeys(keySource);
  } catch {
    return null;
  }
  let ok = false;
  for (const k of keys.verify) if (safeEqual(sig, base64Url(await hmac(k, body)).slice(0, 22))) ok = true;
  if (!ok) return null;
  try {
    const parsed = JSON.parse(dec.decode(fromBase64Url(body))) as UnsubPayload;
    if (!parsed?.e || typeof parsed.e !== "string" || !parsed.e.includes("@")) return null;
    return {
      e: parsed.e.trim().toLowerCase(),
      a: typeof parsed.a === "string" ? parsed.a : undefined,
      b: typeof parsed.b === "string" ? parsed.b : undefined,
      t: typeof parsed.t === "string" ? parsed.t : undefined,
      x: parsed.x ? 1 : undefined,
    };
  } catch {
    return null;
  }
}

/** A token that must never change anything: test sends (`x`) and the dashboard preview. */
export const isInertToken = (p: UnsubPayload): boolean => p.x === 1 || p.e === PREVIEW_EMAIL;

export async function buildUnsubscribeUrl(baseUrl: string, keySource: UnsubKeySource, payload: UnsubPayload): Promise<string> {
  const token = await signUnsubToken(keySource, payload);
  return `${baseUrl.replace(/\/$/, "")}/u/${token}`;
}

/** `p•••@gmail.com`: enough for a recipient to recognise their address on a page anyone with the link can open. */
export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  if (!domain) return "•••";
  return `${local.slice(0, 1)}•••@${domain}`;
}

type AnyFn = (...args: unknown[]) => unknown;

/** Webhook fan-out through B-engine's `emitWebhook(env, type, payload)` once it exists; never throws. */
async function emit(env: Env, type: string, payload: Record<string, unknown>): Promise<void> {
  const fn = (eventsLib as unknown as Record<string, unknown>).emitWebhook;
  if (typeof fn !== "function") return;
  try {
    await (fn as AnyFn)(env, type, payload);
  } catch (e) {
    console.error(`unsubscribe: emitWebhook ${type} failed`, e);
  }
}

interface ContactLite {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  unsubscribed: number;
  created_at: string;
  updated_at: string;
}

const findContactByEmail = (env: Env, email: string) =>
  env.DB.prepare("SELECT id, email, first_name, last_name, unsubscribed, created_at, updated_at FROM contacts WHERE email = ?")
    .bind(email.trim().toLowerCase())
    .first<ContactLite>();

async function contactWebhookData(env: Env, c: ContactLite, unsubscribed: boolean, ts: string) {
  const segmentIds = ((await contactSegments(env, [c.id])).get(c.id) ?? []).map((x) => x.id); // includes filter segments it matches
  return {
    id: c.id,
    audience_id: segmentIds[0] ?? null,
    segment_ids: segmentIds,
    created_at: c.created_at,
    updated_at: ts,
    email: c.email,
    first_name: c.first_name,
    last_name: c.last_name,
    unsubscribed,
  };
}

export interface UnsubscribeResult {
  /** The contact the address belongs to, or null (deleted or never a contact). */
  contactId: string | null;
  /** False when it was already unsubscribed (globally or from that topic), or there is no contact. */
  changed: boolean;
}

/**
 * Unsubscribe an address: with `topicId`, opt it out of that topic (`contact_topics`); otherwise set
 * `contacts.unsubscribed = 1`. Counts the unsubscribe on `broadcasts.unsubscribed_count` (only when it changed
 * something) and emits `contact.updated` / `contact.topics.updated`. Never writes to `suppressions`.
 */
export async function unsubscribeContact(
  env: Env,
  email: string,
  opts: { topicId?: string | null; broadcastId?: string | null } = {},
): Promise<UnsubscribeResult> {
  const c = await findContactByEmail(env, email);
  const ts = now();
  if (!c) {
    // Deleted (or never a contact): keep the opt-out as an unsubscribed contact row, so a later import, upsert or
    // re-added segment can't make the address mailable again (only an explicit resubscribe clears it).
    const addr = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) return { contactId: null, changed: false };
    await env.DB.prepare(
      `INSERT INTO contacts (id, email, unsubscribed, unsubscribed_at, priority, source, created_at, updated_at)
       VALUES (?, ?, 1, ?, 50, 'unsubscribe', ?, ?) ON CONFLICT(email) DO NOTHING`,
    )
      .bind(crypto.randomUUID(), addr, ts, ts, ts)
      .run();
    const created = await findContactByEmail(env, addr);
    if (!created) return { contactId: null, changed: false };
    if (!created.unsubscribed) return unsubscribeContact(env, addr, { broadcastId: opts.broadcastId }); // lost a race
    if (opts.broadcastId) await env.DB.prepare("UPDATE broadcasts SET unsubscribed_count = unsubscribed_count + 1 WHERE id = ?").bind(opts.broadcastId).run();
    await emit(env, "contact.created", await contactWebhookData(env, created, true, ts));
    return { contactId: created.id, changed: true };
  }
  let changed = false;

  if (opts.topicId) {
    const topic = await env.DB.prepare("SELECT id FROM topics WHERE id = ?").bind(opts.topicId).first<{ id: string }>();
    if (topic) {
      const res = await env.DB.prepare(
        `INSERT INTO contact_topics (contact_id, topic_id, subscription, updated_at) VALUES (?, ?, 'opt_out', ?)
         ON CONFLICT(contact_id, topic_id) DO UPDATE SET subscription = 'opt_out', updated_at = excluded.updated_at
         WHERE contact_topics.subscription <> 'opt_out'`,
      )
        .bind(c.id, topic.id, ts)
        .run();
      changed = (res.meta?.changes ?? 0) > 0;
      if (changed) {
        await env.DB.prepare("UPDATE contacts SET updated_at = ? WHERE id = ?").bind(ts, c.id).run();
        await emit(env, "contact.topics.updated", { id: c.id, contact_id: c.id, email: c.email, topics: [{ id: topic.id, subscription: "opt_out" }] });
      }
    } else {
      // The topic was deleted since the email went out: fall back to a global unsubscribe.
      return unsubscribeContact(env, email, { broadcastId: opts.broadcastId });
    }
  } else {
    const res = await env.DB.prepare(
      "UPDATE contacts SET unsubscribed = 1, unsubscribed_at = COALESCE(unsubscribed_at, ?), updated_at = ? WHERE id = ? AND unsubscribed = 0",
    )
      .bind(ts, ts, c.id)
      .run();
    changed = (res.meta?.changes ?? 0) > 0;
    if (changed) await emit(env, "contact.updated", await contactWebhookData(env, c, true, ts));
  }

  if (changed && opts.broadcastId) {
    await env.DB.prepare("UPDATE broadcasts SET unsubscribed_count = unsubscribed_count + 1 WHERE id = ?").bind(opts.broadcastId).run();
  }
  return { contactId: c.id, changed };
}

/**
 * The only path (besides `PATCH /contacts/:id {unsubscribed:false}`) that clears the global flag: an explicit
 * Resubscribe. With `topicId`, opts the contact back into that topic instead. `unsubscribed_at` is kept for audit.
 */
export async function resubscribeContact(env: Env, email: string, opts: { topicId?: string | null } = {}): Promise<UnsubscribeResult> {
  const c = await findContactByEmail(env, email);
  if (!c) return { contactId: null, changed: false };
  const ts = now();
  if (opts.topicId) {
    const res = await env.DB.prepare(
      `INSERT INTO contact_topics (contact_id, topic_id, subscription, updated_at)
       SELECT ?, id, 'opt_in', ? FROM topics WHERE id = ?
       ON CONFLICT(contact_id, topic_id) DO UPDATE SET subscription = 'opt_in', updated_at = excluded.updated_at
       WHERE contact_topics.subscription <> 'opt_in'`,
    )
      .bind(c.id, ts, opts.topicId)
      .run();
    const changed = (res.meta?.changes ?? 0) > 0;
    if (changed) await emit(env, "contact.topics.updated", { id: c.id, contact_id: c.id, email: c.email, topics: [{ id: opts.topicId, subscription: "opt_in" }] });
    return { contactId: c.id, changed };
  }
  const res = await env.DB.prepare("UPDATE contacts SET unsubscribed = 0, updated_at = ? WHERE id = ? AND unsubscribed = 1").bind(ts, c.id).run();
  const changed = (res.meta?.changes ?? 0) > 0;
  if (changed) await emit(env, "contact.updated", await contactWebhookData(env, c, false, ts));
  return { contactId: c.id, changed };
}

/**
 * Apply topic subscriptions in one go (the preference page Save). Only rows that differ are written.
 * Returns the topics that changed. Unknown topic ids are ignored.
 */
export async function setTopicSubscriptions(
  env: Env,
  contactId: string,
  topics: { id: string; subscription: "opt_in" | "opt_out" }[],
): Promise<{ id: string; subscription: "opt_in" | "opt_out" }[]> {
  if (!topics.length) return [];
  const ts = now();
  const changed: { id: string; subscription: "opt_in" | "opt_out" }[] = [];
  const stmts = topics.map((t) =>
    env.DB.prepare(
      `INSERT INTO contact_topics (contact_id, topic_id, subscription, updated_at)
       SELECT ?, id, ?, ? FROM topics WHERE id = ?
       ON CONFLICT(contact_id, topic_id) DO UPDATE SET subscription = excluded.subscription, updated_at = excluded.updated_at
       WHERE contact_topics.subscription <> excluded.subscription`,
    ).bind(contactId, t.subscription, ts, t.id),
  );
  const results = await env.DB.batch(stmts);
  results.forEach((r, i) => {
    if ((r.meta?.changes ?? 0) > 0) changed.push(topics[i]!);
  });
  if (changed.length) {
    await env.DB.prepare("UPDATE contacts SET updated_at = ? WHERE id = ?").bind(ts, contactId).run();
    await emit(env, "contact.topics.updated", { id: contactId, contact_id: contactId, topics: changed });
  }
  return changed;
}

export type SuppressionOrigin = "bounce" | "complaint" | "manual" | "invalid";
type LegacyReason = "bounced" | "complained" | "manual" | "invalid" | "unsubscribed";

const ORIGIN_FOR: Record<Exclude<LegacyReason, "unsubscribed">, SuppressionOrigin> = {
  bounced: "bounce",
  complained: "complaint",
  manual: "manual",
  invalid: "invalid",
};
const REASON_FOR: Record<SuppressionOrigin, string> = { bounce: "bounced", complaint: "complained", manual: "manual", invalid: "invalid" };

/**
 * Add an address to the suppression list (blocks every send, transactional included). Bounce and complaint
 * rows are never downgraded to manual/invalid. Emits `suppression.added` for a new row.
 *
 * Accepts the legacy reasons (`bounced`, `complained`) and the Resend origins. `"unsubscribed"` is kept only
 * for old callers and is routed to `unsubscribeContact` (an unsubscribe is never a suppression).
 */
export async function suppressEmail(
  env: Env,
  email: string,
  reason: LegacyReason | SuppressionOrigin,
  opts: { audienceId?: string; broadcastId?: string; emailId?: string } = {},
): Promise<{ id: string | null; created: boolean }> {
  const addr = email.trim().toLowerCase();
  if (reason === "unsubscribed") {
    await unsubscribeContact(env, addr, { broadcastId: opts.broadcastId });
    return { id: null, created: false };
  }
  const origin: SuppressionOrigin = reason in ORIGIN_FOR ? ORIGIN_FOR[reason as keyof typeof ORIGIN_FOR] : (reason as SuppressionOrigin);
  const ts = now();
  const existing = await env.DB.prepare("SELECT id FROM suppressions WHERE email = ?").bind(addr).first<{ id: string | null }>();
  const id = existing?.id ?? crypto.randomUUID();

  await env.DB.prepare(
    `INSERT INTO suppressions (email, reason, origin, id, source_broadcast_id, source_email_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET
       id = COALESCE(suppressions.id, excluded.id),
       origin = CASE WHEN suppressions.origin IN ('bounce', 'complaint') AND excluded.origin NOT IN ('bounce', 'complaint') THEN suppressions.origin ELSE excluded.origin END,
       reason = CASE WHEN suppressions.origin IN ('bounce', 'complaint') AND excluded.origin NOT IN ('bounce', 'complaint') THEN suppressions.reason ELSE excluded.reason END,
       source_broadcast_id = COALESCE(excluded.source_broadcast_id, suppressions.source_broadcast_id),
       source_email_id = COALESCE(excluded.source_email_id, suppressions.source_email_id)`,
  )
    .bind(addr, REASON_FOR[origin], origin, id, opts.broadcastId ?? null, opts.emailId ?? null, ts)
    .run();

  if (!existing) await emit(env, "suppression.added", { id, email: addr, origin, source_id: opts.emailId ?? null, created_at: ts });
  return { id, created: !existing };
}

/** @deprecated Use `resubscribeContact`. Kept for old callers; clears the contact flag only (suppressions are untouched). */
export async function resubscribeEmail(env: Env, email: string): Promise<boolean> {
  const r = await resubscribeContact(env, email);
  return r.contactId !== null;
}
