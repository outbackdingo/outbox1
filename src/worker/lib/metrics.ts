import type { Env } from "../env";
import { ApiError } from "../errors";

/**
 * Resend `GET /emails/metrics`: counts and rates over emails created in [start_date, end_date], grouped by
 * `dimensions` (period | domain | email | broadcast). Rates are percentages (50.0 = half), as in Resend.
 * The `timezone` is applied as its UTC offset at `start_date` (a DST change inside the range shifts by an hour).
 */

const COUNT_METRICS = [
  "received", "sent", "delivered", "delivery_delayed", "failed", "suppressed", "bounced", "bounced_transient",
  "bounced_permanent", "bounced_undetermined", "opened", "unique_opened", "clicked", "unique_clicked", "complained", "unsubscribed",
] as const;
const RATE_METRICS = ["delivery_rate", "open_rate", "click_rate", "bounce_rate", "complaint_rate", "unsubscribe_rate"] as const;
const ALL_METRICS = [...COUNT_METRICS, ...RATE_METRICS] as const;
type CountMetric = (typeof COUNT_METRICS)[number];
type Metric = (typeof ALL_METRICS)[number];
const DIMENSIONS = ["period", "domain", "email", "broadcast"] as const;
type Dimension = (typeof DIMENSIONS)[number];
const GRANULARITIES = ["hourly", "daily", "weekly", "monthly"] as const;

const invalid = (m: string) => new ApiError(422, "validation_error", m);
const ev = (type: string, extra = "") => `EXISTS (SELECT 1 FROM email_events x WHERE x.email_id = e.id AND x.type = '${type}'${extra})`;
const bounceType = (t: string) => ev("email.bounced", ` AND json_extract(x.data, '$.bounce.type') = '${t}'`);

const COUNT_SQL: Record<CountMetric, string> = {
  received: "COUNT(*)",
  sent: "SUM(e.sent_at IS NOT NULL)",
  delivered: `SUM(${ev("email.delivered")})`,
  delivery_delayed: `SUM(${ev("email.delivery_delayed")})`,
  failed: "SUM(e.status = 'failed')",
  suppressed: "SUM(e.status = 'suppressed')",
  bounced: `SUM(${ev("email.bounced")})`,
  bounced_transient: `SUM(${bounceType("Transient")})`,
  bounced_permanent: `SUM(${bounceType("Permanent")})`,
  bounced_undetermined: `SUM(${ev("email.bounced", " AND COALESCE(json_extract(x.data, '$.bounce.type'), '') NOT IN ('Transient', 'Permanent')")})`,
  opened: "SUM((SELECT COUNT(*) FROM email_events x WHERE x.email_id = e.id AND x.type = 'email.opened'))",
  unique_opened: "SUM(e.opened_at IS NOT NULL)",
  clicked: "SUM((SELECT COUNT(*) FROM email_events x WHERE x.email_id = e.id AND x.type = 'email.clicked'))",
  unique_clicked: "SUM(e.clicked_at IS NOT NULL)",
  complained: `SUM(${ev("email.complained")})`,
  unsubscribed: `SUM(e.broadcast_id IS NOT NULL AND e.sent_at IS NOT NULL AND EXISTS (SELECT 1 FROM contacts ct
      WHERE ct.email = lower(json_extract(e.to_addrs, '$[0]')) AND ct.unsubscribed = 1 AND COALESCE(ct.unsubscribed_at, ct.updated_at) >= e.sent_at))`,
};

const DOMAIN_SQL = "lower(rtrim(substr(e.from_addr, instr(e.from_addr, '@') + 1), '> '))";

function parseDate(v: string | undefined, end: boolean): string | null {
  if (!v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return end ? new Date(Date.parse(`${v}T00:00:00Z`) + 86_400_000).toISOString() : `${v}T00:00:00.000Z`;
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw invalid(`${end ? "end_date" : "start_date"} must be a date (YYYY-MM-DD) or ISO 8601`);
  return new Date(t).toISOString();
}

function offsetMinutes(tz: string, at: Date): number {
  try {
    const f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
    const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second));
    return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
  } catch {
    throw invalid(`timezone "${tz}" is not a valid IANA time zone`);
  }
}

/** `metrics=a&metrics=b`, `metrics[]=a`, or `metrics=a,b`. */
function listParam(all: (k: string) => string[], key: string): string[] {
  return [...all(key), ...all(`${key}[]`)].flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);
}

const round = (n: number) => Math.round(n * 100) / 100;
const pct = (num: number, den: number) => (den > 0 ? round((num / den) * 100) : 0);

function withRates(counts: Record<CountMetric, number>, metrics: Metric[]): Record<string, number> {
  const rates: Record<(typeof RATE_METRICS)[number], number> = {
    delivery_rate: pct(counts.delivered, counts.sent),
    open_rate: pct(counts.unique_opened, counts.delivered),
    click_rate: pct(counts.unique_clicked, counts.delivered),
    bounce_rate: pct(counts.bounced, counts.sent),
    complaint_rate: pct(counts.complained, counts.delivered),
    unsubscribe_rate: pct(counts.unsubscribed, counts.delivered),
  };
  const all: Record<string, number> = { ...counts, ...rates };
  return Object.fromEntries(metrics.map((m) => [m, all[m] ?? 0]));
}

export async function emailMetrics(env: Env, q: (k: string) => string | undefined, all: (k: string) => string[]) {
  const endIso = parseDate(q("end_date"), true) ?? new Date().toISOString();
  const startIso = parseDate(q("start_date"), false) ?? new Date(Date.parse(endIso) - 30 * 86_400_000).toISOString();
  if (startIso >= endIso) throw invalid("start_date must be before end_date");

  const granularity = (q("granularity") ?? "daily") as (typeof GRANULARITIES)[number];
  if (!GRANULARITIES.includes(granularity)) throw invalid(`granularity must be one of ${GRANULARITIES.join(", ")}`);
  const timezone = q("timezone") || "UTC";
  const off = offsetMinutes(timezone, new Date(startIso));

  const metricsIn = listParam(all, "metrics");
  const bad = metricsIn.filter((m) => !(ALL_METRICS as readonly string[]).includes(m));
  if (bad.length) throw invalid(`Unknown metric: ${bad.join(", ")}`);
  const metrics = (metricsIn.length ? metricsIn : [...ALL_METRICS]) as Metric[];

  const dimsIn = listParam(all, "dimensions");
  const badDim = dimsIn.filter((d) => !(DIMENSIONS as readonly string[]).includes(d));
  if (badDim.length) throw invalid(`dimensions must be from ${DIMENSIONS.join(", ")}`);
  const dims = (dimsIn.length ? [...new Set(dimsIn)] : ["period"]) as Dimension[];
  if (dims.includes("email") && dims.includes("broadcast")) throw invalid("The email and broadcast dimensions can't be combined");

  const where = ["e.created_at >= ?", "e.created_at < ?"];
  const args: unknown[] = [startIso, endIso];
  const inFilter = (key: string, sql: string) => {
    const ids = listParam(all, key);
    if (!ids.length) return;
    if (ids.length > 100) throw invalid(`${key} accepts at most 100 values`);
    where.push(`${sql} IN (${ids.map(() => "?").join(",")})`);
    args.push(...ids);
  };
  inFilter("email_id", "e.id");
  inFilter("broadcast_id", "e.broadcast_id");
  inFilter("domain_id", `(SELECT d.id FROM domains d WHERE lower(d.name) = ${DOMAIN_SQL})`);

  const local = `datetime(e.created_at, '${off >= 0 ? "+" : ""}${off} minutes')`;
  const periodSql = {
    hourly: `strftime('%Y-%m-%dT%H:00:00', ${local})`,
    daily: `date(${local})`,
    weekly: `date(${local}, '-6 days', 'weekday 1')`,
    monthly: `strftime('%Y-%m-01', ${local})`,
  }[granularity];

  const select: string[] = [];
  const group: string[] = [];
  if (dims.includes("period")) {
    select.push(`${periodSql} AS period`);
    group.push("period");
  }
  if (dims.includes("domain")) {
    select.push(`${DOMAIN_SQL} AS domain_name`, `(SELECT d.id FROM domains d WHERE lower(d.name) = ${DOMAIN_SQL}) AS domain_id`);
    group.push("domain_name");
  }
  if (dims.includes("email")) {
    select.push("e.id AS email_id");
    group.push("e.id");
  }
  if (dims.includes("broadcast")) {
    select.push("e.broadcast_id AS broadcast_id", "(SELECT b.name FROM broadcasts b WHERE b.id = e.broadcast_id) AS broadcast_name");
    group.push("e.broadcast_id");
  }
  for (const m of COUNT_METRICS) select.push(`COALESCE(${COUNT_SQL[m]}, 0) AS ${m}`);

  const sql = `SELECT ${select.join(", ")} FROM emails e WHERE ${where.join(" AND ")}${group.length ? ` GROUP BY ${group.join(", ")} ORDER BY ${group.join(", ")}` : ""}`;
  const { results } = await env.DB.prepare(sql).bind(...args).all<Record<string, unknown>>();

  const totals = Object.fromEntries(COUNT_METRICS.map((m) => [m, 0])) as Record<CountMetric, number>;
  const data = results.map((r) => {
    const counts = Object.fromEntries(COUNT_METRICS.map((m) => [m, Number(r[m] ?? 0)])) as Record<CountMetric, number>;
    for (const m of COUNT_METRICS) totals[m] += counts[m];
    return {
      ...(dims.includes("period") ? { period: r.period } : {}),
      ...(dims.includes("domain") ? { domain_id: r.domain_id ?? null, domain_name: r.domain_name ?? null } : {}),
      ...(dims.includes("email") ? { email_id: r.email_id } : {}),
      ...(dims.includes("broadcast") ? { broadcast_id: r.broadcast_id ?? null, broadcast_name: r.broadcast_name ?? null } : {}),
      ...withRates(counts, metrics),
    };
  });

  return {
    object: "metrics",
    start_date: startIso,
    end_date: endIso,
    timezone,
    granularity,
    metrics,
    dimensions: dims,
    totals: withRates(totals, metrics),
    data,
  };
}
