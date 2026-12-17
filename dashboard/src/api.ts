import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/* =====================================================================================
 * Orangepost dashboard API client.
 * - `api()` is the raw fetch wrapper (Bearer token, JSON or FormData bodies, typed errors).
 * - `useApi()` is the read hook (first-load skeletons, stale-while-polling, backoff).
 * - `xxxApi` objects below are typed clients for every endpoint in FEATURE_PLAN §5.
 *   Each GET has a matching `…Path()` builder so pages can feed it to `useApi`.
 * ===================================================================================== */

/* ---------- shared ---------- */

export interface List<T> { object: "list"; has_more: boolean; data: T[] }
export interface Deleted { object: string; id: string; deleted: true }
export interface Ref { object: string; id: string }
export interface Page { limit?: number; after?: string; before?: string }

const enc = encodeURIComponent;
/** "?a=1&b=2" from an object; skips null/undefined/""; arrays are comma-joined. */
export function qs(params?: object): string {
  if (!params) return "";
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === "" || v === false) continue;
    p.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}

/* ---------- emails ---------- */

export type Status =
  | "scheduled" | "queued" | "sent" | "delivered" | "delivery_delayed"
  | "bounced" | "complained" | "failed" | "suppressed" | "canceled";

export const STATUSES: Status[] = [
  "scheduled", "queued", "sent", "delivered", "delivery_delayed",
  "bounced", "complained", "failed", "suppressed", "canceled",
];

export interface Email {
  id: string;
  object?: "email";
  from: string;
  to: string[];
  cc?: string[] | null;
  bcc?: string[] | null;
  reply_to?: string[] | string | null;
  subject: string;
  html?: string | null;
  text?: string | null;
  tags?: { name: string; value: string }[] | null;
  status: Status;
  last_event?: string | null;
  scheduled_at?: string | null;
  created_at: string;
  sent_at?: string | null;
  opened_at?: string | null;
  clicked_at?: string | null;
  error?: string | null;
  attachments?: { filename: string; content_type?: string; size?: number; inline?: boolean }[] | null;
  message_id?: string | null;
  broadcast_id?: string | null;
  api_key_id?: string | null;
  topic_id?: string | null;
}
export interface EmailList { object: "list"; has_more: boolean; data: Email[] }
export interface EmailEvent {
  id: string; type: string; recipient?: string | null;
  data?: Record<string, any> | null; created_at: string;
}
export interface EmailListParams extends Page {
  status?: string; q?: string; domain?: string; broadcast_id?: string; api_key_id?: string;
  /** ISO day or timestamp */
  from?: string; to?: string;
}
export interface SendEmailInput {
  from: string; to: string | string[]; subject?: string; html?: string; text?: string;
  cc?: string | string[]; bcc?: string | string[]; reply_to?: string | string[];
  scheduled_at?: string; tags?: { name: string; value: string }[];
  template?: { id: string; variables?: Record<string, string | number> }; topic_id?: string;
}

/* ---------- stats ---------- */

export type Totals = Partial<Record<Status | "opened" | "clicked", number>>;
export interface Stats { days: number; totals: Totals; series: ({ day: string } & Totals)[] }

export type HealthLevel = "healthy" | "warning" | "flagged" | "critical" | "suspended" | "quiet" | "insufficient";
export interface HealthStats {
  level: HealthLevel;
  bounce_rate_7d: number | null;
  complaint_rate_7d: number | null;
  sent_7d?: number; delivered_7d?: number;
  thresholds: Record<string, { bounce: number; complaint: number }> | Record<string, unknown>;
  history: { day: string; level: HealthLevel; bounce_rate_7d: number | null; complaint_rate_7d: number | null }[];
}
export interface AudienceStats { all: number; subscribed: number; unsubscribed: number; suppressed: number; growth_30d: { day: string; n: number }[] }

/* ---------- domains ---------- */

export interface DomainOutbox {
  health: HealthLevel;
  bounce_7d: number; complaint_7d: number;
  sent_today: number; cap_today: number | null;
  warmup_day: number | null; warmup_days: number | null;
  last_sent_at: string | null;
  volume_14d?: number[];
}
/** GET /domains row. Keeps the legacy top-level `emails` + `last_sent_at` during the transition. */
export interface Domain {
  name: string;
  emails: number;
  last_sent_at?: string | null;
  id?: string; object?: "domain";
  status?: "verified" | "pending" | "not_started" | "failed";
  region?: string; created_at?: string;
  outbox?: DomainOutbox;
}
export interface DomainV2 { id: string; object: "domain"; name: string; status: "verified" | "pending" | "not_started" | "failed"; created_at: string; region: string; outbox: DomainOutbox }
export interface DnsRecord { record: "SPF" | "DKIM" | "DMARC" | "MX"; name: string; type: string; ttl: string | number; status: "verified" | "pending" | "failed" | "not_started"; value: string; priority?: number }
export interface DomainDetail extends DomainV2 { records: DnsRecord[]; open_tracking: boolean; click_tracking: boolean; transactional_policy?: string | null }
export interface DomainWarmup {
  domain_id: string; day: number; cap_today: number | null; sent_today: number;
  start_cap: number; growth: number; max_cap: number; gate_on_health: boolean;
  history: { day: number; date: string; cap: number; sent: number; bounced: number; complained: number }[];
}
export interface DomainWarmupPatch { start_cap?: number; growth?: number; max_cap?: number; gate_on_health?: boolean; end?: true }

/* ---------- keys, webhooks, setup ---------- */

export interface ApiKey {
  id: string; name: string; prefix: string;
  permission: "full_access" | "sending_access";
  created_at: string; last_used_at?: string | null;
  domain_id?: string | null;
}
export interface Webhook {
  id: string; endpoint: string; events: string[]; enabled: boolean; created_at: string;
  status?: "enabled" | "disabled";
  ok_24h?: number; failed_24h?: number; signing_secret?: string;
}
export interface Delivery {
  id: string; event_type: string; status: "pending" | "succeeded" | "failed";
  attempts: number; response_status?: number | null; last_error?: string | null;
  created_at: string; updated_at: string;
}
export interface WebhookEvent { id: string; type: string; created_at: string; status: "pending" | "attempting" | "success" | "failed"; next_attempt_at?: string | null; payload?: unknown }
export interface WebhookAttempt { id: string; status: number | null; error?: string | null; duration_ms?: number | null; created_at: string }

export interface SetupCheck {
  id: string; title: string; ok: boolean; detail: string; optional?: boolean;
  /** Optional for transactional mail, but broadcasts can't launch until it passes (e.g. Require postal address). */
  blocks_broadcasts?: boolean;
  action?: { label: string; href?: string; command?: string };
}
export interface SetupStatus { checks: SetupCheck[]; public_url: string | null; events_flowing?: boolean; /** `Sender <hello@domain>` for the test email, null until a domain is known. */ test_from?: string | null }

export const WEBHOOK_EVENTS = [
  "*", "email.scheduled", "email.sent", "email.delivered", "email.delivery_delayed",
  "email.bounced", "email.complained", "email.failed", "email.suppressed",
  "email.opened", "email.clicked", "email.canceled",
  "contact.created", "contact.updated", "contact.deleted", "contact.topics.updated",
  "suppression.added", "suppression.removed",
  "broadcast.started", "broadcast.paused", "broadcast.resumed", "broadcast.completed", "broadcast.aborted",
];

/* ---------- broadcasts (DESIGN_SPEC §8) ---------- */

export type BroadcastStatus = "draft" | "scheduled" | "queued" | "sent" | "canceled";
export type BroadcastState = "draft" | "scheduled" | "running" | "paused" | "completed" | "canceled" | "aborted";
export type PauseKind = "auto" | "manual" | "hard_stop" | "health" | "no_events";
export type SafetyPreset = "conservative" | "balanced" | "aggressive" | "custom";
export type RampMode = "flat" | "multiplier" | "schedule" | "none";

export interface BroadcastCounts { total: number; pending: number; sent: number; delivered: number; bounced: number; soft_bounced: number; complained: number; opened: number; clicked: number; unsubscribed: number; failed: number; skipped: number }
/** pause_on_complaint: first spam complaint on day 1 pauses. pause_on_bounce: first hard bounce (any day) pauses, once. */
export interface BroadcastSafety { preset: SafetyPreset; max_bounce_rate: number; max_complaint_rate: number; min_sample: number; pause_on_complaint: boolean; pause_on_bounce: boolean }
export interface BroadcastWindow { start: string; end: string; tz: string }
export interface BroadcastOutbox {
  state: BroadcastState;
  created_via: "api" | "dashboard";
  /** day is 1-based for display. schedule may end with "rest" = everything left that day. */
  ramp: { mode: RampMode; start: number | null; multiplier: number | null; daily_cap: number | null; schedule: (number | "rest")[] | null; day: number; day_sent?: number; day_done_at?: string | null; days_total: number | null; day_gap_hours?: number };
  cap_today: number | null; sent_today: number; next_batch_at: string | null;
  window: BroadcastWindow | null; pacing_seconds: number; hourly_cap: number | null;
  safety: BroadcastSafety;
  /** bounce = bounced / (delivered + bounced); complaint = complained / delivered; null below the floor */
  rates: { bounce: number | null; complaint: number | null; settled: number };
  counts: BroadcastCounts;
  pause: { reason: string | null; kind: PauseKind | null; metric: "bounce" | "complaint" | "first_complaint" | "first_bounce" | null; value: number | null; threshold: number | null; at: string | null; auto_cancel_at: string | null };
  last_test_at: string | null; content_updated_at: string;
  template_id?: string | null;
  /** Visual editor document (EmailDoc JSON) behind html; null when html is hand-written. Absent in list items. */
  editor_json?: unknown | null;
}
export interface Broadcast {
  id: string; object: "broadcast"; name: string;
  segment_id: string; audience_id: string; topic_id: string | null;
  /** [ext] every targeted segment (first = segment_id) */
  segment_ids?: string[];
  from: string; subject: string; reply_to: string[] | null; preview_text: string | null;
  html: string | null; text: string | null;
  status: BroadcastStatus; created_at: string; scheduled_at: string | null; sent_at: string | null;
  outbox: BroadcastOutbox;
}
export interface BroadcastListItem {
  id: string; object?: "broadcast"; name: string; audience_id: string; segment_id: string; segment_ids?: string[]; status: BroadcastStatus;
  created_at: string; scheduled_at: string | null; sent_at: string | null; topic_id: string | null;
  subject?: string; from?: string;
  outbox?: { state: BroadcastState; counts: BroadcastCounts; next_batch_at?: string | null; pause?: BroadcastOutbox["pause"]; rates?: BroadcastOutbox["rates"]; ramp?: BroadcastOutbox["ramp"]; created_via?: "api" | "dashboard" };
}
/** day_gap_hours: minimum hours between ramp days (0-48); a warmup with only this field keeps the ramp. */
export interface WarmupInput { mode: RampMode; start?: number; multiplier?: number; schedule?: (number | "rest")[]; daily_cap?: number; day_gap_hours?: number }
export interface BroadcastInput {
  segment_id?: string; segment_ids?: string[]; audience_id?: string; from?: string; subject?: string; reply_to?: string | string[];
  preview_text?: string | null; html?: string | null; text?: string | null; name?: string; topic_id?: string | null;
  send?: boolean; scheduled_at?: string | null; draft?: boolean; template_id?: string | null;
  /** Visual editor document ({version: 1, ...}, < 1 MB) or null to detach. Stored only; html is what sends. */
  editor_json?: unknown | null;
  warmup?: WarmupInput; safety?: Partial<BroadcastSafety>; window?: BroadcastWindow | null; hourly_cap?: number | null; pacing_seconds?: number;
}
export interface RampDay { day: number; date: string; planned: number; cap_domain: number | null; sent: number | null; delivered: number | null; bounced: number | null; complained: number | null; status: "done" | "today" | "planned" | "paused" }
export interface RampProjection { days: RampDay[]; reached_all_on: string | null; total: number }
export interface RampPreviewInput { total: number; warmup: WarmupInput; start_at?: string; tz?: string; from?: string }
export type PreflightSeverity = "ok" | "warning" | "critical";
export interface PreflightCheck { id: string; severity: PreflightSeverity; overridable: boolean; message: string; count?: number; sample?: string[]; fix?: { kind: "add_unsubscribe" | "suppress" | "open_setup" | "open_settings" | "replace"; label: string; emails?: string[] } }
export interface PreflightResult { status: PreflightSeverity; eligible: number; checks: PreflightCheck[] }
export interface BroadcastEvent { id: string; kind: string; actor: string | null; reason: string | null; meta: Record<string, any> | null; created_at: string }
export type RecipientType = "sent" | "delivered" | "opened" | "clicked" | "bounced" | "complained" | "unsubscribed" | "suppressed" | "skipped" | "pending";
export interface BroadcastRecipient {
  id: string; contact_id: string | null; email: string; count?: number; bounce_type?: string | null; clicked_links?: { url: string; clicks: number }[];
  /** recipient row state: sent | skipped | pending */
  status?: string;
  /** latest email status once sent (delivered, bounced, …) */
  email_status?: string | null; email_id?: string | null; error?: string | null;
  sent_at?: string | null; ramp_day?: number | null; opens?: number; clicks?: number; created_at?: string;
}
export interface ClickedLink { id: string; url: string; clicks: number; unique_clicks: number }
export interface TestSendResult { data: ({ id: string; to: string } | { to: string; error: "suppressed" | "invalid"; origin?: string })[] }

/* ---------- audience ---------- */

export type PropertyValue = string | number | null;
export interface Contact {
  id: string; object: "contact"; email: string; first_name: string | null; last_name: string | null;
  unsubscribed: boolean; created_at: string;
  properties?: Record<string, { value: PropertyValue; type: "string" | "number" }>;
  segments?: { id: string; name: string }[];
  priority?: number | null; tier?: string | null;
  /** [ext] suppression origin when the address is on the suppression list */
  suppressed?: Suppression["origin"] | null;
}
export interface ContactListItem { id: string; object?: "contact"; email: string; first_name: string | null; last_name: string | null; created_at: string; unsubscribed: boolean; segments?: { id: string; name: string }[]; suppressed?: Suppression["origin"] | null; priority?: number | null; tier?: string | null }
export interface ContactListParams extends Page { segment_id?: string; email?: string; search?: string; topic_id?: string; status?: "subscribed" | "unsubscribed" | "bounced" | "complained" | "suppressed" }
export interface ContactInput {
  email: string; first_name?: string | null; last_name?: string | null; unsubscribed?: boolean;
  properties?: Record<string, PropertyValue>; segments?: { id: string }[]; topics?: { id: string; subscription: "opt_in" | "opt_out" }[];
  audience_id?: string; priority?: number; tier?: string;
}
export type ContactPatch = Partial<Omit<ContactInput, "segments" | "topics" | "audience_id">>;
export interface ContactTopic { id: string; name: string; description: string | null; subscription: "opt_in" | "opt_out" }

/** Segment filter (see src/worker/lib/segment-filter.ts). A segment with a filter is dynamic: members = matching contacts. */
export type FilterField = "email" | "first_name" | "last_name" | "property" | "created_at" | "status" | "topic";
export interface FilterRule { field: FilterField; op: string; value?: string; key?: string }
export interface SegmentFilter { match: "all" | "any"; rules: FilterRule[] }
export interface SegmentPreview { object: "segment_preview"; count: number; subscribed_count: number; sample: string[] }
export interface Segment { id: string; object: "segment"; name: string; created_at: string; contacts_count?: number; subscribed_count?: number; broadcasts_count?: number; filter?: SegmentFilter | null; dynamic?: boolean }
export interface Audience { id: string; object: "audience"; name: string; created_at: string }
export interface Topic { id: string; object: "topic"; name: string; description: string | null; default_subscription: "opt_in" | "opt_out"; visibility: "public" | "private"; created_at: string; subscribers?: number }
export interface TopicInput { name: string; default_subscription: "opt_in" | "opt_out"; description?: string | null; visibility?: "public" | "private" }
export interface ContactProperty { id: string; object: "contact_property"; key: string; type: "string" | "number"; fallback_value: string | number | null; created_at: string; used_in?: number }

/** Resend's enum is bounce | complaint | manual; "invalid" is an Orangepost extension. Unsubscribes are never suppressions. */
export interface Suppression { id: string; object: "suppression"; email: string; origin: "bounce" | "complaint" | "manual" | "invalid"; source_id: string | null; created_at: string }
export interface SuppressionListParams extends Page { origin?: Suppression["origin"]; email?: string }

export interface ContactImport {
  id: string; object: "contact_import"; status: "queued" | "in_progress" | "completed" | "failed";
  created_at: string; completed_at: string | null;
  counts: { total: number; created: number; updated: number; skipped: number; failed: number };
  errors?: { row: number; email: string | null; reason: string }[]; cursor?: number; failure_reason?: string | null;
}
export interface ImportColumnMap {
  email: string; first_name?: string; last_name?: string; unsubscribed?: string;
  properties?: Record<string, { column: string; type: "string" | "number" }>;
  priority?: string; tier?: string;
}
export interface ImportInput {
  file: File | Blob; column_map: ImportColumnMap; on_conflict?: "upsert" | "skip";
  segments?: { id: string }[]; topics?: { id: string; subscription: "opt_in" | "opt_out" }[];
}
export interface ImportValidation {
  object?: "contact_import_validation";
  total: number; valid: number; duplicates: number;
  invalid: { row: number; email: string | null; reason: string }[];
  suppressed: { row: number; email: string; origin: string }[];
  role: { row: number; email: string }[];
  typos: { row: number; email: string; suggestion: string }[];
  counts?: { invalid: number; duplicates: number; suppressed: number; role: number; typos: number; new: number; existing: number; existing_unsubscribed: number };
  [k: string]: unknown;
}

/* ---------- templates ---------- */

export interface TemplateVariable { id: string; key: string; type: "string" | "number"; fallback_value: string | number | null; created_at?: string; updated_at?: string }
export interface Template {
  id: string; object: "template"; name: string; alias: string | null; status: "draft" | "published";
  published_at: string | null; created_at: string; updated_at: string;
  subject?: string | null; from?: string | null; reply_to?: string[] | null; html?: string; text?: string | null;
  variables?: TemplateVariable[]; has_unpublished_versions?: boolean; current_version_id?: string | null;
  /** Visual editor document (EmailDoc JSON) behind html; null when html is hand-written. Detail only. */
  editor_json?: unknown | null;
}
export interface TemplateInput {
  name: string; html: string; alias?: string | null; from?: string | null; subject?: string | null; reply_to?: string[] | null; text?: string | null;
  variables?: { key: string; type: "string" | "number"; fallback_value?: string | number | null }[];
  /** Visual editor document ({version: 1, ...}, < 1 MB) or null to detach. Copied on duplicate and into versions. */
  editor_json?: unknown | null;
}
export interface TemplateVersion { id: string; version: number; published: boolean; created_at: string }
/** GET /templates/:id/versions/:vid: the version's full content. */
export interface TemplateVersionDetail extends TemplateVersion {
  subject?: string | null; from?: string | null; reply_to?: string[] | null; html?: string | null; text?: string | null;
  variables?: TemplateVariable[]; editor_json?: unknown | null;
}
export interface ResourceInUse { statusCode: 409; name: "resource_in_use"; message: string; used_by: { object: string; id: string; name: string; status: string }[] }

/* ---------- settings ---------- */

/** Settings > Broadcast defaults: what a new broadcast starts with (each broadcast can override them). */
export type DeliveryDefault = "gradual" | "all_at_once";
export interface BroadcastDefaults {
  /** How a new broadcast is delivered when nothing else is chosen (built-in gradual). */
  delivery_mode: DeliveryDefault;
  safety_preset: SafetyPreset; window: BroadcastWindow | null; pacing_seconds: number | null;
  /** Daily volumes for a new gradual send (built-in 50, 100, 150, rest). */
  warmup_schedule: (number | "rest")[];
  /** Minimum hours between ramp days (built-in 8). */
  day_gap_hours: number;
  pause_on_bounce: boolean; pause_on_complaint: boolean;
}
/** Optional Cloudflare API token connection (Settings, Advanced). The token is write-only and never returned. */
export interface CloudflareConnection {
  connected: boolean; source: "secret" | "dashboard" | null; token_last4: string | null;
  account_id: string | null; account_name: string | null; verified_at: string | null;
  missing_permissions: string[];
  /** Set when the token sees several accounts and none is chosen yet. */
  accounts: { id: string; name: string }[] | null;
  events_queue: string;
}
export interface Settings {
  public_url: string | null; public_url_ok: boolean;
  /** Absent only on older deployments. */
  cloudflare?: CloudflareConnection;
  postal_address: string | null; admin_email: string | null; sender_name: string | null;
  /** true: a missing postal address blocks launch; false (default): preflight only warns. */
  require_postal_address: boolean;
  preference_page: { title: string | null; description: string | null; logo_url: string | null };
  defaults: BroadcastDefaults;
  /** ISO time the welcome flow was finished or skipped; null until then. */
  onboarded_at: string | null;
  /** Daily digest email to the alert address. Default off. */
  digest_enabled?: boolean;
}
/** null resets a default to the built-in value. warmup_schedule also accepts text ("50, 100, 150, rest"). */
export type SettingsPatch = Partial<{
  postal_address: string | null; admin_email: string | null; sender_name: string | null; require_postal_address: boolean | null; digest_enabled: boolean | null;
  /** api_token saves and verifies it (null disconnects); account_id picks one when the token sees several; verify re-checks. */
  cloudflare: { api_token?: string | null; account_id?: string; verify?: boolean };
  /** true stamps onboarded_at now; false or null clears it (shows the welcome flow again). */
  onboarded: boolean | null;
  preference_page: Partial<Settings["preference_page"]>;
  defaults: Partial<{ [K in Exclude<keyof BroadcastDefaults, "warmup_schedule">]: BroadcastDefaults[K] | null }> & { warmup_schedule?: BroadcastDefaults["warmup_schedule"] | string | null };
}>;

/* =====================================================================================
 * auth store
 * ===================================================================================== */

const KEY = "outbox.token";
function readToken(): string {
  try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; }
}
interface AuthState { token: string; error: string | null }
let state: AuthState = { token: readToken(), error: null };
/** true once a request with the current token has succeeded (a later 401 means the session ended) */
let validated = false;
const listeners = new Set<() => void>();
function set(next: AuthState) { state = next; listeners.forEach((l) => l()); }

export function useAuth(): AuthState {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => state,
  );
}
export function getToken() { return state.token; }
export function saveToken(token: string) {
  try { localStorage.setItem(KEY, token); } catch { /* storage unavailable */ }
  validated = false;
  set({ token, error: null });
}
export function signOut(error: string | null = null) {
  try { localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
  validated = false;
  set({ token: "", error });
}

/* =====================================================================================
 * fetch
 * ===================================================================================== */

/** Parsed `{statusCode, name, message}` plus extension keys (`field`, `used_by`, …) in `body`. */
export class ApiError extends Error {
  status: number;
  statusCode: number;
  override name: string;
  body: Record<string, any> | null;
  field?: string;
  constructor(message: string, status: number, name = "application_error", body: Record<string, any> | null = null) {
    super(message);
    this.status = status;
    this.statusCode = status;
    this.name = name;
    this.body = body;
    if (body && typeof body.field === "string") this.field = body.field;
  }
  get notFound() { return this.status === 404 || this.name === "not_found"; }
}

const AUTH_ERRORS = new Set(["missing_api_key", "invalid_api_key", "restricted_api_key"]);

export interface ApiInit { method?: string; body?: unknown; signal?: AbortSignal; headers?: Record<string, string> }

export async function api<T = unknown>(path: string, init: ApiInit = {}): Promise<T> {
  const isForm = typeof FormData !== "undefined" && init.body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      signal: init.signal,
      headers: {
        Authorization: `Bearer ${state.token}`,
        ...(init.body !== undefined && !isForm ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
      body: init.body === undefined ? undefined : isForm ? (init.body as FormData) : JSON.stringify(init.body),
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError("Could not reach the Orangepost API. Check your connection.", 0, "network_error");
  }
  let json: any = null;
  try { json = await res.json(); } catch { /* empty body */ }
  const message: string = json?.message ?? res.statusText ?? "Request failed";
  const name: string = json?.name ?? (res.status === 404 ? "not_found" : "application_error");
  if (res.status === 401 || AUTH_ERRORS.has(name)) {
    signOut(validated ? "Your session ended. Paste the admin token again." : message || "That token was rejected.");
    throw new ApiError(message, res.status, name, json);
  }
  if (!res.ok) throw new ApiError(message, res.status, name, json);
  validated = true;
  return json as T;
}

const get = <T>(path: string) => api<T>(path);
const post = <T>(path: string, body: unknown = {}) => api<T>(path, { method: "POST", body });
const patch = <T>(path: string, body: unknown) => api<T>(path, { method: "PATCH", body });
const del = <T>(path: string) => api<T>(path, { method: "DELETE" });

/* =====================================================================================
 * read hook
 * ===================================================================================== */

export interface ApiState<T> {
  data?: T;
  /** message string (kept for older pages) */
  error?: string;
  /** the parsed error */
  err?: ApiError;
  /** true until the first response (show skeletons only then) */
  loading: boolean;
  /** a request is in flight while data is already shown (toolbar sweep) */
  refreshing: boolean;
  notFound: boolean;
  /** ms timestamp of the last successful load */
  updated?: number;
  reload: () => void;
  refetch: () => void;
  /** optimistic local update */
  mutate: (fn: (d: T | undefined) => T | undefined) => void;
}

const BACKOFF = [5000, 15000, 60000];

/**
 * `useApi<T>(path, pollMs)`. Pass `null` to skip. Keeps stale data on refresh failures and retries
 * with backoff 5s → 15s → 60s while polling.
 */
export function useApi<T>(path: string | null, pollMs = 0): ApiState<T> {
  const [s, setS] = useState<{ data?: T; err?: ApiError; inflight: boolean; updated?: number; path: string | null }>({ inflight: path !== null, path });
  const [tick, setTick] = useState(0);
  const fails = useRef(0);

  useEffect(() => {
    if (path === null) { setS({ inflight: false, path }); return; }
    const ac = new AbortController();
    setS((p) => (p.path === path ? { ...p, inflight: true } : { inflight: true, path }));
    api<T>(path, { signal: ac.signal })
      .then((data) => { fails.current = 0; setS({ data, inflight: false, updated: Date.now(), path }); })
      .catch((e: Error) => {
        if (e.name === "AbortError") return;
        fails.current += 1;
        const err = e instanceof ApiError ? e : new ApiError(e.message, 0);
        setS((p) => ({ ...p, err, inflight: false }));
      });
    return () => ac.abort();
  }, [path, tick]);

  useEffect(() => {
    if (path === null || (!pollMs && !s.err)) return;
    if (s.inflight) return;
    // poll normally; after a failure, retry with backoff (only while polling or when data exists)
    let delay = pollMs;
    if (s.err) {
      if (!pollMs || s.err.notFound || s.err.status === 422 || s.err.status === 400) return;
      delay = BACKOFF[Math.min(fails.current - 1, BACKOFF.length - 1)] ?? pollMs;
    }
    if (!delay) return;
    const id = window.setTimeout(() => setTick((t) => t + 1), delay);
    return () => window.clearTimeout(id);
  }, [pollMs, path, s.inflight, s.err, s.updated]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const mutate = useCallback((fn: (d: T | undefined) => T | undefined) => setS((p) => ({ ...p, data: fn(p.data) })), []);
  const same = s.path === path;
  const data = same ? s.data : undefined;
  return {
    data,
    error: same ? s.err?.message : undefined,
    err: same ? s.err : undefined,
    loading: path !== null && data === undefined && (!same || s.inflight || (!s.err && !s.updated)),
    refreshing: same && s.inflight && data !== undefined,
    notFound: !!(same && s.err?.notFound),
    updated: same ? s.updated : undefined,
    reload,
    refetch: reload,
    mutate,
  };
}

/* =====================================================================================
 * typed clients (FEATURE_PLAN §5)
 * ===================================================================================== */

export const emailsApi = {
  listPath: (p: EmailListParams = {}) => `/emails${qs(p)}`,
  list: (p: EmailListParams = {}) => get<EmailList>(emailsApi.listPath(p)),
  getPath: (id: string) => `/emails/${enc(id)}`,
  get: (id: string) => get<Email>(emailsApi.getPath(id)),
  eventsPath: (id: string) => `/emails/${enc(id)}/events`,
  events: (id: string) => get<{ data: EmailEvent[] }>(emailsApi.eventsPath(id)),
  send: (body: SendEmailInput) => post<{ id: string }>("/emails", body),
  batch: (body: SendEmailInput[]) => post<{ data: { id: string }[] }>("/emails/batch", body),
  update: (id: string, body: { scheduled_at: string }) => patch<Ref>(`/emails/${enc(id)}`, body),
  cancel: (id: string) => post<Ref>(`/emails/${enc(id)}/cancel`),
};

export const statsApi = {
  path: (p: { days?: number; domain?: string } = {}) => `/stats${qs(p)}`,
  get: (p: { days?: number; domain?: string } = {}) => get<Stats>(statsApi.path(p)),
  healthPath: (scope?: string) => `/stats/health${qs({ scope })}`,
  health: (scope?: string) => get<HealthStats>(statsApi.healthPath(scope)),
  audiencePath: () => "/stats/audience",
  audience: () => get<AudienceStats>("/stats/audience"),
  setupPath: () => "/stats/setup",
  setup: () => get<SetupStatus>("/stats/setup"),
  testEmail: (body: { to: string; from?: string }) => post<{ id: string }>("/stats/setup/test-email", body),
};

export type OnboardStepId = "zone" | "sending" | "dns" | "events" | "register";
export interface OnboardResult { step: OnboardStepId; status: "ok" | "warn" | "error"; detail: string; permission?: string; data?: Record<string, unknown> }

export const domainsApi = {
  listPath: () => "/domains",
  list: () => get<List<Domain>>("/domains"),
  getPath: (idOrName: string) => `/domains/${enc(idOrName)}`,
  get: (idOrName: string) => get<DomainDetail>(domainsApi.getPath(idOrName)),
  create: (name: string) => post<DomainDetail>("/domains", { name }),
  /** One step of the Cloudflare-token onboarding (idempotent, safe to retry). */
  onboard: (name: string, step: OnboardStepId, zone_id?: string) =>
    post<{ steps: OnboardResult[] }>("/domains/onboard", { name, step, ...(zone_id ? { zone_id } : {}) }).then((r) => r.steps[0]!),
  verify: (id: string) => post<Ref>(`/domains/${enc(id)}/verify`),
  update: (id: string, body: { open_tracking?: boolean; click_tracking?: boolean; transactional_policy?: string }) => patch<Ref>(`/domains/${enc(id)}`, body),
  remove: (id: string) => del<Deleted>(`/domains/${enc(id)}`),
  warmupPath: (id: string) => `/domains/${enc(id)}/warmup`,
  warmup: (id: string) => get<DomainWarmup>(domainsApi.warmupPath(id)),
  updateWarmup: (id: string, body: DomainWarmupPatch) => patch<DomainWarmup>(`/domains/${enc(id)}/warmup`, body),
};

export const apiKeysApi = {
  listPath: () => "/api-keys",
  list: () => get<{ data: ApiKey[] }>("/api-keys"),
  create: (body: { name: string; permission?: ApiKey["permission"]; domain_id?: string | null }) => post<{ id: string; token: string }>("/api-keys", body),
  update: (id: string, body: { name: string }) => patch<Ref>(`/api-keys/${enc(id)}`, body),
  remove: (id: string) => del<unknown>(`/api-keys/${enc(id)}`),
};

export const webhooksApi = {
  listPath: () => "/webhooks",
  list: () => get<{ data: Webhook[] }>("/webhooks"),
  getPath: (id: string) => `/webhooks/${enc(id)}`,
  get: (id: string) => get<Webhook>(webhooksApi.getPath(id)),
  create: (body: { endpoint: string; events: string[] }) => post<Webhook>("/webhooks", body),
  update: (id: string, body: { endpoint?: string; events?: string[]; enabled?: boolean; status?: "enabled" | "disabled" }) => patch<Webhook>(`/webhooks/${enc(id)}`, body),
  remove: (id: string) => del<Deleted>(`/webhooks/${enc(id)}`),
  rotateSecret: (id: string) => post<{ object: "webhook"; id: string; signing_secret: string }>(`/webhooks/${enc(id)}/signing-secret/rotate`),
  deliveriesPath: (id: string) => `/webhooks/${enc(id)}/deliveries`,
  eventsPath: (id: string, p: Page & { status?: string } = {}) => `/webhooks/${enc(id)}/events${qs(p)}`,
  events: (id: string, p: Page & { status?: string } = {}) => get<List<WebhookEvent>>(webhooksApi.eventsPath(id, p)),
  event: (id: string, eid: string) => get<WebhookEvent>(`/webhooks/${enc(id)}/events/${enc(eid)}`),
  replay: (id: string, eid: string) => post<Ref>(`/webhooks/${enc(id)}/events/${enc(eid)}/replay`),
  attempts: (id: string, eid: string) => get<List<WebhookAttempt>>(`/webhooks/${enc(id)}/events/${enc(eid)}/attempts`),
};

export const contactsApi = {
  listPath: (p: ContactListParams = {}) => `/contacts${qs(p)}`,
  list: (p: ContactListParams = {}) => get<List<ContactListItem>>(contactsApi.listPath(p)),
  getPath: (idOrEmail: string) => `/contacts/${enc(idOrEmail)}`,
  get: (idOrEmail: string) => get<Contact>(contactsApi.getPath(idOrEmail)),
  create: (body: ContactInput) => post<{ object: "contact"; id: string }>("/contacts", body),
  update: (idOrEmail: string, body: ContactPatch) => patch<{ object: "contact"; id: string }>(`/contacts/${enc(idOrEmail)}`, body),
  remove: (idOrEmail: string) => del<Deleted>(`/contacts/${enc(idOrEmail)}`),
  segmentsPath: (id: string) => `/contacts/${enc(id)}/segments`,
  segments: (id: string) => get<List<{ id: string; name: string; created_at: string }>>(contactsApi.segmentsPath(id)),
  addToSegment: (contactId: string, segmentId: string) => post<{ object: "contact_segment"; contact_id: string; segment_id: string }>(`/contacts/${enc(contactId)}/segments/${enc(segmentId)}`),
  removeFromSegment: (contactId: string, segmentId: string) => del<{ object: "contact_segment"; contact_id: string; segment_id: string; deleted: true }>(`/contacts/${enc(contactId)}/segments/${enc(segmentId)}`),
  topicsPath: (id: string) => `/contacts/${enc(id)}/topics`,
  topics: (id: string) => get<List<ContactTopic>>(contactsApi.topicsPath(id)),
  updateTopics: (idOrEmail: string, topics: { id: string; subscription: "opt_in" | "opt_out" }[]) =>
    patch<{ object: "contact_topics"; contact_id: string; topics: { id: string; subscription: string }[] }>(`/contacts/${enc(idOrEmail)}/topics`, { topics }),
};

function importForm(input: ImportInput): FormData {
  const f = new FormData();
  f.append("file", input.file);
  f.append("column_map", JSON.stringify(input.column_map));
  if (input.on_conflict) f.append("on_conflict", input.on_conflict);
  if (input.segments?.length) f.append("segments", JSON.stringify(input.segments));
  if (input.topics?.length) f.append("topics", JSON.stringify(input.topics));
  return f;
}

export const importsApi = {
  listPath: (p: { status?: ContactImport["status"]; limit?: number } = {}) => `/contacts/imports${qs(p)}`,
  list: (p: { status?: ContactImport["status"]; limit?: number } = {}) => get<List<ContactImport>>(importsApi.listPath(p)),
  getPath: (id: string) => `/contacts/imports/${enc(id)}`,
  get: (id: string) => get<ContactImport>(importsApi.getPath(id)),
  create: (input: ImportInput) => api<{ object: "contact_import"; id: string }>("/contacts/imports", { method: "POST", body: importForm(input) }),
  validate: (input: ImportInput) => api<ImportValidation>("/contacts/imports/validate", { method: "POST", body: importForm(input) }),
  retry: (id: string) => post<{ object: "contact_import"; id: string }>(`/contacts/imports/${enc(id)}/retry`),
};

export const segmentsApi = {
  listPath: (p: Page = {}) => `/segments${qs(p)}`,
  list: (p: Page = {}) => get<List<Segment>>(segmentsApi.listPath(p)),
  getPath: (id: string) => `/segments/${enc(id)}`,
  get: (id: string) => get<Segment>(segmentsApi.getPath(id)),
  create: (body: { name: string; filter?: unknown }) => post<{ object: "segment"; id: string; name: string }>("/segments", body),
  rename: (id: string, name: string) => patch<Ref>(`/segments/${enc(id)}`, { name }),
  update: (id: string, body: { name?: string; filter?: SegmentFilter | null }) => patch<Ref>(`/segments/${enc(id)}`, body),
  preview: (filter: SegmentFilter, signal?: AbortSignal) => api<SegmentPreview>("/segments/preview", { method: "POST", body: { filter }, signal }),
  remove: (id: string) => del<Deleted>(`/segments/${enc(id)}`),
  contactsPath: (id: string, p: Page = {}) => `/segments/${enc(id)}/contacts${qs(p)}`,
  contacts: (id: string, p: Page = {}) => get<List<ContactListItem>>(segmentsApi.contactsPath(id, p)),
};

/* ---------- editor image uploads (/assets, public /a/:id) ---------- */

export interface Asset { object: "asset"; id: string; filename: string; content_type: string; size: number; width: number | null; height: number | null; created_at: string; url: string }
/** `public` is false when the URL can't be reached from a recipient's inbox (no public https URL configured yet). */
export type UploadedAsset = Asset & { public: boolean; deduped: boolean };

export const assetsApi = {
  listPath: (p: Page = {}) => `/assets${qs(p)}`,
  remove: (id: string) => del<Deleted>(`/assets/${enc(id)}`),
  /** XHR (not fetch) so the dashboard can show real upload progress. `onProgress` gets 0..1. */
  upload: (file: Blob, filename: string, onProgress?: (fraction: number) => void, signal?: AbortSignal) =>
    new Promise<UploadedAsset>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const form = new FormData();
      form.append("file", file, filename);
      xhr.open("POST", "/assets");
      xhr.setRequestHeader("Authorization", `Bearer ${getToken()}`);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
      xhr.onerror = () => reject(new ApiError("Could not reach the Orangepost API. Check your connection.", 0, "network_error"));
      xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
      xhr.onload = () => {
        let json: any = null;
        try { json = JSON.parse(xhr.responseText); } catch { /* empty body */ }
        if (xhr.status === 401) { signOut("Your session ended. Paste the admin token again."); }
        if (xhr.status >= 200 && xhr.status < 300) { onProgress?.(1); resolve(json as UploadedAsset); }
        else reject(new ApiError(json?.message ?? xhr.statusText ?? "Upload failed", xhr.status, json?.name ?? "application_error", json));
      };
      signal?.addEventListener("abort", () => xhr.abort(), { once: true });
      xhr.send(form);
    }),
};

/** Legacy SDK paths (same table as segments). */
export const audiencesApi = {
  list: () => get<List<Audience>>("/audiences"),
  get: (id: string) => get<Audience>(`/audiences/${enc(id)}`),
  create: (name: string) => post<Audience>("/audiences", { name }),
  remove: (id: string) => del<Deleted>(`/audiences/${enc(id)}`),
};

export const topicsApi = {
  listPath: () => "/topics",
  list: () => get<List<Topic>>("/topics"),
  getPath: (id: string) => `/topics/${enc(id)}`,
  get: (id: string) => get<Topic>(topicsApi.getPath(id)),
  create: (body: TopicInput) => post<{ object: "topic"; id: string }>("/topics", body),
  update: (id: string, body: Partial<Pick<Topic, "name" | "description" | "visibility">>) => patch<Ref>(`/topics/${enc(id)}`, body),
  remove: (id: string) => del<Deleted>(`/topics/${enc(id)}`),
};

export const propertiesApi = {
  listPath: () => "/contact-properties",
  list: () => get<List<ContactProperty>>("/contact-properties"),
  get: (id: string) => get<ContactProperty>(`/contact-properties/${enc(id)}`),
  create: (body: { key: string; type: "string" | "number"; fallback_value?: string | number | null }) => post<{ object: "contact_property"; id: string }>("/contact-properties", body),
  update: (id: string, body: { fallback_value: string | number | null }) => patch<Ref>(`/contact-properties/${enc(id)}`, body),
  remove: (id: string) => del<Deleted>(`/contact-properties/${enc(id)}`),
};

export const suppressionsApi = {
  listPath: (p: SuppressionListParams = {}) => `/suppressions${qs(p)}`,
  list: (p: SuppressionListParams = {}) => get<List<Suppression>>(suppressionsApi.listPath(p)),
  getPath: (idOrEmail: string) => `/suppressions/${enc(idOrEmail)}`,
  get: (idOrEmail: string) => get<Suppression>(suppressionsApi.getPath(idOrEmail)),
  add: (email: string) => post<{ object: "suppression"; id: string }>("/suppressions", { email }),
  remove: (idOrEmail: string) => del<Deleted>(`/suppressions/${enc(idOrEmail)}`),
  addBatch: (emails: string[]) => post<{ data: { object: "suppression"; id: string }[] }>("/suppressions/batch/add", { emails }),
  removeBatch: (body: { emails?: string[]; ids?: string[] }) => post<{ data: Deleted[] }>("/suppressions/batch/remove", body),
};

export const broadcastsApi = {
  listPath: (p: Page & { state?: BroadcastState | BroadcastState[] } = {}) => `/broadcasts${qs(p)}`,
  list: (p: Page & { state?: BroadcastState | BroadcastState[] } = {}) => get<List<BroadcastListItem>>(broadcastsApi.listPath(p)),
  getPath: (id: string) => `/broadcasts/${enc(id)}`,
  get: (id: string) => get<Broadcast>(broadcastsApi.getPath(id)),
  create: (body: BroadcastInput) => post<{ object: "broadcast"; id: string }>("/broadcasts", body),
  /** the dashboard's "#/broadcasts/new": an empty draft */
  createDraft: (name = "Untitled") => post<{ object: "broadcast"; id: string }>("/broadcasts", { name, draft: true, send: false } satisfies BroadcastInput),
  update: (id: string, body: BroadcastInput) => patch<Ref>(`/broadcasts/${enc(id)}`, body),
  remove: (id: string) => del<Deleted>(`/broadcasts/${enc(id)}`),
  duplicate: (id: string) => post<{ object: "broadcast"; id: string }>(`/broadcasts/${enc(id)}/duplicate`),
  /** draft → scheduled. Server re-runs preflight; pass override "SEND ANYWAY" for overridable criticals. */
  send: (id: string, body: { scheduled_at?: string; override?: "SEND ANYWAY" } = {}) => post<{ id: string }>(`/broadcasts/${enc(id)}/send`, body),
  cancel: (id: string) => post<Ref>(`/broadcasts/${enc(id)}/cancel`),
  pause: (id: string, reason?: string) => post<Ref>(`/broadcasts/${enc(id)}/pause`, reason ? { reason } : {}),
  resume: (id: string, body: { confirm?: "RESUME"; daily_cap?: number } = {}) => post<Ref>(`/broadcasts/${enc(id)}/resume`, body),
  test: (id: string, body: { to: string | string[]; contact_id?: string }) => post<TestSendResult>(`/broadcasts/${enc(id)}/test`, body),
  preflight: (id: string) => post<PreflightResult>(`/broadcasts/${enc(id)}/preflight`),
  rampPath: (id: string) => `/broadcasts/${enc(id)}/ramp`,
  ramp: (id: string) => get<RampProjection>(broadcastsApi.rampPath(id)),
  rampPreview: (body: RampPreviewInput) => post<RampProjection>("/broadcasts/ramp-preview", body),
  eventsPath: (id: string) => `/broadcasts/${enc(id)}/events`,
  events: (id: string) => get<List<BroadcastEvent>>(broadcastsApi.eventsPath(id)),
  recipientsPath: (id: string, p: Page & { type: RecipientType; email?: string; bounce_type?: string }) => `/broadcasts/${enc(id)}/recipients${qs(p)}`,
  recipients: (id: string, p: Page & { type: RecipientType; email?: string; bounce_type?: string }) => get<List<BroadcastRecipient>>(broadcastsApi.recipientsPath(id, p)),
  clickedLinksPath: (id: string, p: Page = {}) => `/broadcasts/${enc(id)}/clicked-links${qs(p)}`,
  clickedLinks: (id: string, p: Page = {}) => get<List<ClickedLink>>(broadcastsApi.clickedLinksPath(id, p)),
};

export const templatesApi = {
  listPath: (p: Page = {}) => `/templates${qs(p)}`,
  list: (p: Page = {}) => get<List<Template>>(templatesApi.listPath(p)),
  getPath: (idOrAlias: string) => `/templates/${enc(idOrAlias)}`,
  get: (idOrAlias: string) => get<Template>(templatesApi.getPath(idOrAlias)),
  create: (body: TemplateInput) => post<{ object: "template"; id: string }>("/templates", body),
  update: (id: string, body: Partial<TemplateInput>) => patch<Ref>(`/templates/${enc(id)}`, body),
  publish: (id: string) => post<Ref>(`/templates/${enc(id)}/publish`),
  duplicate: (id: string) => post<Ref>(`/templates/${enc(id)}/duplicate`),
  /** 409 resource_in_use → ApiError with body.used_by */
  remove: (id: string) => del<Deleted>(`/templates/${enc(id)}`),
  versionsPath: (id: string) => `/templates/${enc(id)}/versions`,
  versions: (id: string) => get<List<TemplateVersion>>(templatesApi.versionsPath(id)),
  version: (id: string, versionId: string) => get<TemplateVersionDetail>(`/templates/${enc(id)}/versions/${enc(versionId)}`),
  restore: (id: string, versionId: string) => post<Ref>(`/templates/${enc(id)}/versions/${enc(versionId)}/restore`),
};

export const settingsApi = {
  path: () => "/settings",
  get: () => get<Settings>("/settings"),
  update: (body: SettingsPatch) => patch<Settings>("/settings", body),
  testAlert: () => post<{ id: string }>("/settings/test-alert"),
};

/* ---------- request logs, usage, received email ---------- */

export interface RequestLog {
  object: "log"; id: string; created_at: string; endpoint: string; method: string; response_status: number;
  duration_ms: number; api_key_id: string | null; api_key_name: string | null; user_agent: string | null;
}
export interface RequestLogDetail extends RequestLog { ip: string | null; request_body: unknown; response_body: unknown }
export interface LogListParams extends Page { status?: string; method?: string; api_key_id?: string; q?: string }

export const logsApi = {
  listPath: (p: LogListParams = {}) => `/logs${qs(p)}`,
  getPath: (id: string) => `/logs/${enc(id)}`,
  get: (id: string) => get<RequestLogDetail>(logsApi.getPath(id)),
};

export interface UsageDay { day: string; sent: number; transactional: number; broadcast: number; delivered: number; bounced: number; complained: number; requests: number }
export interface Usage { object: "usage"; days: number; series: UsageDay[]; month: Omit<UsageDay, "day"> & { month: string } }
export const usageApi = { path: () => "/usage", get: () => get<Usage>("/usage") };

export interface ReceivedAttachment { id: string; filename: string | null; content_type: string; content_disposition: string | null; content_id: string | null; size: number }
export interface ReceivedEmail {
  object: "email"; id: string; created_at: string; from: string; to: string[]; cc: string[]; bcc: string[]; reply_to: string[];
  subject: string; message_id: string | null; size: number | null; attachments: ReceivedAttachment[];
  html?: string | null; text?: string | null; headers?: Record<string, string>;
}
export const receivedApi = {
  listPath: (p: Page & { q?: string } = {}) => `/emails/receiving${qs(p)}`,
  getPath: (id: string) => `/emails/receiving/${enc(id)}`,
  get: (id: string) => get<ReceivedEmail>(receivedApi.getPath(id)),
};

/* ---------- automations & events (Resend-compatible) ---------- */

export type StepType =
  | "trigger"
  | "send_email"
  | "delay"
  | "wait_for_event"
  | "condition"
  | "add_to_segment"
  | "remove_from_segment"
  | "contact_update"
  | "contact_delete"
  | "webhook";

export type ConnectionType = "default" | "condition_met" | "condition_not_met" | "event_received" | "timeout";

export type ConditionOperator =
  | "eq" | "neq" | "contains" | "not_contains" | "starts_with" | "ends_with"
  | "gt" | "gte" | "lt" | "lte" | "exists" | "not_exists" | "in" | "not_in";

export interface ConditionRule {
  type: "rule";
  field: string;
  operator: ConditionOperator;
  value?: string | number | boolean | string[];
}
export interface ConditionGroup {
  type: "and" | "or";
  rules: ConditionNode[];
}
export type ConditionNode = ConditionRule | ConditionGroup;

export interface AutomationStep {
  key: string;
  type: StepType;
  label?: string;
  config: Record<string, any>;
}

export interface AutomationConnection {
  from: string;
  to: string;
  type: ConnectionType;
}

export interface AutomationStats {
  total: number;
  active: number;
  completed: number;
  failed: number;
  last_run_at: string | null;
}

export interface AutomationListItem {
  object: "automation";
  id: string;
  name: string;
  description: string | null;
  status: "enabled" | "disabled";
  trigger_event: string;
  step_count: number;
  step_types: StepType[];
  stats: AutomationStats;
  created_at: string;
  updated_at: string;
}

export interface Automation extends AutomationListItem {
  steps: AutomationStep[];
  connections: AutomationConnection[];
}

export interface AutomationInput {
  name: string;
  description?: string | null;
  status?: "enabled" | "disabled";
  steps: AutomationStep[];
  connections: AutomationConnection[];
}

export interface AutomationRun {
  object: "automation_run";
  id: string;
  automation_id: string;
  contact_id: string | null;
  contact_email: string;
  trigger_event: string;
  trigger_payload: Record<string, unknown>;
  status: "running" | "waiting" | "completed" | "failed" | "canceled";
  current_step_key: string | null;
  waiting_event: string | null;
  resume_at: string | null;
  error: string | null;
  started_at: string;
  completed_at: string | null;
  updated_at: string;
}

export interface AutomationRunStep {
  id: string;
  step_key: string;
  step_type: StepType;
  status: "running" | "waiting" | "completed" | "failed" | "skipped";
  branch_taken: ConnectionType | null;
  output: Record<string, unknown> | null;
  error: string | null;
  started_at: string;
  completed_at: string | null;
}

export interface AutomationRunDetail extends AutomationRun {
  steps: AutomationRunStep[];
}

export interface SimulationStep {
  step_key: string;
  step_type: StepType;
  status: "completed" | "waiting" | "skipped" | "failed";
  branch_taken?: ConnectionType | null;
  summary: string;
  output?: Record<string, unknown>;
  error?: string;
}

export interface SimulationResult {
  dry_run: boolean;
  trigger_matched?: boolean;
  status?: "completed" | "waiting" | "skipped" | "failed";
  steps?: SimulationStep[];
  runs_triggered?: string[];
  runs_resumed?: string[];
}

export interface CustomEvent {
  object: "event";
  id: string;
  name: string;
  description: string | null;
  schema: Record<string, "string" | "number" | "boolean" | "date"> | null;
  fires_30d?: number;
  automations_count?: number;
  created_at: string;
  updated_at: string;
}

export interface SystemEventMeta {
  name: string;
  label: string;
  category: "contacts" | "emails";
  description: string;
  automations_count?: number;
  fields: { key: string; type: "string" | "number" | "boolean" | "date"; example: string | number | boolean }[];
}

export interface EventsListResponse extends List<CustomEvent> {
  system_events: SystemEventMeta[];
}

export interface EventLog {
  object: "event_log";
  id: string;
  event: string;
  source: "api" | "system" | "test";
  contact_id: string | null;
  contact_email: string | null;
  payload: Record<string, unknown>;
  runs_triggered: number;
  runs_resumed: number;
  created_at: string;
}

export const automationsApi = {
  listPath: (p: { status?: "enabled" | "disabled" } = {}) => `/automations${qs(p)}`,
  list: (p: { status?: "enabled" | "disabled" } = {}) => get<List<AutomationListItem>>(automationsApi.listPath(p)),
  getPath: (id: string) => `/automations/${enc(id)}`,
  get: (id: string) => get<Automation>(automationsApi.getPath(id)),
  create: (body: AutomationInput) => post<Automation>("/automations", body),
  update: (id: string, body: Partial<AutomationInput>) => patch<Automation>(`/automations/${enc(id)}`, body),
  remove: (id: string) => del<Deleted>(`/automations/${enc(id)}`),
  duplicate: (id: string) => post<Automation>(`/automations/${enc(id)}/duplicate`),
  test: (
    id: string,
    body: {
      email: string;
      payload?: Record<string, unknown>;
      dry_run?: boolean;
      fast_forward?: boolean;
      wait_outcome?: "event_received" | "timeout";
      steps?: AutomationStep[];
      connections?: AutomationConnection[];
    },
  ) => post<SimulationResult>(`/automations/${enc(id)}/test`, body),
  runsPath: (id: string, p: Page & { status?: string } = {}) => `/automations/${enc(id)}/runs${qs(p)}`,
  run: (id: string, runId: string) => get<AutomationRunDetail>(`/automations/${enc(id)}/runs/${enc(runId)}`),
  cancelRun: (id: string, runId: string) => post<AutomationRun>(`/automations/${enc(id)}/runs/${enc(runId)}/cancel`),
};

export const eventsApi = {
  listPath: () => "/events",
  list: () => get<EventsListResponse>("/events"),
  create: (body: { name: string; description?: string | null; schema?: Record<string, "string" | "number" | "boolean" | "date"> | null }) =>
    post<CustomEvent>("/events", body),
  update: (name: string, body: { description?: string | null; schema?: Record<string, "string" | "number" | "boolean" | "date"> | null }) =>
    patch<CustomEvent>(`/events/${enc(name)}`, body),
  remove: (name: string) => del<Deleted>(`/events/${enc(name)}`),
  send: (body: { event: string; email?: string; contact_id?: string; payload?: Record<string, unknown> }) =>
    post<{ id: string; event: string; email: string | null; runs_triggered: string[]; runs_resumed: string[] }>("/events/send", body),
  logsPath: (p: Page & { event?: string } = {}) => `/events/logs${qs(p)}`,
};

/* ---------- Sign in with ChatGPT & In-Product AI Apps Platform ---------- */

export interface ChatGptAppDef {
  id: "workflow-architect" | "email-writer" | "segment-builder" | "deliverability-lab" | "workspace-copilot";
  name: string;
  tagline: string;
  category: "Automations" | "Content" | "Audience" | "Deliverability" | "Assistant";
  placeholder: string;
  starters: string[];
}

export interface ChatGptStatus {
  connected: boolean;
  mode: "oauth" | "api_key" | null;
  oauth_configured: boolean;
  client_id: string | null;
  client_id_raw: string | null;
  client_id_source: "secret" | "dashboard" | null;
  has_client_secret: boolean;
  api_key_last4: string | null;
  api_key_source: "secret" | "dashboard" | null;
  redirect_uri: string;
  issuer: string;
  scopes: string[];
  profile: { sub?: string | null; name?: string | null; email?: string | null; picture?: string | null; plan?: string | null } | null;
  connected_at: string | null;
  expires_at: string | null;
  has_refresh_token: boolean;
  model: string;
  models: { id: string; label: string; hint: string }[];
  apps: ChatGptAppDef[];
}

export interface ChatPageContext {
  path: string;
  section: string;
  entity_id?: string | null;
  sub?: string | null;
}

export interface ChatToolTrace {
  name: string;
  label: string;
  ok: boolean;
  summary: string;
  route?: string | null;
}

export type ChatArtifact =
  | {
      kind: "automation";
      id: string;
      name: string;
      description?: string | null;
      status: string;
      trigger_event: string;
      steps: { key: string; type: string; label?: string }[];
      route: string;
    }
  | {
      kind: "template";
      id: string;
      name: string;
      subject: string;
      status: string;
      html_preview: string;
      route: string;
    }
  | {
      kind: "broadcast";
      id: string;
      name: string;
      subject: string;
      status: string;
      html_preview: string;
      route: string;
    }
  | {
      kind: "segment";
      id: string;
      name: string;
      dynamic: boolean;
      match_count?: number;
      filter?: { match: "all" | "any"; rules: { field: string; op: string; value?: string; key?: string }[] } | null;
      route: string;
    };

export interface ChatAgentResponse {
  message: string;
  model: string;
  mode: "oauth" | "api_key";
  tool_calls: ChatToolTrace[];
  artifacts: ChatArtifact[];
  context_summary: string | null;
  usage: unknown;
}

export const chatgptApi = {
  statusPath: () => "/chatgpt/status",
  status: () => get<ChatGptStatus>("/chatgpt/status"),
  saveConfig: (body: { client_id?: string | null; client_secret?: string | null; model?: string | null; api_key?: string | null }) =>
    post<ChatGptStatus>("/chatgpt/config", body),
  startOAuth: () => post<{ authorize_url: string; redirect_uri: string; flow: "redirect" | "paste_callback"; dynamic: boolean }>("/chatgpt/oauth/start"),
  completeOAuth: (callbackUrl: string) => post<ChatGptStatus>("/chatgpt/oauth/complete", { callback_url: callbackUrl }),
  disconnect: (clearApiKey = false) => post<ChatGptStatus>("/chatgpt/disconnect", { clear_api_key: clearApiKey }),
  chat: (body: {
    messages: { role: "user" | "assistant"; content: string }[];
    page_context?: ChatPageContext | null;
    model?: string;
  }) => post<ChatAgentResponse>("/chatgpt/chat", body),
  runApp: (
    appId: ChatGptAppDef["id"],
    body: { prompt: string; history?: { role: "user" | "assistant"; content: string }[]; model?: string; extra_context?: Record<string, unknown> },
  ) => post<Record<string, any>>(`/chatgpt/apps/${enc(appId)}/run`, body),
};
