import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import { deleteContact, emitWebhookSafe, listContacts, patchContact, requireContact } from "../lib/contacts";
import { listPage, mapPage, parseListParams } from "../lib/paginate";
import { contactDetail, contactListQuery, contactWebhookPayload, createContactFromBody, createContactSchema, parseJson, patchContactSchema } from "./contacts";
import { createSegment, deleteSegment } from "./segments";

// Mounted at /audiences (full access). FEATURE_PLAN §5.1: legacy Resend paths, aliased onto segments + global contacts.
// `audiences` is a read-only view over `segments` (migration 0005), so writes go to `segments`.
export const audiences = new Hono<AppEnv>();

const serializeAudience = (a: { id: string; name: string; created_at: string }) => ({ object: "audience", id: a.id, name: a.name, created_at: a.created_at });

async function requireAudience(db: D1Database, id: string) {
  const row = await db.prepare("SELECT id, name, created_at FROM segments WHERE id = ?").bind(id).first<{ id: string; name: string; created_at: string }>();
  if (!row) throw new ApiError(404, "not_found", "Audience not found");
  return row;
}

audiences.post("/", async (c) => {
  const body = await parseJson(c, z.object({ name: z.string().trim().min(1).max(100) }));
  const row = await createSegment(c.env.DB, body.name);
  return c.json({ object: "audience", id: row.id, name: row.name }, 201);
});

audiences.get("/", async (c) => {
  const page = await listPage<{ id: string; name: string; created_at: string }>(c.env.DB, "segments", {
    ...parseListParams((k) => c.req.query(k)),
    defaultAll: true,
    select: "id, name, created_at",
  });
  return c.json(mapPage(page, serializeAudience));
});

audiences.get("/:id", async (c) => c.json(serializeAudience(await requireAudience(c.env.DB, c.req.param("id")))));

audiences.delete("/:id", async (c) => {
  const a = await requireAudience(c.env.DB, c.req.param("id"));
  await deleteSegment(c.env.DB, a.id);
  return c.json({ object: "audience", id: a.id, deleted: true });
});

// Legacy contact paths: create adds the contact to this audience's segment.

audiences.post("/:id/contacts", async (c) => {
  const a = await requireAudience(c.env.DB, c.req.param("id"));
  const body = await parseJson(c, createContactSchema);
  const res = await createContactFromBody(c, { ...body, audience_id: undefined, segments: undefined, topics: undefined }, a.id);
  return c.json({ object: "contact", id: res.id }, 201);
});

audiences.get("/:id/contacts", async (c) => {
  const a = await requireAudience(c.env.DB, c.req.param("id"));
  return c.json(await listContacts(c.env, contactListQuery(c, { segmentId: a.id, defaultAll: true })));
});

async function requireMember(c: { env: AppEnv["Bindings"] }, audienceId: string, idOrEmail: string) {
  const row = await requireContact(c.env, idOrEmail);
  const member = await c.env.DB.prepare("SELECT 1 AS ok FROM contact_segments WHERE contact_id = ? AND segment_id = ?").bind(row.id, audienceId).first();
  if (!member) throw new ApiError(404, "not_found", "Contact not found in this audience");
  return row;
}

audiences.get("/:id/contacts/:contact", async (c) => {
  const a = await requireAudience(c.env.DB, c.req.param("id"));
  const row = await requireMember(c, a.id, c.req.param("contact"));
  return c.json(await contactDetail(c, row));
});

audiences.patch("/:id/contacts/:contact", async (c) => {
  const a = await requireAudience(c.env.DB, c.req.param("id"));
  const row = await requireMember(c, a.id, c.req.param("contact"));
  const body = await parseJson(c, patchContactSchema);
  const next = await patchContact(c.env, row, body);
  await emitWebhookSafe(c.env, "contact.updated", await contactWebhookPayload(c.env, next));
  return c.json({ object: "contact", id: next.id });
});

// In the legacy model a contact belonged to one audience. Deleting removes it from this audience and
// deletes the global contact only when it is in no other segment.
audiences.delete("/:id/contacts/:contact", async (c) => {
  const a = await requireAudience(c.env.DB, c.req.param("id"));
  const row = await requireMember(c, a.id, c.req.param("contact"));
  const payload = await contactWebhookPayload(c.env, row);
  await c.env.DB.prepare("DELETE FROM contact_segments WHERE contact_id = ? AND segment_id = ?").bind(row.id, a.id).run();
  const other = await c.env.DB.prepare("SELECT 1 AS ok FROM contact_segments WHERE contact_id = ? LIMIT 1").bind(row.id).first();
  if (!other) {
    await deleteContact(c.env, row.id);
    await emitWebhookSafe(c.env, "contact.deleted", payload);
  }
  return c.json({ object: "contact", id: row.id, deleted: true });
});
