import PostalMime from "postal-mime";
import type { Env } from "../env";
import { emitWebhook } from "./events";
import { now } from "./util";

/** Received email (Cloudflare Email Routing -> the Worker's `email()` handler). */

const HTML_MAX = 400_000;
const TEXT_MAX = 200_000;
const HEADERS_MAX = 20_000;

export interface InboundAttachment {
  id: string;
  filename: string | null;
  content_type: string;
  content_disposition: string | null;
  content_id: string | null;
  size: number;
}

export interface ParsedInbound {
  from: string;
  to: string[];
  cc: string[];
  reply_to: string[];
  subject: string;
  text: string | null;
  html: string | null;
  headers: Record<string, string>;
  message_id: string | null;
  attachments: InboundAttachment[];
}

const addr = (a?: { name?: string; address?: string } | null): string => (a?.address ? (a.name ? `${a.name} <${a.address}>` : a.address) : "");
const cap = (s: string | undefined | null, max: number) => (s ? (s.length > max ? `${s.slice(0, max)}\n<!-- truncated -->` : s) : null);

/** Pure: raw RFC822 in, the stored shape out (attachment bytes are measured, never kept). */
export async function parseInbound(raw: string | ArrayBuffer | Uint8Array, envelope: { from?: string; to?: string } = {}): Promise<ParsedInbound> {
  const m = await PostalMime.parse(raw as string | ArrayBuffer);
  const headers: Record<string, string> = {};
  for (const h of m.headers ?? []) headers[h.key] ??= h.value;
  let hs = JSON.stringify(headers);
  if (hs.length > HEADERS_MAX) for (const k of Object.keys(headers)) if (headers[k]!.length > 500) headers[k] = `${headers[k]!.slice(0, 500)}…`;
  const list = (xs?: { name?: string; address?: string }[]) => (xs ?? []).map(addr).filter(Boolean);
  const to = list(m.to);
  return {
    from: addr(m.from) || envelope.from || "",
    to: to.length ? to : envelope.to ? [envelope.to] : [],
    cc: list(m.cc),
    reply_to: list(m.replyTo),
    subject: m.subject ?? "",
    text: cap(m.text, TEXT_MAX),
    html: cap(m.html, HTML_MAX),
    headers,
    message_id: m.messageId?.replace(/^<|>$/g, "") ?? null,
    attachments: (m.attachments ?? []).map((a, i) => ({
      id: `${i}`,
      filename: a.filename ?? null,
      content_type: a.mimeType,
      content_disposition: a.disposition ?? null,
      content_id: a.contentId?.replace(/^<|>$/g, "") ?? null,
      size: typeof a.content === "string" ? a.content.length : (a.content as ArrayBuffer).byteLength,
    })),
  };
}

/** The Worker `email()` handler body: parse, store, fire the `email.received` webhook. */
export async function handleInboundEmail(env: Env, message: ForwardableEmailMessage): Promise<string> {
  const raw = await new Response(message.raw).arrayBuffer();
  const p = await parseInbound(raw, { from: message.from, to: message.to });
  const id = crypto.randomUUID();
  const at = now();
  const att = p.attachments.map((a, i) => ({ ...a, id: `${id}:${i}` }));
  await env.DB.prepare(
    `INSERT INTO inbound_emails (id, created_at, from_addr, to_addrs, cc, reply_to, subject, text, html, headers, message_id, attachments, raw_size)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, at, p.from, JSON.stringify(p.to), JSON.stringify(p.cc), JSON.stringify(p.reply_to), p.subject, p.text, p.html, JSON.stringify(p.headers), p.message_id, JSON.stringify(att), message.rawSize)
    .run();
  await emitWebhook(
    env,
    "email.received",
    { email_id: id, created_at: at, from: p.from, to: p.to, cc: p.cc, bcc: [], message_id: p.message_id, subject: p.subject, attachments: att.map(({ size: _s, ...a }) => a) },
    at,
  );
  return id;
}
