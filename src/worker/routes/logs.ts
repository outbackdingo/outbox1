import { Hono } from "hono";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import { listPage, mapPage, parseListParams } from "../lib/paginate";

/** GET /logs, GET /logs/:id (Resend shape: endpoint, method, response_status, user_agent; detail adds the bodies). */
export const logs = new Hono<AppEnv>();

interface LogRow {
  id: string;
  created_at: string;
  method: string;
  path: string;
  status: number;
  duration_ms: number;
  api_key_id: string | null;
  api_key_name?: string | null;
  user_agent: string | null;
  ip: string | null;
  request_body?: string | null;
  response_body?: string | null;
}

const body = (s: string | null | undefined): unknown => {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

const item = (r: LogRow) => ({
  object: "log" as const,
  id: r.id,
  created_at: r.created_at,
  endpoint: r.path,
  method: r.method,
  response_status: r.status,
  duration_ms: r.duration_ms,
  api_key_id: r.api_key_id,
  api_key_name: r.api_key_name ?? null,
  user_agent: r.user_agent,
});

const COLS = "l.id, l.created_at, l.method, l.path, l.status, l.duration_ms, l.api_key_id, l.user_agent, l.ip, k.name AS api_key_name";
const FROM = "request_logs l LEFT JOIN api_keys k ON k.id = l.api_key_id";

logs.get("/", async (c) => {
  const p = parseListParams((k) => c.req.query(k));
  const where: string[] = [];
  const args: unknown[] = [];
  const status = c.req.query("status");
  if (status) {
    const m = /^([1-5])xx$/i.exec(status);
    if (m) {
      where.push("l.status >= ? AND l.status < ?");
      args.push(Number(m[1]) * 100, Number(m[1]) * 100 + 100);
    } else if (/^\d{3}$/.test(status)) {
      where.push("l.status = ?");
      args.push(Number(status));
    } else throw new ApiError(422, "validation_error", "`status` must be a code like 404 or a class like 4xx");
  }
  const method = c.req.query("method");
  if (method) {
    where.push("l.method = ?");
    args.push(method.toUpperCase());
  }
  const keyId = c.req.query("api_key_id");
  if (keyId) {
    where.push("l.api_key_id = ?");
    args.push(keyId);
  }
  const q = c.req.query("q");
  if (q) {
    where.push("l.path LIKE ?");
    args.push(`%${q.replace(/[%_]/g, "")}%`);
  }
  const page = await listPage<LogRow>(c.env.DB, "request_logs", { ...p, alias: "l", from: FROM, select: COLS, where, args });
  return c.json(mapPage(page, item));
});

logs.get("/:id", async (c) => {
  const r = await c.env.DB.prepare(`SELECT l.*, k.name AS api_key_name FROM ${FROM} WHERE l.id = ?`).bind(c.req.param("id")).first<LogRow>();
  if (!r) throw new ApiError(404, "not_found", "Log not found");
  return c.json({ ...item(r), ip: r.ip, request_body: body(r.request_body), response_body: body(r.response_body) });
});
