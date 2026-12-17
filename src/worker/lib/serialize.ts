import type { EmailRow } from "./events";
import { json } from "./util";

/** Resend-compatible email object, plus a few Orangepost extras. */
export const serializeEmail = (e: EmailRow) => ({
  object: "email",
  id: e.id,
  from: e.from_addr,
  to: json<string[]>(e.to_addrs, []),
  cc: json<string[] | null>(e.cc, null),
  bcc: json<string[] | null>(e.bcc, null),
  reply_to: json<string[] | null>(e.reply_to, null),
  subject: e.subject,
  html: e.html,
  text: e.text,
  tags: json<{ name: string; value: string }[]>(e.tags, []),
  last_event: e.last_event,
  status: e.status,
  scheduled_at: e.scheduled_at,
  created_at: e.created_at,
  sent_at: e.sent_at,
  opened_at: e.opened_at,
  clicked_at: e.clicked_at,
  error: e.error,
  attachments: json<unknown[]>(e.attachments, []),
  message_id: e.message_id,
  broadcast_id: (e as { broadcast_id?: string | null }).broadcast_id ?? null,
  api_key_id: e.api_key_id ?? null,
  template_id: (e as { template_id?: string | null }).template_id ?? null,
  topic_id: (e as { topic_id?: string | null }).topic_id ?? null,
});

/** GET /emails list item: Resend's list fields plus small Orangepost extras. No html/text/attachments (use GET /emails/:id). */
export const serializeEmailListItem = (e: EmailRow) => ({
  object: "email",
  id: e.id,
  message_id: e.message_id,
  from: e.from_addr,
  to: json<string[]>(e.to_addrs, []),
  cc: json<string[] | null>(e.cc, null),
  bcc: json<string[] | null>(e.bcc, null),
  reply_to: json<string[] | null>(e.reply_to, null),
  subject: e.subject,
  last_event: e.last_event,
  scheduled_at: e.scheduled_at,
  created_at: e.created_at,
  // [ext]
  status: e.status,
  sent_at: e.sent_at,
  opened_at: e.opened_at,
  clicked_at: e.clicked_at,
  error: e.error,
  tags: json<{ name: string; value: string }[]>(e.tags, []),
  broadcast_id: e.broadcast_id ?? null,
  api_key_id: e.api_key_id ?? null,
  template_id: e.template_id ?? null,
  topic_id: e.topic_id ?? null,
});
