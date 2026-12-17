import type { Env } from "../env";
import { ApiError } from "../errors";
import { loadPropertyDefs } from "./contacts";
import { emitWebhook } from "./events";
import { buildFooter, composeMessage, hasUnsubscribeTag } from "./footer";
import { renderMergeTags, type MergeVars, type PropertyValue } from "./merge";
import { getPublicUrl } from "./public-url";
import { loadSegmentsMember } from "./segment-filter";
import { DEFAULT_DAY_GAP_HOURS, localDate, plannedForDay, projectRamp, type DomainCaps, type RampConfig, type RampProjection, type ScheduleItem } from "./ramp";
import { bounceSeen, evaluateAll, hardStopAcknowledged, pendingHardStop, rates, SEVERE_HEALTH, unacknowledged, type AckCounts, type PauseKind, type SafetyVerdict, type ThresholdPreset } from "./safety";
import { sendPauseAlert } from "./alerts";
import { blockingChecks, runPreflightFor } from "./preflight";
import { createEmailDetailed, DeferError, oneLine, suppressedSet } from "./send";
import { circuitBreakerDecision, countsTowardBreaker, decideRetry, OUTAGE_PAUSE_MS, OUTAGE_RUN, retryAsync, type CircuitDecision } from "./send-reliability";
import { buildUnsubscribeUrl, type UnsubPayload } from "./unsubscribe";
import { editorJsonOut } from "./editor-json";
import { json, now, toArray } from "./util";
import { addressEmail, domainOf } from "./address";

// ============================================================================ types

export type BroadcastState = "draft" | "scheduled" | "running" | "paused" | "completed" | "canceled" | "aborted";
export const BROADCAST_STATES: BroadcastState[] = ["draft", "scheduled", "running", "paused", "completed", "canceled", "aborted"];
export type ResendBroadcastStatus = "draft" | "scheduled" | "queued" | "sent" | "canceled";

export interface BroadcastRow {
  id: string;
  audience_id: string;
  segment_id: string | null;
  /** JSON array when the broadcast targets more than one segment (0016). */
  segment_ids?: string | null;
  topic_id: string | null;
  name: string;
  from_addr: string;
  reply_to: string | null;
  subject: string;
  preview_text: string | null;
  html: string | null;
  text: string | null;
  template_id: string | null;
  template_variables: string | null;
  /** Visual editor document (JSON string). Migration 0009. */
  editor_json?: string | null;
  status: BroadcastState;
  scheduled_at: string | null;
  sent_at: string | null;
  warmup_schedule: string | null;
  daily_cap: number | null;
  ramp_mode: "none" | "flat" | "multiplier" | "schedule";
  ramp_start: number | null;
  ramp_multiplier: number | null;
  pacing_seconds: number;
  threshold_preset: ThresholdPreset;
  max_bounce_rate: number;
  max_complaint_rate: number;
  min_sample: number;
  pause_on_complaint: number;
  /** Pause on the first hard bounce until a resume acknowledged one. Migration 0010. */
  pause_on_bounce: number;
  /** Minimum hours between a ramp day finishing and the next starting, 0-48. Migration 0010. */
  day_gap_hours: number;
  hourly_cap: number | null;
  window_start: string | null;
  window_end: string | null;
  window_tz: string | null;
  ramp_day: number;
  ramp_day_sent: number;
  ramp_day_done_at: string | null;
  sent_today: number;
  sent_today_date: string | null;
  sent_this_hour: number;
  sent_this_hour_key: string | null;
  next_batch_at: string | null;
  /** Recipients that failed in a row since the last success (circuit breaker). Migration 0011. */
  consecutive_failures?: number;
  /** Provider outage / rate limit back-off: no sending before this instant. Migration 0011. */
  retry_after?: string | null;
  /** Domain warmup cap reached: skip until this instant (next UTC ledger day). Migration 0008. */
  defer_until?: string | null;
  total_recipients: number;
  sent_count: number;
  failed_count: number;
  skipped_count: number;
  delivered_count: number;
  bounced_count: number;
  soft_bounced_count: number;
  complained_count: number;
  opened_count: number;
  clicked_count: number;
  unsubscribed_count: number;
  pause_reason: string | null;
  pause_kind: PauseKind | null;
  pause_meta: string | null;
  paused_at: string | null;
  last_sent_at: string | null;
  last_test_at: string | null;
  content_updated_at: string | null;
  created_via: "api" | "dashboard";
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RecipientRow {
  id: string;
  broadcast_id: string;
  contact_id: string | null;
  email: string;
  first_name: string | null;
  last_name: string | null;
  priority: number;
  properties: string | null;
  status: string;
  /** Retryable send errors so far (migration 0011). */
  attempts: number;
  /** 1 once the circuit breaker put this recipient back to pending (migration 0015). */
  breaker_requeued: number;
}

const DAY_MS = 86_400_000;
export const SEND_NOW_BUFFER_MS = 120_000;
export const AUTO_CANCEL_AFTER_MS = 14 * DAY_MS;
const REAP_AFTER_MS = 10 * 60_000;
const STALL_AFTER_MS = 30 * 60_000;
const STALL_MIN_SENT = 50;
/**
 * Minimum time between a ramp day finishing and the next one starting, so its bounces/complaints can arrive.
 * Per broadcast (`day_gap_hours`, Settings > Broadcast defaults); 8 h when unset.
 */
export function dayGapMs(b: Pick<BroadcastRow, "day_gap_hours">): number {
  const h = Number(b.day_gap_hours);
  return (Number.isFinite(h) && h >= 0 ? h : DEFAULT_DAY_GAP_HOURS) * 3_600_000;
}
const MAX_PER_TICK = 20;
const MAX_BROADCASTS_PER_TICK = 10;
const TEST_LIMIT_PER_DAY = 50;
/** Cloudflare event types that prove the events queue is wired (email.failed is also written locally on a send error). */
export const CF_EVENT_TYPES = ["email.delivered", "email.delivery_delayed", "email.bounced", "email.complained", "email.suppressed"];

export const getBroadcast = (env: Env, id: string) => env.DB.prepare("SELECT * FROM broadcasts WHERE id = ?").bind(id).first<BroadcastRow>();

export async function requireBroadcast(env: Env, id: string): Promise<BroadcastRow> {
  const b = await getBroadcast(env, id);
  if (!b) throw new ApiError(404, "not_found", "Broadcast not found");
  return b;
}

// ============================================================================ time + window helpers

export function safeTz(tz: string | null | undefined): string {
  if (!tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function zonedParts(date: Date, tz: string): { ymd: string; minutes: number } {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    dtfCache.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  const hour = Number(p.hour) % 24;
  return { ymd: `${p.year}-${p.month}-${p.day}`, minutes: hour * 60 + Number(p.minute) };
}

/** UTC offset of `tz` at `date`, in ms (local wall clock as UTC − instant). */
function tzOffsetMs(date: Date, tz: string): number {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The instant at local wall-clock `ymd` + `minutes` in `tz`. */
export function zonedToUtc(ymd: string, minutes: number, tz: string): Date {
  const guess = Date.parse(`${ymd}T00:00:00Z`) + minutes * 60_000;
  const off1 = tzOffsetMs(new Date(guess), tz);
  let t = guess - off1;
  const off2 = tzOffsetMs(new Date(t), tz);
  if (off2 !== off1) t = guess - off2;
  return new Date(t);
}

const addDaysYmd = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

export const parseHM = (s: string | null | undefined): number | null => {
  const m = s?.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

interface WindowCfg {
  tz: string;
  start: number; // minutes
  end: number; // minutes; 1440 = midnight
}

function windowOf(b: Pick<BroadcastRow, "window_start" | "window_end" | "window_tz">): WindowCfg {
  const tz = safeTz(b.window_tz);
  const s = parseHM(b.window_start);
  const e = parseHM(b.window_end);
  if (s === null || e === null || e <= s) return { tz, start: 0, end: 1440 };
  return { tz, start: s, end: e };
}

/** True when the broadcast restricts sending to a daily window (otherwise it can send around the clock). */
export function hasSendWindow(b: Pick<BroadcastRow, "window_start" | "window_end" | "window_tz">): boolean {
  const w = windowOf(b);
  return w.start > 0 || w.end < 1440;
}

/**
 * `afterYmd` for nextSendTime when picking the next ramp day: with a send window the next day starts on a later local
 * date (day N+1 never opens the same afternoon); with no window it starts exactly when the gap has elapsed, not at
 * the next midnight (a 0 h gap keeps the later-date rule, or days would merge). Mirrors rampClock.next in lib/ramp.ts, which the projection uses.
 */
export const laterDateOnly = (b: Pick<BroadcastRow, "window_start" | "window_end" | "window_tz" | "day_gap_hours">, ymd: string): string | null =>
  hasSendWindow(b) || dayGapMs(b) === 0 ? ymd : null; // a 0 h gap with no window would merge days: keep the later-date rule

export function inWindow(b: Pick<BroadcastRow, "window_start" | "window_end" | "window_tz">, at: Date): boolean {
  const w = windowOf(b);
  const { minutes } = zonedParts(at, w.tz);
  return minutes >= w.start && minutes < w.end;
}

/**
 * Earliest instant ≥ `at` inside the send window, on a local date strictly later than `afterYmd` when given.
 * Returns `at` itself when `at` is already inside an allowed window.
 */
export function nextSendTime(b: Pick<BroadcastRow, "window_start" | "window_end" | "window_tz">, at: Date, afterYmd?: string | null): Date {
  const w = windowOf(b);
  const today = zonedParts(at, w.tz).ymd;
  for (let d = 0; d < 400; d++) {
    const ymd = addDaysYmd(today, d);
    if (afterYmd && ymd <= afterYmd) continue;
    const open = zonedToUtc(ymd, w.start, w.tz);
    const close = w.end >= 1440 ? zonedToUtc(addDaysYmd(ymd, 1), 0, w.tz) : zonedToUtc(ymd, w.end, w.tz);
    if (at < open) return open;
    if (at < close) return at;
  }
  return new Date(at.getTime() + DAY_MS);
}

// ============================================================================ serialization

export function resendStatus(state: BroadcastState): ResendBroadcastStatus {
  switch (state) {
    case "draft":
      return "draft";
    case "scheduled":
      return "scheduled";
    case "running":
    case "paused":
      return "queued";
    case "completed":
      return "sent";
    default:
      return "canceled";
  }
}

export function rampConfigOf(b: Pick<BroadcastRow, "ramp_mode" | "warmup_schedule" | "daily_cap" | "ramp_start" | "ramp_multiplier">): RampConfig {
  switch (b.ramp_mode) {
    case "flat":
      return { mode: "flat", daily_cap: b.daily_cap };
    case "multiplier":
      return { mode: "multiplier", start: b.ramp_start, multiplier: b.ramp_multiplier };
    case "schedule":
      return { mode: "schedule", schedule: json<ScheduleItem[] | null>(b.warmup_schedule, null) };
    default:
      return { mode: "none" };
  }
}

/** Volume allowed on the current (0-based) ramp day; Infinity for mode none or a "rest" day. */
export function dayCapOf(b: BroadcastRow): number {
  return plannedForDay(rampConfigOf(b), b.ramp_day + 1);
}

/** Planned volume of the current ramp day, or null when unbounded. */
export function currentDailyCap(b: BroadcastRow): number | null {
  const cap = dayCapOf(b);
  return Number.isFinite(cap) ? cap : null;
}

export function replyToList(raw: string | null): string[] | null {
  if (!raw) return null;
  const parsed = json<unknown>(raw, null);
  if (Array.isArray(parsed)) return parsed.map(String);
  return [raw];
}

const pendingOf = (b: BroadcastRow) => Math.max(0, b.total_recipients - b.sent_count - b.failed_count - b.skipped_count);

/** 1-based number of the day the ramp is projected to finish on (null before launch or with mode none). */
function daysTotal(b: BroadcastRow): number | null {
  const cfg = rampConfigOf(b);
  if (cfg.mode === "none" || b.total_recipients <= 0) return cfg.mode === "none" && b.total_recipients > 0 ? 1 : null;
  let remaining = pendingOf(b);
  let d = b.ramp_day + 1;
  if (remaining <= 0) return d;
  for (let first = true; d < b.ramp_day + 400; first = false) {
    let cap = plannedForDay(cfg, d);
    if (first) cap = b.ramp_day_done_at ? 0 : cap - b.ramp_day_sent;
    if (!Number.isFinite(cap)) return d;
    remaining -= Math.max(0, Math.min(cap, remaining));
    if (remaining <= 0) return d;
    d++;
  }
  return d;
}

export function serializeBroadcast(b: BroadcastRow) {
  const cfg = rampConfigOf(b);
  const tz = safeTz(b.window_tz);
  const today = localDate(new Date(), tz);
  const meta = json<{ metric?: string; value?: number; threshold?: number } | null>(b.pause_meta, null);
  const metric =
    meta?.metric === "bounce" || meta?.metric === "complaint" || meta?.metric === "first_complaint" || meta?.metric === "first_bounce" ? meta.metric : null;
  const isLive = b.status === "running" || b.status === "paused";
  return {
    object: "broadcast" as const,
    id: b.id,
    name: b.name,
    audience_id: b.segment_id ?? (b.audience_id || null),
    segment_id: b.segment_id ?? (b.audience_id || null),
    segment_ids: segmentsOf(b),
    topic_id: b.topic_id,
    from: b.from_addr,
    subject: b.subject,
    reply_to: replyToList(b.reply_to),
    preview_text: b.preview_text,
    html: b.html,
    text: b.text,
    status: resendStatus(b.status),
    created_at: b.created_at,
    scheduled_at: b.scheduled_at,
    sent_at: b.sent_at,
    outbox: {
      state: b.status,
      created_via: b.created_via ?? "api",
      template_id: b.template_id,
      editor_json: editorJsonOut(b.editor_json),
      ramp: {
        mode: cfg.mode,
        start: b.ramp_start,
        multiplier: b.ramp_multiplier,
        daily_cap: b.daily_cap,
        schedule: cfg.mode === "schedule" ? (cfg.schedule ?? null) : json<ScheduleItem[] | null>(b.warmup_schedule, null),
        day: b.ramp_day + 1,
        day_sent: b.ramp_day_sent,
        day_done_at: b.ramp_day_done_at,
        days_total: daysTotal(b),
        day_gap_hours: b.day_gap_hours ?? DEFAULT_DAY_GAP_HOURS,
      },
      cap_today: currentDailyCap(b),
      sent_today: b.sent_today_date === today ? b.sent_today : 0,
      next_batch_at: b.status === "scheduled" ? b.scheduled_at : isLive ? b.next_batch_at : null,
      window: b.window_start && b.window_end ? { start: b.window_start, end: b.window_end, tz } : null,
      pacing_seconds: b.pacing_seconds,
      hourly_cap: b.hourly_cap,
      safety: {
        preset: b.threshold_preset ?? "balanced",
        max_bounce_rate: b.max_bounce_rate,
        max_complaint_rate: b.max_complaint_rate,
        min_sample: b.min_sample,
        pause_on_complaint: Boolean(b.pause_on_complaint),
        pause_on_bounce: Boolean(b.pause_on_bounce ?? 1),
      },
      rates: rates(b),
      counts: {
        total: b.total_recipients,
        pending: pendingOf(b),
        sent: b.sent_count,
        delivered: b.delivered_count,
        bounced: b.bounced_count,
        soft_bounced: b.soft_bounced_count,
        complained: b.complained_count,
        opened: b.opened_count,
        clicked: b.clicked_count,
        unsubscribed: b.unsubscribed_count,
        failed: b.failed_count,
        skipped: b.skipped_count,
      },
      pause: {
        reason: b.status === "paused" || b.status === "aborted" ? b.pause_reason : null,
        kind: b.status === "paused" ? b.pause_kind : null,
        metric: b.status === "paused" ? metric : null,
        value: b.status === "paused" && typeof meta?.value === "number" ? meta.value : null,
        threshold: b.status === "paused" && typeof meta?.threshold === "number" ? meta.threshold : null,
        at: b.status === "paused" ? b.paused_at : null,
        auto_cancel_at: b.status === "paused" && b.paused_at ? new Date(Date.parse(b.paused_at) + AUTO_CANCEL_AFTER_MS).toISOString() : null,
      },
      last_test_at: b.last_test_at,
      content_updated_at: b.content_updated_at ?? b.updated_at,
      started_at: b.started_at,
      completed_at: b.completed_at,
      updated_at: b.updated_at,
    },
  };
}

/** List item: Resend's fields + `subject`/`from` + the full `outbox` object (the dashboard's active block needs it). */
export function serializeBroadcastListItem(b: BroadcastRow) {
  const full = serializeBroadcast(b);
  // The editor document can be large; the list leaves it out (GET /broadcasts/:id has it).
  const { editor_json: _editorJson, ...outbox } = full.outbox;
  return {
    id: full.id,
    object: "broadcast" as const,
    name: full.name,
    audience_id: full.audience_id,
    segment_id: full.segment_id,
    segment_ids: full.segment_ids,
    status: full.status,
    created_at: full.created_at,
    scheduled_at: full.scheduled_at,
    sent_at: full.sent_at,
    topic_id: full.topic_id,
    from: full.from,
    subject: full.subject,
    outbox,
  };
}

// ============================================================================ event log

export type Actor = string; // system | admin | api_key:<id>

export async function logBroadcastEvent(env: Env, broadcastId: string, kind: string, actor: Actor, reason: string | null = null, meta: unknown = null): Promise<void> {
  await env.DB.prepare("INSERT INTO broadcast_events (id, broadcast_id, kind, actor, reason, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), broadcastId, kind, actor, reason, meta == null ? null : JSON.stringify(meta), now())
    .run();
}

// ============================================================================ audience + eligibility

interface TopicRule {
  join: string;
  excluded: string; // SQL boolean: contact excluded by the topic
  args: unknown[];
}

async function topicRule(env: Env, topicId: string | null): Promise<TopicRule | null> {
  if (!topicId) return null;
  const t = await env.DB.prepare("SELECT default_subscription FROM topics WHERE id = ?").bind(topicId).first<{ default_subscription: string }>();
  if (!t) throw new ApiError(422, "validation_error", "topic_id not found");
  return {
    join: "LEFT JOIN contact_topics ct ON ct.contact_id = c.id AND ct.topic_id = ?",
    // Opt-in topics: everyone unless explicitly opted out. Opt-out topics: only explicit opt-ins.
    excluded: t.default_subscription === "opt_out" ? "COALESCE(ct.subscription, 'opt_out') <> 'opt_in'" : "COALESCE(ct.subscription, '') = 'opt_out'",
    args: [topicId],
  };
}

export interface Eligibility {
  segment_total: number;
  unsubscribed: number;
  suppressed: number;
  topic_excluded: number;
  eligible: number;
}

/** Every segment the broadcast targets: segment_ids when set, else the single segment_id (or legacy audience_id). */
export function segmentsOf(b: Pick<BroadcastRow, "segment_id" | "audience_id"> & { segment_ids?: string | null }): string[] {
  const many = json<unknown>(b.segment_ids ?? null, null);
  if (Array.isArray(many)) {
    const ids = [...new Set(many.filter((x): x is string => typeof x === "string" && !!x))];
    if (ids.length) return ids;
  }
  const one = b.segment_id ?? (b.audience_id || null);
  return one ? [one] : [];
}

const segList = (s: string | string[] | null): string[] => (Array.isArray(s) ? s.filter(Boolean) : s ? [s] : []);

/** "533 contacts · 4 unsubscribed · 2 suppressed · 527 will receive" for a segment (+ optional topic). */
export async function eligibility(env: Env, segment: string | string[] | null, topicId: string | null): Promise<Eligibility> {
  const zero = { segment_total: 0, unsubscribed: 0, suppressed: 0, topic_excluded: 0, eligible: 0 };
  const ids = segList(segment);
  if (!ids.length) return zero;
  const rule = await topicRule(env, topicId);
  const member = await loadSegmentsMember(env.DB, ids); // static lookups or the segments' filters, OR-ed
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN c.unsubscribed = 1 THEN 1 ELSE 0 END), 0) AS unsubscribed,
            COALESCE(SUM(CASE WHEN c.unsubscribed = 0 AND s.email IS NOT NULL THEN 1 ELSE 0 END), 0) AS suppressed,
            COALESCE(SUM(CASE WHEN c.unsubscribed = 0 AND s.email IS NULL AND ${rule ? rule.excluded : "0"} THEN 1 ELSE 0 END), 0) AS topic_excluded
       FROM contacts c
       LEFT JOIN suppressions s ON s.email = c.email
       ${rule ? rule.join : ""}
      WHERE ${member.sql}`,
  )
    .bind(...(rule?.args ?? []), ...member.args)
    .first<{ total: number; unsubscribed: number; suppressed: number; topic_excluded: number }>();
  if (!row) return zero;
  return {
    segment_total: row.total,
    unsubscribed: row.unsubscribed,
    suppressed: row.suppressed,
    topic_excluded: row.topic_excluded,
    eligible: Math.max(0, row.total - row.unsubscribed - row.suppressed - row.topic_excluded),
  };
}

/** Eligible contacts in send order (priority, then newest), for the snapshot and preflight list checks. */
export async function eligibleContacts(
  env: Env,
  segment: string | string[],
  topicId: string | null,
): Promise<{ id: string; email: string; first_name: string | null; last_name: string | null; priority: number; properties: string | null }[]> {
  const rule = await topicRule(env, topicId);
  const member = await loadSegmentsMember(env.DB, segList(segment));
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.email, c.first_name, c.last_name, c.priority, c.properties
       FROM contacts c
       LEFT JOIN suppressions s ON s.email = c.email
       ${rule ? rule.join : ""}
      WHERE ${member.sql} AND c.unsubscribed = 0 AND s.email IS NULL ${rule ? `AND NOT (${rule.excluded})` : ""}
      ORDER BY c.priority ASC, c.created_at DESC`,
  )
    .bind(...(rule?.args ?? []), ...member.args)
    .all<{ id: string; email: string; first_name: string | null; last_name: string | null; priority: number; properties: string | null }>();
  return results;
}

// ============================================================================ launch / schedule

/** Copy a published template's content into a broadcast that has none (Template content mode, P1). */
async function resolveTemplateContent(env: Env, b: BroadcastRow): Promise<BroadcastRow> {
  if (!b.template_id || b.html || b.text) return b;
  const t = await env.DB.prepare(
    `SELECT v.subject, v.html, v.text FROM templates t JOIN template_versions v ON v.id = t.current_version_id
      WHERE (t.id = ? OR t.alias = ?) AND t.status = 'published'`,
  )
    .bind(b.template_id, b.template_id)
    .first<{ subject: string | null; html: string; text: string | null }>();
  if (!t) throw new ApiError(422, "validation_error", "The broadcast's template is missing or not published");
  const vars = json<Record<string, PropertyValue>>(b.template_variables, {});
  // Template variables render now; contact merge tags stay for the per-recipient pass.
  const keep = { email: "{{{email}}}", unsubscribe_url: "{{{unsubscribe_url}}}" };
  const pre = (s: string) =>
    s.replace(/\{\{\{?\s*([A-Za-z0-9_.]+)(?:\s*\|\s*("?)([^}"]*)\2)?\s*\}?\}\}/g, (m, key: string) =>
      Object.prototype.hasOwnProperty.call(vars, key) ? renderMergeTags(m, keep, { vars }) : m,
    );
  const html = pre(t.html);
  const text = t.text ? pre(t.text) : null;
  const subject = b.subject || (t.subject ? pre(t.subject) : "");
  await env.DB.prepare("UPDATE broadcasts SET html = ?, text = ?, subject = ?, updated_at = ? WHERE id = ?").bind(html, text, subject, now(), b.id).run();
  return { ...b, html, text, subject };
}

/**
 * Snapshot eligible contacts into broadcast_recipients and flip `scheduled` (or `draft`) → `running`.
 * Snapshot first (INSERT OR IGNORE, so overlapping ticks can't duplicate), then a conditional flip.
 */
export async function launchBroadcast(env: Env, broadcastId: string, actor: Actor = "system"): Promise<BroadcastRow> {
  let b = await requireBroadcast(env, broadcastId);
  if (b.status !== "scheduled" && b.status !== "draft")
    throw new ApiError(422, "validation_error", `Only draft or scheduled broadcasts can be launched (this one is ${b.status})`);
  const segmentIds = segmentsOf(b);
  const segmentId = segmentIds[0] ?? null;
  if (!segmentId) throw new ApiError(422, "validation_error", "Broadcast has no segment_id");
  b = await resolveTemplateContent(env, b);
  if (!b.html && !b.text) throw new ApiError(422, "validation_error", "Broadcast needs html or text before sending");
  if (!b.subject?.trim()) throw new ApiError(422, "validation_error", "Broadcast needs a subject before sending");
  if (!b.from_addr?.trim()) throw new ApiError(422, "validation_error", "Broadcast needs a from address before sending");

  const contacts = await eligibleContacts(env, segmentIds, b.topic_id);
  const ts = now();
  const CHUNK = 50;
  for (let i = 0; i < contacts.length; i += CHUNK) {
    await env.DB.batch(
      contacts.slice(i, i + CHUNK).map((c) =>
        env.DB.prepare(
          `INSERT OR IGNORE INTO broadcast_recipients
             (id, broadcast_id, contact_id, email, first_name, last_name, priority, properties, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        ).bind(crypto.randomUUID(), b.id, c.id, c.email.trim().toLowerCase(), c.first_name, c.last_name, c.priority, c.properties, ts),
      ),
    );
  }
  const total = (await env.DB.prepare("SELECT COUNT(*) AS n FROM broadcast_recipients WHERE broadcast_id = ?").bind(b.id).first<{ n: number }>())?.n ?? 0;
  const tz = safeTz(b.window_tz);
  const flip = await env.DB.prepare(
    `UPDATE broadcasts SET status = 'running', total_recipients = ?, ramp_day = 0, ramp_day_sent = 0, ramp_day_done_at = NULL,
       sent_today = 0, sent_today_date = ?, sent_this_hour = 0, sent_this_hour_key = NULL, segment_id = COALESCE(segment_id, ?),
       pause_reason = NULL, pause_kind = NULL, pause_meta = NULL, paused_at = NULL,
       started_at = ?, sent_at = ?, next_batch_at = NULL, ${await deferColumn(env) ? "defer_until = NULL," : ""} updated_at = ?
     WHERE id = ? AND status IN ('scheduled', 'draft')`,
  )
    .bind(total, localDate(new Date(), tz), segmentId, ts, ts, ts, b.id)
    .run();
  if (!flip.meta.changes) return (await getBroadcast(env, b.id))!;

  const launched = (await getBroadcast(env, b.id))!;
  await logBroadcastEvent(env, b.id, "launched", actor, null, { total, segment_id: segmentId, segment_ids: segmentIds, topic_id: b.topic_id });
  await emitWebhook(env, "broadcast.started", { id: b.id, name: b.name, segment_id: segmentId, total });
  if (total === 0) {
    await completeBroadcast(env, launched, "No eligible recipients");
  } else {
    await logBroadcastEvent(env, b.id, "day_started", "system", null, { day: 1, cap: currentDailyCap(launched) });
  }
  return (await getBroadcast(env, b.id))!;
}

/** Parse a schedule for /send and create: ISO, "in 10 minutes"; past/empty → now + 120 s buffer; > 30 days → 422. */
export function resolveScheduledAt(input: string | null | undefined, parse: (s: string) => string | null): string {
  const floor = Date.now() + SEND_NOW_BUFFER_MS;
  if (!input) return new Date(floor).toISOString();
  const at = parse(input);
  if (!at) throw new ApiError(422, "validation_error", "scheduled_at must be ISO 8601 or like 'in 10 minutes'");
  const t = Date.parse(at);
  if (t > Date.now() + 30 * DAY_MS) throw new ApiError(422, "validation_error", "scheduled_at can be at most 30 days in the future");
  return new Date(Math.max(t, floor)).toISOString();
}

/** Cron step 2: scheduled broadcasts whose time has come → snapshot → running. */
export async function promoteScheduledBroadcasts(env: Env): Promise<number> {
  const { results } = await env.DB.prepare(
    "SELECT id FROM broadcasts WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= ? ORDER BY scheduled_at ASC LIMIT ?",
  )
    .bind(now(), MAX_BROADCASTS_PER_TICK)
    .all<{ id: string }>();
  let n = 0;
  for (const { id } of results) {
    try {
      // Re-run preflight at launch: content, audience, From or delivery may have changed since /send.
      const current = await getBroadcast(env, id);
      if (!current || current.status !== "scheduled") continue;
      const result = await runPreflightFor(env, current);
      const { blocked, hard } = blockingChecks(result, (await scheduledWithOverride(env, id)) ? OVERRIDE_PHRASE : undefined);
      if (blocked.length) {
        const first = (hard[0] ?? blocked[0])!;
        throw new Error(`Preflight failed: ${blocked.map((x) => x.id).join(", ")}. ${first.message}`);
      }
      const b = await launchBroadcast(env, id, "system");
      if (b.status === "running" || b.status === "completed") n++;
    } catch (e) {
      // A broadcast that can't launch goes back to draft with the reason in its activity log.
      const reason = `Launch failed: ${e instanceof Error ? e.message : String(e)}`;
      const res = await env.DB.prepare("UPDATE broadcasts SET status = 'draft', scheduled_at = NULL, updated_at = ? WHERE id = ? AND status = 'scheduled'")
        .bind(now(), id)
        .run();
      if (res.meta.changes) await logBroadcastEvent(env, id, "canceled", "system", reason, null);
      console.error("broadcast launch failed", id, reason);
    }
  }
  return n;
}

const OVERRIDE_PHRASE = "SEND ANYWAY";

/** Whether the owner scheduled this run with `override: "SEND ANYWAY"` (since the last unschedule). */
async function scheduledWithOverride(env: Env, id: string): Promise<boolean> {
  const { results } = await env.DB.prepare(
    `SELECT meta FROM broadcast_events WHERE broadcast_id = ?1 AND kind = 'scheduled'
       AND created_at >= COALESCE((SELECT MAX(created_at) FROM broadcast_events WHERE broadcast_id = ?1 AND kind = 'canceled'), '')`,
  )
    .bind(id)
    .all<{ meta: string | null }>();
  return results.some((r) => json<{ override?: boolean } | null>(r.meta, null)?.override === true);
}

/**
 * Cron step 3: recipients stuck in `sending` for 10+ minutes. First reconcile the ones whose email already went out
 * (the matching `emails` row, idempotency key `bc:{id}:{email}`, has a message_id or sent_at, or was attempted with
 * no recorded provider error, e.g. the process died or the database failed after the provider accepted it): mark those
 * sent, with the same counters as the normal path. Only the rest go back to `pending` and release the day-cap slot they
 * held; the idempotency key turns a resend of a delivered message into a no-op. Every transition is conditional on the
 * recipient still being `sending`, and its counters only move when that row changed.
 */
export async function reapStuckRecipients(env: Env): Promise<number> {
  const cutoff = new Date(Date.now() - REAP_AFTER_MS).toISOString();
  const { results: gone } = await env.DB.prepare(
    `SELECT r.id, r.broadcast_id, e.id AS email_id, e.sent_at
       FROM broadcast_recipients r
       JOIN emails e ON e.idempotency_key = 'bc:' || r.broadcast_id || ':' || r.email
      WHERE r.status = 'sending' AND (r.claimed_at IS NULL OR r.claimed_at < ?)
        AND (e.message_id IS NOT NULL OR e.sent_at IS NOT NULL OR (e.attempted_at IS NOT NULL AND e.error IS NULL)
             OR e.status IN ('sent', 'delivered', 'delivery_delayed', 'bounced', 'complained'))
      LIMIT 200`,
  )
    .bind(cutoff)
    .all<{ id: string; broadcast_id: string; email_id: string; sent_at: string | null }>();
  let n = 0;
  for (const r of gone) {
    const ts = r.sent_at ?? now();
    const [res] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE broadcast_recipients SET status = 'sent', email_id = ?, sent_at = ?, claimed_at = NULL, error = NULL,
           ramp_day = COALESCE(ramp_day, (SELECT ramp_day FROM broadcasts WHERE id = ?)) WHERE id = ? AND status = 'sending'`,
      ).bind(r.email_id, ts, r.broadcast_id, r.id),
      env.DB.prepare(
        "UPDATE broadcasts SET sent_count = sent_count + 1, sent_today = sent_today + 1, sent_this_hour = sent_this_hour + 1, updated_at = ? WHERE id = ? AND changes() > 0",
      ).bind(now(), r.broadcast_id),
    ]);
    if (res?.meta.changes) n++;
  }
  const { results: stuck } = await env.DB.prepare(
    "SELECT id, broadcast_id FROM broadcast_recipients WHERE status = 'sending' AND (claimed_at IS NULL OR claimed_at < ?) LIMIT 200",
  )
    .bind(cutoff)
    .all<{ id: string; broadcast_id: string }>();
  for (const r of stuck) {
    const [res] = await env.DB.batch([
      env.DB.prepare("UPDATE broadcast_recipients SET status = 'pending', claimed_at = NULL WHERE id = ? AND status = 'sending'").bind(r.id),
      env.DB.prepare("UPDATE broadcasts SET ramp_day_sent = MAX(0, ramp_day_sent - 1) WHERE id = ? AND changes() > 0").bind(r.broadcast_id),
    ]);
    if (res?.meta.changes) n++;
  }
  return n;
}

// ============================================================================ safety gate

async function ackCounts(env: Env, id: string): Promise<AckCounts | null> {
  const row = await env.DB.prepare(
    "SELECT meta FROM broadcast_events WHERE broadcast_id = ? AND kind = 'resumed' ORDER BY created_at DESC, rowid DESC LIMIT 1",
  )
    .bind(id)
    .first<{ meta: string | null }>();
  const meta = json<{ ack?: AckCounts; previous_kind?: string } | null>(row?.meta ?? null, null);
  const ack = meta?.ack;
  if (!ack || typeof ack.bounced !== "number" || typeof ack.complained !== "number") return null;
  // Acks written before the hard_stop flag: a resume from a hard stop was a confirmed one.
  return { ...ack, hard_stop: typeof ack.hard_stop === "boolean" ? ack.hard_stop : meta?.previous_kind === "hard_stop" };
}

/**
 * The breach this broadcast should pause for now, or null. Thresholds come from lib/safety.ts; a breach made
 * only of events the owner already reviewed (counts at the last resume) does not pause again.
 */
export async function safetyBreach(env: Env, b: BroadcastRow): Promise<SafetyVerdict | null> {
  const all = evaluateAll(b);
  if (!all.length) return null;
  return unacknowledged(all, b, await ackCounts(env, b.id));
}

/**
 * Evaluate and pause in one step (events consumer + day-advance gate + after a resume). Returns whether it paused.
 * On an already paused broadcast it only upgrades the pause to a hard stop when bounces that arrived during the
 * pause crossed it (see upgradeToHardStop).
 */
export async function enforceSafety(env: Env, b: BroadcastRow): Promise<boolean> {
  if (b.status === "paused") {
    await upgradeToHardStop(env, b);
    return false;
  }
  if (b.status !== "running") return false;
  const v = await safetyBreach(env, b);
  if (!v) return false;
  return pauseBroadcast(env, b.id, v.kind, v.reason, { metric: v.metric, value: v.value, threshold: v.threshold, sample: v.sample });
}

/**
 * A first-bounce pause fires on the first bounce of a batch; the rest of that batch's bounces arrive while it is
 * paused and can push it over the hard stop. Show that state (pause_kind hard_stop, reason, alert) instead of the
 * milder pause it started as. Only auto and manual pauses: health and no_events keep their own resume gates
 * (resumeBroadcast still applies the hard-stop rule to every kind).
 */
async function upgradeToHardStop(env: Env, b: BroadcastRow): Promise<void> {
  if (b.pause_kind !== "auto" && b.pause_kind !== "manual") return;
  const hs = pendingHardStop(evaluateAll(b), b, await ackCounts(env, b.id));
  if (!hs) return;
  const ts = now();
  const reason = `${hs.reason}. Reached after it was paused (${b.pause_reason ?? b.pause_kind}), as more bounces arrived`;
  const meta: PauseMeta = { metric: hs.metric, value: hs.value, threshold: hs.threshold, sample: hs.sample, upgraded_from: b.pause_kind };
  const res = await env.DB.prepare(
    "UPDATE broadcasts SET pause_kind = 'hard_stop', pause_reason = ?, pause_meta = ?, updated_at = ? WHERE id = ? AND status = 'paused' AND pause_kind = ?",
  )
    .bind(reason, JSON.stringify(meta), ts, b.id, b.pause_kind)
    .run();
  if (!res.meta.changes) return;
  await logBroadcastEvent(env, b.id, "paused", "system", reason, { kind: "hard_stop", ...meta });
  const alert = await sendPauseAlert(env, { id: b.id, name: b.name, from_addr: b.from_addr }, { kind: "hard_stop", reason, meta, pausedAt: `${b.paused_at ?? ts}:hard_stop`, force: true });
  if (alert.sent) await logBroadcastEvent(env, b.id, "alert_sent", "system", null, { email_id: alert.id });
}

// ============================================================================ pause / resume / cancel / abort

export interface PauseMeta {
  metric?: string;
  value?: number;
  threshold?: number;
  sample?: number;
  [k: string]: unknown;
}

/**
 * Pause a running broadcast: one conditional UPDATE. Only when it changed a row: event + `broadcast.paused`
 * webhook + (for non-manual kinds) the admin alert email. Returns whether this call paused it.
 */
export async function pauseBroadcast(
  env: Env,
  id: string,
  kind: PauseKind,
  reason: string,
  meta: PauseMeta | null = null,
  actor: Actor = "system",
  /** Send the admin alert. Default: every kind except manual. System-initiated manual pauses (send errors) pass true. */
  alert: boolean = kind !== "manual",
  /** Extra condition for the one conditional UPDATE (e.g. a compare-and-swap on counters): only the caller whose UPDATE changed a row pauses. */
  guard?: { sql: string; args: unknown[] },
): Promise<boolean> {
  const ts = now();
  const res = await env.DB.prepare(
    `UPDATE broadcasts SET status = 'paused', pause_kind = ?, pause_reason = ?, pause_meta = ?, paused_at = ?, next_batch_at = NULL, updated_at = ? WHERE id = ? AND status = 'running'${guard ? ` AND ${guard.sql}` : ""}`,
  )
    .bind(kind, reason, meta ? JSON.stringify(meta) : null, ts, ts, id, ...(guard?.args ?? []))
    .run();
  if (!res.meta.changes) return false;
  const b = await getBroadcast(env, id);
  await logBroadcastEvent(env, id, "paused", actor, reason, { kind, ...(meta ?? {}) });
  await emitWebhook(env, "broadcast.paused", { id, name: b?.name ?? null, kind, reason, ...(meta ?? {}) });
  if (alert && b) {
    const res = await sendPauseAlert(env, { id, name: b.name, from_addr: b.from_addr }, { kind, reason, meta, pausedAt: ts, force: true });
    if (res.sent) await logBroadcastEvent(env, id, "alert_sent", "system", null, { email_id: res.id });
  }
  return true;
}

export interface ResumeBody {
  confirm?: string;
  daily_cap?: number;
}

/**
 * SQL condition (alias `e`) for events that can only have come from the Cloudflare events queue: delivered,
 * delayed, bounced, complained, and suppressed/failed rejections (which carry the CF `rejection` object).
 * Orangepost's own local `email.failed` (send error) and `email.suppressed` (suppression list) rows never count.
 */
export const QUEUE_EVENT_SQL = `(e.type IN ('email.delivered', 'email.delivery_delayed', 'email.bounced', 'email.complained')
  OR (e.type IN ('email.suppressed', 'email.failed') AND (json_extract(e.data, '$.rejection') IS NOT NULL OR json_extract(e.data, '$.suppressed.reason') IS NOT NULL)))`;

async function hasDeliveryEvents(env: Env, broadcastId: string): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 AS hit FROM email_events e JOIN emails m ON m.id = e.email_id
      WHERE m.broadcast_id = ? AND ${QUEUE_EVENT_SQL}
      LIMIT 1`,
  )
    .bind(broadcastId)
    .first<{ hit: number }>();
  return Boolean(row);
}

export async function latestAccountHealth(env: Env): Promise<{ level: string; bounce_rate_7d: number; complaint_rate_7d: number } | null> {
  try {
    return await env.DB.prepare("SELECT level, bounce_rate_7d, complaint_rate_7d FROM health_snapshots WHERE scope = 'account' ORDER BY day DESC LIMIT 1").first();
  } catch {
    return null;
  }
}

/**
 * Resume a paused broadcast (§5.2): 422 for hard_stop without `{confirm:"RESUME", daily_cap}` (cap lower than
 * today's planned volume), health while account health is still Critical+, no_events while no event has arrived.
 * `daily_cap` (any kind) replaces the remaining plan with `flat`. Counters and `ramp_day` are kept.
 */
export async function resumeBroadcast(env: Env, id: string, actor: Actor, body: ResumeBody = {}): Promise<BroadcastRow> {
  const b = await requireBroadcast(env, id);
  if (b.status !== "paused") throw new ApiError(422, "validation_error", `Only paused broadcasts can be resumed (this one is ${b.status})`);

  const planned = dayCapOf(b);
  let cap: number | null = null;
  if (body.daily_cap !== undefined && body.daily_cap !== null) {
    const n = Number(body.daily_cap);
    if (!Number.isInteger(n) || n < 1) throw new ApiError(422, "validation_error", "daily_cap must be a positive whole number");
    if (Number.isFinite(planned) && n >= planned)
      throw new ApiError(422, "validation_error", `daily_cap must be lower than today's planned volume (${planned})`);
    cap = n;
  }
  // The hard-stop rule follows the current counts, not only the stored kind: bounces that arrived during an
  // ordinary pause (typically the rest of the batch after a first-bounce pause) can't be resumed with one click.
  const prevAck = await ackCounts(env, id);
  const verdicts = evaluateAll(b);
  const pendingHs = pendingHardStop(verdicts, b, prevAck);
  const hardStop = b.pause_kind === "hard_stop" || pendingHs !== null;
  if (hardStop) {
    if (body.confirm !== "RESUME" || cap === null)
      throw new ApiError(
        422,
        "validation_error",
        b.pause_kind === "hard_stop"
          ? 'This broadcast hit the hard stop. Resume requires {"confirm":"RESUME","daily_cap":<lower cap>}'
          : `Bounces that arrived while it was paused put this broadcast over the hard stop (${pendingHs!.reason}). Resume requires {"confirm":"RESUME","daily_cap":<lower cap>}`,
      );
  }
  if (b.pause_kind === "health") {
    const h = await latestAccountHealth(env);
    if (h && (SEVERE_HEALTH as string[]).includes(h.level))
      throw new ApiError(422, "validation_error", `Account health is still ${h.level}. Resume is possible once it is below Critical.`);
  }
  if (b.pause_kind === "no_events" && !(await hasDeliveryEvents(env, id)))
    throw new ApiError(422, "validation_error", "No delivery events have arrived for this broadcast yet. Fix the events queue subscription (Setup), then resume.");

  const pauseMetric = json<{ metric?: string } | null>(b.pause_meta, null)?.metric ?? null;
  const ts = now();
  const capSql = cap !== null ? ", ramp_mode = 'flat', daily_cap = ?" : "";
  const res = await env.DB.prepare(
    `UPDATE broadcasts SET status = 'running', pause_kind = NULL, pause_reason = NULL, pause_meta = NULL, paused_at = NULL, updated_at = ?${capSql}
      WHERE id = ? AND status = 'paused'`,
  )
    .bind(...(cap !== null ? [ts, cap, id] : [ts, id]))
    .run();
  if (!res.meta.changes) throw new ApiError(409, "resource_locked", "The broadcast changed state; reload and try again");
  await logBroadcastEvent(env, id, "resumed", actor, null, {
    previous_kind: b.pause_kind,
    ...(cap !== null ? { daily_cap: cap } : {}),
    // Counts the owner reviewed: only bad events after these can pause again (lib/safety.ts unacknowledged).
    ack: {
      bounced: b.bounced_count,
      complained: b.complained_count,
      hard_stop: hardStop || hardStopAcknowledged(b, prevAck),
      bounce_seen: bounceSeen(prevAck) || hardStop || pauseMetric === "first_bounce" || pauseMetric === "bounce",
    } satisfies AckCounts,
  });
  await emitWebhook(env, "broadcast.resumed", { id, name: b.name, ...(cap !== null ? { daily_cap: cap } : {}) });
  // A first bounce that arrived during an unrelated pause (manual, complaint, send error) was never shown as a
  // bounce pause: evaluate now so it pauses with its own reason and alert before sending continues.
  const fresh = (await getBroadcast(env, id))!;
  if (await enforceSafety(env, fresh)) return (await getBroadcast(env, id))!;
  return fresh;
}

/** scheduled → draft; running/paused → canceled (pending recipients → skipped 'canceled'). */
export async function cancelBroadcast(env: Env, id: string, actor: Actor): Promise<BroadcastRow> {
  const b = await requireBroadcast(env, id);
  const ts = now();
  if (b.status === "scheduled") {
    const res = await env.DB.prepare("UPDATE broadcasts SET status = 'draft', scheduled_at = NULL, updated_at = ? WHERE id = ? AND status = 'scheduled'").bind(ts, id).run();
    if (!res.meta.changes) throw new ApiError(409, "resource_locked", "The broadcast already started");
    await logBroadcastEvent(env, id, "canceled", actor, "Schedule canceled; back to draft", { unscheduled: true });
    return (await getBroadcast(env, id))!;
  }
  if (b.status !== "running" && b.status !== "paused")
    throw new ApiError(422, "validation_error", `Only scheduled, sending or paused broadcasts can be canceled (this one is ${b.status})`);
  const res = await env.DB.prepare(
    "UPDATE broadcasts SET status = 'canceled', completed_at = ?, next_batch_at = NULL, updated_at = ? WHERE id = ? AND status IN ('running', 'paused')",
  )
    .bind(ts, ts, id)
    .run();
  if (!res.meta.changes) throw new ApiError(409, "resource_locked", "The broadcast changed state; reload and try again");
  const skipped = await skipPending(env, id, "canceled");
  await logBroadcastEvent(env, id, "canceled", actor, null, { skipped });
  await emitWebhook(env, "broadcast.canceled", { id, name: b.name, skipped });
  return (await getBroadcast(env, id))!;
}

async function skipPending(env: Env, id: string, why: string): Promise<number> {
  const r = await env.DB.prepare("UPDATE broadcast_recipients SET status = 'skipped', error = ? WHERE broadcast_id = ? AND status = 'pending'").bind(why, id).run();
  const n = r.meta.changes ?? 0;
  if (n) await env.DB.prepare("UPDATE broadcasts SET skipped_count = skipped_count + ? WHERE id = ?").bind(n, id).run();
  return n;
}

/** Cron daily: paused for 14+ days → aborted ("Expired"), pending → skipped, event + webhook. */
export async function abortBroadcast(env: Env, id: string, reason: string): Promise<boolean> {
  const ts = now();
  const res = await env.DB.prepare(
    "UPDATE broadcasts SET status = 'aborted', pause_reason = ?, completed_at = ?, next_batch_at = NULL, updated_at = ? WHERE id = ? AND status = 'paused'",
  )
    .bind(reason, ts, ts, id)
    .run();
  if (!res.meta.changes) return false;
  const skipped = await skipPending(env, id, "aborted");
  const b = await getBroadcast(env, id);
  await logBroadcastEvent(env, id, "aborted", "system", reason, { skipped });
  await emitWebhook(env, "broadcast.aborted", { id, name: b?.name ?? null, reason, skipped });
  return true;
}

/** New draft copying segment, topic, content and delivery settings; name + " (copy)" (≤ 70 chars). */
export async function duplicateBroadcast(env: Env, id: string, actor: Actor): Promise<string> {
  const b = await requireBroadcast(env, id);
  const newId = crypto.randomUUID();
  const ts = now();
  const name = `${b.name} (copy)`.slice(0, 70);
  await env.DB.prepare(
    `INSERT INTO broadcasts (id, audience_id, segment_id, segment_ids, topic_id, name, from_addr, reply_to, subject, preview_text, html, text,
       template_id, template_variables, editor_json, status, warmup_schedule, daily_cap, ramp_mode, ramp_start, ramp_multiplier, pacing_seconds,
       threshold_preset, max_bounce_rate, max_complaint_rate, min_sample, pause_on_complaint, pause_on_bounce, day_gap_hours, hourly_cap, window_start, window_end, window_tz,
       created_via, content_updated_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      newId, b.audience_id, b.segment_id, b.segment_ids ?? null, b.topic_id, name, b.from_addr, b.reply_to, b.subject, b.preview_text, b.html, b.text,
      b.template_id, b.template_variables, b.editor_json ?? null, b.warmup_schedule, b.daily_cap, b.ramp_mode, b.ramp_start, b.ramp_multiplier, b.pacing_seconds,
      b.threshold_preset, b.max_bounce_rate, b.max_complaint_rate, b.min_sample, b.pause_on_complaint, b.pause_on_bounce ?? 1, b.day_gap_hours ?? DEFAULT_DAY_GAP_HOURS,
      b.hourly_cap, b.window_start, b.window_end, b.window_tz,
      b.created_via ?? "api", ts, ts, ts,
    )
    .run();
  await logBroadcastEvent(env, newId, "created", actor, null, { duplicated_from: id });
  return newId;
}

// ============================================================================ content pipeline

async function getSetting(env: Env, key: string): Promise<string | null> {
  try {
    return (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>())?.value?.trim() || null;
  } catch {
    return null;
  }
}

async function safePropertyDefs(env: Env): Promise<Record<string, PropertyValue>> {
  try {
    return await loadPropertyDefs(env);
  } catch {
    return {};
  }
}

/** True for an https URL that is not localhost / *.local (unsubscribe links and one-click must work). */
export function isPublicHttps(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(u.hostname) && !u.hostname.endsWith(".local");
  } catch {
    return false;
  }
}

export interface ComposeShared {
  publicUrl: string;
  postalAddress: string | null;
  propertyDefs: Record<string, PropertyValue>;
  mailto: string | null;
}

async function composeShared(env: Env, publicUrl: string): Promise<ComposeShared> {
  const mailto = env.UNSUBSCRIBE_MAILTO?.trim() || null;
  return {
    publicUrl: publicUrl.replace(/\/$/, ""),
    postalAddress: await getSetting(env, "postal_address"),
    propertyDefs: await safePropertyDefs(env),
    mailto: mailto && /^[^\s@]+@[^\s@]+$/.test(mailto) ? mailto : null,
  };
}

/**
 * The exact send-time content of one broadcast email (merge → auto footer → text part → preheader, via
 * lib/footer.ts composeMessage) plus List-Unsubscribe headers. Shared by real sends and test sends.
 */
export async function renderBroadcastEmail(
  env: Env,
  b: BroadcastRow,
  rcpt: { email: string; first_name: string | null; last_name: string | null; properties: Record<string, PropertyValue> | null },
  shared: ComposeShared,
  opts: { test?: boolean } = {},
): Promise<{ subject: string; html: string | undefined; text: string | undefined; headers: Record<string, string>; unsubscribeUrl: string }> {
  const payload: UnsubPayload = {
    e: rcpt.email,
    ...(b.segment_id ? { a: b.segment_id } : {}),
    b: b.id,
    ...(b.topic_id ? { t: b.topic_id } : {}),
    ...(opts.test ? { x: 1 as const } : {}),
  };
  const unsubscribeUrl = await buildUnsubscribeUrl(shared.publicUrl, env, payload);
  const vars: MergeVars = {
    email: rcpt.email,
    first_name: rcpt.first_name,
    last_name: rcpt.last_name,
    unsubscribe_url: unsubscribeUrl,
    properties: rcpt.properties,
    propertyDefs: shared.propertyDefs,
  };

  let subject: string;
  let html: string | undefined;
  let text: string | undefined;
  if (b.html) {
    const out = composeMessage(
      { html: b.html, text: b.text ?? undefined, subject: b.subject, previewText: b.preview_text },
      { vars, postalAddress: shared.postalAddress, publicUrl: shared.publicUrl },
    );
    subject = out.subject;
    html = out.html;
    text = out.text ?? undefined;
  } else {
    // Text-only broadcast: merge, then the text footer when the body has no unsubscribe tag.
    subject = oneLine(renderMergeTags(b.subject, vars));
    text = renderMergeTags(b.text ?? "", vars);
    if (!hasUnsubscribeTag(b.text ?? "", shared.publicUrl) && !b.text?.includes(`${shared.publicUrl}/u/`)) text = `${text.replace(/\s+$/, "")}\n\n${buildFooter({ unsubscribeUrl, postalAddress: shared.postalAddress }).text}`;
  }

  const listUnsub = [`<${unsubscribeUrl}>`, ...(shared.mailto ? [`<mailto:${shared.mailto}?subject=unsubscribe>`] : [])].join(", ");
  return {
    subject,
    html,
    text,
    headers: { "List-Unsubscribe": listUnsub, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    unsubscribeUrl,
  };
}

// ============================================================================ test sends

export interface TestResult {
  id?: string;
  to: string;
  error?: "suppressed" | "invalid" | "failed";
  origin?: string;
  message?: string;
}

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;

/**
 * Test send through the real pipeline (§4.1): test unsubscribe token (`x: 1`), `[test] ` subject, no reply_to,
 * `emails.broadcast_id` null + tag `outbox_test=true`, nothing counted toward the ramp or counters. Suppressed
 * addresses come back as `{to, error:"suppressed", origin}`. 50 test emails per broadcast per day.
 */
export async function sendBroadcastTest(
  env: Env,
  broadcastId: string,
  opts: { to: string | string[]; contactId?: string | null; apiKeyId: string | null; actor: Actor; fallbackBaseUrl?: string | null },
): Promise<TestResult[]> {
  let b = await requireBroadcast(env, broadcastId);
  b = await resolveTemplateContent(env, b).catch(() => b);
  if (!b.html && !b.text) throw new ApiError(422, "validation_error", "Broadcast needs html or text before a test send");
  if (!b.from_addr?.trim()) throw new ApiError(422, "validation_error", "Broadcast needs a from address before a test send");
  if (!b.subject?.trim()) throw new ApiError(422, "validation_error", "Broadcast needs a subject before a test send");

  const list = [...new Set(toArray(opts.to).map((t) => String(t).trim().toLowerCase()).filter(Boolean))];
  if (!list.length) throw new ApiError(422, "validation_error", "`to` needs at least one address");
  if (list.length > 10) throw new ApiError(422, "validation_error", "A test send can go to at most 10 addresses");

  const since = new Date(Date.now() - DAY_MS).toISOString();
  const used =
    (await env.DB.prepare(
      "SELECT COALESCE(SUM(json_extract(meta, '$.count')), 0) AS n FROM broadcast_events WHERE broadcast_id = ? AND kind = 'test_sent' AND created_at >= ?",
    )
      .bind(b.id, since)
      .first<{ n: number }>())?.n ?? 0;
  if (used + list.length > TEST_LIMIT_PER_DAY)
    throw new ApiError(429, "rate_limit_exceeded", `Test sends are limited to ${TEST_LIMIT_PER_DAY} per broadcast per day (${used} used)`);

  const base = (await getPublicUrl(env)) || opts.fallbackBaseUrl || "";
  if (!base) throw new ApiError(422, "validation_error", "The public URL of this deployment is unknown; set PUBLIC_URL so unsubscribe links work");
  const shared = await composeShared(env, base);

  let mergeContact: { first_name: string | null; last_name: string | null; email: string; properties: string | null } | null = null;
  if (opts.contactId) {
    mergeContact = await env.DB.prepare("SELECT email, first_name, last_name, properties FROM contacts WHERE id = ? OR email = ?")
      .bind(opts.contactId, opts.contactId.toLowerCase())
      .first();
    if (!mergeContact) throw new ApiError(404, "not_found", "contact_id not found");
  }

  const suppressed = await suppressedSet(env, list);
  const results: TestResult[] = [];
  let sent = 0;
  for (const to of list) {
    if (!EMAIL_RE.test(to)) {
      results.push({ to, error: "invalid" });
      continue;
    }
    const origin = suppressed.get(to);
    if (origin) {
      results.push({ to, error: "suppressed", origin: origin === "bounced" ? "bounce" : origin === "complained" ? "complaint" : origin });
      continue;
    }
    const c =
      mergeContact ??
      (await env.DB.prepare("SELECT email, first_name, last_name, properties FROM contacts WHERE email = ?").bind(to).first<{
        email: string; first_name: string | null; last_name: string | null; properties: string | null;
      }>());
    try {
      const content = await renderBroadcastEmail(
        env,
        b,
        { email: to, first_name: c?.first_name ?? null, last_name: c?.last_name ?? null, properties: json(c?.properties ?? null, null) },
        shared,
        { test: true },
      );
      const res = await createEmailDetailed(
        env,
        {
          from: b.from_addr,
          to,
          subject: `[test] ${content.subject}`.slice(0, 998),
          ...(content.html !== undefined ? { html: content.html } : {}),
          text: content.text ?? "",
          headers: content.headers,
          tags: [
            { name: "outbox_test", value: "true" },
            { name: "outbox_test_broadcast", value: b.id },
          ],
        },
        { apiKeyId: opts.apiKeyId, baseUrl: shared.publicUrl },
      );
      if (res.outcome === "suppressed") results.push({ to, error: "suppressed", id: res.id });
      else {
        results.push({ id: res.id, to });
        sent++;
      }
    } catch (e) {
      results.push({ to, error: "failed", message: e instanceof Error ? e.message : String(e) });
    }
  }

  if (sent > 0) {
    await env.DB.prepare("UPDATE broadcasts SET last_test_at = ? WHERE id = ?").bind(now(), b.id).run();
  }
  if (sent > 0 || results.length) {
    await logBroadcastEvent(env, b.id, "test_sent", opts.actor, null, {
      count: sent,
      to: results.filter((r) => r.id && !r.error).map((r) => r.to),
      errors: results.filter((r) => r.error).map((r) => ({ to: r.to, error: r.error })),
    });
  }
  return results;
}

// ============================================================================ ramp projection

/** Per-day actuals from the recipients snapshot (sent) and email events (delivered / hard bounced / complained). */
export async function rampActuals(env: Env, broadcastId: string): Promise<{ sent: number; delivered: number; bounced: number; complained: number }[]> {
  const { results } = await env.DB.prepare(
    `SELECT r.ramp_day AS d, COUNT(*) AS sent,
            SUM(CASE WHEN EXISTS (SELECT 1 FROM email_events e WHERE e.email_id = r.email_id AND e.type = 'email.delivered') THEN 1 ELSE 0 END) AS delivered,
            SUM(CASE WHEN EXISTS (SELECT 1 FROM email_events e WHERE e.email_id = r.email_id AND e.type = 'email.bounced'
                 AND COALESCE(json_extract(e.data, '$.bounce.type'), 'Permanent') <> 'Transient') THEN 1 ELSE 0 END) AS bounced,
            SUM(CASE WHEN EXISTS (SELECT 1 FROM email_events e WHERE e.email_id = r.email_id AND e.type = 'email.complained') THEN 1 ELSE 0 END) AS complained
       FROM broadcast_recipients r
      WHERE r.broadcast_id = ? AND r.status = 'sent' AND r.ramp_day IS NOT NULL
      GROUP BY r.ramp_day ORDER BY r.ramp_day`,
  )
    .bind(broadcastId)
    .all<{ d: number; sent: number; delivered: number; bounced: number; complained: number }>();
  const out: { sent: number; delivered: number; bounced: number; complained: number }[] = [];
  for (const r of results) out[r.d] = { sent: r.sent, delivered: r.delivered, bounced: r.bounced, complained: r.complained };
  for (let i = 0; i < out.length; i++) out[i] ??= { sent: 0, delivered: 0, bounced: 0, complained: 0 };
  return out;
}

/** Projected per-day caps of the From domain's warmup ledger (P1), or undefined when it has none / is warm. */
export async function domainCapsFor(env: Env, from: string | null | undefined, fromDay = 1): Promise<DomainCaps | undefined> {
  const domain = from ? domainOf(from) : "";
  if (!domain) return undefined;
  try {
    const w = await env.DB.prepare(
      `SELECT w.cap_today, w.growth, w.max_cap FROM domains d JOIN domain_warmup w ON w.domain_id = d.id WHERE d.name = ? AND w.ended_at IS NULL`,
    )
      .bind(domain)
      .first<{ cap_today: number; growth: number; max_cap: number }>();
    if (!w) return undefined;
    return (day: number) => (day < fromDay ? null : Math.min(w.max_cap, Math.round(w.cap_today * Math.max(1, w.growth) ** (day - fromDay))));
  } catch {
    return undefined;
  }
}

/** GET /broadcasts/:id/ramp: the projection with actual results for past days. Drafts project over current eligibility. */
export async function rampProjectionFor(env: Env, b: BroadcastRow): Promise<RampProjection & { eligible?: number }> {
  const cfg = rampConfigOf(b);
  const tz = safeTz(b.window_tz);
  const launched = !["draft", "scheduled"].includes(b.status);
  if (!launched) {
    const el = await eligibility(env, segmentsOf(b), b.topic_id).catch(() => null);
    const total = el?.eligible ?? 0;
    const start = b.scheduled_at ?? new Date().toISOString();
    return { ...projectRamp(total, cfg, start, tz, await domainCapsFor(env, b.from_addr), { dayGapHours: b.day_gap_hours, timing: b }), eligible: total };
  }
  const actual = await rampActuals(env, b.id);
  const start = b.started_at ?? b.sent_at ?? b.created_at;
  const finished = ["completed", "canceled", "aborted"].includes(b.status);
  const proj = projectRamp(b.total_recipients, cfg, start, tz, await domainCapsFor(env, b.from_addr, b.ramp_day + 1), {
    currentDay: finished ? b.ramp_day + 1 : b.ramp_day,
    paused: b.status === "paused",
    dayGapHours: b.day_gap_hours,
    timing: b,
    actual,
  });
  // The current day's batch: show what was sent so far.
  const cur = proj.days[b.ramp_day];
  if (cur && !finished) {
    const a = actual[b.ramp_day];
    if (a) Object.assign(cur, { sent: a.sent, delivered: a.delivered, bounced: a.bounced, complained: a.complained });
    if (b.ramp_day_done_at && cur.status === "today") cur.status = "done";
  }
  // Real dates for past days: the local date of each day's first send.
  const { results: dates } = await env.DB.prepare(
    "SELECT ramp_day AS d, MIN(sent_at) AS t FROM broadcast_recipients WHERE broadcast_id = ? AND status = 'sent' AND ramp_day IS NOT NULL GROUP BY ramp_day",
  )
    .bind(b.id)
    .all<{ d: number; t: string }>();
  for (const r of dates) {
    const day = proj.days[r.d];
    if (day && r.t) day.date = localDate(new Date(r.t), tz);
  }
  return proj;
}

// ============================================================================ the cron engine

async function completeBroadcast(env: Env, b: BroadcastRow, reason: string | null = null): Promise<boolean> {
  const ts = now();
  const res = await env.DB.prepare(
    "UPDATE broadcasts SET status = 'completed', completed_at = ?, next_batch_at = NULL, updated_at = ? WHERE id = ? AND status = 'running'",
  )
    .bind(ts, ts, b.id)
    .run();
  if (!res.meta.changes) return false;
  const fresh = (await getBroadcast(env, b.id)) ?? b;
  const stats = { sent: fresh.sent_count, failed: fresh.failed_count, skipped: fresh.skipped_count, total: fresh.total_recipients };
  await logBroadcastEvent(env, b.id, "completed", "system", reason, stats);
  await emitWebhook(env, "broadcast.completed", { id: b.id, name: b.name, ...stats });
  return true;
}

/** Mark the current ramp day's batch done (conditional) and log `day_completed` + `broadcast.batch_completed`. */
async function completeDay(env: Env, b: BroadcastRow): Promise<boolean> {
  const ts = now();
  const res = await env.DB.prepare(
    "UPDATE broadcasts SET ramp_day_done_at = ?, updated_at = ? WHERE id = ? AND ramp_day = ? AND ramp_day_done_at IS NULL",
  )
    .bind(ts, ts, b.id, b.ramp_day)
    .run();
  if (!res.meta.changes) return false;
  const a = (await rampActuals(env, b.id))[b.ramp_day] ?? { sent: 0, delivered: 0, bounced: 0, complained: 0 };
  const meta = { day: b.ramp_day + 1, cap: currentDailyCap(b), ...a };
  await logBroadcastEvent(env, b.id, "day_completed", "system", null, meta);
  await emitWebhook(env, "broadcast.batch_completed", { id: b.id, name: b.name, ...meta });
  return true;
}

async function setNextBatch(env: Env, id: string, at: Date | null) {
  await env.DB.prepare("UPDATE broadcasts SET next_batch_at = ? WHERE id = ?").bind(at ? at.toISOString() : null, id).run();
}

type SendErrorKind =
  | { kind: "pause"; message: string } // fails every recipient the same way: stop and alert
  | { kind: "retry"; message: string; rateLimit: boolean } // 429 / 5xx / no error code: try this recipient again later
  | { kind: "fail"; message: string }; // recipient-specific (validation, rejected address, ...)

/** Sort a send error: pause the broadcast, retry the recipient with backoff, or fail the recipient. */
function classifySendError(e: unknown): SendErrorKind {
  if (!(e instanceof ApiError)) return { kind: "retry", rateLimit: false, message: e instanceof Error ? e.message : String(e) };
  const message = `${e.name}: ${e.message}`;
  if (e.statusCode === 403 || e.statusCode === 409) return { kind: "pause", message };
  if (e.statusCode === 429) return { kind: "retry", rateLimit: true, message };
  if (e.statusCode >= 500) return { kind: "retry", rateLimit: false, message };
  return { kind: "fail", message };
}

/**
 * Circuit breaker tripped (see send-reliability.ts): pause with the usual admin alert, then put the recipients that
 * failed in the run back to pending (flagged `breaker_requeued`: they sort after fresh ones and cannot trip it a second
 * time), so an error that hits everyone cannot burn the whole list. The pause is one conditional UPDATE (running, and
 * the counters still as this tick read them), so of two overlapping ticks only one pauses, requeues and alerts.
 */
async function tripCircuitBreaker(
  env: Env,
  b: BroadcastRow,
  d: Extract<CircuitDecision, { trip: true }>,
  lastError: string,
  seen: { consecutive: number; failed: number },
): Promise<void> {
  const paused = await pauseBroadcast(
    env,
    b.id,
    "manual",
    `Sending failed: ${d.summary}. Last error: ${lastError.slice(0, 300)}. Paused with those recipients back in the queue. Fix the cause (check Cloudflare Email Service), then resume.`,
    { metric: "send_failures", value: d.requeue, sample: d.requeue },
    "system",
    true,
    { sql: "consecutive_failures = ? AND failed_count = ?", args: [seen.consecutive, seen.failed] },
  );
  if (!paused) return;
  const res = await env.DB.prepare(
    `UPDATE broadcast_recipients SET status = 'pending', error = NULL, failed_at = NULL, next_attempt_at = NULL, claimed_at = NULL, breaker_requeued = 1
      WHERE id IN (SELECT id FROM broadcast_recipients WHERE broadcast_id = ? AND status = 'failed' AND failed_at IS NOT NULL AND breaker_requeued = 0
                    ORDER BY failed_at DESC, rowid DESC LIMIT ?)`,
  )
    .bind(b.id, d.requeue)
    .run();
  await env.DB.prepare("UPDATE broadcasts SET failed_count = MAX(0, failed_count - ?), consecutive_failures = 0, updated_at = ? WHERE id = ?")
    .bind(res.meta.changes ?? 0, now(), b.id)
    .run();
}

/**
 * Cron step 4 (FEATURE_PLAN §4.1): advance running broadcasts. Per broadcast and tick:
 * rollovers → public URL check → day advance (batch-based, later calendar date, safety re-check) →
 * no_events stall guard → batch complete? → send window → hourly cap → pacing → claim + send ≤ 20 → completion.
 */
export async function processBroadcasts(env: Env, publicUrlArg?: string | null): Promise<number> {
  // Due ones first (no next_batch_at, or due within the next tick), so broadcasts waiting for a window or the next
  // ramp day can't starve a newer one that has work to do.
  const dueBy = new Date(Date.now() + 90_000).toISOString();
  const { results: running } = await env.DB.prepare(
    `SELECT * FROM broadcasts WHERE status = 'running'
      ORDER BY CASE WHEN next_batch_at IS NULL OR next_batch_at <= ? THEN 0 ELSE 1 END, created_at ASC LIMIT ?`,
  )
    .bind(dueBy, MAX_BROADCASTS_PER_TICK)
    .all<BroadcastRow>();
  if (!running.length) return 0;

  const publicUrl = publicUrlArg ?? (await getPublicUrl(env));
  let shared: ComposeShared | null = null;
  let totalSent = 0;

  for (const raw of running) {
    try {
      totalSent += await processOne(env, raw, publicUrl, async () => (shared ??= await composeShared(env, publicUrl!)));
    } catch (e) {
      console.error("processBroadcasts failed for", raw.id, e);
    }
  }
  return totalSent;
}

async function processOne(env: Env, raw: BroadcastRow, publicUrl: string | null, getShared: () => Promise<ComposeShared>): Promise<number> {
  let b = raw;
  const at = new Date();
  const tz = safeTz(b.window_tz);
  const todayLocal = localDate(at, tz);
  const hourKey = at.toISOString().slice(0, 13);

  // 1. Calendar rollovers (sent_today is for the UI and the domain ledger; it does not drive the ramp).
  if (b.sent_today_date !== todayLocal || b.sent_this_hour_key !== hourKey) {
    const resetDay = b.sent_today_date !== todayLocal;
    const resetHour = b.sent_this_hour_key !== hourKey;
    await env.DB.prepare(
      `UPDATE broadcasts SET ${resetDay ? "sent_today = 0, sent_today_date = ?," : ""} ${resetHour ? "sent_this_hour = 0, sent_this_hour_key = ?," : ""} updated_at = updated_at WHERE id = ?`,
    )
      .bind(...(resetDay ? [todayLocal] : []), ...(resetHour ? [hourKey] : []), b.id)
      .run();
    b = {
      ...b,
      ...(resetDay ? { sent_today: 0, sent_today_date: todayLocal } : {}),
      ...(resetHour ? { sent_this_hour: 0, sent_this_hour_key: hourKey } : {}),
    };
  }

  // 2. No https public URL → no working unsubscribe link → never send.
  if (!isPublicHttps(publicUrl)) {
    await pauseBroadcast(env, b.id, "manual", "Public URL missing: set PUBLIC_URL to the https address of this Worker, then resume", { metric: "public_url" });
    return 0;
  }

  // 3. Day advance: day N+1 starts at the first window open on a later local date than day N finished (with no
  // send window: exactly when the minimum gap has elapsed).
  if (b.ramp_day_done_at) {
    const doneAt = Date.parse(b.ramp_day_done_at);
    const doneYmd = localDate(new Date(doneAt), tz);
    // A later local date AND a minimum settle time: a day that ends at 23:50 must not hand over to the next at 00:00.
    const earliest = new Date(Math.max(at.getTime(), doneAt + dayGapMs(b)));
    const nextDay = nextSendTime(b, earliest, laterDateOnly(b, doneYmd));
    if (nextDay > at) {
      await setNextBatch(env, b.id, nextDay);
      return 0;
    }
    // Health gate = the pause rule itself, on cumulative counts (bounces from day N had ≥ day_gap_hours to arrive).
    if (await enforceSafety(env, b)) return 0;
    const adv = await env.DB.prepare(
      "UPDATE broadcasts SET ramp_day = ramp_day + 1, ramp_day_sent = 0, ramp_day_done_at = NULL, updated_at = ? WHERE id = ? AND ramp_day = ? AND ramp_day_done_at IS NOT NULL AND status = 'running'",
    )
      .bind(now(), b.id, b.ramp_day)
      .run();
    if (!adv.meta.changes) return 0;
    b = { ...b, ramp_day: b.ramp_day + 1, ramp_day_sent: 0, ramp_day_done_at: null };
    await logBroadcastEvent(env, b.id, "day_started", "system", null, { day: b.ramp_day + 1, cap: currentDailyCap(b) });
  }

  // 3b. Stall guard: sends without any delivery event can't arm the thresholds.
  const stallAt = Math.min(STALL_MIN_SENT, Math.max(1, b.total_recipients));
  if (b.sent_count >= stallAt && b.delivered_count + b.bounced_count + b.soft_bounced_count + b.complained_count === 0) {
    const oldest = await env.DB.prepare("SELECT MIN(sent_at) AS t FROM broadcast_recipients WHERE broadcast_id = ? AND status = 'sent'")
      .bind(b.id)
      .first<{ t: string | null }>();
    if (oldest?.t && Date.parse(oldest.t) < at.getTime() - STALL_AFTER_MS && !(await hasDeliveryEvents(env, b.id))) {
      await pauseBroadcast(env, b.id, "no_events", `${b.sent_count} sent but no delivery events arrived in 30 minutes. Auto-pause can't protect this send without them.`, {
        metric: "no_events",
        value: 0,
        sample: b.sent_count,
      });
      return 0;
    }
  }

  // 3c. Domain warmup cap reached earlier today: wait for the next ledger (UTC) day instead of retrying every tick.
  if (b.defer_until && Date.parse(b.defer_until) > at.getTime()) return 0;

  // 3d. Provider outage or rate limit seen on the last tick: wait out the back-off.
  if (b.retry_after && Date.parse(b.retry_after) > at.getTime()) return 0;

  // 4. Batch done for today?
  const dayCap = dayCapOf(b);
  if (b.ramp_day_sent >= dayCap) {
    await completeDay(env, b);
    await setNextBatch(env, b.id, nextSendTime(b, new Date(at.getTime() + dayGapMs(b)), laterDateOnly(b, todayLocal)));
    return 0;
  }

  // 5. Send window.
  if (!inWindow(b, at)) {
    await setNextBatch(env, b.id, nextSendTime(b, at));
    return 0;
  }

  // 6. Remaining now = min(day batch left, hourly cap left). Domain cap is enforced per send (DeferError).
  const hourLeft = b.hourly_cap && b.hourly_cap > 0 ? b.hourly_cap - b.sent_this_hour : Infinity;
  const remaining = Math.min(dayCap - b.ramp_day_sent, hourLeft);
  if (remaining <= 0) {
    await setNextBatch(env, b.id, new Date(Date.parse(`${hourKey}:00:00.000Z`) + 3_600_000));
    return 0;
  }

  // 7. Pacing: ≤ 20 per tick; pacing_seconds > 60 is honoured via last_sent_at.
  const spacing = Math.max(1, b.pacing_seconds || 15);
  if (b.last_sent_at && spacing > 60) {
    const elapsed = (at.getTime() - Date.parse(b.last_sent_at)) / 1000;
    if (elapsed < spacing) {
      await setNextBatch(env, b.id, new Date(Date.parse(b.last_sent_at) + spacing * 1000));
      return 0;
    }
  }
  const perTick = Math.max(1, Math.min(MAX_PER_TICK, Math.floor(60 / spacing) || 1, remaining));

  const { results: batch } = await env.DB.prepare(
    `SELECT id, broadcast_id, contact_id, email, first_name, last_name, priority, properties, status, attempts, breaker_requeued
       FROM broadcast_recipients WHERE broadcast_id = ? AND status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
      ORDER BY priority ASC, breaker_requeued ASC, (attempts > 0) ASC, created_at ASC, id ASC LIMIT ?`,
  )
    .bind(b.id, now(), perTick)
    .all<RecipientRow>();

  if (!batch.length) {
    // Everyone left is waiting out a retry back-off: not done, come back when the first one is due.
    const waiting = await env.DB.prepare("SELECT COUNT(*) AS n, MIN(next_attempt_at) AS t FROM broadcast_recipients WHERE broadcast_id = ? AND status = 'pending'")
      .bind(b.id)
      .first<{ n: number; t: string | null }>();
    if (waiting?.n) {
      if (waiting.t) await setNextBatch(env, b.id, new Date(waiting.t));
      return 0;
    }
    const inflight = await env.DB.prepare("SELECT COUNT(*) AS n FROM broadcast_recipients WHERE broadcast_id = ? AND status = 'sending'").bind(b.id).first<{ n: number }>();
    if (!inflight?.n) {
      if (b.ramp_day_sent > 0) await completeDay(env, b);
      await completeBroadcast(env, b);
    }
    return 0;
  }

  const shared = await getShared();
  const replyTo = replyToList(b.reply_to);
  let sent = 0;
  let stop = false;
  let retryRun = 0;
  let lastError = "";

  for (const rec of batch) {
    if (stop) break;
    const claimTs = now();
    // Atomic claim; nothing is claimed once the broadcast is no longer running (a pause landed).
    const claim = await env.DB.prepare(
      `UPDATE broadcast_recipients SET status = 'sending', claimed_at = ?
        WHERE id = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM broadcasts WHERE id = ? AND status = 'running')`,
    )
      .bind(claimTs, rec.id, b.id)
      .run();
    if (!claim.meta.changes) {
      const still = await env.DB.prepare("SELECT status FROM broadcasts WHERE id = ?").bind(b.id).first<{ status: string }>();
      if (still?.status !== "running") break;
      continue;
    }

    // Re-check suppression, unsubscribe, topic and that the contact still exists right before sending.
    const block = await env.DB.prepare(
      `SELECT
         (SELECT 1 FROM suppressions WHERE email = ?1) AS suppressed,
         (SELECT 1 FROM contacts WHERE email = ?1 OR id = ?2 LIMIT 1) AS contact_exists,
         (SELECT MAX(unsubscribed) FROM contacts WHERE email = ?1 OR id = ?2) AS unsubscribed,
         ${b.topic_id ? "(SELECT subscription FROM contact_topics ct JOIN contacts c ON c.id = ct.contact_id WHERE c.email = ?1 AND ct.topic_id = ?3)" : "NULL"} AS topic_sub`,
    )
      .bind(rec.email, rec.contact_id ?? "", ...(b.topic_id ? [b.topic_id] : []))
      .first<{ suppressed: number | null; contact_exists: number | null; unsubscribed: number | null; topic_sub: string | null }>();
    const skipWhy = block?.suppressed
      ? "suppressed"
      : !block?.contact_exists
        ? "contact_deleted"
        : block?.unsubscribed
          ? "unsubscribed"
          : block?.topic_sub === "opt_out"
            ? "topic_opt_out"
            : null;
    if (skipWhy) {
      await env.DB.batch([
        env.DB.prepare("UPDATE broadcast_recipients SET status = 'skipped', error = ?, claimed_at = NULL WHERE id = ?").bind(skipWhy, rec.id),
        env.DB.prepare("UPDATE broadcasts SET skipped_count = skipped_count + 1, updated_at = ? WHERE id = ?").bind(now(), b.id),
      ]);
      continue;
    }

    // Reserve one slot of today's batch atomically, so overlapping ticks can never send past the day cap.
    const finiteCap = Number.isFinite(dayCap);
    const reserve = await env.DB.prepare(
      `UPDATE broadcasts SET ramp_day_sent = ramp_day_sent + 1 WHERE id = ? AND status = 'running' AND ramp_day = ?${finiteCap ? " AND ramp_day_sent < ?" : ""}`,
    )
      .bind(b.id, b.ramp_day, ...(finiteCap ? [dayCap] : []))
      .run();
    if (!reserve.meta.changes) {
      await env.DB.prepare("UPDATE broadcast_recipients SET status = 'pending', claimed_at = NULL WHERE id = ?").bind(rec.id).run();
      stop = true;
      break;
    }
    const unreserve = () =>
      env.DB.prepare("UPDATE broadcasts SET ramp_day_sent = MAX(0, ramp_day_sent - 1) WHERE id = ? AND ramp_day = ?").bind(b.id, b.ramp_day);

    // Set once the provider took the message: from then on a bookkeeping error must never requeue the recipient.
    let accepted = false;
    // Failed for good: stores the error, counts it, and lets the circuit breaker pause the broadcast when it hits everyone.
    // A recipient the breaker already requeued once fails quietly: it neither extends the failure run nor the early rate.
    const failRecipient = async (msg: string) => {
      lastError = msg;
      const ts = now();
      const counts = countsTowardBreaker(rec.breaker_requeued);
      await env.DB.batch([
        env.DB.prepare("UPDATE broadcast_recipients SET status = 'failed', error = ?, failed_at = ?, claimed_at = NULL WHERE id = ?").bind(msg.slice(0, 500), ts, rec.id),
        env.DB.prepare(
          `UPDATE broadcasts SET failed_count = failed_count + 1, consecutive_failures = consecutive_failures + ?, updated_at = ? WHERE id = ?`,
        ).bind(counts ? 1 : 0, ts, b.id),
        unreserve(),
      ]);
      if (!counts) return;
      const c = await env.DB.prepare(
        `SELECT consecutive_failures AS cf, sent_count AS s, failed_count AS f,
                (SELECT COUNT(*) FROM broadcast_recipients WHERE broadcast_id = ?1 AND status = 'failed' AND breaker_requeued = 1) AS rq
           FROM broadcasts WHERE id = ?1`,
      )
        .bind(b.id)
        .first<{ cf: number; s: number; f: number; rq: number }>();
      const d = c ? circuitBreakerDecision({ consecutiveFailures: c.cf, sent: c.s, failed: Math.max(0, c.f - c.rq) }) : ({ trip: false } as const);
      if (c && d.trip) {
        await tripCircuitBreaker(env, b, d, msg, { consecutive: c.cf, failed: c.f });
        stop = true;
      }
    };

    try {
      const content = await renderBroadcastEmail(
        env,
        b,
        { email: rec.email, first_name: rec.first_name, last_name: rec.last_name, properties: json(rec.properties, null) },
        shared,
      );
      const res = await createEmailDetailed(
        env,
        {
          from: b.from_addr,
          to: rec.email,
          ...(replyTo?.length ? { reply_to: replyTo } : {}),
          subject: content.subject,
          ...(content.html !== undefined ? { html: content.html } : {}),
          text: content.text ?? "",
          headers: content.headers,
          tags: [{ name: "broadcast_id", value: b.id }],
        },
        { apiKeyId: null, baseUrl: shared.publicUrl, idempotencyKey: `bc:${b.id}:${rec.email}`, broadcastId: b.id },
      );
      accepted = true;
      const ts = now();
      if (res.outcome === "suppressed") {
        await retryAsync(() =>
          // Idempotent: the counters and the slot release follow only if the recipient really left `sending` (changes()
          // is the previous statement's), so a batch that committed but reported an error cannot count twice.
          env.DB.batch([
            env.DB.prepare("UPDATE broadcast_recipients SET status = 'skipped', error = 'suppressed', email_id = ?, claimed_at = NULL WHERE id = ? AND status = 'sending'").bind(res.id, rec.id),
            env.DB.prepare("UPDATE broadcasts SET skipped_count = skipped_count + 1, updated_at = ? WHERE id = ? AND changes() > 0").bind(ts, b.id),
            env.DB.prepare("UPDATE broadcasts SET ramp_day_sent = MAX(0, ramp_day_sent - 1) WHERE id = ? AND ramp_day = ? AND changes() > 0").bind(b.id, b.ramp_day),
          ]),
        );
        continue;
      }
      // Recipient + counters in one transaction, so a reaped resend never double-counts (ramp_day_sent was reserved above).
      // A success ends any failure run (circuit breaker). Retried: the message is out, so this must land.
      await retryAsync(() =>
        env.DB.batch([
          env.DB.prepare("UPDATE broadcast_recipients SET status = 'sent', email_id = ?, sent_at = ?, ramp_day = ?, claimed_at = NULL, error = NULL, next_attempt_at = NULL WHERE id = ? AND status = 'sending'").bind(
            res.id, ts, b.ramp_day, rec.id,
          ),
          // Counters only when the line above changed a row (a committed-then-retried batch must not double count).
          env.DB.prepare(
            `UPDATE broadcasts SET sent_count = sent_count + 1, sent_today = sent_today + 1, sent_this_hour = sent_this_hour + 1,
               consecutive_failures = 0, last_sent_at = ?, updated_at = ? WHERE id = ? AND changes() > 0`,
          ).bind(ts, ts, b.id),
        ]),
      );
      retryRun = 0;
      sent++;
    } catch (e) {
      if (accepted) {
        // The provider has the message but the recipient row could not be updated. Leave it `sending`: the reaper sees
        // the stored email (message_id/sent_at) and marks it sent instead of sending again.
        console.error("broadcast recipient bookkeeping failed after send; the reaper will reconcile", b.id, rec.id, e);
        continue;
      }
      if (e instanceof DeferError) {
        // The domain ledger counts per UTC day: wait for the next one (logged once, not every minute).
        const nextUtcDay = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1));
        await env.DB.batch([
          env.DB.prepare("UPDATE broadcast_recipients SET status = 'pending', claimed_at = NULL WHERE id = ?").bind(rec.id),
          unreserve(),
        ]);
        if (await deferColumn(env))
          await env.DB.prepare("UPDATE broadcasts SET defer_until = ? WHERE id = ?").bind(nextUtcDay.toISOString(), b.id).run();
        await setNextBatch(env, b.id, nextSendTime(b, nextUtcDay));
        await logBroadcastEvent(env, b.id, "deferred", "system", e.message, { domain: e.domain, cap: e.cap, until: nextUtcDay.toISOString() });
        stop = true;
        break;
      }
      const err = classifySendError(e);
      if (err.kind === "pause") {
        await env.DB.batch([
          env.DB.prepare("UPDATE broadcast_recipients SET status = 'pending', claimed_at = NULL WHERE id = ?").bind(rec.id),
          unreserve(),
        ]);
        // An automatic stop the owner must hear about (account suspended, sender not verified, domain not ready).
        await pauseBroadcast(env, b.id, "manual", `Sending failed: ${err.message}`, { metric: "send_error" }, "system", true);
        stop = true;
        break;
      }
      if (err.kind === "retry") {
        // 429 / 5xx / no error code: this recipient waits (1, 2, 4, 8, 16 min), the others carry on. After the max
        // attempts it fails with the last error. A rate limit is account-wide, and a run of retryable errors means
        // the provider is down: stop the tick and back the whole broadcast off.
        const d = decideRetry(rec.attempts, Date.now());
        if (d.action === "fail") {
          await failRecipient(`${err.message} (gave up after ${d.attempts} attempts)`);
          if (stop) break;
          continue;
        }
        await env.DB.batch([
          env.DB.prepare("UPDATE broadcast_recipients SET status = 'pending', claimed_at = NULL, attempts = ?, next_attempt_at = ?, error = ? WHERE id = ?").bind(
            d.attempts, d.nextAttemptAt, err.message.slice(0, 500), rec.id,
          ),
          unreserve(),
        ]);
        console.error("broadcast send error (will retry)", b.id, rec.id, `attempt ${d.attempts}`, err.message);
        retryRun++;
        if (err.rateLimit || retryRun >= OUTAGE_RUN) {
          const until = err.rateLimit ? d.nextAttemptAt : new Date(Date.now() + OUTAGE_PAUSE_MS).toISOString();
          await env.DB.prepare("UPDATE broadcasts SET retry_after = ? WHERE id = ?").bind(until, b.id).run();
          await setNextBatch(env, b.id, new Date(until));
          stop = true;
          break;
        }
        continue;
      }
      await failRecipient(err.message.slice(0, 500));
      if (stop) break;
    }
  }

  // 8. After the batch: day batch complete? everyone done? next send hint.
  const fresh = await getBroadcast(env, b.id);
  if (!fresh || fresh.status !== "running") return sent;
  const left = await env.DB.prepare(
    "SELECT SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN status = 'sending' THEN 1 ELSE 0 END) AS sending FROM broadcast_recipients WHERE broadcast_id = ?",
  )
    .bind(b.id)
    .first<{ pending: number | null; sending: number | null }>();
  if (!left?.pending && !left?.sending) {
    if (fresh.ramp_day_sent > 0) await completeDay(env, fresh);
    await completeBroadcast(env, fresh);
    return sent;
  }
  if (fresh.ramp_day_sent >= dayCapOf(fresh)) {
    await completeDay(env, fresh);
    await setNextBatch(env, b.id, nextSendTime(fresh, new Date(Date.now() + dayGapMs(fresh)), laterDateOnly(fresh, todayLocal)));
  } else if (!stop) {
    const next = new Date(Math.max(Date.now() + 1000, Date.parse(fresh.last_sent_at ?? now()) + Math.max(60, spacing) * 1000));
    await setNextBatch(env, b.id, nextSendTime(fresh, next));
  }
  return sent;
}

let hasDeferColumn: boolean | null = null;
/** Whether migration 0008 (broadcasts.defer_until) is applied; cached per isolate. */
async function deferColumn(env: Env): Promise<boolean> {
  if (hasDeferColumn !== null) return hasDeferColumn;
  try {
    await env.DB.prepare("SELECT defer_until FROM broadcasts LIMIT 0").all();
    hasDeferColumn = true;
  } catch {
    hasDeferColumn = false;
  }
  return hasDeferColumn;
}

/** Address helper kept for callers that need the bare email of a From header. */
export const fromEmail = (from: string) => addressEmail(from);
