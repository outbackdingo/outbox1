import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import { EVENT_TYPES, type EventType } from "../lib/events";
import { checkWebhookEndpoint } from "../lib/url-safety";
import { newWebhookSecret } from "../lib/webhook-sign";
import { listPage, mapPage, parseListParams } from "../lib/paginate";
import { json, now } from "../lib/util";

export const webhooks = new Hono<AppEnv>();

const eventsSchema = z.array(z.union([z.literal("*"), z.enum(EVENT_TYPES as [EventType, ...EventType[]])])).min(1);
const schema = z.object({
  endpoint: z.string().url().superRefine((u, ctx) => {
    const r = checkWebhookEndpoint(u);
    if (!r.ok) ctx.addIssue({ code: "custom", message: r.reason });
  }),
  events: eventsSchema.default(["*"]),
  enabled: z.boolean().optional(),
  status: z.enum(["enabled", "disabled"]).optional(),
});

type WebhookRow = {
  id: string;
  endpoint: string;
  events: string;
  secret: string;
  enabled: number;
  created_at: string;
  failing_since?: string | null;
  disabled_reason?: string | null;
};
const serialize = (w: WebhookRow, withSecret = false) => ({
  object: "webhook",
  id: w.id,
  endpoint: w.endpoint,
  events: json<string[]>(w.events, []),
  enabled: !!w.enabled,
  status: w.enabled ? "enabled" : "disabled",
  failing_since: w.failing_since ?? null,
  disabled_reason: w.disabled_reason ?? null,
  created_at: w.created_at,
  ...(withSecret ? { signing_secret: w.secret } : {}),
});

webhooks.post("/", async (c) => {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(422, "validation_error", parsed.error.issues[0]!.message);
  const row: WebhookRow = {
    id: crypto.randomUUID(),
    endpoint: parsed.data.endpoint,
    events: JSON.stringify(parsed.data.events),
    secret: newWebhookSecret(),
    enabled: parsed.data.enabled === false || parsed.data.status === "disabled" ? 0 : 1,
    created_at: now(),
  };
  await c.env.DB.prepare("INSERT INTO webhooks (id, endpoint, events, secret, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(row.id, row.endpoint, row.events, row.secret, row.enabled, row.created_at)
    .run();
  return c.json(serialize(row, true), 201);
});

webhooks.get("/", async (c) => {
  const page = await listPage<WebhookRow & { ok_24h: number; failed_24h: number }>(c.env.DB, "webhooks", {
    ...parseListParams((k) => c.req.query(k)),
    from: "webhooks w",
    alias: "w",
    select: `w.*,
       (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.webhook_id = w.id AND d.status = 'succeeded' AND d.created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')) AS ok_24h,
       (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.webhook_id = w.id AND d.status = 'failed' AND d.created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')) AS failed_24h`,
    defaultLimit: 20,
  });
  // [ext] ok_24h / failed_24h
  return c.json(mapPage(page, (w) => ({ ...serialize(w), ok_24h: w.ok_24h, failed_24h: w.failed_24h })));
});

webhooks.get("/:id", async (c) => {
  const w = await c.env.DB.prepare("SELECT * FROM webhooks WHERE id = ?").bind(c.req.param("id")).first<WebhookRow>();
  if (!w) throw new ApiError(404, "not_found", "Webhook not found");
  return c.json(serialize(w, true));
});

webhooks.patch("/:id", async (c) => {
  // No defaults on PATCH: a missing field must keep its stored value (Zod keeps `.default()` inside `.partial()`).
  const parsed = schema.extend({ events: eventsSchema.optional() }).partial().safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(422, "validation_error", parsed.error.issues[0]!.message);
  const w = await c.env.DB.prepare("SELECT * FROM webhooks WHERE id = ?").bind(c.req.param("id")).first<WebhookRow>();
  if (!w) throw new ApiError(404, "not_found", "Webhook not found");
  const next = {
    ...w,
    endpoint: parsed.data.endpoint ?? w.endpoint,
    events: parsed.data.events ? JSON.stringify(parsed.data.events) : w.events,
    enabled:
      parsed.data.status !== undefined ? (parsed.data.status === "enabled" ? 1 : 0) : parsed.data.enabled === undefined ? w.enabled : parsed.data.enabled ? 1 : 0,
  };
  // Re-enabling clears the auto-disable bookkeeping.
  const reenabled = next.enabled && !w.enabled;
  await c.env.DB.prepare(
    `UPDATE webhooks SET endpoint = ?, events = ?, enabled = ?${reenabled ? ", failing_since = NULL, disabled_reason = NULL" : ""} WHERE id = ?`,
  )
    .bind(next.endpoint, next.events, next.enabled, w.id)
    .run();
  if (reenabled) {
    next.failing_since = null;
    next.disabled_reason = null;
  }
  return c.json(serialize(next));
});

webhooks.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const res = await c.env.DB.prepare("DELETE FROM webhooks WHERE id = ?").bind(id).run();
  if (!res.meta.changes) throw new ApiError(404, "not_found", "Webhook not found");
  await c.env.DB.prepare("DELETE FROM webhook_deliveries WHERE webhook_id = ?").bind(id).run();
  return c.json({ object: "webhook", id, deleted: true });
});

webhooks.get("/:id/deliveries", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, event_type, status, attempts, response_status, last_error, created_at, updated_at
       FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(c.req.param("id"))
    .all();
  return c.json({ object: "list", data: results });
});

webhooks.post("/:id/signing-secret/rotate", async (c) => {
  const id = c.req.param("id");
  const secret = newWebhookSecret();
  const res = await c.env.DB.prepare("UPDATE webhooks SET secret = ? WHERE id = ?").bind(secret, id).run();
  if (!res.meta.changes) throw new ApiError(404, "not_found", "Webhook not found");
  return c.json({ object: "webhook", id, signing_secret: secret });
});

// ---------------------------------------------------------------- events (Resend shape over webhook_deliveries)

type DeliveryRow = {
  id: string;
  webhook_id: string;
  event_type: string;
  payload: string;
  status: string;
  attempts: number;
  response_status: number | null;
  last_error: string | null;
  next_attempt_at: string | null;
  created_at: string;
  updated_at: string;
};
const eventStatus = (d: Pick<DeliveryRow, "status" | "attempts">) =>
  d.status === "succeeded" ? "success" : d.status === "failed" ? "failed" : d.attempts > 0 ? "attempting" : "pending";
const serializeEvent = (d: DeliveryRow, detail = false) => ({
  object: "webhook_event",
  id: d.id,
  type: d.event_type,
  status: eventStatus(d),
  attempts: d.attempts,
  response_status: d.response_status,
  last_error: d.last_error,
  created_at: d.created_at,
  updated_at: d.updated_at,
  ...(detail ? { next_attempt_at: d.next_attempt_at, payload: json<unknown>(d.payload, null) } : {}),
});

async function requireDelivery(env: AppEnv["Bindings"], webhookId: string, eid: string): Promise<DeliveryRow> {
  const d = await env.DB.prepare("SELECT * FROM webhook_deliveries WHERE id = ? AND webhook_id = ?").bind(eid, webhookId).first<DeliveryRow>();
  if (!d) throw new ApiError(404, "not_found", "Webhook event not found");
  return d;
}

webhooks.get("/:id/events", async (c) => {
  const id = c.req.param("id");
  const exists = await c.env.DB.prepare("SELECT id FROM webhooks WHERE id = ?").bind(id).first();
  if (!exists) throw new ApiError(404, "not_found", "Webhook not found");
  const params = parseListParams((k) => c.req.query(k));
  const where = ["webhook_id = ?"];
  const args: unknown[] = [id];
  const status = c.req.query("status");
  if (status === "success") where.push("status = 'succeeded'");
  else if (status === "failed") where.push("status = 'failed'");
  else if (status === "pending") where.push("status = 'pending' AND attempts = 0");
  else if (status === "attempting") where.push("status = 'pending' AND attempts > 0");
  const page = await listPage<DeliveryRow>(c.env.DB, "webhook_deliveries", { ...params, where, args, defaultLimit: 20 });
  return c.json(mapPage(page, (d) => serializeEvent(d)));
});

webhooks.get("/:id/events/:eid", async (c) => {
  const d = await requireDelivery(c.env, c.req.param("id"), c.req.param("eid"));
  return c.json(serializeEvent(d, true));
});

webhooks.get("/:id/events/:eid/attempts", async (c) => {
  const d = await requireDelivery(c.env, c.req.param("id"), c.req.param("eid"));
  const page = await listPage<{ id: string; http_status_code: number | null; response: string | null; sent_at: string }>(
    c.env.DB,
    "(SELECT id, delivery_id, http_status_code, response, sent_at, sent_at AS created_at FROM webhook_attempts)",
    { ...parseListParams((k) => c.req.query(k)), where: ["delivery_id = ?"], args: [d.id], select: "id, http_status_code, response, sent_at", defaultLimit: 20 },
  );
  const ok = (s: number | null) => s !== null && s >= 200 && s < 300;
  return c.json(
    mapPage(page, (a) => ({
      object: "webhook_attempt",
      id: a.id,
      http_status_code: a.http_status_code,
      response: a.response,
      sent_at: a.sent_at,
      // [ext] aliases the dashboard reads
      status: a.http_status_code,
      error: ok(a.http_status_code) ? null : a.response,
      created_at: a.sent_at,
    })),
  );
});

webhooks.post("/:id/events/:eid/replay", async (c) => {
  const d = await requireDelivery(c.env, c.req.param("id"), c.req.param("eid"));
  const ts = now();
  await c.env.DB.prepare("UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = ?, updated_at = ? WHERE id = ?").bind(ts, ts, d.id).run();
  await c.env.WEBHOOK_QUEUE.send({ deliveryId: d.id });
  return c.json({ object: "webhook_event", id: d.id });
});
