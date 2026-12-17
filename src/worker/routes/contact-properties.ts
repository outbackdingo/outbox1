import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import { PROPERTY_KEY_RE, castFallback, coerceProperty, type PropertyType } from "../lib/contacts";
import { listPage, mapPage, parseListParams } from "../lib/paginate";
import { now } from "../lib/util";
import { parseJson } from "./contacts";

// Mounted at /contact-properties (full access). FEATURE_PLAN §5.1 (P1). `key` and `type` are immutable.
export const contactProperties = new Hono<AppEnv>();

interface PropertyRow {
  id: string;
  key: string;
  type: PropertyType;
  fallback_value: string | null;
  created_at: string;
  used_in?: number;
}

// Names Resend reserves for merge tags; a property with one of these keys could never be referenced.
const RESERVED = new Set(["FIRST_NAME", "LAST_NAME", "EMAIL", "UNSUBSCRIBE_URL", "RESEND_UNSUBSCRIBE_URL", "contact", "this", "first_name", "last_name", "email"]);

// [ext] used_in = broadcasts + templates whose subject/html/text mention {{{contact.<key>…
const SELECT = `p.*,
  (SELECT COUNT(*) FROM broadcasts b WHERE instr(COALESCE(b.subject,'') || COALESCE(b.html,'') || COALESCE(b.text,''), 'contact.' || p.key) > 0)
  + (SELECT COUNT(*) FROM templates t WHERE instr(COALESCE(t.subject,'') || COALESCE(t.html,'') || COALESCE(t.text,''), 'contact.' || p.key) > 0) AS used_in`;

const serialize = (p: PropertyRow) => ({
  object: "contact_property",
  id: p.id,
  key: p.key,
  type: p.type,
  fallback_value: castFallback(p.type, p.fallback_value),
  created_at: p.created_at,
  used_in: p.used_in ?? 0, // [ext]
});

const fallbackSchema = z.union([z.string().max(2000), z.number(), z.null()]).optional();
const createSchema = z.object({ key: z.string().min(1), type: z.enum(["string", "number"]), fallback_value: fallbackSchema });
const patchSchema = z
  .object({ fallback_value: fallbackSchema, key: z.unknown().optional(), type: z.unknown().optional() })
  .refine((b) => b.key === undefined && b.type === undefined, "`key` and `type` cannot be changed; only `fallback_value`");

function storeFallback(type: PropertyType, v: string | number | null | undefined): string | null {
  if (v === undefined || v === null) return null;
  const r = coerceProperty(type, v);
  if ("error" in r) throw new ApiError(422, "validation_error", `\`fallback_value\` ${r.error}`);
  return r.value === null ? null : String(r.value);
}

async function requireProperty(db: D1Database, id: string): Promise<PropertyRow> {
  const row = await db.prepare(`SELECT ${SELECT} FROM contact_properties p WHERE p.id = ? OR p.key = ?`).bind(id, id).first<PropertyRow>();
  if (!row) throw new ApiError(404, "not_found", "Contact property not found");
  return row;
}

contactProperties.post("/", async (c) => {
  const body = await parseJson(c, createSchema);
  if (!PROPERTY_KEY_RE.test(body.key))
    throw new ApiError(422, "validation_error", "`key` must be 1-50 letters, digits or underscores");
  if (RESERVED.has(body.key)) throw new ApiError(422, "validation_error", `\`${body.key}\` is a reserved name`);
  const exists = await c.env.DB.prepare("SELECT id FROM contact_properties WHERE key = ?").bind(body.key).first();
  if (exists) throw new ApiError(422, "validation_error", `A contact property with key "${body.key}" already exists`);
  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO contact_properties (id, key, type, fallback_value, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, body.key, body.type, storeFallback(body.type, body.fallback_value), now())
    .run();
  return c.json({ object: "contact_property", id }, 201);
});

contactProperties.get("/", async (c) => {
  const page = await listPage<PropertyRow>(c.env.DB, "contact_properties", {
    ...parseListParams((k) => c.req.query(k)),
    from: "contact_properties p",
    alias: "p",
    select: SELECT,
  });
  return c.json(mapPage(page, serialize));
});

contactProperties.get("/:id", async (c) => c.json(serialize(await requireProperty(c.env.DB, c.req.param("id")))));

contactProperties.patch("/:id", async (c) => {
  const p = await requireProperty(c.env.DB, c.req.param("id"));
  const body = await parseJson(c, patchSchema);
  if (body.fallback_value !== undefined)
    await c.env.DB.prepare("UPDATE contact_properties SET fallback_value = ? WHERE id = ?").bind(storeFallback(p.type, body.fallback_value), p.id).run();
  return c.json({ object: "contact_property", id: p.id });
});

// Deleting a property also strips its key from every contact's `properties`.
contactProperties.delete("/:id", async (c) => {
  const p = await requireProperty(c.env.DB, c.req.param("id"));
  const path = `$."${p.key}"`;
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE contacts SET properties = NULLIF(json_remove(properties, ?), '{}') WHERE properties IS NOT NULL AND json_type(properties, ?) IS NOT NULL").bind(path, path),
    c.env.DB.prepare("DELETE FROM contact_properties WHERE id = ?").bind(p.id),
  ]);
  return c.json({ object: "contact_property", id: p.id, deleted: true });
});
