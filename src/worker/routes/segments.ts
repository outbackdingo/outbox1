import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import { listContacts } from "../lib/contacts";
import { listPage, mapPage, parseListParams } from "../lib/paginate";
import { compileFilter, parseSegmentFilter, parseStoredFilter, previewFilter, type SegmentFilter } from "../lib/segment-filter";
import { now } from "../lib/util";
import { contactListQuery, parseJson } from "./contacts";

// Mounted at /segments (full access). FEATURE_PLAN §5.1: CRUD + /:id/contacts.
export const segments = new Hono<AppEnv>();

export interface SegmentRow {
  id: string;
  name: string;
  filter: string | null;
  created_at: string;
}

// `filter` is validated and normalized by parseSegmentFilter (see lib/segment-filter.ts for the shape). null/absent = static.
const createSchema = z.object({ name: z.string().trim().min(1).max(100), filter: z.unknown().optional() });
const patchSchema = z
  .object({ name: z.string().trim().min(1).max(100).optional(), filter: z.unknown().optional() })
  .refine((b) => b.name !== undefined || b.filter !== undefined, "Send `name` and/or `filter`");
const previewSchema = z.object({ filter: z.unknown() });

/** undefined = not sent, null = static, object = validated filter. Throws 422 with the first problem. */
function readFilter(raw: unknown): SegmentFilter | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const r = parseSegmentFilter(raw);
  if (!r.ok) throw new ApiError(422, "validation_error", `\`filter\`: ${r.error}`);
  return r.filter;
}

/** [ext] counts used by the dashboard Segments tab. */
export const SEGMENT_STATS_SELECT = `s.id, s.name, s.filter, s.created_at,
  (SELECT COUNT(*) FROM contact_segments cs WHERE cs.segment_id = s.id) AS contacts_count,
  (SELECT COUNT(*) FROM contact_segments cs JOIN contacts c ON c.id = cs.contact_id
     WHERE cs.segment_id = s.id AND c.unsubscribed = 0 AND NOT EXISTS (SELECT 1 FROM suppressions x WHERE x.email = c.email)) AS subscribed_count,
  (SELECT COUNT(*) FROM broadcasts b WHERE COALESCE(b.segment_id, b.audience_id) = s.id OR EXISTS (SELECT 1 FROM json_each(COALESCE(b.segment_ids, '[]')) j WHERE j.value = s.id)) AS broadcasts_count`;

type SegmentStatsRow = SegmentRow & { contacts_count: number; subscribed_count: number; broadcasts_count: number };

const serializeSegment = (s: SegmentStatsRow, object = "segment") => ({
  object,
  id: s.id,
  name: s.name,
  created_at: s.created_at,
  // [ext] a segment with a filter is dynamic: members are the contacts matching it (see lib/segment-filter.ts)
  filter: parseStoredFilter(s.filter),
  dynamic: parseStoredFilter(s.filter) !== null,
  // [ext]
  contacts_count: s.contacts_count ?? 0,
  subscribed_count: s.subscribed_count ?? 0,
  broadcasts_count: s.broadcasts_count ?? 0,
});

/** SEGMENT_STATS_SELECT counts contact_segments rows, which dynamic segments don't use: count their filter instead. */
async function withDynamicCounts(db: D1Database, rows: SegmentStatsRow[]): Promise<SegmentStatsRow[]> {
  const dyn = rows.map((r) => ({ r, f: parseStoredFilter(r.filter) })).filter((x): x is { r: SegmentStatsRow; f: SegmentFilter } => x.f !== null);
  if (!dyn.length) return rows;
  const out = await db.batch<{ n: number; sub: number }>(
    dyn.map(({ f }) => {
      const m = compileFilter(f);
      return db
        .prepare(
          `SELECT COUNT(*) AS n,
                  COALESCE(SUM(CASE WHEN c.unsubscribed = 0 AND NOT EXISTS (SELECT 1 FROM suppressions x WHERE x.email = c.email) THEN 1 ELSE 0 END), 0) AS sub
             FROM contacts c WHERE ${m.sql}`,
        )
        .bind(...m.args);
    }),
  );
  dyn.forEach(({ r }, i) => {
    r.contacts_count = out[i]!.results[0]?.n ?? 0;
    r.subscribed_count = out[i]!.results[0]?.sub ?? 0;
  });
  return rows;
}

export async function requireSegment(db: D1Database, id: string): Promise<SegmentStatsRow> {
  const row = await db.prepare(`SELECT ${SEGMENT_STATS_SELECT} FROM segments s WHERE s.id = ?`).bind(id).first<SegmentStatsRow>();
  if (!row) throw new ApiError(404, "not_found", "Segment not found");
  await withDynamicCounts(db, [row]);
  return row;
}

export async function createSegment(db: D1Database, name: string, filter?: unknown): Promise<SegmentRow> {
  const row: SegmentRow = { id: crypto.randomUUID(), name, filter: filter ? JSON.stringify(filter) : null, created_at: now() };
  await db.prepare("INSERT INTO segments (id, name, filter, created_at) VALUES (?, ?, ?, ?)").bind(row.id, row.name, row.filter, row.created_at).run();
  return row;
}

/** Deleting keeps the contacts (only memberships go). Refused while a scheduled/running/paused broadcast targets it. */
export async function deleteSegment(db: D1Database, id: string): Promise<void> {
  const busy = await db
    .prepare(
      `SELECT id, name, status FROM broadcasts WHERE (COALESCE(segment_id, audience_id) = ?1 OR EXISTS (SELECT 1 FROM json_each(COALESCE(segment_ids, '[]')) j WHERE j.value = ?1)) AND status IN ('scheduled', 'running', 'paused') LIMIT 1`,
    )
    .bind(id)
    .first<{ id: string; name: string; status: string }>();
  if (busy) throw new ApiError(409, "resource_in_use", `Segment is used by broadcast "${busy.name}" (${busy.status}). Cancel it first.`);
  await db.batch([db.prepare("DELETE FROM contact_segments WHERE segment_id = ?").bind(id), db.prepare("DELETE FROM segments WHERE id = ?").bind(id)]);
}

segments.post("/", async (c) => {
  const body = await parseJson(c, createSchema);
  const row = await createSegment(c.env.DB, body.name, readFilter(body.filter));
  return c.json({ object: "segment", id: row.id, name: row.name }, 201);
});

// [ext] Live count for the filter builder: how many contacts a filter matches, plus a few sample addresses. Writes nothing.
segments.post("/preview", async (c) => {
  const body = await parseJson(c, previewSchema);
  const filter = readFilter(body.filter);
  if (!filter) throw new ApiError(422, "validation_error", "`filter` is required");
  return c.json({ object: "segment_preview", ...(await previewFilter(c.env.DB, filter)) });
});

segments.get("/", async (c) => {
  const page = await listPage<SegmentStatsRow>(c.env.DB, "segments", {
    ...parseListParams((k) => c.req.query(k)),
    defaultAll: true,
    from: "segments s",
    alias: "s",
    select: SEGMENT_STATS_SELECT,
  });
  await withDynamicCounts(c.env.DB, page.data);
  return c.json(mapPage(page, (s) => serializeSegment(s)));
});

segments.get("/:id", async (c) => c.json(serializeSegment(await requireSegment(c.env.DB, c.req.param("id")))));

segments.patch("/:id", async (c) => {
  const seg = await requireSegment(c.env.DB, c.req.param("id"));
  const body = await parseJson(c, patchSchema);
  const filter = readFilter(body.filter);
  await c.env.DB.prepare("UPDATE segments SET name = COALESCE(?, name), filter = CASE WHEN ? = 1 THEN ? ELSE filter END WHERE id = ?")
    .bind(body.name ?? null, filter === undefined ? 0 : 1, filter ? JSON.stringify(filter) : null, seg.id)
    .run();
  return c.json({ object: "segment", id: seg.id });
});

segments.delete("/:id", async (c) => {
  const seg = await requireSegment(c.env.DB, c.req.param("id"));
  await deleteSegment(c.env.DB, seg.id);
  return c.json({ object: "segment", id: seg.id, deleted: true });
});

segments.get("/:id/contacts", async (c) => {
  const seg = await requireSegment(c.env.DB, c.req.param("id"));
  return c.json(await listContacts(c.env, contactListQuery(c, { segmentId: seg.id, defaultAll: true })));
});
