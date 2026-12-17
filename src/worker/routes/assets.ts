import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import { ApiError } from "../errors";
import { MAX_ASSET_BYTES, assetBase, assetUrl, cleanFilename, parseAssetParam, sha256Hex, validateUpload, type AssetType } from "../lib/assets";
import { listPage, mapPage, parseListParams } from "../lib/paginate";
import { getPublicUrl } from "../lib/public-url";
import { now } from "../lib/util";

// Editor image uploads. Images live in D1 (migration 0014): no R2/KV binding, so one-click deploy keeps working.
//   /assets   authed (full access), mounted in index.ts:  POST upload, GET list, DELETE /:id
//   /a/:id    PUBLIC: serves the bytes to mail clients (long immutable cache, nosniff, locked-down CSP)
export const assets = new Hono<AppEnv>();
export const publicAssets = new Hono<AppEnv>();

interface AssetRow {
  id: string;
  created_at: string;
  filename: string;
  content_type: AssetType;
  size: number;
  width: number | null;
  height: number | null;
}
const COLS = "id, created_at, filename, content_type, size, width, height";

async function baseFor(env: Env, reqUrl: string) {
  return assetBase(await getPublicUrl(env), new URL(reqUrl).origin);
}

const serialize = (a: AssetRow, base: string) => ({
  object: "asset" as const,
  id: a.id,
  filename: a.filename,
  content_type: a.content_type,
  size: a.size,
  width: a.width,
  height: a.height,
  created_at: a.created_at,
  url: assetUrl(base, a.id, a.content_type),
});

/** Accepts multipart (`file`, optional `filename`) or a raw image body (Content-Type + `?filename=` / `X-Filename`). */
async function readUpload(c: { req: { raw: Request; header(n: string): string | undefined; query(n: string): string | undefined } }): Promise<{ bytes: Uint8Array; claimed: string; filename: string | null }> {
  const len = Number(c.req.header("content-length") ?? 0);
  if (len > MAX_ASSET_BYTES + 64 * 1024) throw new ApiError(413, "payload_too_large", "Images are limited to 1.5 MB");
  const ct = c.req.header("content-type") ?? "";
  if (ct.toLowerCase().startsWith("multipart/form-data")) {
    let form: FormData;
    try { form = await c.req.raw.formData(); } catch { throw new ApiError(422, "validation_error", "Could not read the multipart body"); }
    const file = form.get("file");
    if (!file || typeof file === "string") throw new ApiError(422, "validation_error", "Send the image in a `file` field");
    const f = file as File;
    if (f.size > MAX_ASSET_BYTES) throw new ApiError(413, "payload_too_large", "Images are limited to 1.5 MB");
    const name = form.get("filename");
    return { bytes: new Uint8Array(await f.arrayBuffer()), claimed: f.type, filename: typeof name === "string" && name ? name : f.name };
  }
  const bytes = new Uint8Array(await c.req.raw.arrayBuffer());
  return { bytes, claimed: ct, filename: c.req.query("filename") ?? c.req.header("x-filename") ?? null };
}

assets.post("/", async (c) => {
  const up = await readUpload(c);
  const check = validateUpload(up.bytes, up.claimed);
  if (!check.ok) throw new ApiError(check.status, check.name, check.message);
  const { base, public: isPublic } = await baseFor(c.env, c.req.url);
  const hash = await sha256Hex(up.bytes);
  const existing = await c.env.DB.prepare(`SELECT ${COLS} FROM assets WHERE sha256 = ?`).bind(hash).first<AssetRow>();
  if (existing) return c.json({ ...serialize(existing, base), public: isPublic, deduped: true }, 200);
  const row: AssetRow = {
    id: crypto.randomUUID().replace(/-/g, ""),
    created_at: now(),
    filename: cleanFilename(up.filename, check.type),
    content_type: check.type,
    size: up.bytes.length,
    width: check.width,
    height: check.height,
  };
  await c.env.DB.prepare("INSERT INTO assets (id, created_at, filename, content_type, size, width, height, sha256, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(row.id, row.created_at, row.filename, row.content_type, row.size, row.width, row.height, hash, up.bytes)
    .run();
  return c.json({ ...serialize(row, base), public: isPublic, deduped: false }, 201);
});

assets.get("/", async (c) => {
  const page = await listPage<AssetRow>(c.env.DB, "assets", { ...parseListParams((k) => c.req.query(k)), defaultLimit: 24, select: COLS });
  const { base, public: isPublic } = await baseFor(c.env, c.req.url);
  return c.json({ ...mapPage(page, (a) => serialize(a, base)), public: isPublic });
});

// Deleting an image that a saved email still references breaks that image (recipients see a broken link).
// The dashboard warns first; the API stays simple and allows it.
assets.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const res = await c.env.DB.prepare("DELETE FROM assets WHERE id = ?").bind(id).run();
  if (!res.meta.changes) throw new ApiError(404, "not_found", "Asset not found");
  await caches.default.delete(new Request(new URL(`/a/${id}`, c.req.url).toString())).catch(() => false);
  return c.json({ object: "asset", id, deleted: true });
});

const toBytes = (v: unknown): Uint8Array | null => {
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  if (Array.isArray(v)) return Uint8Array.from(v as number[]); // D1 returns BLOBs as number[]
  return null;
};

publicAssets.get("/:file", async (c) => {
  const id = parseAssetParam(c.req.param("file"));
  if (!id) throw new ApiError(404, "not_found", "Not found");
  // Same bytes for the same id forever, so the edge can answer repeat hits without touching D1.
  const key = new Request(new URL(`/a/${id}`, c.req.url).toString());
  const hit = await caches.default.match(key).catch(() => undefined);
  if (hit) return new Response(hit.body, hit); // a copy: the CORS middleware needs mutable headers
  const row = await c.env.DB.prepare("SELECT content_type, sha256, size, bytes FROM assets WHERE id = ?")
    .bind(id)
    .first<{ content_type: string; sha256: string; size: number; bytes: unknown }>();
  const bytes = row ? toBytes(row.bytes) : null;
  if (!row || !bytes) throw new ApiError(404, "not_found", "Not found");
  const etag = `"${row.sha256}"`;
  const headers = {
    "Content-Type": row.content_type,
    "Content-Length": String(bytes.length),
    "Cache-Control": "public, max-age=31536000, immutable",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    "Cross-Origin-Resource-Policy": "cross-origin",
  };
  if (c.req.header("if-none-match") === etag) return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": headers["Cache-Control"] } });
  const res = new Response(bytes as BodyInit, { headers });
  c.executionCtx.waitUntil(caches.default.put(key, res.clone()).catch(() => undefined));
  return res;
});
