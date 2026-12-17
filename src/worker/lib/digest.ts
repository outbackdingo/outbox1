import type { Env } from "../env";
import { buildDigest, type DigestStats } from "./digest-text";
import { resolveAdminEmail } from "./alerts";
import { getPublicUrl } from "./public-url";
import { createEmail } from "./send";
import { now } from "./util";

/** Daily digest to the admin email: yesterday's numbers in a short plain-text message. Opt in with settings['digest_enabled']. */

async function gather(env: Env, day: string): Promise<DigestStats> {
  const from = `${day}T00:00:00.000Z`;
  const to = `${new Date(Date.parse(from) + 86_400_000).toISOString().slice(0, 10)}T00:00:00.000Z`;
  const count = (type: string) =>
    env.DB.prepare("SELECT COUNT(*) AS n FROM email_events WHERE type = ? AND created_at >= ? AND created_at < ?").bind(type, from, to).first<{ n: number }>();
  const [sent, delivered, bounced, complained, failed, bc, hooks, health] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS n FROM emails WHERE sent_at >= ? AND sent_at < ?").bind(from, to).first<{ n: number }>(),
    count("email.delivered"),
    count("email.bounced"),
    count("email.complained"),
    count("email.failed"),
    env.DB.prepare("SELECT SUM(status = 'running') AS running, SUM(status = 'paused') AS paused FROM broadcasts").first<{ running: number | null; paused: number | null }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE status = 'failed' AND created_at >= ? AND created_at < ?").bind(from, to).first<{ n: number }>(),
    env.DB.prepare("SELECT level FROM health_snapshots WHERE scope = 'account' ORDER BY day DESC LIMIT 1").first<{ level: string }>(),
  ]);
  return {
    day,
    sent: sent?.n ?? 0,
    delivered: delivered?.n ?? 0,
    bounced: bounced?.n ?? 0,
    complained: complained?.n ?? 0,
    failed: failed?.n ?? 0,
    running: bc?.running ?? 0,
    paused: bc?.paused ?? 0,
    failedWebhooks: hooks?.n ?? 0,
    health: health?.level ?? null,
  };
}

/**
 * Once per UTC day, after the day rolls over: no-op unless digest_enabled and an admin email exist.
 * The day is claimed in settings['cron:digest'] first and released if the send fails, so the next tick retries.
 */
export async function sendDailyDigest(env: Env, at: number): Promise<{ sent: boolean; reason?: string }> {
  const today = new Date(at).toISOString().slice(0, 10);
  const rows = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('digest_enabled', 'cron:digest')").all<{ key: string; value: string }>();
  const set = Object.fromEntries(rows.results.map((r) => [r.key, r.value]));
  if (set.digest_enabled !== "1") return { sent: false, reason: "disabled" };
  if (set["cron:digest"] === today) return { sent: false, reason: "already sent" };

  const to = await resolveAdminEmail(env);
  if (!to) return { sent: false, reason: "no admin email" };
  const last = await env.DB.prepare("SELECT from_addr FROM emails WHERE sent_at IS NOT NULL ORDER BY created_at DESC LIMIT 1").first<{ from_addr: string }>();
  const domain = last ? /@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(last.from_addr)?.[1] : null;
  if (!domain) return { sent: false, reason: "no sending domain yet" };

  const claim = await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('cron:digest', ?1, ?2)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE settings.value <> excluded.value`,
  ).bind(today, now()).run();
  if (!claim.meta.changes) return { sent: false, reason: "already sent" };

  try {
    const stats = await gather(env, new Date(at - 86_400_000).toISOString().slice(0, 10));
    const base = ((await getPublicUrl(env)) || "").replace(/\/$/, "");
    const { subject, text } = buildDigest(stats, base ? `${base}/#/` : null);
    await createEmail(
      env,
      { from: `Orangepost <alerts@${domain}>`, to, subject, text, tags: [{ name: "outbox_alert", value: "digest" }] },
      { apiKeyId: null, baseUrl: null, idempotencyKey: `digest:${today}` },
    );
    return { sent: true };
  } catch (e) {
    await env.DB.prepare("DELETE FROM settings WHERE key = 'cron:digest' AND value = ?").bind(today).run();
    throw e;
  }
}
