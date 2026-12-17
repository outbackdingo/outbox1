import type { CfEmailMessage, Env } from "../env";
import { effectiveTracking } from "./tracking-flags";
import { ApiError, fromCloudflareError } from "../errors";
import { addressEmail, domainOf, parseAddress } from "./address";
import { resolveAttachments } from "./attachments";
import { recordEvent, type EmailRow } from "./events";
import { htmlToText } from "./html-to-text";
import { renderMergeTags, type PropertyValue } from "./merge";
import { parseSchedule, sendEmailSchema, type SendEmailInput } from "./schema";
import { getPublicUrl } from "./public-url";
import { injectTracking } from "./tracking";
import { emailWentOut, retryAsync } from "./send-reliability";
import { json, now, sha256Hex, toArray } from "./util";

export interface SendContext {
  apiKeyId: string | null;
  baseUrl: string | null; // public URL used for tracking links
  idempotencyKey?: string | null;
  broadcastId?: string | null;
  /** Domain id an API key is scoped to (api_keys.domain_id); the From domain must match. */
  domainId?: string | null;
  /** Orangepost's own mail (pause alerts, setup and settings test sends): exempt from HARD_SUSPEND. */
  system?: boolean;
}

/** What createEmailDetailed did with the request. */
export type SendOutcome = "sent" | "scheduled" | "suppressed" | "topic_blocked" | "duplicate";

/**
 * Thrown before anything is stored when a broadcast send would exceed the From domain's warmup cap
 * for today (domain ledger, FEATURE_PLAN §4.5). processBroadcasts releases the claim and stops for today.
 */
export class DeferError extends Error {
  constructor(
    public domain: string,
    public cap: number,
  ) {
    super(`Domain ${domain} reached today's warmup cap of ${cap}`);
    this.name = "DeferError";
  }
}

const ADDRESS_RE = /^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+\.[^\s@<>"(),;:]+$/;
const REQUIRED_FIELDS = ["from", "to", "subject"] as const;

/** Resend-style 422 for an address that is not `email@example.com` or `Name <email@example.com>`. */
function checkAddresses(field: string, value: string | string[] | undefined) {
  for (const a of toArray(value)) {
    if (!ADDRESS_RE.test(addressEmail(a).trim()))
      throw new ApiError(
        422,
        "validation_error",
        `Invalid \`${field}\` field. The email address needs to follow the \`email@example.com\` or \`Name <email@example.com>\` format.`,
      );
  }
}

/** Collapse CR/LF, tabs and other control characters (header-unsafe) into single spaces. */
export const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, " ");

export function validate(body: unknown): SendEmailInput {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const raw = body as Record<string, unknown>;
    for (const f of REQUIRED_FIELDS)
      if (raw[f] === undefined || raw[f] === null) throw new ApiError(422, "missing_required_field", `Missing \`${f}\` field.`);
  }
  const parsed = sendEmailSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const path = issue.path.join(".");
    if (path && /received undefined/i.test(issue.message)) throw new ApiError(422, "missing_required_field", `Missing \`${path}\` field.`);
    throw new ApiError(422, "validation_error", path ? `${path}: ${issue.message}` : issue.message);
  }
  let input = parsed.data;
  checkAddresses("from", input.from);
  checkAddresses("to", input.to);
  checkAddresses("cc", input.cc);
  checkAddresses("bcc", input.bcc);
  const replyTo = input.reply_to ?? input.replyTo;
  checkAddresses("reply_to", replyTo);
  // Cloudflare Email Service takes a single Reply-To; refuse rather than silently drop the rest.
  if (toArray(replyTo).length > 1)
    throw new ApiError(422, "validation_error", "Only one `reply_to` address is supported (Cloudflare Email Service sends a single Reply-To)");
  const count = toArray(input.to).length + toArray(input.cc).length + toArray(input.bcc).length;
  if (count > 50) throw new ApiError(422, "validation_error", "A maximum of 50 recipients (to + cc + bcc) is allowed");
  // A subject is one header line: newlines from merged contact data must never reach EMAIL.send.
  const subject = oneLine(input.subject);
  if (!subject.trim()) throw new ApiError(422, "validation_error", "subject: Too small: expected string to have >=1 characters");
  if (subject !== input.subject) input = { ...input, subject };
  return input;
}

/**
 * HARD_SUSPEND=true and the account health level is Suspended: refuse transactional sends (not broadcasts, which the
 * launch gate and the cron pause already cover, and not Orangepost's own `system` mail such as pause alerts).
 */
async function assertNotHardSuspended(env: Env, ctx: SendContext): Promise<void> {
  if (env.HARD_SUSPEND !== "true" || ctx.system || ctx.broadcastId) return;
  let level: string | null = null;
  try {
    level = (await env.DB.prepare("SELECT level FROM health_snapshots WHERE scope = 'account' ORDER BY day DESC LIMIT 1").first<{ level: string }>())?.level ?? null;
  } catch {
    return; // health tables not migrated: nothing to enforce
  }
  if (level === "suspended")
    throw new ApiError(403, "account_suspended", "Sending is suspended: account health is Suspended (HARD_SUSPEND is on). Review bounce and complaint rates, then set HARD_SUSPEND to false to send again.");
}

const getEmail = (env: Env, id: string) => env.DB.prepare("SELECT * FROM emails WHERE id = ?").bind(id).first<EmailRow>();
const lower = (a: string) => addressEmail(a).trim().toLowerCase();

/** Plain-text part from HTML; never throws (an html-to-text failure just means no generated text). */
function safeHtmlToText(html: string): string | undefined {
  try {
    const t = htmlToText(html);
    return t && t.trim() ? t : undefined;
  } catch (e) {
    console.warn("htmlToText failed", e instanceof Error ? e.message : e);
    return undefined;
  }
}

// ---------------------------------------------------------------- templates (P1)

interface TemplateRef {
  id: string;
  variables?: Record<string, PropertyValue>;
}

/**
 * `template: {id, variables}` → merge the published version into the body. Forbidden together with html/text.
 * `from`, `subject` and `reply_to` in the body override the template's. A variable with no value and no
 * fallback is a `422 validation_error`.
 */
async function applyTemplate(env: Env, raw: Record<string, unknown>): Promise<{ body: Record<string, unknown>; templateId: string | null }> {
  const ref = raw.template as TemplateRef | undefined;
  if (ref === undefined || ref === null) return { body: raw, templateId: null };
  if (typeof ref !== "object" || typeof ref.id !== "string" || !ref.id)
    throw new ApiError(422, "validation_error", "template.id is required");
  if (raw.html !== undefined || raw.text !== undefined)
    throw new ApiError(422, "validation_error", "`template` cannot be combined with `html` or `text`");

  const t = await env.DB.prepare("SELECT id, status, current_version_id FROM templates WHERE id = ? OR alias = ? LIMIT 1")
    .bind(ref.id, ref.id)
    .first<{ id: string; status: string; current_version_id: string | null }>();
  if (!t) throw new ApiError(404, "not_found", "Template not found");
  if (t.status !== "published" || !t.current_version_id)
    throw new ApiError(422, "validation_error", "Template is not published");
  const v = await env.DB.prepare("SELECT subject, from_addr, reply_to, html, text, variables FROM template_versions WHERE id = ?")
    .bind(t.current_version_id)
    .first<{ subject: string | null; from_addr: string | null; reply_to: string | null; html: string; text: string | null; variables: string | null }>();
  if (!v) throw new ApiError(422, "validation_error", "Template has no published version");

  const defs = json<{ key: string; fallback_value?: PropertyValue }[]>(v.variables, []);
  const given = ref.variables && typeof ref.variables === "object" ? ref.variables : {};
  const vars: Record<string, PropertyValue> = {};
  for (const d of defs) vars[d.key] = given[d.key] ?? d.fallback_value ?? null;
  for (const [k, val] of Object.entries(given)) if (!(k in vars)) vars[k] = val;
  for (const d of defs) {
    const val = vars[d.key];
    if (val === null || val === undefined || String(val) === "")
      throw new ApiError(422, "validation_error", `Missing value for template variable "${d.key}"`);
  }

  const to = toArray(raw.to as string | string[] | undefined)[0] ?? "";
  const mv = { email: to ? lower(to) : "", unsubscribe_url: "" };
  const render = (s: string, html = false) => renderMergeTags(s, mv, { html, vars });
  const body: Record<string, unknown> = { ...raw };
  delete body.template;
  body.html = render(v.html, true);
  if (v.text) body.text = render(v.text);
  if (body.subject === undefined && v.subject) body.subject = render(v.subject);
  if (body.from === undefined && v.from_addr) body.from = v.from_addr;
  if (body.reply_to === undefined && body.replyTo === undefined && v.reply_to) body.reply_to = json<string[]>(v.reply_to, []);
  return { body, templateId: t.id };
}

// ---------------------------------------------------------------- suppressions + topics

/** Suppression rows for the given addresses (lower-cased), one IN (...) query. */
export async function suppressedSet(env: Env, emails: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const uniq = [...new Set(emails.map((e) => e.toLowerCase()))];
  for (let i = 0; i < uniq.length; i += 90) {
    const slice = uniq.slice(i, i + 90);
    const { results } = await env.DB.prepare(
      `SELECT email, COALESCE(origin, reason) AS origin FROM suppressions WHERE email IN (${slice.map(() => "?").join(",")})`,
    )
      .bind(...slice)
      .all<{ email: string; origin: string }>();
    for (const r of results) out.set(r.email, r.origin);
  }
  return out;
}

/**
 * Drop suppressed addresses (§4.5). If every `to` is suppressed, cc/bcc are dropped too (AutoSend rule).
 * Returns the remaining input, or null when nothing remains.
 */
async function applySuppressions(env: Env, input: SendEmailInput): Promise<{ input: SendEmailInput | null; suppressed: string[] }> {
  const to = toArray(input.to);
  const cc = toArray(input.cc);
  const bcc = toArray(input.bcc);
  const hits = await suppressedSet(env, [...to, ...cc, ...bcc].map(lower));
  if (!hits.size) return { input, suppressed: [] };
  const keep = (list: string[]) => list.filter((a) => !hits.has(lower(a)));
  const toLeft = keep(to);
  const suppressed = [...hits.keys()];
  if (!toLeft.length) return { input: null, suppressed };
  const ccLeft = keep(cc);
  const bccLeft = keep(bcc);
  return {
    input: {
      ...input,
      to: toLeft,
      cc: ccLeft.length ? ccLeft : undefined,
      bcc: bccLeft.length ? bccLeft : undefined,
    },
    suppressed,
  };
}

/**
 * Topic-scoped transactional sends (resend-features §4.7): an opted-in contact receives it, an opted-out one
 * does not, a non-contact receives it only when the topic default is opt_in. Returns the allowed `to` list.
 */
async function topicAllowed(env: Env, topicId: string, to: string[]): Promise<string[]> {
  const topic = await env.DB.prepare("SELECT default_subscription FROM topics WHERE id = ?").bind(topicId).first<{ default_subscription: string }>();
  if (!topic) throw new ApiError(422, "validation_error", "topic_id not found");
  const allowed: string[] = [];
  for (const addr of to) {
    const row = await env.DB.prepare(
      `SELECT c.unsubscribed, ct.subscription FROM contacts c
         LEFT JOIN contact_topics ct ON ct.contact_id = c.id AND ct.topic_id = ?
        WHERE c.email = ?`,
    )
      .bind(topicId, lower(addr))
      .first<{ unsubscribed: number; subscription: string | null }>();
    const ok = row
      ? !row.unsubscribed && (row.subscription ? row.subscription === "opt_in" : topic.default_subscription === "opt_in")
      : topic.default_subscription === "opt_in";
    if (ok) allowed.push(addr);
  }
  return allowed;
}

// ---------------------------------------------------------------- domain ledger (P1)

const ymdUtc = () => new Date().toISOString().slice(0, 10);

/**
 * Count one send against the From domain's daily ledger (`domain_usage`) and enforce its warmup cap.
 * Broadcast sends over the cap → DeferError (nothing counted). Transactional sends follow the domain's
 * `transactional_policy`: enforce → 429, warn → send + console.warn, bypass → send.
 * Silently does nothing before migration 0007.
 */
async function reserveDomainQuota(env: Env, from: string, marketing: boolean): Promise<void> {
  const domain = domainOf(from);
  if (!domain) return;
  let sent: number;
  try {
    const row = await env.DB.prepare(
      `INSERT INTO domain_usage (domain, day, sent, marketing) VALUES (?, ?, 1, ?)
       ON CONFLICT(domain, day) DO UPDATE SET sent = sent + 1, marketing = marketing + excluded.marketing
       RETURNING sent`,
    )
      .bind(domain, ymdUtc(), marketing ? 1 : 0)
      .first<{ sent: number }>();
    sent = row?.sent ?? 0;
  } catch {
    return; // ledger tables not migrated
  }
  let cap: { cap_today: number; policy: string } | null = null;
  try {
    cap = await env.DB.prepare(
      `SELECT w.cap_today, d.transactional_policy AS policy FROM domains d JOIN domain_warmup w ON w.domain_id = d.id
        WHERE d.name = ? AND w.ended_at IS NULL`,
    )
      .bind(domain)
      .first<{ cap_today: number; policy: string }>();
  } catch {
    cap = null;
  }
  if (!cap || sent <= cap.cap_today) return;

  const release = () =>
    env.DB.prepare(
      "UPDATE domain_usage SET sent = MAX(0, sent - 1), marketing = MAX(0, marketing - ?) WHERE domain = ? AND day = ?",
    )
      .bind(marketing ? 1 : 0, domain, ymdUtc())
      .run();
  if (marketing) {
    await release();
    throw new DeferError(domain, cap.cap_today);
  }
  if (cap.policy === "enforce") {
    await release();
    throw new ApiError(429, "daily_quota_exceeded", `Domain ${domain} reached today's warmup cap of ${cap.cap_today}`);
  }
  if (cap.policy !== "bypass") console.warn(`domain ${domain} is over its warmup cap (${sent}/${cap.cap_today}); transactional send allowed (warn)`);
}

// ---------------------------------------------------------------- createEmail

/** Validate, store and either send now or schedule. Returns the Orangepost email id (Resend shape). */
export async function createEmail(env: Env, body: unknown, ctx: SendContext): Promise<{ id: string }> {
  const { id } = await createEmailDetailed(env, body, ctx);
  return { id };
}

/** Result of the validation phase: either an idempotent replay, or everything commitEmail needs. */
export type PreparedEmail =
  | { kind: "duplicate"; id: string; outcome: "duplicate" | "suppressed" }
  | {
      kind: "new";
      input: SendEmailInput;
      key: string | null;
      idemHash: string | null;
      templateId: string | null;
      topicId: string | null;
      scheduledAt: string | null;
      /** Broadcast retry: the earlier row for this key never went out, so it is re-delivered in place. */
      reuseId: string | null;
    };

/**
 * Phase 1 of a send, with no side effects: idempotency lookup → template → validate → domain scope → text part →
 * schedule → topic exists. Throws ApiError on any invalid input. POST /emails/batch runs it for every item first.
 */
export async function prepareEmail(env: Env, body: unknown, ctx: SendContext): Promise<PreparedEmail> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(422, "validation_error", "Request body must be a JSON object");
  await assertNotHardSuspended(env, ctx);
  const raw = body as Record<string, unknown>;

  // Idempotency (Resend: key 1-256 chars, same key + different payload → 409, 24 h; the cron expires keys).
  let idemHash: string | null = null;
  let reuseId: string | null = null;
  const key = ctx.idempotencyKey ?? null;
  if (key !== null && key !== undefined) {
    if (key.length < 1 || key.length > 256)
      throw new ApiError(400, "invalid_idempotency_key", "The key must be between 1-256 chars");
    idemHash = await sha256Hex(JSON.stringify(body));
    const existing = await env.DB.prepare("SELECT id, idempotency_hash, message_id, sent_at, status, attempted_at, error FROM emails WHERE idempotency_key = ?")
      .bind(key)
      .first<{ id: string; idempotency_hash: string | null; message_id: string | null; sent_at: string | null; status: string; attempted_at: string | null; error: string | null }>();
    if (existing) {
      if (ctx.broadcastId) {
        // Broadcast keys (bc:{id}:{email}) dedupe reaped/retried sends; their content may legitimately differ.
        // Only a row that actually went out is a duplicate: a failed or interrupted attempt is sent again.
        // (emailWentOut is the same test the stuck-recipient reaper uses.)
        if (emailWentOut(existing)) return { kind: "duplicate", id: existing.id, outcome: "duplicate" };
        if (existing.status === "suppressed") return { kind: "duplicate", id: existing.id, outcome: "suppressed" };
        reuseId = existing.id;
      } else {
        if (existing.idempotency_hash && existing.idempotency_hash !== idemHash)
          throw new ApiError(409, "invalid_idempotent_request", "Same idempotency key used with a different request payload");
        return { kind: "duplicate", id: existing.id, outcome: "duplicate" };
      }
    }
  }

  const { body: merged, templateId } = await applyTemplate(env, raw);
  let input = validate(merged);
  if (ctx.domainId) {
    const scoped = await env.DB.prepare("SELECT name FROM domains WHERE id = ?").bind(ctx.domainId).first<{ name: string }>();
    if (!scoped || domainOf(input.from) !== scoped.name.toLowerCase())
      throw new ApiError(403, "validation_error", `This API key can only send from ${scoped?.name ?? "its domain"}`);
  }
  const topicId = typeof raw.topic_id === "string" && raw.topic_id ? raw.topic_id : null;
  if (topicId) {
    const topic = await env.DB.prepare("SELECT id FROM topics WHERE id = ?").bind(topicId).first<{ id: string }>();
    if (!topic) throw new ApiError(422, "validation_error", "topic_id not found");
  }

  // Plain-text part from HTML when omitted; `text: ""` opts out.
  if (input.text === undefined && input.html) {
    const generated = safeHtmlToText(input.html);
    if (generated) input = { ...input, text: generated };
  } else if (input.text === "") {
    const { text: _drop, ...rest } = input;
    void _drop;
    input = rest as SendEmailInput;
  }

  const scheduleInput = input.scheduled_at ?? input.scheduledAt;
  let scheduledAt: string | null = null;
  if (scheduleInput) {
    scheduledAt = parseSchedule(scheduleInput);
    if (!scheduledAt) throw new ApiError(422, "validation_error", "scheduled_at must be ISO 8601 or like 'in 10 minutes'");
    if (Date.parse(scheduledAt) > Date.now() + 30 * 86_400_000)
      throw new ApiError(422, "validation_error", "scheduled_at can be at most 30 days in the future");
    if (Date.parse(scheduledAt) <= Date.now() + 30_000) scheduledAt = null; // send now
  }
  return { kind: "new", input, key, idemHash, templateId, topicId, scheduledAt, reuseId };
}

/**
 * createEmail plus what happened. Order: idempotency → template → validate → topic → suppressions →
 * domain ledger → insert → deliver. Suppressed sends return 200 `{id}` with status `suppressed` (Resend).
 */
export async function createEmailDetailed(
  env: Env,
  body: unknown,
  ctx: SendContext,
): Promise<{ id: string; outcome: SendOutcome; suppressed?: string[] }> {
  return commitEmail(env, await prepareEmail(env, body, ctx), ctx);
}

/** Phase 2: topic + suppressions → domain ledger → insert (or re-use) → deliver or schedule. */
export async function commitEmail(
  env: Env,
  prepared: PreparedEmail,
  ctx: SendContext,
): Promise<{ id: string; outcome: SendOutcome; suppressed?: string[] }> {
  if (prepared.kind === "duplicate") return { id: prepared.id, outcome: prepared.outcome };
  let input = prepared.input;
  const { key, idemHash, templateId, topicId, scheduledAt, reuseId } = prepared;
  const isScheduled = scheduledAt !== null;

  let outcome: SendOutcome = isScheduled ? "scheduled" : "sent";
  let blockedReason: string | null = null;
  let suppressedList: string[] = [];

  if (topicId) {
    const allowed = await topicAllowed(env, topicId, toArray(input.to));
    if (!allowed.length) {
      outcome = "topic_blocked";
      blockedReason = "Recipient is not subscribed to this topic";
    } else input = { ...input, to: allowed };
  }
  if (outcome !== "topic_blocked") {
    const s = await applySuppressions(env, input);
    suppressedList = s.suppressed;
    if (!s.input) outcome = "suppressed";
    else input = s.input;
  }

  if (outcome === "sent") await reserveDomainQuota(env, input.from, Boolean(ctx.broadcastId));

  const id = reuseId ?? crypto.randomUUID();
  const ts = now();
  const replyTo = input.reply_to ?? input.replyTo;
  const status = outcome === "suppressed" ? "suppressed" : outcome === "topic_blocked" ? "failed" : isScheduled ? "scheduled" : "queued";
  const values = [
    input.from,
    JSON.stringify(toArray(input.to)),
    input.cc ? JSON.stringify(toArray(input.cc)) : null,
    input.bcc ? JSON.stringify(toArray(input.bcc)) : null,
    replyTo ? JSON.stringify(toArray(replyTo)) : null,
    input.subject, input.html ?? null, input.text ?? null,
    input.tags ? JSON.stringify(input.tags) : null,
    input.attachments ? JSON.stringify(input.attachments.map((a) => ({ filename: a.filename ?? null }))) : null,
    status === "scheduled" ? JSON.stringify(input) : null,
    status, status, scheduledAt,
  ];
  if (reuseId) {
    // Re-deliver the earlier attempt's row (it never got a message_id): same id, fresh content and status.
    const res = await env.DB.prepare(
      `UPDATE emails SET from_addr = ?, to_addrs = ?, cc = ?, bcc = ?, reply_to = ?, subject = ?, html = ?, text = ?, tags = ?,
         attachments = ?, payload = ?, status = ?, last_event = ?, scheduled_at = ?, idempotency_hash = ?, error = NULL, attempted_at = NULL
       WHERE id = ? AND message_id IS NULL AND sent_at IS NULL AND (attempted_at IS NULL OR error IS NOT NULL)`,
    )
      .bind(...values, idemHash, reuseId)
      .run();
    if (!res.meta.changes) return { id: reuseId, outcome: "duplicate" };
  } else {
    try {
      await env.DB.prepare(
        `INSERT INTO emails (id, api_key_id, idempotency_key, idempotency_hash, from_addr, to_addrs, cc, bcc, reply_to, subject, html, text, tags,
           attachments, payload, status, last_event, scheduled_at, created_at, broadcast_id, template_id, topic_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(id, ctx.apiKeyId, key, idemHash, ...values, ts, ctx.broadcastId ?? null, templateId, topicId)
        .run();
    } catch (e) {
      // Two concurrent requests with the same idempotency key: the loser returns the winner's id.
      if (key && /UNIQUE/i.test(String(e))) {
        const existing = await env.DB.prepare("SELECT id FROM emails WHERE idempotency_key = ?").bind(key).first<{ id: string }>();
        if (existing) return { id: existing.id, outcome: "duplicate" };
      }
      throw e;
    }
  }

  const row = (await getEmail(env, id))!;
  if (outcome === "suppressed") {
    await recordEvent(env, row, "email.suppressed", {
      data: {
        suppressed: {
          type: "OnAccountSuppressionList",
          message: `Not sent: ${suppressedList.join(", ")} ${suppressedList.length === 1 ? "is" : "are"} on the suppression list`,
        },
      },
    });
    return { id, outcome, suppressed: suppressedList };
  }
  if (outcome === "topic_blocked") {
    await env.DB.prepare("UPDATE emails SET error = ? WHERE id = ?").bind(blockedReason, id).run();
    await recordEvent(env, row, "email.failed", { data: { failed: { reason: blockedReason } } });
    return { id, outcome };
  }
  if (isScheduled) {
    await recordEvent(env, row, "email.scheduled", { data: { scheduled_at: scheduledAt } });
    return { id, outcome, suppressed: suppressedList };
  }
  await deliver(env, row, input, ctx.baseUrl);
  return { id, outcome, suppressed: suppressedList };
}

/** Hand an email to Cloudflare Email Service and record the result. Throws ApiError on failure. */
export async function deliver(env: Env, row: EmailRow, input: SendEmailInput, baseUrl: string | null): Promise<void> {
  let result: { messageId: string };
  let meta: unknown[] = [];
  try {
    const resolved = await resolveAttachments(input.attachments);
    meta = resolved.meta;
    let html = input.html;
    // Per-domain tracking overrides the global TRACK_OPENS / TRACK_CLICKS default (see lib/tracking-flags.ts).
    const { opens, clicks } = await effectiveTracking(env, row.from_addr);
    if (html && baseUrl && (opens || clicks)) {
      html = await injectTracking(html, { emailId: row.id, baseUrl, keySource: env, opens, clicks });
    }

    const replyTo = toArray(input.reply_to ?? input.replyTo);
    const message: CfEmailMessage = {
      from: parseAddress(input.from),
      to: toArray(input.to).map(parseAddress),
      subject: oneLine(input.subject),
      ...(input.cc ? { cc: toArray(input.cc).map(parseAddress) } : {}),
      ...(input.bcc ? { bcc: toArray(input.bcc).map(parseAddress) } : {}),
      ...(replyTo[0] ? { replyTo: parseAddress(replyTo[0]) } : {}),
      ...(html !== undefined ? { html } : {}),
      ...(input.text ? { text: input.text } : {}),
      ...(resolved.attachments.length ? { attachments: resolved.attachments } : {}),
      ...(input.headers ? { headers: input.headers } : {}),
    };

    // Record the attempt BEFORE calling the provider. If everything after the send fails (database outage), the row
    // still shows it was attempted with no error, and emailWentOut / the reaper treat it as sent. The price: a crash
    // between this write and the provider call skips that one recipient. One missing email beats a duplicate.
    await env.DB.prepare("UPDATE emails SET attempted_at = ? WHERE id = ?").bind(now(), row.id).run();
    result = await env.EMAIL.send(message);
  } catch (e) {
    const err = e instanceof ApiError ? e : fromCloudflareError(e);
    // A recorded provider error clears the attempt marker: this one did not go out and may be tried again.
    await env.DB.prepare("UPDATE emails SET error = ?, payload = NULL, attempted_at = NULL WHERE id = ?").bind(`${err.name}: ${err.message}`, row.id).run();
    await recordEvent(env, row, "email.failed", { data: { failed: { reason: err.message } } });
    throw err;
  }
  // The message is out: a bookkeeping error past this point must never surface as a (retryable) send error, or the
  // caller would send it again. Retry the write; if it still fails, log it and report success.
  try {
    await retryAsync(() =>
      env.DB.prepare("UPDATE emails SET message_id = ?, sent_at = ?, payload = NULL, attachments = ?, error = NULL WHERE id = ?")
        .bind(result.messageId, now(), meta.length ? JSON.stringify(meta) : null, row.id)
        .run(),
    );
  } catch (e) {
    console.error("email accepted by the provider but message_id/sent_at could not be stored", row.id, result.messageId, e);
    return;
  }
  try {
    await recordEvent(env, { ...row, message_id: result.messageId }, "email.sent");
  } catch (e) {
    console.error("recording email.sent failed", row.id, e);
  }
}

/** Cron: send scheduled emails that are due. Suppressions are re-checked at send time. */
export async function sendDueEmails(env: Env): Promise<number> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM emails WHERE status = 'scheduled' AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 100",
  )
    .bind(now())
    .all<EmailRow>();
  let sent = 0;
  for (const row of results) {
    // Claim the row so overlapping cron runs don't double-send.
    const claim = await env.DB.prepare("UPDATE emails SET status = 'queued', last_event = 'queued' WHERE id = ? AND status = 'scheduled'").bind(row.id).run();
    if (!claim.meta.changes || !row.payload) continue;
    try {
      const s = await applySuppressions(env, JSON.parse(row.payload) as SendEmailInput);
      if (!s.input) {
        await env.DB.prepare("UPDATE emails SET payload = NULL WHERE id = ?").bind(row.id).run();
        await recordEvent(env, row, "email.suppressed", {
          data: { suppressed: { type: "OnAccountSuppressionList", message: `Not sent: ${s.suppressed.join(", ")} on the suppression list` } },
        });
        continue;
      }
      await reserveDomainQuota(env, s.input.from, Boolean(row.broadcast_id));
      await deliver(env, row, s.input, await getPublicUrl(env));
      sent++;
    } catch (e) {
      if (e instanceof DeferError || (e instanceof ApiError && e.name === "daily_quota_exceeded")) {
        // Over the domain cap: put it back and try again tomorrow-ish (next tick re-checks).
        await env.DB.prepare("UPDATE emails SET status = 'scheduled', last_event = 'scheduled', scheduled_at = ? WHERE id = ?")
          .bind(new Date(Date.now() + 3_600_000).toISOString(), row.id)
          .run();
        continue;
      }
      console.error("scheduled send failed", row.id, e);
    }
  }
  return sent;
}
