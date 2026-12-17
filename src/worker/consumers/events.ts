import type { Env } from "../env";
import { enforceSafety, type BroadcastRow } from "../lib/broadcasts";
import { recordEvent, type EmailEventType, type EmailRow } from "../lib/events";
import { suppressEmail } from "../lib/unsubscribe";
import { json, now } from "../lib/util";

/** Cloudflare Email Sending event (delivered via a Queues event subscription). */
export interface CfEmailEvent {
  type: string; // cf.email.sending.message.delivered, ...
  source?: { domain?: string };
  payload: {
    eventId: string;
    messageId: string;
    recipient?: string;
    delivery?: { status?: string; smtpResponse?: string; smtpStatusCode?: string; provider?: string; deliveryTimeMs?: number };
    bounce?: { type?: "hard" | "soft" | string; classification?: string; reason?: string };
    failure?: { reason?: string };
    rejection?: { reason?: string; party?: string; detail?: string };
    complaint?: { type?: string };
  };
  metadata?: { eventTimestamp?: string };
}

/**
 * A hard bounce is `bounce.type = "hard"` or a missing/unknown type (Resend Permanent/undetermined).
 * Only `soft` is transient: it never suppresses and never pauses (FEATURE_PLAN §4.4).
 */
export const isHardBounce = (p: CfEmailEvent["payload"]) => p.bounce?.type !== "soft";

function mapEvent(ev: CfEmailEvent): { type: EmailEventType; data: Record<string, unknown> } | null {
  const p = ev.payload;
  const delivery = p.delivery ? { delivery: p.delivery } : {};
  switch (ev.type.replace("cf.email.sending.message.", "")) {
    case "delivered":
      return { type: "email.delivered", data: delivery };
    case "deferred":
      return { type: "email.delivery_delayed", data: { ...delivery, bounce: p.bounce } };
    case "bounced":
      return {
        type: "email.bounced",
        data: { ...delivery, bounce: { type: isHardBounce(p) ? "Permanent" : "Transient", subType: p.bounce?.classification, message: p.bounce?.reason } },
      };
    case "complained":
      return { type: "email.complained", data: { complaint: p.complaint } };
    case "failed":
      return { type: "email.failed", data: { failed: { reason: p.failure?.reason } } };
    case "rejected":
      return p.rejection?.reason === "suppressed"
        ? { type: "email.suppressed", data: { suppressed: { type: "OnAccountSuppressionList", message: p.rejection?.detail ?? "Recipient is suppressed", ...p.rejection } } }
        : { type: "email.failed", data: { failed: { reason: p.rejection?.detail ?? p.rejection?.reason }, rejection: p.rejection } };
    default:
      return null;
  }
}

export async function handleEmailEventBatch(batch: MessageBatch<CfEmailEvent>, env: Env) {
  for (const msg of batch.messages) {
    try {
      const ev = msg.body;
      const mapped = ev?.payload?.messageId ? mapEvent(ev) : null;
      if (!mapped) {
        msg.ack();
        continue;
      }
      const email = await env.DB.prepare("SELECT * FROM emails WHERE message_id = ?").bind(ev.payload.messageId).first<EmailRow>();
      if (!email) {
        // Sent outside Orangepost, or the send row isn't committed yet: retry a few times, then drop.
        if (msg.attempts < 3) msg.retry({ delaySeconds: 30 });
        else msg.ack();
        continue;
      }
      const recorded = await recordEvent(env, email, mapped.type, {
        eventId: ev.payload.eventId,
        recipient: ev.payload.recipient,
        data: mapped.data,
        at: ev.metadata?.eventTimestamp,
      });
      // Counters, suppressions and thresholds run until they succeeded once for this eventId: a retried message
      // (duplicate eventId) whose earlier attempt failed after the insert still gets them.
      if (recorded || !(await safetyApplied(env, ev.payload.eventId))) {
        await handleDeliverySafety(env, email, mapped.type, ev.payload);
        await markSafetyApplied(env, ev.payload.eventId);
      }
      msg.ack();
    } catch (e) {
      console.error("event processing failed", e);
      msg.retry();
    }
  }
}

/** True when handleDeliverySafety already ran for this event (or the 0008 column is missing: assume yes). */
async function safetyApplied(env: Env, eventId: string): Promise<boolean> {
  try {
    const row = await env.DB.prepare("SELECT applied_at FROM email_events WHERE id = ?").bind(eventId).first<{ applied_at: string | null }>();
    return !row || row.applied_at !== null;
  } catch {
    return true;
  }
}

async function markSafetyApplied(env: Env, eventId: string): Promise<void> {
  try {
    await env.DB.prepare("UPDATE email_events SET applied_at = ? WHERE id = ?").bind(now(), eventId).run();
  } catch {
    // before migration 0008
  }
}

/** Bump one `domain_usage` column for today (P1 ledger). No-op before migration 0007. */
async function bumpDomainUsage(env: Env, from: string, col: "delivered" | "bounced" | "complained") {
  const m = from.match(/@([^\s>]+)>?\s*$/);
  const domain = m?.[1]?.toLowerCase();
  if (!domain) return;
  try {
    await env.DB.prepare(
      `INSERT INTO domain_usage (domain, day, ${col}) VALUES (?, ?, 1)
       ON CONFLICT(domain, day) DO UPDATE SET ${col} = ${col} + 1`,
    )
      .bind(domain, new Date().toISOString().slice(0, 10))
      .run();
  } catch {
    // ledger not migrated
  }
}

/**
 * FEATURE_PLAN §4.4: counters, suppressions and thresholds, evaluated the moment an event lands.
 * - delivered → delivered_count (complaint rate denominator)
 * - hard bounce → suppress + bounced_count; soft bounce / deferred → soft_bounced_count only
 * - complaint → suppress + complained_count
 * Then `evaluate()`; a breach pauses with one conditional UPDATE (status='running'). Nothing resumes automatically.
 */
export async function handleDeliverySafety(env: Env, email: EmailRow, type: EmailEventType, payload: CfEmailEvent["payload"]) {
  const recipients = payload.recipient ? [payload.recipient] : json<string[]>(email.to_addrs, []);
  const broadcastId = email.broadcast_id ?? null;
  const hard = type === "email.bounced" && isHardBounce(payload);
  const soft = (type === "email.bounced" && !hard) || type === "email.delivery_delayed";

  let col: "delivered_count" | "bounced_count" | "soft_bounced_count" | "complained_count" | null = null;
  if (type === "email.delivered") {
    col = "delivered_count";
    await bumpDomainUsage(env, email.from_addr, "delivered");
  } else if (hard) {
    col = "bounced_count";
    for (const r of recipients) await suppressEmail(env, r, "bounce", { broadcastId: broadcastId ?? undefined, emailId: email.id });
    await bumpDomainUsage(env, email.from_addr, "bounced");
  } else if (soft) {
    col = "soft_bounced_count";
  } else if (type === "email.complained") {
    col = "complained_count";
    for (const r of recipients) await suppressEmail(env, r, "complaint", { broadcastId: broadcastId ?? undefined, emailId: email.id });
    await bumpDomainUsage(env, email.from_addr, "complained");
  }

  if (!broadcastId || !col) return;
  await env.DB.prepare(`UPDATE broadcasts SET ${col} = ${col} + 1, updated_at = ? WHERE id = ?`).bind(now(), broadcastId).run();
  // Soft bounces never pause. A delivery can arm a rate (min_sample reached with bounces/complaints already in).
  if (col === "soft_bounced_count") return;

  const b = await env.DB.prepare("SELECT * FROM broadcasts WHERE id = ?").bind(broadcastId).first<BroadcastRow>();
  if (b) await enforceSafety(env, b);
}
