import { Hono } from "hono";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import { recordEvent, type EmailRow } from "../lib/events";
import { parseListParams } from "../lib/paginate";
import { parseSchedule } from "../lib/schema";
import { emailMetrics } from "../lib/metrics";
import { commitEmail, createEmail, prepareEmail, type PreparedEmail, type SendContext } from "../lib/send";
import { serializeEmail, serializeEmailListItem } from "../lib/serialize";
import { json } from "../lib/util";

export const emails = new Hono<AppEnv>();

const baseUrl = (env: AppEnv["Bindings"], reqUrl: string) => env.PUBLIC_URL || new URL(reqUrl).origin;

const readJson = async (req: Request) => {
  try {
    return await req.json();
  } catch {
    throw new ApiError(422, "validation_error", "Request body must be valid JSON");
  }
};

emails.post("/", async (c) => {
  const body = await readJson(c.req.raw);
  const result = await createEmail(c.env, body, {
    apiKeyId: c.get("auth").apiKeyId,
    domainId: c.get("auth").domainId ?? null,
    baseUrl: baseUrl(c.env, c.req.url),
    idempotencyKey: c.req.header("Idempotency-Key"),
  });
  return c.json(result);
});

/**
 * POST /emails/batch (Resend): up to 100 emails, one Idempotency-Key for the batch, per-item `scheduled_at`,
 * no attachments. `x-batch-validation: strict` (default) validates every item before sending any and fails the
 * whole batch with `[i]: message`; `permissive` sends the valid items and returns the rest in `errors[]`.
 */
emails.post("/batch", async (c) => {
  const body = await readJson(c.req.raw);
  if (!Array.isArray(body) || body.length === 0 || body.length > 100)
    throw new ApiError(422, "validation_error", "Body must be an array of 1 to 100 emails");
  const mode = (c.req.header("x-batch-validation") ?? "strict").trim().toLowerCase();
  if (mode !== "strict" && mode !== "permissive")
    throw new ApiError(422, "validation_error", "x-batch-validation must be `strict` or `permissive`");
  const key = c.req.header("Idempotency-Key");
  const ctxFor = (i: number): SendContext => ({
    apiKeyId: c.get("auth").apiKeyId,
    domainId: c.get("auth").domainId ?? null,
    baseUrl: baseUrl(c.env, c.req.url),
    idempotencyKey: key ? `${key}:${i}` : null,
  });

  // 1. Validate every item (no side effects).
  const prepared: (PreparedEmail | null)[] = [];
  const errors: { index: number; message: string }[] = [];
  for (const [i, item] of body.entries()) {
    try {
      if (item && typeof item === "object" && "attachments" in item && (item as { attachments?: unknown }).attachments !== undefined)
        throw new ApiError(422, "validation_error", "Attachments are not supported in batch sends");
      prepared.push(await prepareEmail(c.env, item, ctxFor(i)));
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (mode === "strict") throw new ApiError(e.statusCode, e.name, `[${i}]: ${e.message}`);
      errors.push({ index: i, message: e.message });
      prepared.push(null);
    }
  }

  // 2. Send (or schedule) the valid ones, in request order.
  const data: { id: string }[] = [];
  for (const [i, p] of prepared.entries()) {
    if (!p) continue;
    try {
      data.push({ id: (await commitEmail(c.env, p, ctxFor(i))).id });
    } catch (e) {
      if (mode === "strict" || !(e instanceof ApiError)) throw e;
      errors.push({ index: i, message: e.message });
    }
  }
  return c.json(mode === "permissive" ? { data, errors } : { data });
});

// GET /emails?limit&after&before&status&q  [ext] &domain &broadcast_id (none = transactional only) &api_key_id &from &to
emails.get("/", async (c) => {
  const { limit: rawLimit, after, before } = parseListParams((k) => c.req.query(k));
  const limit = rawLimit ?? 20;
  const status = c.req.query("status");
  const q = c.req.query("q")?.trim();
  const domain = c.req.query("domain")?.trim().toLowerCase();
  const broadcastId = c.req.query("broadcast_id");
  const apiKeyId = c.req.query("api_key_id");
  const from = c.req.query("from");
  const to = c.req.query("to");

  const where: string[] = [];
  const args: unknown[] = [];
  if (after) {
    where.push("(created_at, id) < (SELECT created_at, id FROM emails WHERE id = ?)");
    args.push(after);
  }
  if (before) {
    where.push("(created_at, id) > (SELECT created_at, id FROM emails WHERE id = ?)");
    args.push(before);
  }
  if (status) {
    const list = status.split(",").map((s) => s.trim()).filter(Boolean);
    const plain = list.filter((s) => s !== "opened" && s !== "clicked");
    const parts: string[] = [];
    if (plain.length) {
      parts.push(`status IN (${plain.map(() => "?").join(", ")})`);
      args.push(...plain);
    }
    if (list.includes("opened")) parts.push("opened_at IS NOT NULL");
    if (list.includes("clicked")) parts.push("clicked_at IS NOT NULL");
    if (parts.length) where.push(`(${parts.join(" OR ")})`);
  }
  if (q) {
    where.push("(subject LIKE ? OR to_addrs LIKE ? OR from_addr LIKE ? OR id = ?)");
    args.push(`%${q}%`, `%${q}%`, `%${q}%`, q);
  }
  if (domain) {
    where.push("lower(rtrim(substr(from_addr, instr(from_addr, '@') + 1), '> ')) = ?");
    args.push(domain);
  }
  if (broadcastId === "none") where.push("broadcast_id IS NULL");
  else if (broadcastId) {
    where.push("broadcast_id = ?");
    args.push(broadcastId);
  }
  if (apiKeyId) {
    where.push("api_key_id = ?");
    args.push(apiKeyId);
  }
  const day = (v: string, end: boolean) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T${end ? "23:59:59.999" : "00:00:00.000"}Z` : v);
  if (from) {
    where.push("created_at >= ?");
    args.push(day(from, false));
  }
  if (to) {
    where.push("created_at <= ?");
    args.push(day(to, true));
  }
  const sql = `SELECT * FROM emails ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY created_at ${before ? "ASC" : "DESC"}, id ${before ? "ASC" : "DESC"} LIMIT ?`;
  const { results } = await c.env.DB.prepare(sql).bind(...args, limit + 1).all<EmailRow>();
  const has_more = results.length > limit;
  const page = results.slice(0, limit);
  if (before) page.reverse();
  return c.json({ object: "list", has_more, data: page.map(serializeEmailListItem) });
});

// Resend GET /emails/metrics (declared before /:id so "metrics" is never read as an email id).
emails.get("/metrics", async (c) => c.json(await emailMetrics(c.env, (k) => c.req.query(k), (k) => c.req.queries(k) ?? [])));

emails.get("/:id/attachments", () => {
  throw new ApiError(404, "not_found", "Retrieving sent attachments is not available in Orangepost (attachment contents are not stored)");
});
emails.get("/:id/attachments/:attachmentId", () => {
  throw new ApiError(404, "not_found", "Retrieving sent attachments is not available in Orangepost (attachment contents are not stored)");
});

emails.get("/:id", async (c) => {
  const row = await c.env.DB.prepare("SELECT * FROM emails WHERE id = ?").bind(c.req.param("id")).first<EmailRow>();
  if (!row) throw new ApiError(404, "not_found", "Email not found");
  return c.json(serializeEmail(row));
});

emails.get("/:id/events", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, type, recipient, data, created_at FROM email_events WHERE email_id = ? ORDER BY created_at ASC",
  )
    .bind(c.req.param("id"))
    .all<{ id: string; type: string; recipient: string | null; data: string; created_at: string }>();
  return c.json({ object: "list", has_more: false, data: results.map((r) => ({ ...r, data: json(r.data, {}) })) });
});

// Reschedule a scheduled email.
const requireEmailStatus = async (env: AppEnv["Bindings"], id: string) => {
  const row = await env.DB.prepare("SELECT status FROM emails WHERE id = ?").bind(id).first<{ status: string }>();
  if (!row) throw new ApiError(404, "not_found", "Email not found");
  return row.status;
};

emails.patch("/:id", async (c) => {
  await requireEmailStatus(c.env, c.req.param("id"));
  const body = (await readJson(c.req.raw)) as { scheduled_at?: string };
  const at = body.scheduled_at ? parseSchedule(body.scheduled_at) : null;
  if (!at || Date.parse(at) <= Date.now()) throw new ApiError(422, "validation_error", "scheduled_at must be a future date");
  const res = await c.env.DB.prepare("UPDATE emails SET scheduled_at = ? WHERE id = ? AND status = 'scheduled'").bind(at, c.req.param("id")).run();
  if (!res.meta.changes) throw new ApiError(422, "validation_error", "Only scheduled emails can be updated");
  return c.json({ object: "email", id: c.req.param("id") });
});

emails.post("/:id/cancel", async (c) => {
  const id = c.req.param("id");
  await requireEmailStatus(c.env, id);
  const res = await c.env.DB.prepare("UPDATE emails SET payload = NULL WHERE id = ? AND status = 'scheduled'").bind(id).run();
  if (!res.meta.changes) throw new ApiError(422, "validation_error", "Only scheduled emails can be canceled");
  const row = (await c.env.DB.prepare("SELECT * FROM emails WHERE id = ?").bind(id).first<EmailRow>())!;
  await recordEvent(c.env, row, "email.canceled");
  return c.json({ object: "email", id });
});
