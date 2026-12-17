import type { Env } from "../env";
import { ApiError } from "../errors";
import { isProviderCountryDomain } from "./address";
import { CsvError, countRecords, parseCsv, parseRows } from "./csv";
import * as eventsLib from "./events";
import type { PropertyValue } from "./merge";
import { listPage, type ListPage, type ListParams } from "./paginate";
import { compileFilter, loadSegmentMember, parseStoredFilter } from "./segment-filter";
import { json, now } from "./util";

// Global contacts, segments, topics, properties, suppressions and CSV imports (FEATURE_PLAN §1, §4.3, §4.7, §5.1, §5.4).

export type PropertyType = "string" | "number";
export type TopicSubscription = "opt_in" | "opt_out";

/** Row of the global `contacts` table (migration 0005). */
export interface ContactRow {
  id: string;
  email: string; // lower-case
  first_name: string | null;
  last_name: string | null;
  unsubscribed: number; // 0 | 1
  unsubscribed_at: string | null;
  tier: string | null;
  priority: number;
  properties: string | null; // JSON {key: value}
  source: string | null; // api | import:<id> | dashboard
  created_at: string;
  updated_at: string;
}

export interface ContactInput {
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  unsubscribed?: boolean;
  properties?: Record<string, string | number | null>;
  segments?: { id: string }[];
  topics?: { id: string; subscription: TopicSubscription }[];
  /** [ext] */
  priority?: number;
  /** [ext] */
  tier?: string | null;
}

export interface UpsertOptions {
  /** Written to `contacts.source` on create. Default "api". */
  source?: string;
  /** "skip" leaves an existing contact untouched (CSV imports). Default "upsert". */
  onConflict?: "upsert" | "skip";
  /** Only PATCH /contacts/:id, the dashboard toggle and the hosted page may clear `unsubscribed` (§4.3). */
  allowResubscribe?: boolean;
}

export interface UpsertResult {
  id: string;
  created: boolean;
  /** true when onConflict = "skip" hit an existing contact. */
  skipped?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Email helpers

const EMAIL_RE = /^[^\s@"<>(),;:\\[\]]+@[^\s@"<>(),;:\\[\]]+\.[^\s@"<>(),;:\\[\]]{2,}$/;

/** Lower-cased, trimmed address, or null when it is not a plausible email (≤ 320 chars). */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim().replace(/^mailto:/i, "").toLowerCase();
  if (!e || e.length > 320 || !EMAIL_RE.test(e)) return null;
  if (e.includes("..")) return null;
  return e;
}

export function requireEmail(raw: unknown): string {
  const e = normalizeEmail(raw);
  if (!e) throw new ApiError(422, "validation_error", `Invalid email address: ${typeof raw === "string" ? JSON.stringify(raw) : "missing"}`);
  return e;
}

const ROLE_LOCALS = new Set([
  "abuse", "admin", "administrator", "billing", "careers", "contact", "enquiries", "help", "hello", "hostmaster", "info",
  "inquiries", "jobs", "mail", "marketing", "media", "no-reply", "noreply", "office", "postmaster", "press", "root",
  "sales", "security", "support", "team", "webmaster", "do-not-reply", "donotreply", "hr", "legal", "privacy",
]);

/** info@, admin@, support@ and similar shared mailboxes. */
export function isRoleAddress(email: string): boolean {
  return ROLE_LOCALS.has(email.split("@")[0] ?? "");
}

const CONSUMER_DOMAINS = [
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "yahoo.co.in", "ymail.com", "rocketmail.com", "hotmail.com",
  "hotmail.co.uk", "outlook.com", "outlook.in", "live.com", "msn.com", "icloud.com", "me.com", "mac.com", "aol.com",
  "protonmail.com", "proton.me", "pm.me", "yandex.com", "mail.com", "gmx.com", "gmx.de", "web.de", "zoho.com",
  "rediffmail.com", "qq.com", "163.com", "126.com", "comcast.net", "verizon.net", "att.net", "sbcglobal.net",
  "btinternet.com", "orange.fr", "free.fr", "libero.it", "t-online.de", "fastmail.com", "hey.com",
];
const CONSUMER_SET = new Set(CONSUMER_DOMAINS);

function levenshtein(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

/** Suggest a corrected address when the domain is within 2 edits of a common consumer domain (gmial.com → gmail.com). */
export function emailTypoSuggestion(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  const domain = email.slice(at + 1);
  if (CONSUMER_SET.has(domain) || domain.length < 5 || isProviderCountryDomain(domain)) return null;
  let best: string | null = null;
  let bestD = 3;
  for (const d of CONSUMER_DOMAINS) {
    const dist = levenshtein(domain, d, 2);
    if (dist < bestD) {
      bestD = dist;
      best = d;
    }
  }
  return best ? `${email.slice(0, at)}@${best}` : null;
}

// ---------------------------------------------------------------------------------------------
// Webhooks (lib/events.ts emitWebhook is added by B-engine; call it only when present)

type AnyFn = (...args: unknown[]) => unknown;
/** Fire an account-level webhook (`contact.*`, `suppression.*`) if lib/events.ts exposes `emitWebhook`. Never throws. */
export async function emitWebhookSafe(env: Env, type: string, payload: Record<string, unknown>): Promise<void> {
  const fn = (eventsLib as unknown as Record<string, unknown>)["emitWebhook"];
  if (typeof fn !== "function") return;
  try {
    await (fn as AnyFn)(env, type, payload);
  } catch (e) {
    console.error(`emitWebhook ${type} failed`, e);
  }
}

// ---------------------------------------------------------------------------------------------
// Properties

export const PROPERTY_KEY_RE = /^[A-Za-z0-9_]{1,50}$/;
const MAX_PROPERTY_STRING = 2000;

interface PropertyDefRow {
  id: string;
  key: string;
  type: PropertyType;
  fallback_value: string | null;
  created_at: string;
}
type PropertyDefs = Map<string, PropertyDefRow>;

async function loadDefs(env: Env): Promise<PropertyDefs> {
  const { results } = await env.DB.prepare("SELECT id, key, type, fallback_value, created_at FROM contact_properties").all<PropertyDefRow>();
  return new Map(results.map((r) => [r.key, r]));
}

/** Cast a stored fallback text to the property type. */
export function castFallback(type: PropertyType, v: string | null): string | number | null {
  if (v == null) return null;
  if (type === "number") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return v;
}

/** Coerce one value to `type`, or return an error message. `null`/`""` clear the property. */
export function coerceProperty(type: PropertyType, v: unknown): { value: string | number | null } | { error: string } {
  if (v === null || v === undefined || v === "") return { value: null };
  if (type === "number") {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v.trim()) : NaN;
    if (!Number.isFinite(n)) return { error: "expects a number" };
    return { value: n };
  }
  if (typeof v === "string") {
    if (v.length > MAX_PROPERTY_STRING) return { error: `is longer than ${MAX_PROPERTY_STRING} characters` };
    return { value: v };
  }
  if (typeof v === "number" || typeof v === "boolean") return { value: String(v) };
  return { error: "expects a string" };
}

/**
 * Validate and coerce custom properties: every key must exist in `contact_properties`, values are cast
 * to the property type (`null` clears). Throws `422 validation_error` naming the key.
 */
export async function validateProperties(
  env: Env,
  props: Record<string, unknown>,
  defs?: Map<string, { type: PropertyType }>,
): Promise<Record<string, string | number | null>> {
  if (props == null || typeof props !== "object" || Array.isArray(props))
    throw new ApiError(422, "validation_error", "`properties` must be an object");
  const keys = Object.keys(props);
  if (keys.length === 0) return {};
  const d = defs ?? (await loadDefs(env));
  const out: Record<string, string | number | null> = {};
  for (const key of keys) {
    const def = d.get(key);
    if (!def)
      throw new ApiError(422, "validation_error", `Unknown contact property "${key}". Create it first with POST /contact-properties.`);
    const r = coerceProperty(def.type, props[key]);
    if ("error" in r) throw new ApiError(422, "validation_error", `Property "${key}" ${r.error}`);
    out[key] = r.value;
  }
  return out;
}

/**
 * All defined contact properties as `{key: fallback_value}` (cast by type). Pass the result as
 * `MergeVars.propertyDefs` so known-but-empty properties render their fallback (lib/merge.ts).
 */
export async function loadPropertyDefs(env: Env): Promise<Record<string, PropertyValue>> {
  const defs = await loadDefs(env);
  const out: Record<string, PropertyValue> = {};
  for (const [key, d] of defs) out[key] = castFallback(d.type, d.fallback_value);
  return out;
}

export async function loadPropertyTypes(env: Env): Promise<Record<string, PropertyType>> {
  const defs = await loadDefs(env);
  return Object.fromEntries([...defs].map(([k, d]) => [k, d.type]));
}

// ---------------------------------------------------------------------------------------------
// Serialization

/**
 * Resend contact shape: `{object:"contact", id, email, first_name, last_name, created_at, unsubscribed}`;
 * with `detail`, also `properties: {key: {value, type}}` and [ext] `priority, tier, segments`.
 */
export function serializeContact(
  row: ContactRow,
  detail?: { propertyTypes?: Record<string, PropertyType>; segments?: { id: string; name: string }[] },
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    object: "contact",
    id: row.id,
    email: row.email,
    first_name: row.first_name,
    last_name: row.last_name,
    created_at: row.created_at,
    unsubscribed: !!row.unsubscribed,
  };
  if (!detail) return base;
  const stored = json<Record<string, string | number | null>>(row.properties, {});
  const types = detail.propertyTypes ?? {};
  const properties: Record<string, { value: string | number | null; type: PropertyType }> = {};
  for (const [key, type] of Object.entries(types)) properties[key] = { value: stored[key] ?? null, type };
  for (const [key, value] of Object.entries(stored)) {
    if (!(key in properties)) properties[key] = { value: value ?? null, type: typeof value === "number" ? "number" : "string" };
  }
  return {
    ...base,
    properties,
    priority: row.priority,
    tier: row.tier,
    unsubscribed_at: row.unsubscribed_at,
    source: row.source,
    updated_at: row.updated_at,
    ...(detail.segments ? { segments: detail.segments } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Lookups and validation

/** Look a contact up by id, or by email when the argument contains "@". */
export async function findContact(env: Env, idOrEmail: string): Promise<ContactRow | null> {
  const key = decodeURIComponent(idOrEmail).trim();
  if (key.includes("@")) return env.DB.prepare("SELECT * FROM contacts WHERE email = ?").bind(key.toLowerCase()).first<ContactRow>();
  return env.DB.prepare("SELECT * FROM contacts WHERE id = ?").bind(key).first<ContactRow>();
}

export async function requireContact(env: Env, idOrEmail: string): Promise<ContactRow> {
  const c = await findContact(env, idOrEmail);
  if (!c) throw new ApiError(404, "not_found", "Contact not found");
  return c;
}

/** Throws 404 naming the first unknown segment id, 409 for a filter-based (dynamic) segment. Returns the de-duplicated ids. */
export async function assertSegments(env: Env, ids: string[]): Promise<string[]> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return [];
  const { results } = await env.DB.prepare("SELECT id, filter FROM segments WHERE id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(uniq))
    .all<{ id: string; filter: string | null }>();
  const found = new Set(results.map((r) => r.id));
  const missing = uniq.find((id) => !found.has(id));
  if (missing) throw new ApiError(404, "not_found", `Segment ${missing} not found`);
  const dynamic = results.find((r) => parseStoredFilter(r.filter));
  if (dynamic) throw new ApiError(409, "dynamic_segment", `Segment ${dynamic.id} is filter-based: its members come from its filter and can't be added or removed by hand. Edit the filter instead.`);
  return uniq;
}

/** Throws on an unknown topic id or a bad subscription value. */
export async function assertTopics(env: Env, topics: { id: string; subscription: string }[]): Promise<{ id: string; subscription: TopicSubscription }[]> {
  if (!topics.length) return [];
  for (const t of topics) {
    if (!t || typeof t.id !== "string") throw new ApiError(422, "validation_error", "Each topic needs an `id`");
    if (t.subscription !== "opt_in" && t.subscription !== "opt_out")
      throw new ApiError(422, "validation_error", "Topic `subscription` must be opt_in or opt_out");
  }
  const ids = [...new Set(topics.map((t) => t.id))];
  const { results } = await env.DB.prepare("SELECT id FROM topics WHERE id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(ids))
    .all<{ id: string }>();
  const found = new Set(results.map((r) => r.id));
  const missing = ids.find((id) => !found.has(id));
  if (missing) throw new ApiError(404, "not_found", `Topic ${missing} not found`);
  // last write per topic wins
  const byId = new Map(topics.map((t) => [t.id, t.subscription as TopicSubscription]));
  return [...byId].map(([id, subscription]) => ({ id, subscription }));
}

// ---------------------------------------------------------------------------------------------
// Upsert planning (shared by the API path and the bulk import path)

interface PlanInput {
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  unsubscribed?: boolean;
  properties?: Record<string, string | number | null>; // already validated
  segmentIds?: string[]; // already validated
  topics?: { id: string; subscription: TopicSubscription }[]; // already validated
  priority?: number;
  tier?: string | null;
}

interface Plan {
  row: ContactRow;
  created: boolean;
  skipped: boolean;
  /** The INSERT (create) or UPDATE statement, if any. */
  write: D1PreparedStatement | null;
  /** Membership / topic statements, run after `write`. */
  extra: D1PreparedStatement[];
}

const INSERT_CONTACT = `INSERT INTO contacts (id, email, first_name, last_name, unsubscribed, unsubscribed_at, tier, priority, properties, source, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING`;
const UPDATE_CONTACT = `UPDATE contacts SET email = ?, first_name = ?, last_name = ?, unsubscribed = ?, unsubscribed_at = ?, tier = ?, priority = ?, properties = ?, updated_at = ? WHERE id = ?`;
// Bind order for the topic statements: topic_id, subscription, updated_at, email. (`WHERE true` disambiguates the
// SELECT-form upsert for SQLite's parser.)
const TOPIC_SELECT = `INSERT INTO contact_topics (contact_id, topic_id, subscription, updated_at) SELECT id, ?, ?, ? FROM contacts WHERE email = ?`;
const TOPIC_UPSERT = `${TOPIC_SELECT} AND true
  ON CONFLICT(contact_id, topic_id) DO UPDATE SET subscription = excluded.subscription, updated_at = excluded.updated_at`;
// Resubscribe protection: an existing opt_out is never flipped back to opt_in by an upsert or an import.
const TOPIC_UPSERT_PROTECTED = `${TOPIC_UPSERT} WHERE NOT (contact_topics.subscription = 'opt_out' AND excluded.subscription = 'opt_in')`;
const TOPIC_INSERT_ONLY = `${TOPIC_SELECT} AND true ON CONFLICT(contact_id, topic_id) DO NOTHING`;

function mergeProps(current: string | null, patch: Record<string, string | number | null> | undefined): string | null {
  if (!patch) return current;
  const merged = json<Record<string, string | number | null>>(current, {});
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete merged[k];
    else merged[k] = v;
  }
  return Object.keys(merged).length ? JSON.stringify(merged) : null;
}

function planUpsert(db: D1Database, existing: ContactRow | null, inp: PlanInput, opts: UpsertOptions, ts: string): Plan {
  let row: ContactRow;
  let write: D1PreparedStatement | null = null;
  let created = false;
  let skipped = false;

  if (!existing) {
    created = true;
    row = {
      id: crypto.randomUUID(),
      email: inp.email,
      first_name: inp.first_name ?? null,
      last_name: inp.last_name ?? null,
      unsubscribed: inp.unsubscribed ? 1 : 0,
      unsubscribed_at: inp.unsubscribed ? ts : null,
      tier: inp.tier ?? null,
      priority: inp.priority ?? 50,
      properties: mergeProps(null, inp.properties),
      source: opts.source ?? "api",
      created_at: ts,
      updated_at: ts,
    };
    write = db
      .prepare(INSERT_CONTACT)
      .bind(row.id, row.email, row.first_name, row.last_name, row.unsubscribed, row.unsubscribed_at, row.tier, row.priority, row.properties, row.source, row.created_at, row.updated_at);
  } else if (opts.onConflict === "skip") {
    skipped = true;
    row = existing;
  } else {
    row = { ...existing, email: inp.email || existing.email };
    if (inp.first_name !== undefined) row.first_name = inp.first_name;
    if (inp.last_name !== undefined) row.last_name = inp.last_name;
    if (inp.tier !== undefined) row.tier = inp.tier;
    if (inp.priority !== undefined) row.priority = inp.priority;
    row.properties = mergeProps(existing.properties, inp.properties);
    if (inp.unsubscribed === true && !existing.unsubscribed) {
      row.unsubscribed = 1;
      row.unsubscribed_at = ts;
    } else if (inp.unsubscribed === false && existing.unsubscribed && opts.allowResubscribe) {
      row.unsubscribed = 0; // unsubscribed_at is kept for audit (§4.3)
    }
    row.updated_at = ts;
    write = db
      .prepare(UPDATE_CONTACT)
      .bind(row.email, row.first_name, row.last_name, row.unsubscribed, row.unsubscribed_at, row.tier, row.priority, row.properties, row.updated_at, row.id);
  }

  // Membership rows resolve the contact id by email, so a lost create race never leaves orphans.
  const extra: D1PreparedStatement[] = [];
  for (const sid of inp.segmentIds ?? [])
    extra.push(
      db.prepare("INSERT OR IGNORE INTO contact_segments (contact_id, segment_id, created_at) SELECT id, ?, ? FROM contacts WHERE email = ?").bind(sid, ts, row.email),
    );
  const topicSql = skipped ? TOPIC_INSERT_ONLY : opts.allowResubscribe ? TOPIC_UPSERT : TOPIC_UPSERT_PROTECTED;
  for (const t of inp.topics ?? []) extra.push(db.prepare(topicSql).bind(t.id, t.subscription, ts, row.email));
  return { row, created, skipped, write, extra };
}

function checkPriority(p: unknown): number | undefined {
  if (p === undefined) return undefined;
  if (typeof p !== "number" || !Number.isInteger(p) || p < 0 || p > 1000)
    throw new ApiError(422, "validation_error", "`priority` must be an integer between 0 and 1000");
  return p;
}

const cleanName = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : v.trim().slice(0, 200) || null);

/**
 * Create or update a contact by lower-cased email (§5.1 upsert rules):
 * only fields present are written; `properties` merge key by key (validated via `validateProperties`);
 * `segments` are added, never removed; `topics` upsert `contact_topics`;
 * `unsubscribed: true` is applied, `unsubscribed: false` is ignored for an unsubscribed contact unless
 * `opts.allowResubscribe`. Throws `422 validation_error` on a bad email or property.
 */
export async function upsertContact(env: Env, input: ContactInput, opts: UpsertOptions = {}): Promise<UpsertResult> {
  const email = requireEmail(input.email);
  const inp: PlanInput = {
    email,
    first_name: cleanName(input.first_name),
    last_name: cleanName(input.last_name),
    unsubscribed: input.unsubscribed,
    tier: input.tier === undefined ? undefined : input.tier === null ? null : String(input.tier).slice(0, 100),
    priority: checkPriority(input.priority),
    properties: input.properties !== undefined ? await validateProperties(env, input.properties) : undefined,
    segmentIds: input.segments ? await assertSegments(env, input.segments.map((s) => s?.id)) : undefined,
    topics: input.topics ? await assertTopics(env, input.topics) : undefined,
  };
  const ts = now();
  const db = env.DB;
  let existing = await db.prepare("SELECT * FROM contacts WHERE email = ?").bind(email).first<ContactRow>();
  let plan = planUpsert(db, existing, inp, opts, ts);
  if (plan.created && plan.write) {
    const res = await plan.write.run();
    if (!res.meta.changes) {
      // Lost a race with a concurrent create: fall back to the update path.
      existing = await db.prepare("SELECT * FROM contacts WHERE email = ?").bind(email).first<ContactRow>();
      plan = planUpsert(db, existing, inp, opts, ts);
      if (plan.write) plan.extra.unshift(plan.write);
    }
  } else if (plan.write) plan.extra.unshift(plan.write);
  if (plan.extra.length) await db.batch(plan.extra);
  return { id: plan.row.id, created: plan.created, ...(plan.skipped ? { skipped: true } : {}) };
}

export interface ContactPatch {
  email?: string;
  first_name?: string | null;
  last_name?: string | null;
  unsubscribed?: boolean;
  properties?: Record<string, string | number | null>;
  priority?: number;
  tier?: string | null;
}

/** PATCH /contacts/:id: an explicit edit, so `unsubscribed: false` resubscribes (§4.3). */
export async function patchContact(env: Env, row: ContactRow, patch: ContactPatch): Promise<ContactRow> {
  let email = row.email;
  if (patch.email !== undefined) {
    email = requireEmail(patch.email);
    if (email !== row.email) {
      const clash = await env.DB.prepare("SELECT id FROM contacts WHERE email = ?").bind(email).first<{ id: string }>();
      if (clash) throw new ApiError(422, "validation_error", `A contact with email ${email} already exists`);
    }
  }
  const inp: PlanInput = {
    email,
    first_name: cleanName(patch.first_name),
    last_name: cleanName(patch.last_name),
    unsubscribed: patch.unsubscribed,
    tier: patch.tier === undefined ? undefined : patch.tier === null ? null : String(patch.tier).slice(0, 100),
    priority: checkPriority(patch.priority),
    properties: patch.properties !== undefined ? await validateProperties(env, patch.properties) : undefined,
  };
  const plan = planUpsert(env.DB, row, inp, { allowResubscribe: true }, now());
  if (plan.write) await plan.write.run();
  return plan.row;
}

export async function deleteContact(env: Env, id: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM contact_segments WHERE contact_id = ?").bind(id),
    env.DB.prepare("DELETE FROM contact_topics WHERE contact_id = ?").bind(id),
    env.DB.prepare("DELETE FROM contacts WHERE id = ?").bind(id),
  ]);
}

export async function contactSegments(env: Env, contactIds: string[]): Promise<Map<string, { id: string; name: string }[]>> {
  const out = new Map<string, { id: string; name: string }[]>();
  if (!contactIds.length) return out;
  const ids = JSON.stringify(contactIds);
  const [stat, all] = await env.DB.batch<{ contact_id?: string; id: string; name: string; filter?: string | null }>([
    env.DB.prepare(
      `SELECT cs.contact_id, s.id, s.name FROM contact_segments cs JOIN segments s ON s.id = cs.segment_id
       WHERE s.filter IS NULL AND cs.contact_id IN (SELECT value FROM json_each(?))`,
    ).bind(ids),
    env.DB.prepare("SELECT id, name, filter FROM segments WHERE filter IS NOT NULL ORDER BY created_at LIMIT 50"),
  ]);
  const push = (cid: string, seg: { id: string; name: string }) => {
    const list = out.get(cid) ?? [];
    list.push(seg);
    out.set(cid, list);
  };
  for (const r of stat!.results) push(r.contact_id!, { id: r.id, name: r.name });
  // Filter segments have no membership rows: evaluate each one's filter for these contacts (a handful of segments, bounded to 50).
  for (const seg of all!.results) {
    const f = parseStoredFilter(seg.filter);
    if (f) {
      const m = compileFilter(f);
      const { results } = await env.DB.prepare(`SELECT c.id FROM contacts c WHERE c.id IN (SELECT value FROM json_each(?)) AND ${m.sql}`)
        .bind(ids, ...m.args)
        .all<{ id: string }>();
      for (const r of results) push(r.id, { id: seg.id, name: seg.name });
    } else {
      // legacy/invalid filter value: the segment is static, so its stored rows count
      const { results } = await env.DB.prepare("SELECT contact_id FROM contact_segments WHERE segment_id = ? AND contact_id IN (SELECT value FROM json_each(?))")
        .bind(seg.id, ids)
        .all<{ contact_id: string }>();
      for (const r of results) push(r.contact_id, { id: seg.id, name: seg.name });
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Listing

export interface ContactListQuery extends ListParams {
  segmentId?: string | null;
  /** [ext] substring of the email */
  email?: string | null;
  /** [ext] substring of email or name; several pasted addresses match exactly */
  search?: string | null;
  /** [ext] subscribed | unsubscribed | bounced | complained | suppressed */
  status?: string | null;
  /** [ext] contacts effectively subscribed to this topic */
  topicId?: string | null;
  defaultAll?: boolean;
}

const likeEscape = (s: string) => `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/** Contacts list with Resend item shape + [ext] priority, tier, segments, suppressed (origin or null). */
export async function listContacts(env: Env, q: ContactListQuery): Promise<ListPage<Record<string, unknown>>> {
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.segmentId) {
    // Static segment: its contact_segments rows. Dynamic segment: the contacts matching its filter.
    const m = await loadSegmentMember(env.DB, q.segmentId);
    where.push(m.sql);
    args.push(...m.args);
  }
  if (q.email) {
    where.push("c.email LIKE ? ESCAPE '\\'");
    args.push(likeEscape(q.email.trim().toLowerCase()));
  }
  if (q.search && q.search.trim()) {
    const tokens = q.search.split(/[\s,;]+/).filter(Boolean);
    const emails = tokens.map(normalizeEmail).filter((e): e is string => !!e);
    if (tokens.length > 1 && emails.length === tokens.length) {
      where.push("c.email IN (SELECT value FROM json_each(?))");
      args.push(JSON.stringify(emails));
    } else {
      const s = likeEscape(q.search.trim().toLowerCase());
      where.push(
        "(c.email LIKE ? ESCAPE '\\' OR lower(COALESCE(c.first_name,'')) LIKE ? ESCAPE '\\' OR lower(COALESCE(c.last_name,'')) LIKE ? ESCAPE '\\' OR lower(COALESCE(c.first_name,'') || ' ' || COALESCE(c.last_name,'')) LIKE ? ESCAPE '\\')",
      );
      args.push(s, s, s, s);
    }
  }
  switch (q.status) {
    case undefined:
    case null:
    case "":
    case "all":
      break;
    case "subscribed":
      where.push("c.unsubscribed = 0 AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.email = c.email)");
      break;
    case "unsubscribed":
      where.push("c.unsubscribed = 1");
      break;
    case "bounced":
    case "complained":
      where.push("EXISTS (SELECT 1 FROM suppressions s WHERE s.email = c.email AND s.origin = ?)");
      args.push(q.status === "bounced" ? "bounce" : "complaint");
      break;
    case "suppressed":
      where.push("EXISTS (SELECT 1 FROM suppressions s WHERE s.email = c.email)");
      break;
    default:
      throw new ApiError(422, "validation_error", "`status` must be one of subscribed, unsubscribed, bounced, complained, suppressed");
  }
  if (q.topicId) {
    where.push(`(CASE (SELECT default_subscription FROM topics WHERE id = ?)
        WHEN 'opt_in' THEN NOT EXISTS (SELECT 1 FROM contact_topics ct WHERE ct.contact_id = c.id AND ct.topic_id = ? AND ct.subscription = 'opt_out')
        ELSE EXISTS (SELECT 1 FROM contact_topics ct WHERE ct.contact_id = c.id AND ct.topic_id = ? AND ct.subscription = 'opt_in') END)`);
    args.push(q.topicId, q.topicId, q.topicId);
  }
  const page = await listPage<ContactRow & { suppressed_origin: string | null }>(env.DB, "contacts", {
    limit: q.limit,
    after: q.after,
    before: q.before,
    defaultAll: q.defaultAll,
    from: "contacts c",
    alias: "c",
    select: "c.*, (SELECT s.origin FROM suppressions s WHERE s.email = c.email) AS suppressed_origin",
    where,
    args,
  });
  const segs = await contactSegments(env, page.data.map((r) => r.id));
  return {
    object: "list",
    has_more: page.has_more,
    data: page.data.map((r) => ({
      ...serializeContact(r),
      priority: r.priority,
      tier: r.tier,
      unsubscribed_at: r.unsubscribed_at,
      segments: segs.get(r.id) ?? [],
      suppressed: r.suppressed_origin ?? null,
    })),
  };
}

/** [ext] `{all, subscribed, unsubscribed, suppressed, growth_30d}` for the Audience stat strip (`GET /stats/audience`). */
export async function audienceStats(env: Env): Promise<Record<string, unknown>> {
  const [counts, growth] = await env.DB.batch<Record<string, number | string>>([
    env.DB.prepare(
      `SELECT COUNT(*) AS all_n,
         SUM(CASE WHEN c.unsubscribed = 0 AND s.email IS NULL THEN 1 ELSE 0 END) AS subscribed,
         SUM(CASE WHEN c.unsubscribed = 1 THEN 1 ELSE 0 END) AS unsubscribed,
         SUM(CASE WHEN s.email IS NOT NULL THEN 1 ELSE 0 END) AS suppressed
       FROM contacts c LEFT JOIN suppressions s ON s.email = c.email`,
    ),
    env.DB.prepare(
      `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM contacts
       WHERE created_at >= strftime('%Y-%m-%dT00:00:00.000Z', 'now', '-29 days') GROUP BY day ORDER BY day`,
    ),
  ]);
  const c = (counts!.results[0] ?? {}) as Record<string, number>;
  const byDay = new Map((growth!.results as { day: string; n: number }[]).map((r) => [r.day, r.n]));
  const growth_30d: { day: string; n: number }[] = [];
  const today = Date.now();
  for (let i = 29; i >= 0; i--) {
    const day = new Date(today - i * 86_400_000).toISOString().slice(0, 10);
    growth_30d.push({ day, n: byDay.get(day) ?? 0 });
  }
  return {
    all: c.all_n ?? 0,
    subscribed: c.subscribed ?? 0,
    unsubscribed: c.unsubscribed ?? 0,
    suppressed: c.suppressed ?? 0,
    growth_30d,
  };
}

// ---------------------------------------------------------------------------------------------
// Suppressions (bounce | complaint | manual | invalid; never unsubscribes, §1.3)

export type SuppressionOrigin = "bounce" | "complaint" | "manual" | "invalid";
export const SUPPRESSION_ORIGINS: SuppressionOrigin[] = ["bounce", "complaint", "manual", "invalid"];
const REASON_OF: Record<SuppressionOrigin, string> = { bounce: "bounced", complaint: "complained", manual: "manual", invalid: "invalid" };

export interface SuppressionRow {
  id: string;
  email: string;
  reason: string;
  origin: string | null;
  source_email_id: string | null;
  source_broadcast_id: string | null;
  created_at: string;
}

export const serializeSuppression = (r: SuppressionRow) => ({
  object: "suppression",
  id: r.id,
  email: r.email,
  origin: (r.origin ?? "manual") as SuppressionOrigin,
  source_id: r.source_email_id,
  created_at: r.created_at,
  source_broadcast_id: r.source_broadcast_id, // [ext]
});

const UUID_SQL = `lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(6)))`;

/** Give rows written by older code paths (no id / origin) their Resend fields. Cheap no-op when none. */
export async function backfillSuppressionIds(env: Env): Promise<void> {
  await env.DB.prepare(
    `UPDATE suppressions SET id = COALESCE(id, ${UUID_SQL}),
       origin = COALESCE(origin, CASE reason WHEN 'bounced' THEN 'bounce' WHEN 'complained' THEN 'complaint' WHEN 'invalid' THEN 'invalid' ELSE 'manual' END)
     WHERE id IS NULL OR origin IS NULL`,
  ).run();
}

/**
 * Add addresses to the suppression list (already-suppressed ones keep their row and origin).
 * Returns one entry per unique valid input email, in input order. Throws 422 on an invalid address.
 */
export async function addSuppressions(
  env: Env,
  emails: string[],
  origin: SuppressionOrigin = "manual",
  opts: { sourceEmailId?: string | null; broadcastId?: string | null } = {},
): Promise<{ row: SuppressionRow; created: boolean }[]> {
  const list = [...new Set(emails.map(requireEmail))];
  if (!list.length) return [];
  const ts = now();
  const stmts: D1PreparedStatement[] = [];
  for (const email of list) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO suppressions (id, email, reason, origin, source_email_id, source_broadcast_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING`,
      ).bind(crypto.randomUUID(), email, REASON_OF[origin], origin, opts.sourceEmailId ?? null, opts.broadcastId ?? null, ts),
    );
  }
  const res = await env.DB.batch(stmts);
  await backfillSuppressionIds(env);
  const { results } = await env.DB.prepare("SELECT * FROM suppressions WHERE email IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(list))
    .all<SuppressionRow>();
  const byEmail = new Map(results.map((r) => [r.email, r]));
  return list.flatMap((email, i) => {
    const row = byEmail.get(email);
    return row ? [{ row, created: !!res[i]?.meta.changes }] : [];
  });
}

export async function findSuppression(env: Env, idOrEmail: string): Promise<SuppressionRow | null> {
  const key = decodeURIComponent(idOrEmail).trim();
  if (key.includes("@")) return env.DB.prepare("SELECT * FROM suppressions WHERE email = ?").bind(key.toLowerCase()).first<SuppressionRow>();
  return env.DB.prepare("SELECT * FROM suppressions WHERE id = ?").bind(key).first<SuppressionRow>();
}

// ---------------------------------------------------------------------------------------------
// CSV imports (§5.1): POST /contacts/imports, /validate, cron step 5

export const IMPORT_LIMITS = {
  /** without the MEDIA R2 binding the CSV is stored in D1 `contact_imports.source` */
  d1MaxBytes: 1_572_864,
  r2MaxBytes: 20 * 1024 * 1024,
  maxRows: 50_000,
  /** files with at most this many data rows are processed before the response */
  inlineMaxRows: 2_000,
  rowsPerTick: 500,
  maxErrors: 500,
};

export function importLimits(env: Env) {
  return { max_bytes: env.MEDIA ? IMPORT_LIMITS.r2MaxBytes : IMPORT_LIMITS.d1MaxBytes, max_rows: IMPORT_LIMITS.maxRows, r2: !!env.MEDIA };
}

type ColRef = string | number;
export interface ImportColumnMapInput {
  email?: ColRef;
  first_name?: ColRef;
  last_name?: ColRef;
  unsubscribed?: ColRef;
  priority?: ColRef;
  tier?: ColRef;
  properties?: Record<string, ColRef | { column: ColRef; type?: string }>;
}

/** Column indexes resolved against the header row; stored in `contact_imports.column_map`. */
export interface ResolvedColumnMap {
  email: number;
  first_name?: number;
  last_name?: number;
  unsubscribed?: number;
  priority?: number;
  tier?: number;
  properties?: Record<string, number>;
}

export interface ImportOptions {
  filename: string | null;
  text: string;
  columnMap: unknown;
  onConflict: "upsert" | "skip";
  segments: { id: string }[];
  topics: { id: string; subscription: TopicSubscription }[];
}

const normHeader = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
const AUTO_MAP: Record<keyof Omit<ResolvedColumnMap, "properties">, string[]> = {
  email: ["email", "emailaddress", "mail", "email1", "primaryemail"],
  first_name: ["firstname", "first", "givenname", "fname", "given"],
  last_name: ["lastname", "last", "surname", "familyname", "lname"],
  unsubscribed: ["unsubscribed"],
  priority: ["priority"],
  tier: ["tier"],
};

function resolveCol(header: string[], ref: unknown, field: string): number {
  if (typeof ref === "number") {
    if (!Number.isInteger(ref) || ref < 0 || ref >= header.length)
      throw new ApiError(422, "validation_error", `column_map.${field}: column index ${ref} is out of range`);
    return ref;
  }
  if (typeof ref !== "string" || !ref.trim()) throw new ApiError(422, "validation_error", `column_map.${field} must name a CSV column`);
  let idx = header.indexOf(ref);
  if (idx < 0) idx = header.findIndex((h) => h.trim().toLowerCase() === ref.trim().toLowerCase());
  if (idx < 0) throw new ApiError(422, "validation_error", `column_map.${field}: no CSV column named "${ref}"`);
  return idx;
}

/**
 * Resolve `column_map` (Resend shape, names or indexes) against the header row; auto-maps by header name
 * when no map is given. Unknown property keys are created with the given type (default string).
 */
async function resolveColumnMap(env: Env, header: string[], raw: unknown): Promise<ResolvedColumnMap> {
  let input: ImportColumnMapInput | null = null;
  if (typeof raw === "string" && raw.trim()) {
    try {
      input = JSON.parse(raw) as ImportColumnMapInput;
    } catch {
      throw new ApiError(422, "validation_error", "`column_map` is not valid JSON");
    }
  } else if (raw && typeof raw === "object") input = raw as ImportColumnMapInput;
  if (input !== null && (typeof input !== "object" || Array.isArray(input))) throw new ApiError(422, "validation_error", "`column_map` must be an object");

  const out: Partial<ResolvedColumnMap> = {};
  const fields = Object.keys(AUTO_MAP) as (keyof typeof AUTO_MAP)[];
  if (input) {
    for (const f of fields) if (input[f] !== undefined && input[f] !== null && input[f] !== "") out[f] = resolveCol(header, input[f], f);
  } else {
    const norm = header.map(normHeader);
    for (const f of fields) {
      const idx = norm.findIndex((h) => AUTO_MAP[f].includes(h));
      if (idx >= 0) out[f] = idx;
    }
  }
  if (out.email === undefined)
    throw new ApiError(422, "validation_error", input ? "column_map.email is required" : "No email column found. Pass column_map.email naming the column.");

  if (input?.properties) {
    if (typeof input.properties !== "object" || Array.isArray(input.properties))
      throw new ApiError(422, "validation_error", "column_map.properties must be an object");
    const defs = await loadDefs(env);
    const props: Record<string, number> = {};
    const toCreate: D1PreparedStatement[] = [];
    for (const [key, spec] of Object.entries(input.properties)) {
      if (!PROPERTY_KEY_RE.test(key)) throw new ApiError(422, "validation_error", `column_map.properties: invalid key "${key}"`);
      const ref = spec && typeof spec === "object" ? spec.column : spec;
      props[key] = resolveCol(header, ref, `properties.${key}`);
      if (!defs.has(key)) {
        const t = spec && typeof spec === "object" && spec.type === "number" ? "number" : "string";
        toCreate.push(
          env.DB.prepare("INSERT INTO contact_properties (id, key, type, fallback_value, created_at) VALUES (?, ?, ?, NULL, ?) ON CONFLICT(key) DO NOTHING").bind(
            crypto.randomUUID(),
            key,
            t,
            now(),
          ),
        );
      }
    }
    if (toCreate.length) await env.DB.batch(toCreate);
    out.properties = props;
  }
  return out as ResolvedColumnMap;
}

const TRUTHY = new Set(["true", "1", "yes", "y", "t", "x", "unsubscribed"]);
const FALSY = new Set(["false", "0", "no", "n", "f", "", "subscribed"]);
function parseBool(v: string | undefined): boolean | undefined {
  if (v === undefined) return undefined;
  const s = v.trim().toLowerCase();
  if (TRUTHY.has(s)) return true;
  if (FALSY.has(s)) return false;
  return undefined;
}

const cell = (rec: string[], idx: number | undefined) => (idx === undefined ? undefined : (rec[idx] ?? "").trim());

type RowResult = { ok: true; input: PlanInput } | { ok: false; email: string | null; reason: string };

/** Turn one CSV record into a validated upsert input (no segments/topics), or a row error. */
function rowToInput(rec: string[], map: ResolvedColumnMap, defs: PropertyDefs): RowResult {
  const rawEmail = cell(rec, map.email) ?? "";
  if (!rawEmail) return { ok: false, email: null, reason: "missing email" };
  const email = normalizeEmail(rawEmail);
  if (!email) return { ok: false, email: rawEmail, reason: "invalid email" };
  const inp: PlanInput = { email };
  const fn = cell(rec, map.first_name);
  if (fn !== undefined && fn !== "") inp.first_name = fn.slice(0, 200);
  const ln = cell(rec, map.last_name);
  if (ln !== undefined && ln !== "") inp.last_name = ln.slice(0, 200);
  const unsub = parseBool(cell(rec, map.unsubscribed));
  if (unsub !== undefined) inp.unsubscribed = unsub;
  const pr = cell(rec, map.priority);
  if (pr !== undefined && pr !== "") {
    const n = Number(pr);
    if (!Number.isInteger(n) || n < 0 || n > 1000) return { ok: false, email, reason: "priority must be an integer 0-1000" };
    inp.priority = n;
  }
  const tier = cell(rec, map.tier);
  if (tier !== undefined && tier !== "") inp.tier = tier.slice(0, 100);
  if (map.properties) {
    const props: Record<string, string | number | null> = {};
    for (const [key, idx] of Object.entries(map.properties)) {
      const def = defs.get(key);
      if (!def) return { ok: false, email, reason: `unknown property ${key}` };
      const v = cell(rec, idx);
      if (v === undefined || v === "") continue; // an empty cell never clears an existing value
      const r = coerceProperty(def.type, v);
      if ("error" in r) return { ok: false, email, reason: `property ${key} ${r.error}` };
      props[key] = r.value;
    }
    if (Object.keys(props).length) inp.properties = props;
  }
  return { ok: true, input: inp };
}

interface ImportRow {
  id: string;
  status: "queued" | "in_progress" | "completed" | "failed";
  filename: string | null;
  source: string | null;
  r2_key: string | null;
  column_map: string;
  on_conflict: "upsert" | "skip";
  segments: string | null;
  topics: string | null;
  cursor: number;
  total: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: string | null;
  failure_reason: string | null;
  created_at: string;
  completed_at: string | null;
}

export const IMPORT_LIST_COLUMNS =
  "id, status, filename, cursor, total, created, updated, skipped, failed, failure_reason, created_at, completed_at";

export function serializeImport(r: Partial<ImportRow> & { id: string }, withErrors = true): Record<string, unknown> {
  const total = r.total ?? 0;
  return {
    object: "contact_import",
    id: r.id,
    status: r.status,
    created_at: r.created_at,
    completed_at: r.completed_at ?? null,
    counts: { total, created: r.created ?? 0, updated: r.updated ?? 0, skipped: r.skipped ?? 0, failed: r.failed ?? 0 },
    // [ext]
    filename: r.filename ?? null,
    cursor: r.cursor ?? 0,
    processed: Math.min(total, Math.max(0, (r.cursor ?? 1) - 1)),
    failure_reason: r.failure_reason ?? null,
    ...(withErrors ? { errors: json<{ row: number; email: string | null; reason: string }[]>(r.errors ?? null, []) } : {}),
  };
}

/** Read a CSV and resolve its header/map; shared by create and validate. */
async function prepareImport(env: Env, opts: ImportOptions) {
  const bytes = new TextEncoder().encode(opts.text).length;
  const limits = importLimits(env);
  if (bytes > limits.max_bytes)
    throw new ApiError(
      422,
      "validation_error",
      `The file is ${(bytes / 1048576).toFixed(1)} MB, over the ${(limits.max_bytes / 1048576).toFixed(1)} MB limit${env.MEDIA ? "" : " (bind the MEDIA R2 bucket for up to 20 MB)"}.`,
    );
  let records: number;
  let header: string[];
  try {
    records = countRecords(opts.text);
    header = parseRows(opts.text, 0, 1).rows[0] ?? [];
  } catch (e) {
    if (e instanceof CsvError) throw new ApiError(422, "validation_error", `Could not parse the CSV: ${e.message}`);
    throw e;
  }
  if (!header.length || records < 1) throw new ApiError(422, "validation_error", "The CSV is empty");
  const total = records - 1;
  if (total < 1) throw new ApiError(422, "validation_error", "The CSV has a header row but no data rows");
  if (total > limits.max_rows) throw new ApiError(422, "validation_error", `The CSV has ${total} rows, over the ${limits.max_rows} row limit`);
  const map = await resolveColumnMap(env, header, opts.columnMap);
  return { header, map, total };
}

/**
 * Create an import. Small files (≤ 2,000 rows) are processed before returning; larger ones are left
 * `queued` for the cron (`processImports`). Throws 422 on an unparseable file or bad mapping.
 */
export async function createImport(env: Env, opts: ImportOptions): Promise<Record<string, unknown>> {
  const segmentIds = await assertSegments(env, opts.segments.map((s) => s?.id));
  const topics = await assertTopics(env, opts.topics);
  const { map, total } = await prepareImport(env, opts);
  const id = crypto.randomUUID();
  const ts = now();
  let source: string | null = opts.text;
  let r2Key: string | null = null;
  if (env.MEDIA && new TextEncoder().encode(opts.text).length > IMPORT_LIMITS.d1MaxBytes) {
    r2Key = `imports/${id}.csv`;
    try {
      await env.MEDIA.put(r2Key, opts.text, { httpMetadata: { contentType: "text/csv" } });
    } catch (e) {
      throw new ApiError(500, "application_error", `Could not store the CSV: ${e instanceof Error ? e.message : String(e)}`);
    }
    source = null;
  }
  const inline = total <= IMPORT_LIMITS.inlineMaxRows;
  await env.DB.prepare(
    `INSERT INTO contact_imports (id, status, filename, source, r2_key, column_map, on_conflict, segments, topics, cursor, total, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  )
    .bind(
      id,
      inline ? "in_progress" : "queued",
      opts.filename,
      source,
      r2Key,
      JSON.stringify(map),
      opts.onConflict,
      JSON.stringify(segmentIds.map((s) => ({ id: s }))),
      JSON.stringify(topics),
      total,
      ts,
    )
    .run();
  if (inline) {
    const row = await env.DB.prepare("SELECT * FROM contact_imports WHERE id = ?").bind(id).first<ImportRow>();
    if (row) await runImport(env, row, Number.MAX_SAFE_INTEGER, opts.text);
  }
  const fresh = await env.DB.prepare(`SELECT ${IMPORT_LIST_COLUMNS}, errors FROM contact_imports WHERE id = ?`).bind(id).first<ImportRow>();
  return serializeImport(fresh ?? { id });
}

async function failImport(env: Env, id: string, reason: string): Promise<void> {
  await env.DB.prepare("UPDATE contact_imports SET status = 'failed', failure_reason = ? WHERE id = ?").bind(reason.slice(0, 500), id).run();
}

const IMPORT_SUBCHUNK = 250;

/**
 * Advance one import by at most `budget` rows from its cursor. Each sub-chunk's contact writes and the
 * cursor/count update commit in one D1 batch, so a crash never double-counts or skips rows.
 * Returns the number of rows consumed.
 */
async function runImport(env: Env, imp: ImportRow, budget: number, text?: string): Promise<number> {
  let csv = text ?? imp.source;
  if (csv == null) {
    if (!imp.r2_key || !env.MEDIA) {
      await failImport(env, imp.id, "The CSV is no longer stored (no source and no R2 object)");
      return 0;
    }
    try {
      const obj = await env.MEDIA.get(imp.r2_key);
      if (!obj) {
        await failImport(env, imp.id, `R2 object ${imp.r2_key} not found`);
        return 0;
      }
      csv = await obj.text();
    } catch (e) {
      await failImport(env, imp.id, `Storage error: ${e instanceof Error ? e.message : String(e)}`);
      return 0;
    }
  }
  const map = json<ResolvedColumnMap | null>(imp.column_map, null);
  if (!map || typeof map.email !== "number") {
    await failImport(env, imp.id, "The column map has no email column");
    return 0;
  }
  const db = env.DB;
  const defs = await loadDefs(env);
  // Segments/topics deleted since the import was created are dropped rather than orphaned.
  const wantSegs = json<{ id: string }[]>(imp.segments, []).map((s) => s.id);
  const wantTopics = json<{ id: string; subscription: TopicSubscription }[]>(imp.topics, []);
  const [segRes, topRes] = await db.batch<{ id: string }>([
    db.prepare("SELECT id FROM segments WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(wantSegs)),
    db.prepare("SELECT id FROM topics WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(wantTopics.map((t) => t.id))),
  ]);
  const segmentIds = segRes!.results.map((r) => r.id);
  const liveTopics = new Set(topRes!.results.map((r) => r.id));
  const topics = wantTopics.filter((t) => liveTopics.has(t.id));
  const opts: UpsertOptions = { source: `import:${imp.id}`, onConflict: imp.on_conflict === "skip" ? "skip" : "upsert" };

  let cursor = Math.max(1, imp.cursor);
  const counts = { created: imp.created, updated: imp.updated, skipped: imp.skipped, failed: imp.failed };
  const errors = json<{ row: number; email: string | null; reason: string }[]>(imp.errors, []);
  let consumed = 0;
  let done = false;

  if (imp.status === "queued") await db.prepare("UPDATE contact_imports SET status = 'in_progress' WHERE id = ? AND status = 'queued'").bind(imp.id).run();

  while (consumed < budget && !done) {
    const want = Math.min(IMPORT_SUBCHUNK, budget - consumed);
    let chunk: { rows: string[][]; next: number; done: boolean };
    try {
      chunk = parseRows(csv, cursor, want);
    } catch (e) {
      await failImport(env, imp.id, e instanceof CsvError ? `Could not parse the CSV: ${e.message}` : String(e));
      return consumed;
    }
    done = chunk.done;
    const parsed = chunk.rows.map((rec, i) => ({ rowNo: cursor + i, res: rowToInput(rec, map, defs) }));
    const emails = [...new Set(parsed.flatMap((p) => (p.res.ok ? [p.res.input.email] : [])))];
    const existing = new Map<string, ContactRow>();
    if (emails.length) {
      const { results } = await db.prepare("SELECT * FROM contacts WHERE email IN (SELECT value FROM json_each(?))").bind(JSON.stringify(emails)).all<ContactRow>();
      for (const r of results) existing.set(r.email, r);
    }
    const ts = now();
    const stmts: D1PreparedStatement[] = [];
    for (const p of parsed) {
      if (!p.res.ok) {
        counts.failed++;
        if (errors.length < IMPORT_LIMITS.maxErrors) errors.push({ row: p.rowNo, email: p.res.email, reason: p.res.reason });
        continue;
      }
      const inp = { ...p.res.input, segmentIds, topics };
      const plan = planUpsert(db, existing.get(inp.email) ?? null, inp, opts, ts);
      if (plan.created) counts.created++;
      else if (plan.skipped) counts.skipped++;
      else counts.updated++;
      if (plan.write) stmts.push(plan.write);
      stmts.push(...plan.extra);
      existing.set(inp.email, plan.row); // a later duplicate in the file updates this row
    }
    const next = cursor + chunk.rows.length;
    const finished = done || next > imp.total;
    stmts.push(
      db
        .prepare(
          `UPDATE contact_imports SET cursor = ?, created = ?, updated = ?, skipped = ?, failed = ?, errors = ?,
             status = ?, completed_at = ?, source = CASE WHEN ? THEN NULL ELSE source END WHERE id = ? AND cursor = ?`,
        )
        .bind(
          next,
          counts.created,
          counts.updated,
          counts.skipped,
          counts.failed,
          errors.length ? JSON.stringify(errors) : null,
          finished ? "completed" : "in_progress",
          finished ? now() : null,
          finished ? 1 : 0,
          imp.id,
          cursor,
        ),
    );
    try {
      const res = await db.batch(stmts);
      // Compare-and-set on cursor: another runner (inline request or an overlapping tick) already advanced
      // this chunk. Its counts win; our upserts were the same writes, so just stop.
      if (!res[res.length - 1]?.meta.changes) return consumed;
    } catch (e) {
      await failImport(env, imp.id, `Database error at row ${cursor}: ${e instanceof Error ? e.message : String(e)}`);
      return consumed;
    }
    consumed += chunk.rows.length;
    cursor = next;
    if (finished) {
      done = true;
      if (imp.r2_key && env.MEDIA) await env.MEDIA.delete(imp.r2_key).catch(() => {});
    }
    if (!chunk.rows.length) break;
  }
  return consumed;
}

/**
 * Cron step 5 (lib/cron.ts): advance queued/in_progress `contact_imports`, at most 500 rows per tick per
 * import, resuming at `cursor`. Returns the number of rows processed. Must never throw for a row error.
 */
export async function processImports(env: Env): Promise<number> {
  // An in_progress import younger than 30 s is still being processed inline by its POST request (a cron-run
  // import is always ≥ 60 s old by its second tick). Progress writes are compare-and-set on `cursor`, so an
  // overlap is wasted work, never double counting.
  const { results } = await env.DB.prepare(
    `SELECT * FROM contact_imports
     WHERE status = 'queued' OR (status = 'in_progress' AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 seconds'))
     ORDER BY created_at ASC LIMIT 3`,
  ).all<ImportRow>();
  let processed = 0;
  let budget = IMPORT_LIMITS.rowsPerTick;
  for (const imp of results) {
    if (budget <= 0) break;
    try {
      const n = await runImport(env, imp, budget);
      processed += n;
      budget -= Math.max(n, 1);
    } catch (e) {
      await failImport(env, imp.id, e instanceof Error ? e.message : String(e)).catch(() => {});
    }
  }
  return processed;
}

/** POST /contacts/imports/:id/retry [ext]: a failed import resumes at its cursor on the next tick. */
export async function retryImport(env: Env, id: string): Promise<Record<string, unknown>> {
  const imp = await env.DB.prepare(`SELECT ${IMPORT_LIST_COLUMNS}, errors, r2_key, source IS NOT NULL AS has_source FROM contact_imports WHERE id = ?`)
    .bind(id)
    .first<ImportRow & { has_source: number }>();
  if (!imp) throw new ApiError(404, "not_found", "Import not found");
  if (imp.status !== "failed") throw new ApiError(422, "validation_error", `Only a failed import can be retried (this one is ${imp.status})`);
  if (!imp.has_source && !(imp.r2_key && env.MEDIA)) throw new ApiError(422, "validation_error", "The CSV for this import is no longer stored; start a new import");
  await env.DB.prepare("UPDATE contact_imports SET status = 'queued', failure_reason = NULL WHERE id = ?").bind(id).run();
  return serializeImport({ ...imp, status: "queued", failure_reason: null });
}

/**
 * POST /contacts/imports/validate [ext]: a dry run over the whole file, no writes (except creating
 * mapped property keys that do not exist yet, which the real import would do anyway).
 */
export async function validateImport(env: Env, opts: ImportOptions): Promise<Record<string, unknown>> {
  const { header, map, total } = await prepareImport(env, opts);
  const defs = await loadDefs(env);
  const records = parseCsv(opts.text);
  const CAP = 500;
  const invalid: { row: number; email: string | null; reason: string }[] = [];
  const duplicates: { row: number; email: string; first_row: number }[] = [];
  const role: { row: number; email: string }[] = [];
  const typos: { row: number; email: string; suggestion: string }[] = [];
  const firstRow = new Map<string, number>();
  let dupCount = 0;
  let invalidCount = 0;
  let roleCount = 0;
  let typoCount = 0;
  for (let i = 1; i < records.length; i++) {
    const res = rowToInput(records[i]!, map, defs);
    if (!res.ok) {
      invalidCount++;
      if (invalid.length < CAP) invalid.push({ row: i, email: res.email, reason: res.reason });
      continue;
    }
    const email = res.input.email;
    const seen = firstRow.get(email);
    if (seen !== undefined) {
      dupCount++;
      if (duplicates.length < CAP) duplicates.push({ row: i, email, first_row: seen });
      continue;
    }
    firstRow.set(email, i);
    if (isRoleAddress(email)) {
      roleCount++;
      if (role.length < CAP) role.push({ row: i, email });
    }
    const sug = emailTypoSuggestion(email);
    if (sug) {
      typoCount++;
      if (typos.length < CAP) typos.push({ row: i, email, suggestion: sug });
    }
  }
  const unique = [...firstRow.keys()];
  const suppressed: { row: number; email: string; origin: string }[] = [];
  let suppressedCount = 0;
  let existingCount = 0;
  let unsubscribedExisting = 0;
  for (let i = 0; i < unique.length; i += 1000) {
    const slice = JSON.stringify(unique.slice(i, i + 1000));
    const [sup, ex] = await env.DB.batch<{ email: string; origin?: string; unsubscribed?: number }>([
      env.DB.prepare("SELECT email, COALESCE(origin, 'manual') AS origin FROM suppressions WHERE email IN (SELECT value FROM json_each(?))").bind(slice),
      env.DB.prepare("SELECT email, unsubscribed FROM contacts WHERE email IN (SELECT value FROM json_each(?))").bind(slice),
    ]);
    for (const r of sup!.results) {
      suppressedCount++;
      if (suppressed.length < CAP) suppressed.push({ row: firstRow.get(r.email) ?? 0, email: r.email, origin: r.origin ?? "manual" });
    }
    for (const r of ex!.results) {
      existingCount++;
      if (r.unsubscribed) unsubscribedExisting++;
    }
  }
  suppressed.sort((a, b) => a.row - b.row);
  const colName = (idx: number | undefined) => (idx === undefined ? null : (header[idx] ?? null));
  return {
    object: "contact_import_validation",
    total,
    valid: unique.length,
    duplicates: dupCount,
    invalid,
    suppressed,
    role,
    typos,
    // [ext] detail for the dashboard Review step
    counts: {
      invalid: invalidCount,
      duplicates: dupCount,
      suppressed: suppressedCount,
      role: roleCount,
      typos: typoCount,
      new: unique.length - existingCount,
      existing: existingCount,
      existing_unsubscribed: unsubscribedExisting,
    },
    duplicate_rows: duplicates,
    columns: header,
    column_map: {
      email: colName(map.email),
      first_name: colName(map.first_name),
      last_name: colName(map.last_name),
      unsubscribed: colName(map.unsubscribed),
      priority: colName(map.priority),
      tier: colName(map.tier),
      properties: Object.fromEntries(Object.entries(map.properties ?? {}).map(([k, idx]) => [k, colName(idx)])),
    },
    limits: importLimits(env),
  };
}
