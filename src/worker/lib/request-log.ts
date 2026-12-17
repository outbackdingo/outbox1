import { createMiddleware } from "hono/factory";
import type { AppEnv, Env } from "../env";
import { now } from "./util";

/** API request log (GET /logs). Stored bodies are short summaries: secrets redacted, attachment content dropped. */

export const LOG_BODY_MAX = 4096;
const MAX_READ_BYTES = 256 * 1024;
const RETENTION_MS = 30 * 86_400_000;
const SECRET_KEY = /(^|_|-)(key|secret|token|password|authorization|signing)($|_|-)|api_?key|apikey/i;

function shrink(v: unknown, depth: number, parent?: string): unknown {
  if (typeof v === "string") return v.length > 300 ? `${v.slice(0, 300)}… [${v.length} chars]` : v;
  if (v === null || typeof v !== "object") return v;
  if (depth > 6) return "[nested]";
  if (Array.isArray(v)) {
    const items = v.slice(0, 20).map((x) => shrink(x, depth + 1, parent));
    return v.length > 20 ? [...items, `… ${v.length - 20} more`] : items;
  }
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (SECRET_KEY.test(k)) out[k] = "[redacted]";
    else if (k === "attachments" && Array.isArray(val))
      out[k] = val.map((a) => {
        const o = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
        return { filename: o.filename ?? null, content_type: o.content_type ?? o.contentType ?? null, content: "[omitted]" };
      });
    else if (k === "content" && parent === "attachments") out[k] = "[omitted]";
    else out[k] = shrink(val, depth + 1, k);
  }
  return out;
}

/** A body text → a stored summary (<= 4 KB): JSON is redacted and shortened, anything else is just its size. */
export function summarizeBody(text: string | null | undefined, contentType = ""): string | null {
  if (!text) return null;
  if (/json/i.test(contentType) || /^\s*[[{]/.test(text)) {
    try {
      const s = JSON.stringify(shrink(JSON.parse(text), 0));
      return s.length > LOG_BODY_MAX ? `${s.slice(0, LOG_BODY_MAX - 14)}… [truncated]` : s;
    } catch {
      /* not JSON: fall through */
    }
  }
  return `[${text.length} chars, ${contentType.split(";")[0] || "unknown type"}]`;
}

async function readLimited(r: Request | Response): Promise<string | null> {
  const len = Number(r.headers.get("content-length") ?? 0);
  if (len > MAX_READ_BYTES) return `[${len} bytes]`;
  try {
    const t = await r.text();
    return t.length > MAX_READ_BYTES ? `[${t.length} chars]` : t;
  } catch {
    return null;
  }
}

/**
 * Records authenticated API calls after the response is built, inside waitUntil, so it never slows them.
 * Skipped: unauthenticated and public routes (they never set `auth`), reads of /logs itself, and GETs made
 * with the admin token (the dashboard polling; API-key calls and every write are kept).
 */
export const requestLogger = createMiddleware<AppEnv>(async (c, next) => {
  // Keep prompts, connection details and workflow webhook headers out of the API log.
  if (/^\/(chatgpt|automations)(?:\/|$)/.test(c.req.path)) return next();
  const started = Date.now();
  const path = new URL(c.req.url).pathname;
  const method = c.req.method;
  const reqClone = method === "GET" || method === "HEAD" || method === "OPTIONS" ? null : c.req.raw.clone();
  await next();

  const a = c.get("auth");
  if (!a || method === "OPTIONS") return;
  if (method === "GET" && (a.apiKeyId === null || path === "/logs" || path.startsWith("/logs/"))) return;

  const res = c.res.clone();
  const entry = {
    id: crypto.randomUUID(),
    created_at: now(),
    method,
    path,
    status: res.status,
    duration_ms: Date.now() - started,
    api_key_id: a.apiKeyId,
    user_agent: (c.req.header("user-agent") ?? "").slice(0, 300) || null,
    ip: c.req.header("cf-connecting-ip") ?? null,
  };
  const reqType = c.req.header("content-type") ?? "";
  c.executionCtx.waitUntil(
    (async () => {
      const [reqText, resText] = await Promise.all([reqClone ? readLimited(reqClone) : null, readLimited(res)]);
      await c.env.DB.prepare(
        "INSERT INTO request_logs (id, created_at, method, path, status, duration_ms, api_key_id, user_agent, ip, request_body, response_body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
        .bind(
          entry.id, entry.created_at, entry.method, entry.path, entry.status, entry.duration_ms, entry.api_key_id, entry.user_agent, entry.ip,
          summarizeBody(reqText, reqType), summarizeBody(resText, res.headers.get("content-type") ?? ""),
        )
        .run();
    })().catch((e) => console.error("request log failed", e instanceof Error ? e.message : e)),
  );
});

/** Daily cron: drop rows older than 30 days. */
export async function pruneRequestLogs(env: Env, at: number): Promise<number> {
  const res = await env.DB.prepare("DELETE FROM request_logs WHERE created_at < ?").bind(new Date(at - RETENTION_MS).toISOString()).run();
  return res.meta.changes ?? 0;
}
