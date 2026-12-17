import type { Env } from "../env";
import { now, json } from "./util";

/** Email events (recorded per email in `email_events`). */
export type EmailEventType =
  | "email.scheduled"
  | "email.sent"
  | "email.delivered"
  | "email.delivery_delayed"
  | "email.bounced"
  | "email.complained"
  | "email.failed"
  | "email.suppressed"
  | "email.opened"
  | "email.clicked"
  | "email.canceled";

/** Every webhook event type Orangepost can emit (Resend's list + `[ext]` broadcast events). */
export type EventType =
  | EmailEventType
  | "contact.created"
  | "contact.updated"
  | "contact.deleted"
  | "contact.topics.updated"
  | "suppression.added"
  | "suppression.removed"
  | "topic.created"
  | "topic.updated"
  | "topic.deleted"
  | "domain.created"
  | "domain.updated"
  | "domain.deleted"
  | "broadcast.started"
  | "broadcast.paused"
  | "broadcast.resumed"
  | "broadcast.completed"
  | "broadcast.canceled"
  | "broadcast.aborted"
  | "broadcast.batch_completed"
  | "email.received";

export const EMAIL_EVENT_TYPES: EmailEventType[] = [
  "email.scheduled", "email.sent", "email.delivered", "email.delivery_delayed", "email.bounced",
  "email.complained", "email.failed", "email.suppressed", "email.opened", "email.clicked", "email.canceled",
];

/** Valid webhook subscriptions (routes/webhooks.ts validates against this). */
export const EVENT_TYPES: EventType[] = [
  ...EMAIL_EVENT_TYPES,
  "contact.created", "contact.updated", "contact.deleted", "contact.topics.updated",
  "suppression.added", "suppression.removed",
  "topic.created", "topic.updated", "topic.deleted",
  "domain.created", "domain.updated", "domain.deleted",
  "broadcast.started", "broadcast.paused", "broadcast.resumed", "broadcast.completed",
  "broadcast.canceled", "broadcast.aborted", "broadcast.batch_completed",
  "email.received",
];

export interface EmailRow {
  id: string;
  message_id: string | null;
  api_key_id: string | null;
  idempotency_key?: string | null;
  idempotency_hash?: string | null;
  from_addr: string;
  to_addrs: string;
  cc: string | null;
  bcc: string | null;
  reply_to: string | null;
  subject: string;
  html: string | null;
  text: string | null;
  tags: string | null;
  attachments: string | null;
  payload: string | null;
  status: string;
  last_event: string;
  opened_at: string | null;
  clicked_at: string | null;
  error: string | null;
  scheduled_at: string | null;
  sent_at: string | null;
  created_at: string;
  broadcast_id?: string | null;
  template_id?: string | null;
  topic_id?: string | null;
}

/** Events that change an email's delivery status (opens/clicks don't). */
const STATUS_FOR: Partial<Record<EmailEventType, string>> = {
  "email.scheduled": "scheduled",
  "email.sent": "sent",
  "email.delivered": "delivered",
  "email.delivery_delayed": "delivery_delayed",
  "email.bounced": "bounced",
  "email.complained": "complained",
  "email.failed": "failed",
  "email.suppressed": "suppressed",
  "email.canceled": "canceled",
};

/**
 * Statuses a later event must not overwrite: a late `delivered` (or a `delivery_delayed`) never hides a bounce
 * or complaint that already arrived. Queue order is not guaranteed.
 */
const STICKY = new Set(["bounced", "complained", "suppressed", "canceled"]);

/**
 * Record an event for an email, update its status, and fan out to webhooks.
 * Idempotent on `eventId` so queue replays don't duplicate events or webhooks.
 * A machine open (`data.open.machine`) is stored and sent to webhooks but does not set `opened_at`.
 */
export async function recordEvent(
  env: Env,
  email: EmailRow,
  type: EmailEventType,
  opts: { eventId?: string; recipient?: string; data?: Record<string, unknown>; at?: string } = {},
): Promise<boolean> {
  const at = opts.at ?? now();
  const id = opts.eventId ?? crypto.randomUUID();
  const ins = await env.DB.prepare(
    "INSERT OR IGNORE INTO email_events (id, email_id, type, recipient, data, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, email.id, type, opts.recipient ?? null, JSON.stringify(opts.data ?? {}), at)
    .run();
  if (!ins.meta.changes) return false; // duplicate

  const status = STATUS_FOR[type];
  const shortType = type.replace("email.", "");
  if (status) {
    const sticky = [...STICKY].filter((s) => s !== status);
    await env.DB.prepare(
      `UPDATE emails SET status = ?, last_event = ? WHERE id = ? AND status NOT IN (${sticky.map(() => "?").join(",")})`,
    )
      .bind(status, shortType, email.id, ...sticky)
      .run();
  } else if (type === "email.opened") {
    const machine = Boolean((opts.data?.open as { machine?: boolean } | undefined)?.machine);
    if (!machine)
      await env.DB.prepare("UPDATE emails SET last_event = 'opened', opened_at = COALESCE(opened_at, ?) WHERE id = ?").bind(at, email.id).run();
  } else if (type === "email.clicked") {
    await env.DB.prepare("UPDATE emails SET last_event = 'clicked', clicked_at = COALESCE(clicked_at, ?) WHERE id = ?").bind(at, email.id).run();
  }

  // A webhook queue problem must not fail the caller after the event is stored: the events consumer would retry,
  // see a duplicate eventId and skip its counters/suppressions; deliver() would mark a sent email failed.
  try {
    await fanOut(env, type, webhookPayload(email, type, at, opts.data ?? {}));
  } catch (e) {
    console.error("webhook fan-out failed", type, email.id, e);
  }

  // Built-in automation triggers for key email lifecycle events (non-machine opens, clicks, delivered, bounced).
  if (type === "email.delivered" || type === "email.opened" || type === "email.clicked" || type === "email.bounced") {
    const machine = type === "email.opened" && Boolean((opts.data?.open as { machine?: boolean } | undefined)?.machine);
    if (!machine) {
      const recipient = opts.recipient ?? json<string[]>(email.to_addrs, [])[0] ?? null;
      if (recipient) {
        try {
          const { dispatchSystemEvent } = await import("./automations");
          const click = opts.data?.click as { link?: string } | undefined;
          const bounce = opts.data?.bounce as { type?: string } | undefined;
          await dispatchSystemEvent(env, type, {
            // Lifecycle events from a workflow may satisfy waits, but must not recursively launch workflows.
            resumeOnly: email.idempotency_key?.startsWith("auto:"),
            email: recipient,
            payload: {
              email_id: email.id,
              subject: email.subject,
              from: email.from_addr,
              ...(email.broadcast_id ? { broadcast_id: email.broadcast_id } : {}),
              ...(email.template_id ? { template_id: email.template_id } : {}),
              ...(click?.link ? { link: click.link } : {}),
              ...(bounce?.type ? { bounce_type: bounce.type } : {}),
            },
          });
        } catch (e) {
          console.error("automation trigger failed", type, email.id, e);
        }
      }
    }
  }
  return true;
}

/** Resend-compatible email webhook payload (§9.3): adds message_id, broadcast_id and template_id. */
export function webhookPayload(email: EmailRow, type: EmailEventType, at: string, extra: Record<string, unknown>) {
  return {
    type,
    created_at: at,
    data: {
      email_id: email.id,
      created_at: email.created_at,
      ...(email.message_id ? { message_id: email.message_id } : {}),
      ...(email.broadcast_id ? { broadcast_id: email.broadcast_id } : {}),
      ...(email.template_id ? { template_id: email.template_id } : {}),
      from: email.from_addr,
      to: json<string[]>(email.to_addrs, []),
      subject: email.subject,
      tags: Object.fromEntries(json<{ name: string; value: string }[]>(email.tags, []).map((t) => [t.name, t.value])),
      ...extra,
    },
  };
}

/**
 * Emit a non-email webhook (contact.*, suppression.*, topic.*, domain.*, broadcast.*):
 * envelope `{type, created_at, data}`. Never throws: a webhook problem must not break the caller.
 */
export async function emitWebhook(env: Env, type: EventType | string, data: Record<string, unknown>, at: string = now()): Promise<void> {
  try {
    await fanOut(env, type, { type, created_at: at, data });
  } catch (e) {
    console.error("emitWebhook failed", type, e);
  }
  if (type === "contact.created" || type === "contact.updated" || type === "email.received") {
    try {
      const { dispatchSystemEvent } = await import("./automations");
      const email =
        type === "email.received"
          ? typeof data.from === "string"
            ? data.from.match(/<([^>]+)>/)?.[1] ?? data.from
            : null
          : typeof data.email === "string"
            ? data.email
            : null;
      const contactId = type !== "email.received" && typeof data.id === "string" ? data.id : null;
      if (email || contactId) {
        await dispatchSystemEvent(env, type, { email, contactId, payload: data });
      }
    } catch (e) {
      console.error("automation system event failed", type, e);
    }
  }
}

async function fanOut(env: Env, type: string, payload: unknown) {
  const { results } = await env.DB.prepare("SELECT id, events FROM webhooks WHERE enabled = 1").all<{ id: string; events: string }>();
  const targets = results.filter((w) => {
    const events = json<string[]>(w.events, []);
    return events.includes("*") || events.includes(type);
  });
  if (!targets.length) return;

  const body = JSON.stringify(payload);
  const ts = now();
  const jobs = targets.map((w) => ({ deliveryId: crypto.randomUUID(), webhookId: w.id }));
  await env.DB.batch(
    jobs.map((j) =>
      env.DB.prepare(
        "INSERT INTO webhook_deliveries (id, webhook_id, event_type, payload, status, attempts, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)",
      ).bind(j.deliveryId, j.webhookId, type, body, ts, ts),
    ),
  );
  await env.WEBHOOK_QUEUE.sendBatch(jobs.map((j) => ({ body: { deliveryId: j.deliveryId } })));
}
