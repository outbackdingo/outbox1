import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import { dispatchEvent } from "../lib/automations";
import {
  eventSchemaValidator,
  SYSTEM_EVENTS,
  validateEventName,
  type EventSchema,
} from "../lib/automations-graph";
import { normalizeEmail } from "../lib/contacts";
import { listPage, mapPage, parseListParams } from "../lib/paginate";
import { json, now } from "../lib/util";

// Resend-compatible Custom Events API + Event Logs. Mounted at /events.
// - POST /events        : define a custom event with optional typed payload schema
// - GET  /events        : list custom events (+ built-in system_events metadata)
// - GET  /events/logs   : recent fired events (API, system, test) for observability
// - POST /events/send   : fire an event for a contact (triggers & resumes automations)
// - GET  /events/:name  : retrieve custom event definition
// - PATCH /events/:name : update description/schema
// - DELETE /events/:name: remove custom event definition
export const eventsRoute = new Hono<AppEnv>();

interface CustomEventRow {
  id: string;
  name: string;
  description: string | null;
  schema: string | null;
  created_at: string;
  updated_at: string;
  fires_30d?: number;
  automations_count?: number;
}

interface EventLogRow {
  id: string;
  event_name: string;
  source: string;
  contact_id: string | null;
  contact_email: string | null;
  payload: string | null;
  runs_triggered: number;
  runs_resumed: number;
  created_at: string;
}

const createEventSchema = z.object({
  name: z.string().trim().min(1, "name is required").max(100),
  description: z.string().trim().max(500).nullable().optional(),
  schema: eventSchemaValidator.nullable().optional(),
});

const patchEventSchema = z.object({
  description: z.string().trim().max(500).nullable().optional(),
  schema: eventSchemaValidator.nullable().optional(),
});

const sendEventSchema = z.object({
  event: z.string().trim().min(1, "event is required").max(100),
  email: z.string().trim().optional(),
  contact_id: z.string().trim().optional(),
  contactId: z.string().trim().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

async function parseBody<T>(c: { req: { json(): Promise<unknown> } }, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError(400, "invalid_request", "Invalid JSON body");
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0]!;
    const path = i.path.join(".");
    throw new ApiError(422, "validation_error", path ? `${path}: ${i.message}` : i.message);
  }
  return r.data;
}

function serializeEvent(e: CustomEventRow) {
  return {
    object: "event" as const,
    id: e.id,
    name: e.name,
    description: e.description,
    schema: e.schema ? json<EventSchema>(e.schema, {}) : null,
    created_at: e.created_at,
    updated_at: e.updated_at,
    ...(e.fires_30d !== undefined ? { fires_30d: e.fires_30d } : {}),
    ...(e.automations_count !== undefined ? { automations_count: e.automations_count } : {}),
  };
}

eventsRoute.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT e.*,
            (SELECT COUNT(*) FROM event_logs l WHERE l.event_name = e.name) AS fires_30d,
            (SELECT COUNT(*) FROM automations a WHERE a.trigger_event = e.name) AS automations_count
       FROM custom_events e
      ORDER BY e.created_at DESC`,
  ).all<CustomEventRow>();

  // Also fetch automation counts for built-in system events
  const { results: sysCounts } = await c.env.DB.prepare(
    `SELECT trigger_event AS name, COUNT(*) AS automations_count FROM automations GROUP BY trigger_event`,
  ).all<{ name: string; automations_count: number }>();
  const autoMap = new Map(sysCounts.map((r) => [r.name, r.automations_count]));

  return c.json({
    object: "list",
    has_more: false,
    data: results.map(serializeEvent),
    system_events: SYSTEM_EVENTS.map((s) => ({ ...s, automations_count: autoMap.get(s.name) ?? 0 })),
  });
});

eventsRoute.post("/", async (c) => {
  const body = await parseBody(c, createEventSchema);
  const name = validateEventName(body.name, { allowCustom: true });
  const existing = await c.env.DB.prepare("SELECT id FROM custom_events WHERE name = ?").bind(name).first<{ id: string }>();
  if (existing) throw new ApiError(409, "already_exists", `Event "${name}" already exists`);

  const id = crypto.randomUUID();
  const ts = now();
  const schemaJson = body.schema && Object.keys(body.schema).length ? JSON.stringify(body.schema) : null;
  await c.env.DB.prepare(
    "INSERT INTO custom_events (id, name, description, schema, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, name, body.description ?? null, schemaJson, ts, ts)
    .run();

  return c.json(
    serializeEvent({
      id,
      name,
      description: body.description ?? null,
      schema: schemaJson,
      created_at: ts,
      updated_at: ts,
      fires_30d: 0,
      automations_count: 0,
    }),
    201,
  );
});

// Must come before /:name so "logs" and "send" aren't captured as event names!
eventsRoute.get("/logs", async (c) => {
  const params = parseListParams((k) => c.req.query(k));
  const eventFilter = c.req.query("event")?.trim() || null;
  const page = await listPage<EventLogRow>(c.env.DB, "event_logs", {
    ...params,
    defaultLimit: 50,
    where: eventFilter ? ["event_name = ?"] : [],
    args: eventFilter ? [eventFilter] : [],
  });
  return c.json(
    mapPage(page, (l) => ({
      object: "event_log" as const,
      id: l.id,
      event: l.event_name,
      source: l.source,
      contact_id: l.contact_id,
      contact_email: l.contact_email,
      payload: l.payload ? json<Record<string, unknown>>(l.payload, {}) : {},
      runs_triggered: l.runs_triggered,
      runs_resumed: l.runs_resumed,
      created_at: l.created_at,
    })),
  );
});

eventsRoute.post("/send", async (c) => {
  const body = await parseBody(c, sendEventSchema);
  const event = validateEventName(body.event);
  const contactId = body.contact_id ?? body.contactId ?? null;
  if (!contactId && !body.email) {
    throw new ApiError(422, "validation_error", "Provide either `email` or `contact_id`");
  }
  if (body.email && !normalizeEmail(body.email)) {
    throw new ApiError(422, "validation_error", "Invalid `email` address");
  }

  const res = await dispatchEvent(c.env, {
    event,
    email: body.email ?? null,
    contactId,
    payload: body.payload ?? {},
    source: "api",
  });

  return c.json(
    {
      object: "event",
      id: res.event_log_id,
      event: res.event,
      email: res.contact_email,
      contact_id: res.contact_id,
      runs_triggered: res.runs_triggered,
      runs_resumed: res.runs_resumed,
    },
    200,
  );
});

eventsRoute.get("/:name", async (c) => {
  const name = decodeURIComponent(c.req.param("name"));
  const row = await c.env.DB.prepare(
    `SELECT e.*,
            (SELECT COUNT(*) FROM event_logs l WHERE l.event_name = e.name) AS fires_30d,
            (SELECT COUNT(*) FROM automations a WHERE a.trigger_event = e.name) AS automations_count
       FROM custom_events e WHERE e.name = ? OR e.id = ? LIMIT 1`,
  )
    .bind(name, name)
    .first<CustomEventRow>();
  if (!row) throw new ApiError(404, "not_found", "Event not found");
  return c.json(serializeEvent(row));
});

eventsRoute.patch("/:name", async (c) => {
  const name = decodeURIComponent(c.req.param("name"));
  const existing = await c.env.DB.prepare("SELECT * FROM custom_events WHERE name = ? OR id = ? LIMIT 1")
    .bind(name, name)
    .first<CustomEventRow>();
  if (!existing) throw new ApiError(404, "not_found", "Event not found");

  const body = await parseBody(c, patchEventSchema);
  const nextDesc = body.description !== undefined ? body.description : existing.description;
  const nextSchema =
    body.schema !== undefined
      ? body.schema && Object.keys(body.schema).length
        ? JSON.stringify(body.schema)
        : null
      : existing.schema;
  const ts = now();

  await c.env.DB.prepare("UPDATE custom_events SET description = ?, schema = ?, updated_at = ? WHERE id = ?")
    .bind(nextDesc, nextSchema, ts, existing.id)
    .run();

  return c.json(serializeEvent({ ...existing, description: nextDesc, schema: nextSchema, updated_at: ts }));
});

eventsRoute.delete("/:name", async (c) => {
  const name = decodeURIComponent(c.req.param("name"));
  const existing = await c.env.DB.prepare("SELECT id, name FROM custom_events WHERE name = ? OR id = ? LIMIT 1")
    .bind(name, name)
    .first<{ id: string; name: string }>();
  if (!existing) throw new ApiError(404, "not_found", "Event not found");

  await c.env.DB.prepare("DELETE FROM custom_events WHERE id = ?").bind(existing.id).run();
  return c.json({ object: "event", id: existing.id, name: existing.name, deleted: true });
});
