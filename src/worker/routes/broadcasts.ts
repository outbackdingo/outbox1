import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import {
  BROADCAST_STATES,
  cancelBroadcast,
  domainCapsFor,
  duplicateBroadcast,
  eligibility,
  getBroadcast,
  launchBroadcast,
  logBroadcastEvent,
  parseHM,
  pauseBroadcast,
  rampProjectionFor,
  requireBroadcast,
  resolveScheduledAt,
  resumeBroadcast,
  safeTz,
  sendBroadcastTest,
  serializeBroadcast,
  segmentsOf,
  serializeBroadcastListItem,
  type BroadcastRow,
} from "../lib/broadcasts";
import { listPage, mapPage, parseListParams } from "../lib/paginate";
import { blockingChecks, runPreflightFor } from "../lib/preflight";
import { editorJsonColumn } from "../lib/editor-json";
import { getPublicUrl } from "../lib/public-url";
import { MAX_DAY_GAP_HOURS, projectRamp, validateRampConfig } from "../lib/ramp";
import { resolveSafety } from "../lib/safety";
import { parseSchedule } from "../lib/schema";
import { json, now } from "../lib/util";
import { broadcastDefaults, loadSettings, type BroadcastDefaults } from "./settings";

// Mounted at /broadcasts (full access). FEATURE_PLAN §5.2: Resend shapes + `[ext]` Orangepost fields under `outbox`.
export const broadcasts = new Hono<AppEnv>();

type Ctx = Context<AppEnv>;
type Body = Record<string, unknown>;

const actorOf = (c: Ctx) => {
  const id = c.get("auth")?.apiKeyId;
  return id ? `api_key:${id}` : "admin";
};

async function readBody(c: Ctx): Promise<Body> {
  const raw = await c.req.text();
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed as Body;
  } catch {
    throw new ApiError(422, "validation_error", "Request body must be a JSON object");
  }
}

const invalid = (msg: string) => new ApiError(422, "validation_error", msg);
const has = (o: Body, k: string) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;

function str(v: unknown, name: string, { max = 100_000, allowEmpty = true, nullable = false } = {}): string | null {
  if (v === null && nullable) return null;
  if (typeof v !== "string") throw invalid(`${name} must be a string`);
  if (!allowEmpty && !v.trim()) throw invalid(`${name} is required`);
  if (v.length > max) throw invalid(`${name} must be at most ${max.toLocaleString("en-US")} characters`);
  return v;
}

function intIn(v: unknown, name: string, min: number, max: number): number {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) throw invalid(`${name} must be a whole number between ${min} and ${max.toLocaleString("en-US")}`);
  return n;
}

const EMAILISH = /@[^\s@>]+\.[^\s@>]+>?\s*$/;

const CONTENT_KEYS = ["subject", "html", "text", "preview_text", "template_id", "template_variables", "editor_json"] as const;
const AUDIENCE_KEYS = ["segment_id", "segment_ids", "audience_id", "topic_id", "from", "reply_to"] as const;
const DELIVERY_KEYS = ["warmup", "safety", "window", "hourly_cap", "pacing_seconds"] as const;

/** `warmup` that only carries `day_gap_hours`: changes the gap and keeps the ramp as it is. */
const gapOnly = (w: unknown): boolean =>
  !!w && typeof w === "object" && !Array.isArray(w) && Object.keys(w).length > 0 && Object.keys(w).every((k) => k === "day_gap_hours");

/**
 * Body → broadcasts columns, validated. `current` is the row being patched (null on create).
 * `defaults` (Settings > Broadcast defaults) fill what a create leaves out: a safety object without some
 * fields, and a schedule-mode warmup without a schedule.
 * Returns which groups changed so PATCH can enforce the state rules and stamp content_updated_at.
 */
async function columnsFromBody(
  c: Ctx,
  body: Body,
  current: BroadcastRow | null,
  defaults?: BroadcastDefaults,
): Promise<{ cols: Record<string, unknown>; content: boolean; delivery: boolean }> {
  const env = c.env;
  const cols: Record<string, unknown> = {};

  if (has(body, "name")) cols.name = str(body.name, "name", { max: 200 })!.trim() || "Untitled broadcast";

  // [ext] segment_ids: several segments, sent once per contact. segment_id alone means just that one.
  if (has(body, "segment_ids") && body.segment_ids !== null) {
    if (!Array.isArray(body.segment_ids)) throw invalid("segment_ids must be an array of segment ids");
    const ids = [...new Set(body.segment_ids.map((v, i) => str(v, `segment_ids[${i}]`, { max: 100 })!.trim()).filter(Boolean))];
    if (ids.length > 20) throw invalid("segment_ids can hold at most 20 segments");
    if (ids.length) {
      const { results } = await env.DB.prepare("SELECT id FROM segments WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).all<{ id: string }>();
      const found = new Set(results.map((r) => r.id));
      const missing = ids.find((id) => !found.has(id));
      if (missing) throw invalid(`segment_ids: ${missing} does not match any segment`);
    }
    cols.segment_id = ids[0] ?? null;
    cols.audience_id = ids[0] ?? "";
    cols.segment_ids = ids.length > 1 ? JSON.stringify(ids) : null;
  } else {
    const seg = has(body, "segment_id") ? body.segment_id : has(body, "audience_id") ? body.audience_id : undefined;
    if (seg !== undefined) {
      cols.segment_ids = null;
      if (seg === null || seg === "") {
        cols.segment_id = null;
        cols.audience_id = "";
      } else {
        const id = str(seg, "segment_id", { max: 100 })!;
        const exists = await env.DB.prepare("SELECT id FROM segments WHERE id = ?").bind(id).first<{ id: string }>();
        if (!exists) throw invalid("segment_id does not match any segment");
        cols.segment_id = id;
        cols.audience_id = id;
      }
    }
  }
  if (has(body, "topic_id")) {
    if (body.topic_id === null || body.topic_id === "") cols.topic_id = null;
    else {
      const id = str(body.topic_id, "topic_id", { max: 100 })!;
      const exists = await env.DB.prepare("SELECT id FROM topics WHERE id = ?").bind(id).first<{ id: string }>();
      if (!exists) throw invalid("topic_id does not match any topic");
      cols.topic_id = id;
    }
  }
  if (has(body, "from")) {
    const from = str(body.from, "from", { max: 320 })!.trim();
    if (from && !EMAILISH.test(from)) throw invalid("from must be an email address, e.g. Acme <news@acme.com>");
    cols.from_addr = from;
  }
  if (has(body, "reply_to")) {
    const v = body.reply_to;
    if (v === null || v === "" || (Array.isArray(v) && v.length === 0)) cols.reply_to = null;
    else {
      const list = (Array.isArray(v) ? v : [v]).map((x, i) => str(x, `reply_to[${i}]`, { max: 320 })!.trim()).filter(Boolean);
      if (list.length > 1) throw invalid("reply_to can have only one address (Cloudflare Email Service sends a single Reply-To)");
      cols.reply_to = list.length ? JSON.stringify(list) : null;
    }
  }
  if (has(body, "subject")) cols.subject = str(body.subject, "subject", { max: 998 });
  if (has(body, "preview_text")) cols.preview_text = str(body.preview_text, "preview_text", { max: 500, nullable: true }) || null;
  if (has(body, "html")) cols.html = str(body.html, "html", { max: 2_000_000, nullable: true }) || null;
  if (has(body, "text")) cols.text = str(body.text, "text", { max: 2_000_000, nullable: true }) || null;
  if (has(body, "template_id")) cols.template_id = body.template_id === null || body.template_id === "" ? null : str(body.template_id, "template_id", { max: 100 });
  if (has(body, "template_variables")) {
    const v = body.template_variables;
    if (v !== null && (typeof v !== "object" || Array.isArray(v))) throw invalid("template_variables must be an object");
    cols.template_variables = v === null ? null : JSON.stringify(v);
  }
  if (has(body, "editor_json")) cols.editor_json = editorJsonColumn(body.editor_json);
  // html without editor_json (any Resend-compatible client) replaces the content by hand: the visual doc no longer
  // matches it, so detach it rather than let the dashboard show stale blocks and overwrite the new html.
  else if (current && has(body, "html")) cols.editor_json = null;

  if (has(body, "warmup")) {
    const w = body.warmup;
    if (!gapOnly(w)) {
      const cfg = validateRampConfig(w, { schedule: defaults?.warmup_schedule });
      cols.ramp_mode = cfg.mode;
      cols.warmup_schedule = cfg.mode === "schedule" ? JSON.stringify(cfg.schedule) : null;
      cols.daily_cap = cfg.mode === "flat" ? cfg.daily_cap : null;
      cols.ramp_start = cfg.mode === "multiplier" ? cfg.start : null;
      cols.ramp_multiplier = cfg.mode === "multiplier" ? cfg.multiplier : null;
    }
    if (w && typeof w === "object" && has(w as Body, "day_gap_hours"))
      cols.day_gap_hours = intIn((w as Body).day_gap_hours, "warmup.day_gap_hours", 0, MAX_DAY_GAP_HOURS);
  }
  if (has(body, "safety")) {
    const s = resolveSafety(body.safety, current ?? defaults?.safety);
    Object.assign(cols, s);
  }
  if (has(body, "window")) {
    const w = body.window as Record<string, unknown> | null;
    if (w === null) {
      cols.window_start = null;
      cols.window_end = null;
      cols.window_tz = null;
    } else {
      if (typeof w !== "object" || Array.isArray(w)) throw invalid('window must be {start:"09:00", end:"18:00", tz}');
      const s = parseHM(typeof w.start === "string" ? w.start : null);
      const e = parseHM(typeof w.end === "string" ? w.end : null);
      if (s === null || e === null) throw invalid("window.start and window.end must be HH:MM (24 h)");
      if (e <= s) throw invalid("window.end must be later than window.start (overnight windows are not supported)");
      const tz = typeof w.tz === "string" && w.tz ? w.tz : "UTC";
      if (safeTz(tz) !== tz) throw invalid(`window.tz "${tz}" is not a valid IANA time zone`);
      cols.window_start = w.start;
      cols.window_end = w.end;
      cols.window_tz = tz;
    }
  }
  if (has(body, "hourly_cap")) cols.hourly_cap = body.hourly_cap === null ? null : intIn(body.hourly_cap, "hourly_cap", 1, 100_000);
  if (has(body, "pacing_seconds")) cols.pacing_seconds = intIn(body.pacing_seconds, "pacing_seconds", 1, 3600);

  return {
    cols,
    content: CONTENT_KEYS.some((k) => has(body, k)),
    delivery: DELIVERY_KEYS.some((k) => has(body, k)),
  };
}

/** Run preflight and refuse failing criticals unless overridden (§5.2 /send). */
async function preflightGate(c: Ctx, b: BroadcastRow, override: unknown) {
  const result = await runPreflightFor(c.env, b, { publicUrl: await getPublicUrl(c.env) });
  const { blocked, hard } = blockingChecks(result, override);
  if (blocked.length) {
    const ids = blocked.map((x) => x.id).join(", ");
    throw invalid(
      hard.length
        ? `Preflight failed: ${ids}. ${hard.map((h) => h.id).join(", ")} cannot be overridden. ${hard[0]!.message}`
        : `Preflight failed: ${ids}. Fix them, or resend with {"override":"SEND ANYWAY"}. ${blocked[0]!.message}`,
    );
  }
  return result;
}

async function insertBroadcast(c: Ctx, cols: Record<string, unknown>) {
  const keys = Object.keys(cols);
  await c.env.DB.prepare(`INSERT INTO broadcasts (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`)
    .bind(...keys.map((k) => cols[k] ?? null))
    .run();
}

async function updateBroadcast(c: Ctx, id: string, cols: Record<string, unknown>, statuses: string[]) {
  const keys = Object.keys(cols);
  if (!keys.length) return true;
  const res = await c.env.DB.prepare(
    `UPDATE broadcasts SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ? AND status IN (${statuses.map(() => "?").join(", ")})`,
  )
    .bind(...keys.map((k) => cols[k] ?? null), id, ...statuses)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

// ---------------------------------------------------------------- create / list / get

broadcasts.post("/", async (c) => {
  const body = await readBody(c);
  const draft = body.draft === true;
  const send = body.send === true;
  if (has(body, "scheduled_at") && !send) throw invalid("scheduled_at is only valid together with send: true");
  if (!draft || send) {
    if (!has(body, "segment_id") && !has(body, "audience_id") && !(Array.isArray(body.segment_ids) && body.segment_ids.length)) throw invalid("segment_id is required");
    if (!has(body, "from")) throw invalid("from is required");
    if (!has(body, "subject")) throw invalid("subject is required");
    if (typeof body.subject === "string" && !body.subject.trim()) throw invalid("subject is required");
  }
  // Settings > Broadcast defaults apply to new broadcasts that don't set their own. The safety columns are always
  // written so the stored rates match the preset label (the 0002 column default is 2%, 'balanced' is 3%).
  const defaults = await loadSettings(c.env);
  const bd = broadcastDefaults(defaults);
  const { cols } = await columnsFromBody(c, body, null, bd);
  if (!has(body, "safety")) Object.assign(cols, bd.safety);
  if (cols.day_gap_hours === undefined) cols.day_gap_hours = bd.day_gap_hours;
  // No `warmup` field at all: Settings > Delivery decides. An explicit `warmup: null` (or mode none) still means all at once.
  if (!has(body, "warmup") && bd.delivery_mode === "gradual") {
    cols.ramp_mode = "schedule";
    cols.warmup_schedule = JSON.stringify(bd.warmup_schedule);
    cols.daily_cap = null;
    cols.ramp_start = null;
    cols.ramp_multiplier = null;
  }
  if (!has(body, "window") && defaults.default_window_start && defaults.default_window_end) {
    const s = parseHM(defaults.default_window_start);
    const e = parseHM(defaults.default_window_end);
    const tz = safeTz(defaults.default_window_tz || "UTC");
    if (s !== null && e !== null && e > s) Object.assign(cols, { window_start: defaults.default_window_start, window_end: defaults.default_window_end, window_tz: tz });
  }
  if (!has(body, "pacing_seconds") && defaults.default_pacing_seconds) {
    const n = Number(defaults.default_pacing_seconds);
    if (Number.isInteger(n) && n >= 1 && n <= 3600) cols.pacing_seconds = n;
  }
  const ts = now();
  const id = crypto.randomUUID();
  const createdVia = body.created_via === "dashboard" || body.created_via === "api" ? body.created_via : c.get("auth")?.apiKeyId ? "api" : "dashboard";
  const row: Record<string, unknown> = {
    id,
    audience_id: "",
    name: (cols.name as string | undefined) ?? (((cols.subject as string | undefined) ?? "").trim().slice(0, 200) || "Untitled broadcast"),
    from_addr: "",
    subject: "",
    status: "draft",
    created_via: createdVia,
    content_updated_at: ts,
    created_at: ts,
    updated_at: ts,
    ...cols,
  };
  await insertBroadcast(c, row);
  await logBroadcastEvent(c.env, id, "created", actorOf(c), null, { created_via: createdVia });

  if (send) {
    const b = (await getBroadcast(c.env, id))!;
    try {
      await preflightGate(c, b, body.override);
    } catch (e) {
      // A refused send:true leaves nothing behind, so SDK retries don't pile up orphan drafts.
      await c.env.DB.batch([
        c.env.DB.prepare("DELETE FROM broadcasts WHERE id = ? AND status = 'draft'").bind(id),
        c.env.DB.prepare("DELETE FROM broadcast_events WHERE broadcast_id = ?").bind(id),
      ]);
      throw e;
    }
    const at = resolveScheduledAt(typeof body.scheduled_at === "string" ? body.scheduled_at : null, parseSchedule);
    await updateBroadcast(c, id, { status: "scheduled", scheduled_at: at, updated_at: now() }, ["draft"]);
    await logBroadcastEvent(c.env, id, "scheduled", actorOf(c), null, { scheduled_at: at, ...(body.override ? { override: true } : {}) });
  }
  return c.json({ object: "broadcast", id }, 201);
});

broadcasts.get("/", async (c) => {
  const params = parseListParams((k) => c.req.query(k));
  const where: string[] = [];
  const args: unknown[] = [];
  const stateQ = c.req.query("state");
  if (stateQ) {
    const states = stateQ.split(",").map((s) => s.trim()).filter(Boolean);
    const bad = states.filter((s) => !(BROADCAST_STATES as string[]).includes(s));
    if (bad.length) throw invalid(`state must be one of ${BROADCAST_STATES.join(", ")}`);
    where.push(`status IN (${states.map(() => "?").join(", ")})`);
    args.push(...states);
  }
  const statusQ = c.req.query("status"); // Resend status filter (draft|scheduled|queued|sent|canceled)
  if (statusQ) {
    const map: Record<string, string[]> = { draft: ["draft"], scheduled: ["scheduled"], queued: ["running", "paused"], sent: ["completed"], canceled: ["canceled", "aborted"] };
    const states = map[statusQ];
    if (!states) throw invalid("status must be one of draft, scheduled, queued, sent, canceled");
    where.push(`status IN (${states.map(() => "?").join(", ")})`);
    args.push(...states);
  }
  const segment = c.req.query("segment_id") ?? c.req.query("audience_id");
  if (segment) {
    where.push("(COALESCE(segment_id, audience_id) = ? OR EXISTS (SELECT 1 FROM json_each(COALESCE(segment_ids, '[]')) j WHERE j.value = ?))");
    args.push(segment, segment);
  }
  const q = c.req.query("q");
  if (q) {
    where.push("(name LIKE ? OR subject LIKE ?)");
    args.push(`%${q}%`, `%${q}%`);
  }
  const page = await listPage<BroadcastRow>(c.env.DB, "broadcasts", { ...params, where, args, defaultAll: true });
  return c.json(mapPage(page, serializeBroadcastListItem));
});

// [ext] Ramp preview for an unsaved config: {total? | segment_id + topic_id?, warmup, start_at?, tz?, from?}.
broadcasts.post("/ramp-preview", async (c) => {
  const body = await readBody(c);
  const cfg = validateRampConfig(body.warmup ?? null);
  let total: number;
  if (body.total !== undefined) total = intIn(body.total, "total", 0, 10_000_000);
  else if (Array.isArray(body.segment_ids) || typeof body.segment_id === "string")
    total = (await eligibility(c.env, Array.isArray(body.segment_ids) ? body.segment_ids.filter((x): x is string => typeof x === "string") : (body.segment_id as string), typeof body.topic_id === "string" ? body.topic_id : null)).eligible;
  else throw invalid("total (or segment_id) is required");
  const tz = typeof body.tz === "string" ? safeTz(body.tz) : "UTC";
  const start = typeof body.start_at === "string" && body.start_at ? (parseSchedule(body.start_at) ?? new Date().toISOString()) : new Date().toISOString();
  const caps = await domainCapsFor(c.env, typeof body.from === "string" ? body.from : null);
  const w = body.warmup as Body | null | undefined;
  const gap = w && typeof w === "object" && has(w, "day_gap_hours") ? intIn(w.day_gap_hours, "warmup.day_gap_hours", 0, MAX_DAY_GAP_HOURS) : undefined;
  // Optional {window:{start,end}, pacing_seconds, hourly_cap} place the days like the cron does (lib/ramp.ts rampClock).
  const win = body.window && typeof body.window === "object" ? (body.window as Body) : null;
  const timing = {
    window_start: typeof win?.start === "string" ? win.start : null,
    window_end: typeof win?.end === "string" ? win.end : null,
    pacing_seconds: typeof body.pacing_seconds === "number" ? body.pacing_seconds : null,
    hourly_cap: typeof body.hourly_cap === "number" ? body.hourly_cap : null,
  };
  return c.json(projectRamp(total, cfg, start, tz, caps, { dayGapHours: gap, timing }));
});

broadcasts.get("/:id", async (c) => c.json(serializeBroadcast(await requireBroadcast(c.env, c.req.param("id")))));

// ---------------------------------------------------------------- patch / delete

broadcasts.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const b = await requireBroadcast(c.env, id);
  const body = await readBody(c);
  const editable = b.status === "draft" || b.status === "scheduled";

  if (!editable) {
    // Once queued: name always; delivery settings while paused; content/audience never (409 tells autosave to stop).
    const cur = serializeBroadcast(b);
    const differs = (k: string): boolean => {
      const v = body[k];
      switch (k) {
        case "segment_id":
        case "audience_id":
          return v !== cur.segment_id;
        case "segment_ids":
          return JSON.stringify(Array.isArray(v) ? v : []) !== JSON.stringify(cur.segment_ids);
        case "from":
          return v !== cur.from;
        case "reply_to":
          return JSON.stringify(v === null ? null : Array.isArray(v) ? v : [v]) !== JSON.stringify(cur.reply_to);
        case "template_variables":
          return JSON.stringify(v ?? null) !== JSON.stringify(json(b.template_variables, null));
        case "editor_json":
          return JSON.stringify(v ?? null) !== JSON.stringify(json(b.editor_json ?? null, null));
        default:
          return (v ?? null) !== ((b as unknown as Record<string, unknown>)[k] ?? null);
      }
    };
    const locked = [...CONTENT_KEYS, ...AUDIENCE_KEYS].filter((k) => has(body, k) && differs(k));
    if (locked.length)
      throw new ApiError(409, "resource_locked", `This broadcast already started (${b.status}); ${locked.join(", ")} can no longer change. Only name${b.status === "paused" ? " and delivery settings" : ""} can.`);
    const deliveryKeys = DELIVERY_KEYS.filter((k) => has(body, k));
    if (deliveryKeys.length && b.status !== "paused")
      throw new ApiError(409, "resource_locked", `Delivery settings (${deliveryKeys.join(", ")}) can only change while the broadcast is paused`);
    const allowed: Body = {};
    for (const k of ["name", ...deliveryKeys]) if (has(body, k)) allowed[k] = body[k];
    const { cols, delivery } = await columnsFromBody(c, allowed, b);
    if (!Object.keys(cols).length) return c.json({ object: "broadcast", id });
    cols.updated_at = now();
    if (!(await updateBroadcast(c, id, cols, [b.status]))) throw new ApiError(409, "resource_locked", "The broadcast changed state; reload and try again");
    if (delivery) await logBroadcastEvent(c.env, id, "settings_changed", actorOf(c), null, { fields: deliveryKeys });
    return c.json({ object: "broadcast", id });
  }

  const { cols, content, delivery } = await columnsFromBody(c, body, b);
  const ts = now();
  if (content) cols.content_updated_at = ts;
  if (b.status === "scheduled" && has(body, "scheduled_at")) {
    cols.scheduled_at = resolveScheduledAt(typeof body.scheduled_at === "string" ? body.scheduled_at : null, parseSchedule);
  }
  if (!Object.keys(cols).length) return c.json({ object: "broadcast", id });
  cols.updated_at = ts;
  if (!(await updateBroadcast(c, id, cols, ["draft", "scheduled"])))
    throw new ApiError(409, "resource_locked", "This broadcast already started. Edits were not saved.");
  if (delivery || cols.scheduled_at) await logBroadcastEvent(c.env, id, "settings_changed", actorOf(c), null, { fields: Object.keys(body) });
  return c.json({ object: "broadcast", id });
});

broadcasts.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const b = await requireBroadcast(c.env, id);
  if (b.status !== "draft" && b.status !== "scheduled")
    throw invalid(`Only draft or scheduled broadcasts can be deleted (this one is ${b.status}). Cancel it instead.`);
  const res = await c.env.DB.prepare("DELETE FROM broadcasts WHERE id = ? AND status IN ('draft', 'scheduled')").bind(id).run();
  if (!res.meta.changes) throw new ApiError(409, "resource_locked", "The broadcast already started");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM broadcast_events WHERE broadcast_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM broadcast_recipients WHERE broadcast_id = ?").bind(id),
  ]);
  return c.json({ object: "broadcast", id, deleted: true });
});

// ---------------------------------------------------------------- lifecycle

broadcasts.post("/:id/send", async (c) => {
  const id = c.req.param("id");
  const b = await requireBroadcast(c.env, id);
  const body = await readBody(c);
  if (b.status !== "draft" && b.status !== "scheduled") throw invalid(`Only draft or scheduled broadcasts can be sent (this one is ${b.status})`);
  if (!segmentsOf(b).length) throw invalid("segment_id is required before sending");
  if (!b.from_addr?.trim()) throw invalid("from is required before sending");
  if (!b.subject?.trim()) throw invalid("subject is required before sending");
  await preflightGate(c, b, body.override);
  const at = resolveScheduledAt(typeof body.scheduled_at === "string" ? body.scheduled_at : null, parseSchedule);
  if (!(await updateBroadcast(c, id, { status: "scheduled", scheduled_at: at, updated_at: now() }, ["draft", "scheduled"])))
    throw new ApiError(409, "resource_locked", "The broadcast changed state; reload and try again");
  await logBroadcastEvent(c.env, id, "scheduled", actorOf(c), null, { scheduled_at: at, ...(body.override ? { override: true } : {}) });
  return c.json({ id, object: "broadcast", scheduled_at: at });
});

// [ext] Launch a scheduled broadcast immediately (dashboard "Send now" on a scheduled one keeps the 120 s buffer).
broadcasts.post("/:id/send-now", async (c) => {
  const id = c.req.param("id");
  const b = await requireBroadcast(c.env, id);
  if (b.status !== "scheduled") throw invalid("Only scheduled broadcasts can be moved to now");
  const at = new Date(Date.now() + 120_000).toISOString();
  await updateBroadcast(c, id, { scheduled_at: at, updated_at: now() }, ["scheduled"]);
  await logBroadcastEvent(c.env, id, "scheduled", actorOf(c), "Moved to now", { scheduled_at: at });
  return c.json({ id, object: "broadcast", scheduled_at: at });
});

broadcasts.post("/:id/cancel", async (c) => {
  const b = await cancelBroadcast(c.env, c.req.param("id"), actorOf(c));
  return c.json({ object: "broadcast", id: b.id });
});

broadcasts.post("/:id/pause", async (c) => {
  const id = c.req.param("id");
  const b = await requireBroadcast(c.env, id);
  const body = await readBody(c);
  if (b.status !== "running") throw invalid(`Only sending broadcasts can be paused (this one is ${b.status})`);
  const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 500) : "Paused manually";
  const ok = await pauseBroadcast(c.env, id, "manual", reason, null, actorOf(c));
  if (!ok) throw new ApiError(409, "resource_locked", "The broadcast changed state; reload and try again");
  return c.json({ object: "broadcast", id });
});

broadcasts.post("/:id/resume", async (c) => {
  const body = await readBody(c);
  const b = await resumeBroadcast(c.env, c.req.param("id"), actorOf(c), {
    confirm: typeof body.confirm === "string" ? body.confirm : undefined,
    daily_cap: body.daily_cap === undefined || body.daily_cap === null ? undefined : Number(body.daily_cap),
  });
  return c.json({ object: "broadcast", id: b.id });
});

broadcasts.post("/:id/duplicate", async (c) => {
  const id = await duplicateBroadcast(c.env, c.req.param("id"), actorOf(c));
  return c.json({ object: "broadcast", id }, 201);
});

// [ext] Launch now, skipping the schedule (used by tests/ops; the dashboard uses /send with its 120 s buffer).
broadcasts.post("/:id/launch", async (c) => {
  const id = c.req.param("id");
  const b = await requireBroadcast(c.env, id);
  const body = await readBody(c);
  if (b.status !== "scheduled" && b.status !== "draft") throw invalid(`Only draft or scheduled broadcasts can be launched (this one is ${b.status})`);
  await preflightGate(c, b, body.override);
  const launched = await launchBroadcast(c.env, id, actorOf(c));
  return c.json({ object: "broadcast", id: launched.id, state: launched.status });
});

// ---------------------------------------------------------------- test / preflight / ramp / events

broadcasts.post("/:id/test", async (c) => {
  const body = await readBody(c);
  if (body.to === undefined) throw invalid("to is required");
  if (typeof body.to !== "string" && !(Array.isArray(body.to) && body.to.every((t) => typeof t === "string")))
    throw invalid("to must be a string or an array of strings");
  const data = await sendBroadcastTest(c.env, c.req.param("id"), {
    to: body.to as string | string[],
    contactId: typeof body.contact_id === "string" ? body.contact_id : null,
    apiKeyId: c.get("auth")?.apiKeyId ?? null,
    actor: actorOf(c),
    fallbackBaseUrl: new URL(c.req.url).origin,
  });
  return c.json({ data });
});

broadcasts.post("/:id/preflight", async (c) => {
  const b = await requireBroadcast(c.env, c.req.param("id"));
  return c.json(await runPreflightFor(c.env, b, { publicUrl: await getPublicUrl(c.env) }));
});

broadcasts.get("/:id/ramp", async (c) => {
  const b = await requireBroadcast(c.env, c.req.param("id"));
  return c.json(await rampProjectionFor(c.env, b));
});

// [ext] "533 contacts · 4 unsubscribed · 2 suppressed · 527 will receive" (?segment_id&topic_id override the saved ones).
broadcasts.get("/:id/eligibility", async (c) => {
  const b = await requireBroadcast(c.env, c.req.param("id"));
  const many = c.req.query("segment_ids");
  const seg = many !== undefined ? many.split(",").map((x) => x.trim()).filter(Boolean) : (c.req.query("segment_id") ?? segmentsOf(b));
  const topic = c.req.query("topic_id") ?? b.topic_id;
  return c.json({ object: "eligibility", ...(await eligibility(c.env, seg, topic || null)) });
});

broadcasts.get("/:id/events", async (c) => {
  const id = c.req.param("id");
  await requireBroadcast(c.env, id);
  // The newest 1000 events, oldest first (so the latest pause/resume/completed always shows); has_more = older exist.
  const LIMIT = 1000;
  const { results } = await c.env.DB.prepare(
    "SELECT id, kind, actor, reason, meta, created_at FROM broadcast_events WHERE broadcast_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
  )
    .bind(id, LIMIT + 1)
    .all<{ id: string; kind: string; actor: string; reason: string | null; meta: string | null; created_at: string }>();
  const has_more = results.length > LIMIT;
  const page = results.slice(0, LIMIT).reverse();
  return c.json({ object: "list", has_more, data: page.map((r) => ({ ...r, meta: json(r.meta, null) })) });
});

// ---------------------------------------------------------------- recipients / clicked links

const RECIPIENT_TYPES = ["sent", "delivered", "opened", "clicked", "bounced", "complained", "unsubscribed", "suppressed", "skipped", "pending", "failed"] as const;
type RecipientType = (typeof RECIPIENT_TYPES)[number];

const ev = (type: string) => `EXISTS (SELECT 1 FROM email_events e WHERE e.email_id = r.email_id AND e.type = '${type}')`;

broadcasts.get("/:id/recipients", async (c) => {
  const id = c.req.param("id");
  const b = await requireBroadcast(c.env, id);
  const type = (c.req.query("type") ?? "sent") as RecipientType;
  if (!RECIPIENT_TYPES.includes(type)) throw invalid(`type must be one of ${RECIPIENT_TYPES.join(", ")}`);
  const params = parseListParams((k) => c.req.query(k));

  const where = ["r.broadcast_id = ?"];
  const args: unknown[] = [id];
  const bounceTypeSql = `(SELECT CASE json_extract(e.data, '$.bounce.type') WHEN 'Permanent' THEN 'permanent' WHEN 'Transient' THEN 'transient' ELSE 'undetermined' END
      FROM email_events e WHERE e.email_id = r.email_id AND e.type = 'email.bounced' ORDER BY e.created_at DESC LIMIT 1)`;
  switch (type) {
    case "sent":
      where.push("r.status = 'sent'");
      break;
    case "delivered":
      where.push(ev("email.delivered"));
      break;
    case "opened":
      where.push("m.opened_at IS NOT NULL");
      break;
    case "clicked":
      where.push("m.clicked_at IS NOT NULL");
      break;
    case "bounced":
      where.push(ev("email.bounced"));
      break;
    case "complained":
      where.push(ev("email.complained"));
      break;
    case "unsubscribed": {
      const topicCond = b.topic_id
        ? "EXISTS (SELECT 1 FROM contact_topics ct WHERE ct.contact_id = c.id AND ct.topic_id = ? AND ct.subscription = 'opt_out' AND ct.updated_at >= r.sent_at)"
        : "0";
      where.push(`r.status = 'sent' AND EXISTS (SELECT 1 FROM contacts c WHERE c.email = r.email AND ((c.unsubscribed = 1 AND COALESCE(c.unsubscribed_at, c.updated_at) >= r.sent_at) OR ${topicCond}))`);
      if (b.topic_id) args.push(b.topic_id);
      break;
    }
    case "suppressed":
      where.push("((r.status = 'skipped' AND r.error = 'suppressed') OR m.status = 'suppressed')");
      break;
    case "skipped":
      where.push("r.status = 'skipped'");
      break;
    case "pending":
      where.push("r.status IN ('pending', 'sending')");
      break;
    case "failed":
      where.push("r.status = 'failed'");
      break;
  }
  const email = c.req.query("email");
  if (email) {
    where.push("r.email LIKE ?");
    args.push(`%${email.toLowerCase()}%`);
  }
  const bounceType = c.req.query("bounce_type");
  if (bounceType) {
    if (type !== "bounced") throw invalid("bounce_type is only valid with type=bounced");
    if (!["permanent", "transient", "undetermined"].includes(bounceType)) throw invalid("bounce_type must be permanent, transient or undetermined");
    where.push(`${bounceTypeSql} = ?`);
    args.push(bounceType);
  }

  const page = await listPage<{
    id: string; contact_id: string | null; email: string; status: string; error: string | null; sent_at: string | null; ramp_day: number | null;
    email_id: string | null; email_status: string | null; opens: number; clicks: number; bounce_type: string | null; created_at: string;
  }>(c.env.DB, "broadcast_recipients", {
    ...params,
    alias: "r",
    from: "broadcast_recipients r LEFT JOIN emails m ON m.id = r.email_id",
    select: `r.id, r.contact_id, r.email, r.status, r.error, r.sent_at, r.ramp_day, r.email_id, r.created_at, m.status AS email_status,
      (SELECT COUNT(*) FROM email_events e WHERE e.email_id = r.email_id AND e.type = 'email.opened') AS opens,
      (SELECT COUNT(*) FROM email_events e WHERE e.email_id = r.email_id AND e.type = 'email.clicked') AS clicks,
      ${bounceTypeSql} AS bounce_type`,
    where,
    args,
  });

  // clicked_links per recipient for this page.
  const linkMap = new Map<string, { url: string; clicks: number }[]>();
  const emailIds = page.data.map((r) => r.email_id).filter((x): x is string => !!x);
  if (type === "clicked" && emailIds.length) {
    const { results } = await c.env.DB.prepare(
      `SELECT email_id, json_extract(data, '$.click.link') AS url, COUNT(*) AS n FROM email_events
        WHERE type = 'email.clicked' AND email_id IN (${emailIds.map(() => "?").join(",")}) GROUP BY email_id, url ORDER BY n DESC`,
    )
      .bind(...emailIds)
      .all<{ email_id: string; url: string | null; n: number }>();
    for (const r of results) {
      if (!r.url) continue;
      const list = linkMap.get(r.email_id) ?? [];
      list.push({ url: r.url, clicks: r.n });
      linkMap.set(r.email_id, list);
    }
  }

  return c.json(
    mapPage(page, (r) => ({
      id: r.id,
      contact_id: r.contact_id,
      email: r.email,
      ...(type === "opened" ? { count: r.opens } : type === "clicked" ? { count: r.clicks } : {}),
      ...(type === "bounced" ? { bounce_type: r.bounce_type ?? "undetermined" } : {}),
      ...(type === "clicked" ? { clicked_links: linkMap.get(r.email_id ?? "") ?? [] } : {}),
      // [ext]
      status: r.status,
      email_id: r.email_id,
      email_status: r.email_status,
      error: r.error,
      sent_at: r.sent_at,
      ramp_day: r.ramp_day === null ? null : r.ramp_day + 1,
      opens: r.opens,
      clicks: r.clicks,
    })),
  );
});

broadcasts.get("/:id/clicked-links", async (c) => {
  const id = c.req.param("id");
  await requireBroadcast(c.env, id);
  const params = parseListParams((k) => c.req.query(k));
  const limit = params.limit ?? 20;
  const offset = params.after ? Math.max(0, Number(params.after) || 0) : 0;
  const { results } = await c.env.DB.prepare(
    "SELECT url, clicks, unique_clicks FROM link_clicks WHERE broadcast_id = ? ORDER BY clicks DESC, url ASC LIMIT ? OFFSET ?",
  )
    .bind(id, limit + 1, offset)
    .all<{ url: string; clicks: number; unique_clicks: number }>();
  const has_more = results.length > limit;
  return c.json({
    object: "list",
    has_more,
    data: results.slice(0, limit).map((r, i) => ({ id: String(offset + i + 1), url: r.url, clicks: r.clicks, unique_clicks: r.unique_clicks })),
  });
});

