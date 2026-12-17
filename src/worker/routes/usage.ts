import { Hono } from "hono";
import type { AppEnv } from "../env";

/** GET /usage: daily counts for the last 30 days (UTC) plus totals for the current month. */
export const usage = new Hono<AppEnv>();

const DAY = 86_400_000;
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export interface UsageDay {
  day: string;
  sent: number;
  transactional: number;
  broadcast: number;
  delivered: number;
  bounced: number;
  complained: number;
  requests: number;
}

const zero = (day: string): UsageDay => ({ day, sent: 0, transactional: 0, broadcast: 0, delivered: 0, bounced: 0, complained: 0, requests: 0 });

usage.get("/", async (c) => {
  const at = Date.now();
  const today = ymd(at);
  const monthStart = `${today.slice(0, 7)}-01`;
  const windowStart = ymd(at - 29 * DAY);
  const since = `${monthStart < windowStart ? monthStart : windowStart}T00:00:00.000Z`;
  const db = c.env.DB;

  const [sent, events, reqs] = await Promise.all([
    db.prepare(
      `SELECT substr(sent_at, 1, 10) AS day, COUNT(*) AS n, SUM(broadcast_id IS NOT NULL) AS bc
         FROM emails WHERE sent_at >= ? GROUP BY day`,
    ).bind(since).all<{ day: string; n: number; bc: number | null }>(),
    db.prepare(
      `SELECT substr(created_at, 1, 10) AS day, type, COUNT(*) AS n FROM email_events
        WHERE created_at >= ? AND type IN ('email.delivered', 'email.bounced', 'email.complained') GROUP BY day, type`,
    ).bind(since).all<{ day: string; type: string; n: number }>(),
    db.prepare("SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM request_logs WHERE created_at >= ? GROUP BY day").bind(since).all<{ day: string; n: number }>(),
  ]);

  const days = new Map<string, UsageDay>();
  const get = (d: string) => days.get(d) ?? (days.set(d, zero(d)), days.get(d)!);
  for (const r of sent.results) {
    const d = get(r.day);
    d.sent = r.n;
    d.broadcast = r.bc ?? 0;
    d.transactional = r.n - d.broadcast;
  }
  for (const r of events.results) {
    const d = get(r.day);
    if (r.type === "email.delivered") d.delivered = r.n;
    else if (r.type === "email.bounced") d.bounced = r.n;
    else d.complained = r.n;
  }
  for (const r of reqs.results) get(r.day).requests = r.n;

  const series = Array.from({ length: 30 }, (_, i) => days.get(ymd(at - (29 - i) * DAY)) ?? zero(ymd(at - (29 - i) * DAY)));
  const month = zero(today.slice(0, 7));
  for (const d of days.values()) {
    if (d.day < monthStart) continue;
    for (const k of ["sent", "transactional", "broadcast", "delivered", "bounced", "complained", "requests"] as const) month[k] += d[k];
  }
  const { day: _d, ...monthTotals } = month;
  return c.json({ object: "usage", days: 30, series, month: { month: today.slice(0, 7), ...monthTotals } });
});
