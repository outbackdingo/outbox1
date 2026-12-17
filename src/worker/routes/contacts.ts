import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import {
  IMPORT_LIST_COLUMNS,
  assertSegments,
  assertTopics,
  audienceStats,
  contactSegments,
  createImport,
  deleteContact,
  emitWebhookSafe,
  listContacts,
  loadPropertyTypes,
  patchContact,
  requireContact,
  retryImport,
  serializeContact,
  serializeImport,
  upsertContact,
  validateImport,
  type ContactRow,
  type ImportOptions,
} from "../lib/contacts";
import { listPage, mapPage, parseListParams } from "../lib/paginate";
import { now } from "../lib/util";

// Mounted at /contacts (full access). FEATURE_PLAN §5.1: CRUD by id|email, /:id/segments, /:id/topics,
// /imports (+ /imports/validate, /imports/:id/retry [ext]), /stats [ext].
export const contacts = new Hono<AppEnv>();

const subscription = z.enum(["opt_in", "opt_out"]);
const propValue = z.union([z.string(), z.number(), z.null()]);
const nameField = z.string().max(200).nullable().optional();

export const createContactSchema = z
  .object({
    email: z.string().min(1).max(320),
    first_name: nameField,
    last_name: nameField,
    unsubscribed: z.boolean().optional(),
    properties: z.record(z.string(), propValue).optional(),
    segments: z.array(z.object({ id: z.string().min(1) })).optional(),
    topics: z.array(z.object({ id: z.string().min(1), subscription })).optional(),
    audience_id: z.string().min(1).optional(),
    priority: z.number().int().min(0).max(1000).optional(),
    tier: z.string().max(100).nullable().optional(),
  })
  .refine((b) => !(b.audience_id && (b.segments || b.topics)), "`audience_id` is deprecated and cannot be combined with `segments` or `topics`");

export const patchContactSchema = z.object({
  email: z.string().min(1).max(320).optional(),
  first_name: nameField,
  last_name: nameField,
  unsubscribed: z.boolean().optional(),
  properties: z.record(z.string(), propValue).optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  tier: z.string().max(100).nullable().optional(),
});

export async function parseJson<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const body = await c.req.json().catch(() => undefined);
  if (body === undefined) throw new ApiError(422, "validation_error", "Request body must be valid JSON");
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const path = issue.path.length ? `\`${issue.path.join(".")}\`: ` : "";
    throw new ApiError(422, "validation_error", `${path}${issue.message}`);
  }
  return parsed.data;
}

/** Shared by GET /contacts, /segments/:id/contacts and /audiences/:id/contacts. */
export function contactListQuery(c: Context, extra: { segmentId?: string; defaultAll?: boolean } = {}) {
  const q = (k: string) => c.req.query(k);
  return {
    ...parseListParams(q),
    segmentId: extra.segmentId ?? q("segment_id") ?? q("audience_id") ?? null,
    email: q("email") ?? null,
    search: q("search") ?? q("q") ?? null,
    status: q("status") ?? null,
    topicId: q("topic_id") ?? null,
    defaultAll: extra.defaultAll,
  };
}

/** Detail payload: properties with types, [ext] segments. */
export async function contactDetail(c: Context<AppEnv>, row: ContactRow) {
  const [propertyTypes, segs, sup] = await Promise.all([
    loadPropertyTypes(c.env),
    contactSegments(c.env, [row.id]),
    c.env.DB.prepare("SELECT origin FROM suppressions WHERE email = ?").bind(row.email).first<{ origin: string | null }>(),
  ]);
  return { ...serializeContact(row, { propertyTypes, segments: segs.get(row.id) ?? [] }), suppressed: sup ? (sup.origin ?? "manual") : null };
}

export async function createContactFromBody(c: Context<AppEnv>, body: z.infer<typeof createContactSchema>, extraSegment?: string) {
  const segments = body.segments ?? [];
  if (body.audience_id) segments.push({ id: body.audience_id });
  if (extraSegment) segments.push({ id: extraSegment });
  const res = await upsertContact(
    c.env,
    {
      email: body.email,
      first_name: body.first_name,
      last_name: body.last_name,
      unsubscribed: body.unsubscribed,
      properties: body.properties,
      segments: segments.length ? segments : undefined,
      topics: body.topics,
      priority: body.priority,
      tier: body.tier,
    },
    { source: c.req.header("x-outbox-source") === "dashboard" ? "dashboard" : "api" },
  );
  const row = await requireContact(c.env, res.id);
  await emitWebhookSafe(c.env, res.created ? "contact.created" : "contact.updated", await contactWebhookPayload(c.env, row));
  return res;
}

/** Resend `contact.*` webhook data: includes `segment_ids` and (legacy) `audience_id`. Read before a delete. */
export async function contactWebhookPayload(env: AppEnv["Bindings"], r: ContactRow) {
  const segmentIds = ((await contactSegments(env, [r.id])).get(r.id) ?? []).map((x) => x.id); // includes filter segments it matches
  return {
    id: r.id,
    audience_id: segmentIds[0] ?? null,
    segment_ids: segmentIds,
    email: r.email,
    first_name: r.first_name,
    last_name: r.last_name,
    unsubscribed: !!r.unsubscribed,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

// ---------------------------------------------------------------------------------------------
// Imports (declared before /:id so "imports" is never read as a contact id)

const MAX_JSON_FIELD = 100_000;
function jsonField<T>(v: unknown, field: string, fallback: T): T {
  if (v === undefined || v === null || v === "") return fallback;
  if (typeof v !== "string") return v as T;
  if (v.length > MAX_JSON_FIELD) throw new ApiError(422, "validation_error", `\`${field}\` is too large`);
  try {
    return JSON.parse(v) as T;
  } catch {
    throw new ApiError(422, "validation_error", `\`${field}\` is not valid JSON`);
  }
}

/** Accepts Resend's multipart form (`file`, `column_map`, `on_conflict`, `segments`, `topics`) or a JSON body [ext] with `csv`. */
async function readImportRequest(c: Context<AppEnv>): Promise<ImportOptions> {
  const ct = c.req.header("content-type") ?? "";
  let fields: Record<string, unknown>;
  let text: string | null = null;
  let filename: string | null = null;
  if (ct.includes("application/json")) {
    fields = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const v = fields.csv ?? fields.file;
    if (typeof v === "string") text = v;
    filename = typeof fields.filename === "string" ? fields.filename : null;
  } else {
    try {
      fields = (await c.req.parseBody()) as Record<string, unknown>;
    } catch {
      throw new ApiError(422, "validation_error", "Expected multipart/form-data with a `file` field");
    }
    const f = fields.file;
    if (f instanceof File) {
      filename = f.name || null;
      const max = c.env.MEDIA ? 20 * 1024 * 1024 : 1_572_864;
      if (f.size > max)
        throw new ApiError(422, "validation_error", `The file is ${(f.size / 1048576).toFixed(1)} MB, over the ${(max / 1048576).toFixed(1)} MB limit`);
      text = await f.text();
    } else if (typeof f === "string") text = f;
    if (typeof fields.filename === "string") filename = fields.filename;
  }
  if (text === null) throw new ApiError(422, "validation_error", "`file` is required (a CSV)");
  if (text.includes("�")) throw new ApiError(422, "validation_error", "The file is not valid UTF-8. Save it as UTF-8 and try again.");
  const onConflict = (fields.on_conflict ?? "upsert") as string;
  if (onConflict !== "upsert" && onConflict !== "skip") throw new ApiError(422, "validation_error", "`on_conflict` must be upsert or skip");
  const segments = jsonField<{ id: string }[]>(fields.segments, "segments", []);
  const topics = jsonField<{ id: string; subscription: "opt_in" | "opt_out" }[]>(fields.topics, "topics", []);
  if (!Array.isArray(segments) || !segments.every((s) => s && typeof s.id === "string"))
    throw new ApiError(422, "validation_error", "`segments` must be a JSON array of {id}");
  if (!Array.isArray(topics)) throw new ApiError(422, "validation_error", "`topics` must be a JSON array of {id, subscription}");
  return { filename, text, columnMap: fields.column_map ?? null, onConflict, segments, topics };
}

contacts.post("/imports/validate", async (c) => c.json(await validateImport(c.env, await readImportRequest(c))));

contacts.post("/imports", async (c) => {
  const imp = await createImport(c.env, await readImportRequest(c));
  return c.json(imp, 201);
});

contacts.get("/imports", async (c) => {
  const params = parseListParams((k) => c.req.query(k));
  const status = c.req.query("status");
  if (status && !["queued", "in_progress", "completed", "failed"].includes(status))
    throw new ApiError(422, "validation_error", "`status` must be queued, in_progress, completed or failed");
  const page = await listPage<{ id: string }>(c.env.DB, "contact_imports", {
    ...params,
    defaultLimit: 10,
    select: IMPORT_LIST_COLUMNS,
    where: status ? ["status = ?"] : [],
    args: status ? [status] : [],
  });
  return c.json(mapPage(page, (r) => serializeImport(r, false)));
});

contacts.get("/imports/:id", async (c) => {
  const row = await c.env.DB.prepare(`SELECT ${IMPORT_LIST_COLUMNS}, errors FROM contact_imports WHERE id = ?`).bind(c.req.param("id")).first<{ id: string }>();
  if (!row) throw new ApiError(404, "not_found", "Import not found");
  return c.json(serializeImport(row));
});

contacts.post("/imports/:id/retry", async (c) => c.json(await retryImport(c.env, c.req.param("id"))));

// [ext] the Audience stat strip (also suitable for GET /stats/audience)
contacts.get("/stats", async (c) => c.json(await audienceStats(c.env)));

// ---------------------------------------------------------------------------------------------
// Contacts

contacts.post("/", async (c) => {
  const body = await parseJson(c, createContactSchema);
  const res = await createContactFromBody(c, body);
  return c.json({ object: "contact", id: res.id }, 201);
});

contacts.get("/", async (c) => c.json(await listContacts(c.env, contactListQuery(c))));

contacts.get("/:id", async (c) => {
  const row = await requireContact(c.env, c.req.param("id"));
  return c.json(await contactDetail(c, row));
});

contacts.patch("/:id", async (c) => {
  const row = await requireContact(c.env, c.req.param("id"));
  const body = await parseJson(c, patchContactSchema);
  const next = await patchContact(c.env, row, body);
  await emitWebhookSafe(c.env, "contact.updated", await contactWebhookPayload(c.env, next));
  return c.json({ object: "contact", id: next.id });
});

contacts.delete("/:id", async (c) => {
  const row = await requireContact(c.env, c.req.param("id"));
  const payload = await contactWebhookPayload(c.env, row);
  await deleteContact(c.env, row.id);
  await emitWebhookSafe(c.env, "contact.deleted", payload);
  return c.json({ object: "contact", id: row.id, deleted: true });
});

// Segment membership

contacts.get("/:id/segments", async (c) => {
  const row = await requireContact(c.env, c.req.param("id"));
  // Static memberships plus the filter segments this contact currently matches. Small set: no pagination.
  const segs = (await contactSegments(c.env, [row.id])).get(row.id) ?? [];
  const created = await c.env.DB.prepare("SELECT id, created_at FROM segments WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(segs.map((s) => s.id))).all<{ id: string; created_at: string }>();
  const at = new Map(created.results.map((r) => [r.id, r.created_at]));
  return c.json({ object: "list", has_more: false, data: segs.map((s) => ({ object: "segment", id: s.id, name: s.name, created_at: at.get(s.id) ?? null })) });
});

contacts.post("/:id/segments/:segmentId", async (c) => {
  const row = await requireContact(c.env, c.req.param("id"));
  const [segmentId] = await assertSegments(c.env, [c.req.param("segmentId")]);
  const res = await c.env.DB.prepare("INSERT OR IGNORE INTO contact_segments (contact_id, segment_id, created_at) VALUES (?, ?, ?)").bind(row.id, segmentId, now()).run();
  if (res.meta.changes) {
    const seg = await c.env.DB.prepare("SELECT name FROM segments WHERE id = ?").bind(segmentId).first<{ name: string }>();
    const { dispatchSystemEvent } = await import("../lib/automations");
    await dispatchSystemEvent(c.env, "contact.added_to_segment", {
      email: row.email,
      contactId: row.id,
      payload: { segment_id: segmentId, segment_name: seg?.name ?? "" },
    });
  }
  return c.json({ object: "contact_segment", contact_id: row.id, segment_id: segmentId });
});

contacts.delete("/:id/segments/:segmentId", async (c) => {
  const row = await requireContact(c.env, c.req.param("id"));
  const segmentId = c.req.param("segmentId");
  await assertSegments(c.env, [segmentId]); // 404 for an unknown segment, 409 for a filter-based one
  const res = await c.env.DB.prepare("DELETE FROM contact_segments WHERE contact_id = ? AND segment_id = ?").bind(row.id, segmentId).run();
  if (!res.meta.changes) {
    const seg = await c.env.DB.prepare("SELECT id FROM segments WHERE id = ?").bind(segmentId).first();
    if (!seg) throw new ApiError(404, "not_found", "Segment not found");
  }
  return c.json({ object: "contact_segment", contact_id: row.id, segment_id: segmentId, deleted: true });
});

// Topics

contacts.get("/:id/topics", async (c) => {
  const row = await requireContact(c.env, c.req.param("id"));
  const page = await listPage<{ id: string; name: string; description: string | null; default_subscription: string; visibility: string; subscription: string | null }>(
    c.env.DB,
    "topics",
    {
      ...parseListParams((k) => c.req.query(k)),
      from: "topics t LEFT JOIN contact_topics ct ON ct.topic_id = t.id AND ct.contact_id = ?",
      alias: "t",
      select: "t.id, t.name, t.description, t.default_subscription, t.visibility, t.created_at, ct.subscription",
      args: [row.id],
    },
  );
  return c.json(
    mapPage(page, (t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      subscription: t.subscription ?? t.default_subscription,
      // [ext]
      default_subscription: t.default_subscription,
      visibility: t.visibility,
      explicit: t.subscription !== null,
    })),
  );
});

const topicsPatchSchema = z.union([
  z.array(z.object({ id: z.string().min(1), subscription })),
  z.object({ topics: z.array(z.object({ id: z.string().min(1), subscription })) }),
]);

contacts.patch("/:id/topics", async (c) => {
  const row = await requireContact(c.env, c.req.param("id"));
  const body = await parseJson(c, topicsPatchSchema);
  const list = await assertTopics(c.env, Array.isArray(body) ? body : body.topics);
  const ts = now();
  if (list.length)
    await c.env.DB.batch(
      list.map((t) =>
        c.env.DB.prepare(
          `INSERT INTO contact_topics (contact_id, topic_id, subscription, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(contact_id, topic_id) DO UPDATE SET subscription = excluded.subscription, updated_at = excluded.updated_at`,
        ).bind(row.id, t.id, t.subscription, ts),
      ),
    );
  if (list.length)
    await emitWebhookSafe(c.env, "contact.topics.updated", {
      id: row.id,
      contact_id: row.id,
      email: row.email,
      topics: list.map((t) => ({ id: t.id, subscription: t.subscription })),
    });
  // Union of the docs ({object, id}) and OpenAPI ({object, contact_id, topics}) responses.
  return c.json({ object: "contact_topics", id: row.id, contact_id: row.id, topics: list });
});
