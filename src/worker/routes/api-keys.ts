import { Hono } from "hono";
import { listPage, parseListParams } from "../lib/paginate";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import { now, randomToken, sha256Hex } from "../lib/util";

export const apiKeys = new Hono<AppEnv>();

const createSchema = z.object({
  name: z.string().min(1).max(50),
  permission: z.enum(["full_access", "sending_access"]).default("full_access"),
  domain_id: z.string().min(1).nullish(),
});

async function resolveDomainId(env: AppEnv["Bindings"], idOrName: string): Promise<string> {
  const d = await env.DB.prepare("SELECT id FROM domains WHERE id = ? OR name = lower(?)").bind(idOrName, idOrName).first<{ id: string }>();
  if (!d) throw new ApiError(422, "validation_error", "domain_id does not match a known domain");
  return d.id;
}

apiKeys.post("/", async (c) => {
  const parsed = createSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(422, "validation_error", parsed.error.issues[0]!.message);
  const { name, permission } = parsed.data;
  let domainId: string | null = null;
  if (parsed.data.domain_id) {
    if (permission !== "sending_access") throw new ApiError(422, "validation_error", "domain_id is only allowed with sending_access");
    domainId = await resolveDomainId(c.env, parsed.data.domain_id);
  }
  const id = crypto.randomUUID();
  const token = `ob_${randomToken(24)}`;
  await c.env.DB.prepare("INSERT INTO api_keys (id, name, prefix, key_hash, permission, domain_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, name, token.slice(0, 10), await sha256Hex(token), permission, domainId, now())
    .run();
  return c.json({ id, token }, 201);
});

apiKeys.get("/", async (c) => {
  // Resend returns every key unless `limit` is given.
  const page = await listPage(c.env.DB, "api_keys", {
    ...parseListParams((k) => c.req.query(k)),
    select: "id, name, prefix, permission, domain_id, created_at, last_used_at",
    defaultAll: true,
  });
  return c.json(page);
});

const patchSchema = z.object({ name: z.string().min(1).max(50) });

apiKeys.patch("/:id", async (c) => {
  const parsed = patchSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(422, "validation_error", parsed.error.issues[0]!.message);
  const res = await c.env.DB.prepare("UPDATE api_keys SET name = ? WHERE id = ?").bind(parsed.data.name, c.req.param("id")).run();
  if (!res.meta.changes) throw new ApiError(404, "not_found", "API key not found");
  return c.json({ object: "api_key", id: c.req.param("id") });
});

apiKeys.delete("/:id", async (c) => {
  const res = await c.env.DB.prepare("DELETE FROM api_keys WHERE id = ?").bind(c.req.param("id")).run();
  if (!res.meta.changes) throw new ApiError(404, "not_found", "API key not found");
  return c.json({ object: "api_key", id: c.req.param("id"), deleted: true });
});
