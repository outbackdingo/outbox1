import type { Env, WebhookJob } from "../env";
import { signWebhook } from "../lib/webhook-sign";
import { now } from "../lib/util";

// Resend's schedule after the first try: 5 s, 5 m, 30 m, 2 h, 5 h, 10 h, 10 h.
const BACKOFF = [5, 300, 1800, 7200, 18000, 36000, 36000]; // seconds
const AUTO_DISABLE_AFTER_MS = 3 * 86_400_000;

/** Delivers one queued webhook. Retries with backoff on non-2xx/network errors. */
export async function handleWebhookBatch(batch: MessageBatch<WebhookJob>, env: Env) {
  for (const msg of batch.messages) {
    const d = await env.DB.prepare(
      `SELECT d.id, d.webhook_id, d.payload, d.status, w.endpoint, w.secret, w.enabled
         FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id WHERE d.id = ?`,
    )
      .bind(msg.body.deliveryId)
      .first<{ id: string; webhook_id: string; payload: string; status: string; endpoint: string; secret: string; enabled: number }>();
    if (!d || d.status === "succeeded" || !d.enabled) {
      msg.ack();
      continue;
    }

    const ts = Math.floor(Date.now() / 1000);
    let status: number | null = null;
    let error: string | null = null;
    try {
      const res = await fetch(d.endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "Orangepost-Webhooks/1.0",
          "svix-id": d.id,
          "svix-timestamp": String(ts),
          "svix-signature": await signWebhook(d.secret, d.id, ts, d.payload),
          "webhook-id": d.id,
          "webhook-timestamp": String(ts),
        },
        body: d.payload,
        signal: AbortSignal.timeout(15_000),
      });
      status = res.status;
      if (!res.ok) error = `HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }

    const finalAttempt = msg.attempts > BACKOFF.length;
    const newStatus = error ? (finalAttempt ? "failed" : "pending") : "succeeded";
    const at = now();
    const delay = error && !finalAttempt ? (BACKOFF[msg.attempts - 1] ?? 36000) : null;
    const nextAt = delay === null ? null : new Date(Date.now() + delay * 1000).toISOString();
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE webhook_deliveries SET status = ?, attempts = attempts + 1, response_status = ?, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?",
      ).bind(newStatus, status, error, nextAt, at, d.id),
      env.DB.prepare("INSERT INTO webhook_attempts (id, delivery_id, http_status_code, response, sent_at) VALUES (?, ?, ?, ?, ?)").bind(
        crypto.randomUUID(),
        d.id,
        status,
        error ? error.slice(0, 1000) : "OK",
        at,
      ),
      // Auto-disable after 3 days of nothing but failures (failing_since); any success resets it.
      error
        ? env.DB.prepare(
            `UPDATE webhooks SET failing_since = COALESCE(failing_since, ?1),
               enabled = CASE WHEN failing_since IS NOT NULL AND failing_since < ?2 THEN 0 ELSE enabled END,
               disabled_reason = CASE WHEN failing_since IS NOT NULL AND failing_since < ?2 THEN 'Only failures for 3 days' ELSE disabled_reason END
             WHERE id = ?3`,
          ).bind(at, new Date(Date.now() - AUTO_DISABLE_AFTER_MS).toISOString(), d.webhook_id)
        : env.DB.prepare("UPDATE webhooks SET failing_since = NULL WHERE id = ?").bind(d.webhook_id),
    ]);

    if (delay !== null) msg.retry({ delaySeconds: delay });
    else msg.ack();
  }
}
