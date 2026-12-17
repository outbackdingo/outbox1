import type { Env } from "../env";
import { processDueAutomations, pruneEventLogs } from "./automations";
import { abortBroadcast, pauseBroadcast, processBroadcasts, promoteScheduledBroadcasts, reapStuckRecipients } from "./broadcasts";
import { processImports } from "./contacts";
import { sendDailyDigest } from "./digest";
import { pruneRequestLogs } from "./request-log";
import { getPublicUrl } from "./public-url";
import { healthLevel, type HealthLevel, type HealthWindow } from "./safety";
import { sendDueEmails } from "./send";
import { now } from "./util";

const DAY_MS = 86_400_000;
const ABORT_PAUSED_AFTER_MS = 14 * DAY_MS;
const IDEMPOTENCY_TTL_MS = DAY_MS;

export interface CronStepResult {
  step: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  ms: number;
}

/**
 * The once-a-minute cron (FEATURE_PLAN §3.3). Every step runs in its own try/catch so one failure
 * never starves the others. Daily work is gated inside (`settings['cron:daily']`), so wrangler keeps
 * a single `* * * * *` trigger.
 */
export async function runCron(env: Env, scheduledTime: number = Date.now()): Promise<CronStepResult[]> {
  const minute = new Date(scheduledTime).getUTCMinutes();
  const steps: [string, () => Promise<unknown>][] = [
    ["sendDueEmails", () => sendDueEmails(env)],
    ["promoteScheduledBroadcasts", () => promoteScheduledBroadcasts(env)],
    ["reapStuckRecipients", () => reapStuckRecipients(env)],
    ["processBroadcasts", async () => processBroadcasts(env, await getPublicUrl(env))],
    ["processDueAutomations", () => processDueAutomations(env)],
    ["processImports", () => processImports(env)],
  ];
  if (minute % 15 === 0) {
    steps.push(["snapshotHealth", () => snapshotHealth(env, scheduledTime)]);
    // Opt-in (settings.digest_enabled): once per UTC day; a failed send is retried on the next quarter hour.
    steps.push(["dailyDigest", () => sendDailyDigest(env, scheduledTime)]);
  }
  steps.push(["dailyMaintenance", () => dailyMaintenance(env, scheduledTime)]);

  const results: CronStepResult[] = [];
  for (const [step, fn] of steps) {
    const t0 = Date.now();
    try {
      const result = await fn();
      results.push({ step, ok: true, result, ms: Date.now() - t0 });
      if (result && (typeof result !== "object" || Object.keys(result).length)) console.log(`cron ${step}:`, JSON.stringify(result));
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      results.push({ step, ok: false, error, ms: Date.now() - t0 });
      console.error(`cron ${step} failed:`, error);
    }
  }
  return results;
}

/** Pause one running broadcast for a health breach (event + webhook + alert live in pauseBroadcast). */
const pauseForHealth = (env: Env, id: string, reason: string, meta: Record<string, unknown>) => pauseBroadcast(env, id, "health", reason, meta);

const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const SEVERE: HealthLevel[] = ["critical", "suspended"];

/**
 * Step 6 (every 15 min): upsert today's `health_snapshots` for the account and each domain with usage,
 * from 7-day rolling windows. At critical or worse, pause running broadcasts in that scope.
 * Blocking launches is preflight's `health_suspended` check (lib/preflight.ts): it runs again when a scheduled
 * broadcast launches, so a suspended account cannot start one later. This step only pauses broadcasts already running.
 */
async function snapshotHealth(env: Env, at: number): Promise<Record<string, HealthLevel>> {
  const today = ymd(at);
  const since7 = new Date(at - 7 * DAY_MS).toISOString();
  const startOfDay = `${today}T00:00:00.000Z`;

  // Account: sent from emails, outcomes from email_events. A bounce is hard unless the consumer marked it Transient.
  const windowSql = `SELECT
      (SELECT COUNT(*) FROM emails WHERE sent_at >= ?1) AS sent,
      (SELECT COUNT(*) FROM email_events WHERE created_at >= ?1 AND type = 'email.delivered') AS delivered,
      (SELECT COUNT(*) FROM email_events WHERE created_at >= ?1 AND type = 'email.bounced'
         AND COALESCE(json_extract(data, '$.bounce.type'), 'Permanent') <> 'Transient') AS bounced,
      (SELECT COUNT(*) FROM email_events WHERE created_at >= ?1 AND type = 'email.complained') AS complained`;
  const week = (await env.DB.prepare(windowSql).bind(since7).first<HealthWindow>()) ?? { sent: 0, delivered: 0, bounced: 0, complained: 0 };
  const day = (await env.DB.prepare(windowSql).bind(startOfDay).first<HealthWindow>()) ?? { sent: 0, delivered: 0, bounced: 0, complained: 0 };

  const scopes: { scope: string; week: HealthWindow; day: HealthWindow; domain?: string }[] = [{ scope: "account", week, day }];

  // Domains: from the domain_usage ledger (written by send/consumer, P1).
  const { results: domainRows } = await env.DB.prepare(
    `SELECT domain,
            SUM(sent) AS sent, SUM(delivered) AS delivered, SUM(bounced) AS bounced, SUM(complained) AS complained,
            SUM(CASE WHEN day = ?2 THEN sent ELSE 0 END) AS d_sent,
            SUM(CASE WHEN day = ?2 THEN delivered ELSE 0 END) AS d_delivered,
            SUM(CASE WHEN day = ?2 THEN bounced ELSE 0 END) AS d_bounced,
            SUM(CASE WHEN day = ?2 THEN complained ELSE 0 END) AS d_complained
       FROM domain_usage WHERE day > ?1 GROUP BY domain`,
  )
    .bind(ymd(at - 7 * DAY_MS), today)
    .all<HealthWindow & { domain: string; d_sent: number; d_delivered: number; d_bounced: number; d_complained: number }>();
  for (const r of domainRows) {
    scopes.push({
      scope: `domain:${r.domain}`,
      domain: r.domain,
      week: { sent: r.sent, delivered: r.delivered, bounced: r.bounced, complained: r.complained },
      day: { sent: r.d_sent, delivered: r.d_delivered, bounced: r.d_bounced, complained: r.d_complained },
    });
  }

  const levels: Record<string, HealthLevel> = {};
  const ts = now();
  for (const s of scopes) {
    const h = healthLevel(s.week);
    levels[s.scope] = h.level;
    await env.DB.prepare(
      `INSERT INTO health_snapshots (scope, day, sent, delivered, bounced, complained, bounce_rate_7d, complaint_rate_7d, level, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(scope, day) DO UPDATE SET sent = excluded.sent, delivered = excluded.delivered, bounced = excluded.bounced,
         complained = excluded.complained, bounce_rate_7d = excluded.bounce_rate_7d, complaint_rate_7d = excluded.complaint_rate_7d,
         level = excluded.level, created_at = excluded.created_at`,
    )
      .bind(s.scope, today, s.day.sent, s.day.delivered, s.day.bounced, s.day.complained, h.bounce_rate, h.complaint_rate, h.level, ts)
      .run();

    if (!SEVERE.includes(h.level)) continue;
    const { results: running } = s.domain
      ? await env.DB.prepare(
          "SELECT id FROM broadcasts WHERE status = 'running' AND lower(rtrim(substr(from_addr, instr(from_addr, '@') + 1), '> ')) = ?",
        )
          .bind(s.domain)
          .all<{ id: string }>()
      : await env.DB.prepare("SELECT id FROM broadcasts WHERE status = 'running'").all<{ id: string }>();
    const label = s.domain ? `Domain ${s.domain}` : "Account";
    const reason = `${label} health is ${h.level} (7-day bounce ${(h.bounce_rate * 100).toFixed(2)}%, complaint ${(h.complaint_rate * 100).toFixed(3)}%)`;
    for (const b of running) {
      await pauseForHealth(env, b.id, reason, { metric: "health", level: h.level, scope: s.scope, bounce_rate_7d: h.bounce_rate, complaint_rate_7d: h.complaint_rate });
    }
  }
  return levels;
}

/**
 * Step 7, once per UTC day. The guard row is claimed first (conditional upsert), so overlapping
 * ticks never run it twice. Each task has its own try/catch.
 */
async function dailyMaintenance(env: Env, at: number): Promise<Record<string, unknown> | null> {
  const today = ymd(at);
  const claim = await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('cron:daily', ?1, ?2)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE settings.value <> excluded.value`,
  )
    .bind(today, now())
    .run();
  if (!claim.meta.changes) return null;

  const out: Record<string, unknown> = {};
  const tasks: [string, () => Promise<unknown>][] = [
    ["domainWarmup", () => advanceDomainWarmup(env, ymd(at - DAY_MS))],
    ["abortedPaused", () => abortStalePausedBroadcasts(env, at)],
    ["expiredIdempotencyKeys", () => expireIdempotencyKeys(env, at)],
    ["requestLogs", () => pruneRequestLogs(env, at)],
    ["eventLogs", () => pruneEventLogs(env, at)],
  ];
  for (const [name, fn] of tasks) {
    try {
      out[name] = await fn();
    } catch (e) {
      out[name] = { error: e instanceof Error ? e.message : String(e) };
      console.error(`cron daily ${name} failed:`, e);
    }
  }
  return out;
}

/**
 * Grow each active domain's `cap_today` by `growth` (capped at `max_cap`) when yesterday had traffic and,
 * with `gate_on_health`, bounce < 2% of sent and complaint < 0.05% of delivered. Otherwise hold.
 */
async function advanceDomainWarmup(env: Env, yesterday: string): Promise<{ grown: number; held: number }> {
  const { results } = await env.DB.prepare(
    `SELECT w.domain_id, w.cap_today, w.growth, w.max_cap, w.gate_on_health,
            COALESCE(u.sent, 0) AS sent, COALESCE(u.delivered, 0) AS delivered, COALESCE(u.bounced, 0) AS bounced, COALESCE(u.complained, 0) AS complained
       FROM domain_warmup w JOIN domains d ON d.id = w.domain_id
       LEFT JOIN domain_usage u ON u.domain = d.name AND u.day = ?
      WHERE w.ended_at IS NULL`,
  )
    .bind(yesterday)
    .all<{ domain_id: string; cap_today: number; growth: number; max_cap: number; gate_on_health: number; sent: number; delivered: number; bounced: number; complained: number }>();

  let grown = 0;
  let held = 0;
  for (const w of results) {
    const healthy =
      !w.gate_on_health ||
      ((w.sent === 0 || w.bounced / w.sent < 0.02) && (w.delivered === 0 || w.complained / w.delivered < 0.0005));
    if (w.sent === 0 || !healthy || w.cap_today >= w.max_cap) {
      held++;
      continue;
    }
    const next = Math.min(w.max_cap, Math.max(w.cap_today + 1, Math.round(w.cap_today * w.growth)));
    await env.DB.prepare("UPDATE domain_warmup SET cap_today = ?, day = day + 1 WHERE domain_id = ?").bind(next, w.domain_id).run();
    grown++;
  }
  return { grown, held };
}

/** Broadcasts paused for more than 14 days → `aborted` (+ event + webhook). */
async function abortStalePausedBroadcasts(env: Env, at: number): Promise<number> {
  const cutoff = new Date(at - ABORT_PAUSED_AFTER_MS).toISOString();
  const { results } = await env.DB.prepare(
    "SELECT id, name FROM broadcasts WHERE status = 'paused' AND COALESCE(paused_at, updated_at) < ? LIMIT 50",
  )
    .bind(cutoff)
    .all<{ id: string; name: string }>();
  const reason = "Paused for more than 14 days";
  let n = 0;
  for (const b of results) if (await abortBroadcast(env, b.id, reason)) n++;
  return n;
}

/**
 * Resend idempotency keys live 24 h. Broadcast keys (`bc:{id}:{email}`) are kept: they dedupe reaped
 * resends for the whole life of a broadcast.
 */
async function expireIdempotencyKeys(env: Env, at: number): Promise<number> {
  const cutoff = new Date(at - IDEMPOTENCY_TTL_MS).toISOString();
  const res = await env.DB.prepare(
    "UPDATE emails SET idempotency_key = NULL, idempotency_hash = NULL WHERE idempotency_key IS NOT NULL AND idempotency_key NOT LIKE 'bc:%' AND created_at < ?",
  )
    .bind(cutoff)
    .run();
  return res.meta.changes ?? 0;
}
