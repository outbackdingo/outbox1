import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import {
  SUPPRESSION_ORIGINS,
  addSuppressions,
  backfillSuppressionIds,
  emitWebhookSafe,
  findSuppression,
  normalizeEmail,
  serializeSuppression,
  type SuppressionOrigin,
  type SuppressionRow,
} from "../lib/contacts";
import { listPage, mapPage, parseListParams } from "../lib/paginate";
import { parseJson } from "./contacts";

// Mounted at /suppressions (full access). FEATURE_PLAN §5.4. Bounce, complaint, manual and [ext] invalid only:
// unsubscribes are a contact flag (§1.3) and never land here.
export const suppressions = new Hono<AppEnv>();

const origin = z.enum(["manual", "invalid"]).optional(); // bounce/complaint come from delivery events only
const addSchema = z.object({ email: z.string().min(1).max(320), origin });
const batchAddSchema = z.object({ emails: z.array(z.string()).min(1).max(100), origin });
const batchRemoveSchema = z
  .object({ emails: z.array(z.string()).max(100).optional(), ids: z.array(z.string()).max(100).optional() })
  .refine((b) => (b.emails?.length ?? 0) + (b.ids?.length ?? 0) > 0, "Pass `emails` or `ids`")
  .refine((b) => (b.emails?.length ?? 0) + (b.ids?.length ?? 0) <= 100, "At most 100 entries per request");

const webhookPayload = (r: SuppressionRow) => {
  const s = serializeSuppression(r);
  return { id: s.id, email: s.email, origin: s.origin, source_id: s.source_id, created_at: s.created_at };
};

suppressions.post("/", async (c) => {
  const body = await parseJson(c, addSchema);
  const [res] = await addSuppressions(c.env, [body.email], body.origin ?? "manual");
  if (!res) throw new ApiError(500, "application_error", "Could not add the suppression");
  if (res.created) await emitWebhookSafe(c.env, "suppression.added", webhookPayload(res.row));
  return c.json({ object: "suppression", id: res.row.id }, 201);
});

// [ext] tab counts for the dashboard (declared before /:id).
suppressions.get("/stats", async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT COUNT(*) AS total,
       SUM(CASE WHEN origin = 'bounce' THEN 1 ELSE 0 END) AS bounce,
       SUM(CASE WHEN origin = 'complaint' THEN 1 ELSE 0 END) AS complaint,
       SUM(CASE WHEN origin = 'manual' OR origin IS NULL THEN 1 ELSE 0 END) AS manual,
       SUM(CASE WHEN origin = 'invalid' THEN 1 ELSE 0 END) AS invalid,
       SUM(CASE WHEN created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days') THEN 1 ELSE 0 END) AS added_7d,
       (SELECT COUNT(*) FROM contacts WHERE unsubscribed = 1) AS unsubscribed_contacts
     FROM suppressions`,
  ).first<Record<string, number | null>>();
  const n = (k: string) => Number(row?.[k] ?? 0);
  return c.json({
    total: n("total"),
    bounce: n("bounce"),
    complaint: n("complaint"),
    manual: n("manual"),
    invalid: n("invalid"),
    added_7d: n("added_7d"),
    unsubscribed_contacts: n("unsubscribed_contacts"),
  });
});

suppressions.get("/", async (c) => {
  await backfillSuppressionIds(c.env);
  const params = parseListParams((k) => c.req.query(k));
  const where: string[] = [];
  const args: unknown[] = [];
  const o = c.req.query("origin");
  if (o) {
    if (!SUPPRESSION_ORIGINS.includes(o as SuppressionOrigin))
      throw new ApiError(422, "validation_error", "`origin` must be bounce, complaint, manual or invalid");
    where.push("origin = ?");
    args.push(o);
  }
  const email = c.req.query("email");
  if (email) {
    where.push("email LIKE ? ESCAPE '\\'");
    args.push(`%${email.trim().toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
  }
  const source = c.req.query("source"); // [ext] broadcast | transactional | manual
  if (source === "broadcast") where.push("source_broadcast_id IS NOT NULL");
  else if (source === "transactional") where.push("source_broadcast_id IS NULL AND source_email_id IS NOT NULL");
  else if (source === "manual") where.push("source_broadcast_id IS NULL AND source_email_id IS NULL");
  const page = await listPage<SuppressionRow>(c.env.DB, "suppressions", { ...params, where, args });
  return c.json(mapPage(page, serializeSuppression));
});

suppressions.post("/batch/add", async (c) => {
  const body = await parseJson(c, batchAddSchema);
  const bad = body.emails.find((e) => !normalizeEmail(e));
  if (bad !== undefined) throw new ApiError(422, "validation_error", `Invalid email address: ${JSON.stringify(bad)}`);
  const res = await addSuppressions(c.env, body.emails, body.origin ?? "manual");
  for (const r of res) if (r.created) await emitWebhookSafe(c.env, "suppression.added", webhookPayload(r.row));
  return c.json({ object: "list", data: res.map((r) => ({ object: "suppression", id: r.row.id, email: r.row.email })) }, 201);
});

suppressions.post("/batch/remove", async (c) => {
  const body = await parseJson(c, batchRemoveSchema);
  await backfillSuppressionIds(c.env);
  const emails = (body.emails ?? []).map((e) => e.trim().toLowerCase());
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM suppressions WHERE email IN (SELECT value FROM json_each(?)) OR id IN (SELECT value FROM json_each(?))",
  )
    .bind(JSON.stringify(emails), JSON.stringify(body.ids ?? []))
    .all<SuppressionRow>();
  if (results.length)
    await c.env.DB.prepare("DELETE FROM suppressions WHERE email IN (SELECT value FROM json_each(?))").bind(JSON.stringify(results.map((r) => r.email))).run();
  for (const r of results) await emitWebhookSafe(c.env, "suppression.removed", webhookPayload(r));
  return c.json({ object: "list", data: results.map((r) => ({ object: "suppression", id: r.id, email: r.email, deleted: true })) });
});

suppressions.get("/:id", async (c) => {
  await backfillSuppressionIds(c.env);
  const row = await findSuppression(c.env, c.req.param("id"));
  if (!row) throw new ApiError(404, "not_found", "Suppression not found");
  return c.json(serializeSuppression(row));
});

suppressions.delete("/:id", async (c) => {
  await backfillSuppressionIds(c.env);
  const row = await findSuppression(c.env, c.req.param("id"));
  if (!row) throw new ApiError(404, "not_found", "Suppression not found");
  await c.env.DB.prepare("DELETE FROM suppressions WHERE email = ?").bind(row.email).run();
  await emitWebhookSafe(c.env, "suppression.removed", webhookPayload(row));
  return c.json({ object: "suppression", id: row.id, deleted: true });
});
