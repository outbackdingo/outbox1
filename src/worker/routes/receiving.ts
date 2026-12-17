import { Hono } from "hono";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import { listPage, mapPage, parseListParams } from "../lib/paginate";
import { json } from "../lib/util";

/** GET /emails/receiving, GET /emails/receiving/:id. Mounted before `emails` so `/:id` never swallows them. */
export const receiving = new Hono<AppEnv>();

interface Row {
  id: string;
  created_at: string;
  from_addr: string;
  to_addrs: string;
  cc: string | null;
  reply_to: string | null;
  subject: string;
  text?: string | null;
  html?: string | null;
  headers?: string | null;
  message_id: string | null;
  attachments: string | null;
  raw_size: number | null;
}

const item = (r: Row) => ({
  object: "email" as const,
  id: r.id,
  to: json<string[]>(r.to_addrs, []),
  from: r.from_addr,
  created_at: r.created_at,
  subject: r.subject,
  bcc: [] as string[],
  cc: json<string[]>(r.cc, []),
  reply_to: json<string[]>(r.reply_to, []),
  message_id: r.message_id,
  size: r.raw_size,
  attachments: json<Record<string, unknown>[]>(r.attachments, []),
});

const LIST_COLS = "id, created_at, from_addr, to_addrs, cc, reply_to, subject, message_id, attachments, raw_size";

receiving.get("/", async (c) => {
  const p = parseListParams((k) => c.req.query(k));
  const q = c.req.query("q");
  const like = q ? `%${q.replace(/[%_]/g, "")}%` : null;
  const page = await listPage<Row>(c.env.DB, "inbound_emails", {
    ...p,
    select: LIST_COLS,
    where: like ? ["(subject LIKE ? OR from_addr LIKE ?)"] : [],
    args: like ? [like, like] : [],
  });
  return c.json(mapPage(page, item));
});

receiving.get("/:id", async (c) => {
  const r = await c.env.DB.prepare("SELECT * FROM inbound_emails WHERE id = ?").bind(c.req.param("id")).first<Row>();
  if (!r) throw new ApiError(404, "not_found", "Received email not found");
  return c.json({ ...item(r), html: r.html ?? null, text: r.text ?? null, headers: json<Record<string, string>>(r.headers, {}) });
});
