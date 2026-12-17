import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import { ApiError } from "../errors";
import { audienceStats } from "../lib/contacts";
import { HEALTH_THRESHOLDS, healthLevel, type HealthWindow } from "../lib/safety";

export const stats = new Hono<AppEnv>();

const DAY_MS = 86_400_000;
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** SQL expression for the lowercased domain of `emails.from_addr` ("Name <a@b.com>" or "a@b.com"). */
const FROM_DOMAIN = "lower(rtrim(substr(e.from_addr, instr(e.from_addr, '@') + 1), '> '))";

// GET /stats?days=14&domain=example.com — daily counts by event type, plus totals. Orangepost extension.
stats.get("/", async (c) => {
  const days = Math.min(Math.max(Number(c.req.query("days") ?? 14) || 14, 1), 90);
  const domain = c.req.query("domain")?.trim().toLowerCase() || null;
  const since = new Date(Date.now() - (days - 1) * DAY_MS).toISOString().slice(0, 10);
  const domainWhere = domain ? ` AND ${FROM_DOMAIN} = ?` : "";
  const args = domain ? [since, domain] : [since];

  const [events, statuses] = await c.env.DB.batch<Record<string, unknown>>([
    c.env.DB.prepare(
      `SELECT substr(ev.created_at, 1, 10) AS day, ev.type, COUNT(*) AS n
         FROM email_events ev ${domain ? "JOIN emails e ON e.id = ev.email_id" : ""}
        WHERE ev.created_at >= ?${domainWhere} GROUP BY day, ev.type ORDER BY day`,
    ).bind(...args),
    // Current states that have no event of their own (or whose event may be missing for older rows).
    c.env.DB.prepare(
      `SELECT e.status, COUNT(*) AS n FROM emails e WHERE e.created_at >= ?${domainWhere}
          AND e.status IN ('scheduled', 'failed', 'suppressed') GROUP BY e.status`,
    ).bind(...args),
  ]);

  const series: Record<string, Record<string, number>> = {};
  for (let i = 0; i < days; i++) series[ymd(Date.parse(since) + i * DAY_MS)] = {};
  const totals: Record<string, number> = {};
  for (const r of events!.results as { day: string; type: string; n: number }[]) {
    const key = r.type.replace("email.", "");
    (series[r.day] ??= {})[key] = r.n;
    totals[key] = (totals[key] ?? 0) + r.n;
  }
  for (const r of statuses!.results as { status: string; n: number }[]) {
    // `scheduled` = emails still waiting; failed/suppressed = max(events, rows) so neither source undercounts.
    totals[r.status] = r.status === "scheduled" ? r.n : Math.max(totals[r.status] ?? 0, r.n);
  }
  for (const k of ["scheduled", "failed", "suppressed"]) totals[k] ??= 0;
  return c.json({
    days,
    domain,
    totals,
    series: Object.entries(series).map(([day, counts]) => ({ day, ...counts })),
  });
});

// GET /stats/audience — contact counts and 30-day growth (same as /contacts/stats).
stats.get("/audience", async (c) => c.json(await audienceStats(c.env)));

async function accountWindow(env: Env, sinceIso: string): Promise<HealthWindow> {
  const row = await env.DB.prepare(
    `SELECT
      (SELECT COUNT(*) FROM emails WHERE sent_at >= ?1) AS sent,
      (SELECT COUNT(*) FROM email_events WHERE created_at >= ?1 AND type = 'email.delivered') AS delivered,
      (SELECT COUNT(*) FROM email_events WHERE created_at >= ?1 AND type = 'email.bounced'
         AND COALESCE(json_extract(data, '$.bounce.type'), 'Permanent') <> 'Transient') AS bounced,
      (SELECT COUNT(*) FROM email_events WHERE created_at >= ?1 AND type = 'email.complained') AS complained`,
  )
    .bind(sinceIso)
    .first<HealthWindow>();
  return row ?? { sent: 0, delivered: 0, bounced: 0, complained: 0 };
}

async function domainWindow(env: Env, domain: string, sinceDay: string): Promise<HealthWindow> {
  const row = await env.DB.prepare(
    `SELECT COALESCE(SUM(sent), 0) AS sent, COALESCE(SUM(delivered), 0) AS delivered, COALESCE(SUM(bounced), 0) AS bounced,
            COALESCE(SUM(complained), 0) AS complained FROM domain_usage WHERE domain = ? AND day >= ?`,
  )
    .bind(domain, sinceDay)
    .first<HealthWindow>();
  return row ?? { sent: 0, delivered: 0, bounced: 0, complained: 0 };
}

// GET /stats/health?scope=account|domain:<name> — live 7-day level plus the snapshot history (FEATURE_PLAN §5.6).
stats.get("/health", async (c) => {
  const scope = (c.req.query("scope") || "account").trim().toLowerCase();
  if (scope !== "account" && !/^domain:[a-z0-9.-]+$/.test(scope))
    throw new ApiError(422, "validation_error", "scope must be `account` or `domain:<name>`");
  const now = Date.now();
  const w =
    scope === "account" ? await accountWindow(c.env, new Date(now - 7 * DAY_MS).toISOString()) : await domainWindow(c.env, scope.slice(7), ymd(now - 6 * DAY_MS));
  const h = healthLevel(w);
  const level = w.sent === 0 ? "quiet" : h.level;
  const { results } = await c.env.DB.prepare(
    "SELECT day, level, bounce_rate_7d, complaint_rate_7d FROM health_snapshots WHERE scope = ? AND day >= ? ORDER BY day ASC",
  )
    .bind(scope, ymd(now - 29 * DAY_MS))
    .all<{ day: string; level: string; bounce_rate_7d: number; complaint_rate_7d: number }>();
  const ladder = ["warning", "flagged", "critical", "suspended"] as const;
  return c.json({
    scope,
    level,
    bounce_rate_7d: w.sent ? h.bounce_rate : null,
    complaint_rate_7d: w.delivered ? h.complaint_rate : null,
    sent_7d: w.sent,
    delivered_7d: w.delivered,
    bounced_7d: w.bounced,
    complained_7d: w.complained,
    insufficient: h.insufficient,
    min_sample: { bounce: HEALTH_THRESHOLDS.min_sent, complaint: HEALTH_THRESHOLDS.min_delivered },
    thresholds: Object.fromEntries(ladder.map((l, i) => [l, { bounce: HEALTH_THRESHOLDS.bounce[i], complaint: HEALTH_THRESHOLDS.complaint[i] }])),
    history: results,
  });
});
