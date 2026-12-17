/* Segment filters (dynamic segments). Pure: compiles a validated filter to a parameterized SQL condition.
 *
 * A segment whose `filter` is set is DYNAMIC: its members are exactly the contacts matching the filter, evaluated
 * when asked (segment contact list, counts, broadcast audience, eligibility and recipient snapshot). Its stored
 * `contact_segments` rows (if it had any before) are ignored, and adding/removing members by hand is refused (409).
 * A segment without a filter is static, as before.
 *
 * Filter shape:
 *   { "match": "all" | "any", "rules": [ { "field", "op", "value", "key"? } ] }   1 to 20 rules
 *
 *   field        ops                                                          value
 *   email        equals not_equals contains not_contains starts_with           text (case-insensitive)
 *   first_name   ends_with is_set is_not_set                                   (none for is_set / is_not_set)
 *   last_name
 *   property     same text ops; `key` = the contact property key               text (numbers compare as text)
 *   created_at   before | after                                                 YYYY-MM-DD or an ISO timestamp (UTC)
 *   status       equals | not_equals                                            subscribed unsubscribed bounced complained suppressed
 *   topic        in_topic | not_in_topic                                         topic id ("effectively subscribed", as the Contacts topic filter)
 *
 * SQL safety: field names come from a fixed allowlist and never from input text; every value (and property key,
 * as a JSON path) is a bound parameter. The only text in the SQL is built here.
 */
import { z } from "zod";

export const MAX_RULES = 20;
export const TEXT_FIELDS = ["email", "first_name", "last_name", "property"] as const;
export const TEXT_OPS = ["equals", "not_equals", "contains", "not_contains", "starts_with", "ends_with", "is_set", "is_not_set"] as const;
export const DATE_OPS = ["before", "after"] as const;
export const STATUS_OPS = ["equals", "not_equals"] as const;
export const TOPIC_OPS = ["in_topic", "not_in_topic"] as const;
export const STATUS_VALUES = ["subscribed", "unsubscribed", "bounced", "complained", "suppressed"] as const;
const PROPERTY_KEY_RE = /^[A-Za-z0-9_]{1,50}$/;
const NO_VALUE_OPS = new Set<string>(["is_set", "is_not_set"]);

export interface FilterRule {
  field: "email" | "first_name" | "last_name" | "property" | "created_at" | "status" | "topic";
  op: string;
  value?: string;
  key?: string;
}
export interface SegmentFilter {
  match: "all" | "any";
  rules: FilterRule[];
}

/** Whole-day dates ("2026-01-31") or full ISO timestamps; returns the normalized ISO bounds or null. */
export function parseFilterDate(raw: string): { iso: string; dayOnly: boolean } | null {
  const v = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const d = new Date(`${v}T00:00:00.000Z`);
    return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : { iso: d.toISOString(), dayOnly: true };
  }
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(v)) return null;
  const d = new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(v) ? v : `${v}Z`);
  return Number.isNaN(d.getTime()) ? null : { iso: d.toISOString(), dayOnly: false };
}

const ruleSchema = z
  .object({
    field: z.enum(["email", "first_name", "last_name", "property", "created_at", "status", "topic"]),
    op: z.string().min(1).max(20),
    value: z.union([z.string(), z.number()]).optional(),
    key: z.string().optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    const bad = (message: string, path: string) => ctx.addIssue({ code: "custom", message, path: [path] });
    const ops: readonly string[] = r.field === "created_at" ? DATE_OPS : r.field === "status" ? STATUS_OPS : r.field === "topic" ? TOPIC_OPS : TEXT_OPS;
    if (!ops.includes(r.op)) return bad(`\`${r.op}\` is not valid for \`${r.field}\`. Use one of: ${ops.join(", ")}`, "op");
    if (r.field === "property") {
      if (!r.key || !PROPERTY_KEY_RE.test(r.key)) return bad("`key` must be a contact property key (letters, digits, underscore; up to 50)", "key");
    } else if (r.key !== undefined) return bad("`key` is only used with the `property` field", "key");
    if (NO_VALUE_OPS.has(r.op)) return;
    const v = r.value === undefined ? "" : String(r.value);
    if (v.trim() === "") return bad("`value` is required", "value");
    if (v.length > 200) return bad("`value` is limited to 200 characters", "value");
    if (r.field === "created_at" && !parseFilterDate(v)) bad("`value` must be a date like 2026-01-31 or an ISO timestamp", "value");
    if (r.field === "status" && !(STATUS_VALUES as readonly string[]).includes(v)) bad(`\`value\` must be one of: ${STATUS_VALUES.join(", ")}`, "value");
  });

export const segmentFilterSchema = z
  .object({ match: z.enum(["all", "any"]), rules: z.array(ruleSchema).min(1, "Add at least one rule").max(MAX_RULES, `At most ${MAX_RULES} rules`) })
  .strict();

/** Normalizes numbers to strings and drops an unused `value`. Returns the issue text on failure. */
export function parseSegmentFilter(raw: unknown): { ok: true; filter: SegmentFilter } | { ok: false; error: string } {
  const r = segmentFilterSchema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0]!;
    return { ok: false, error: `${i.path.length ? `\`${i.path.join(".")}\`: ` : ""}${i.message}` };
  }
  return {
    ok: true,
    filter: {
      match: r.data.match,
      rules: r.data.rules.map((x) => ({
        field: x.field,
        op: x.op,
        ...(NO_VALUE_OPS.has(x.op) || x.value === undefined ? {} : { value: String(x.value).trim() }),
        ...(x.key ? { key: x.key } : {}),
      })),
    },
  };
}

/** The stored `segments.filter` text → a usable filter, or null (static segment, or a legacy/invalid value that is ignored). */
export function parseStoredFilter(stored: string | null | undefined): SegmentFilter | null {
  if (!stored) return null;
  try {
    const r = parseSegmentFilter(JSON.parse(stored));
    return r.ok ? r.filter : null;
  } catch {
    return null;
  }
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

export interface Compiled {
  sql: string;
  args: unknown[];
}

function compileRule(r: FilterRule, a: string): Compiled {
  const v = r.value ?? "";
  switch (r.field) {
    case "email":
    case "first_name":
    case "last_name":
    case "property": {
      const col =
        r.field === "email" ? { sql: `${a}.email`, args: [] as unknown[] }
        : r.field === "property"
          // Malformed JSON never errors the whole query; a missing key is '' (so not_equals / is_not_set include it).
          ? { sql: `COALESCE(CAST(CASE WHEN json_valid(${a}.properties) THEN json_extract(${a}.properties, ?) END AS TEXT), '')`, args: [`$.${r.key}`] }
          : { sql: `COALESCE(${a}.${r.field}, '')`, args: [] };
      const lit = (op: string, val: string): Compiled => ({ sql: `${col.sql} ${op}`, args: [...col.args, val] });
      switch (r.op) {
        case "equals": return lit("= ? COLLATE NOCASE", v);
        case "not_equals": return lit("<> ? COLLATE NOCASE", v);
        case "contains": return lit("LIKE ? ESCAPE '\\'", `%${likeEscape(v)}%`);
        case "not_contains": return lit("NOT LIKE ? ESCAPE '\\'", `%${likeEscape(v)}%`);
        case "starts_with": return lit("LIKE ? ESCAPE '\\'", `${likeEscape(v)}%`);
        case "ends_with": return lit("LIKE ? ESCAPE '\\'", `%${likeEscape(v)}`);
        case "is_set": return { sql: `TRIM(${col.sql}) <> ''`, args: col.args };
        case "is_not_set": return { sql: `TRIM(${col.sql}) = ''`, args: col.args };
      }
      break;
    }
    case "created_at": {
      const d = parseFilterDate(v)!;
      if (r.op === "before") return { sql: `${a}.created_at < ?`, args: [d.iso] };
      // "after 2026-01-31" means from the next day on; "after <timestamp>" means strictly later.
      if (d.dayOnly) return { sql: `${a}.created_at >= ?`, args: [new Date(Date.parse(d.iso) + 86_400_000).toISOString()] };
      return { sql: `${a}.created_at > ?`, args: [d.iso] };
    }
    case "status": {
      const base: Compiled =
        v === "subscribed" ? { sql: `(${a}.unsubscribed = 0 AND NOT EXISTS (SELECT 1 FROM suppressions fs WHERE fs.email = ${a}.email))`, args: [] }
        : v === "unsubscribed" ? { sql: `${a}.unsubscribed = 1`, args: [] }
        : v === "suppressed" ? { sql: `EXISTS (SELECT 1 FROM suppressions fs WHERE fs.email = ${a}.email)`, args: [] }
        : { sql: `EXISTS (SELECT 1 FROM suppressions fs WHERE fs.email = ${a}.email AND fs.origin = ?)`, args: [v === "bounced" ? "bounce" : "complaint"] };
      return r.op === "not_equals" ? { sql: `NOT (${base.sql})`, args: base.args } : base;
    }
    case "topic": {
      // Effectively subscribed, same rule as the Contacts topic filter: opt_in topics = not opted out, opt_out = explicitly opted in.
      const inTopic = `(CASE (SELECT default_subscription FROM topics WHERE id = ?)
        WHEN 'opt_in' THEN NOT EXISTS (SELECT 1 FROM contact_topics fct WHERE fct.contact_id = ${a}.id AND fct.topic_id = ? AND fct.subscription = 'opt_out')
        ELSE EXISTS (SELECT 1 FROM contact_topics fct WHERE fct.contact_id = ${a}.id AND fct.topic_id = ? AND fct.subscription = 'opt_in') END)`;
      return { sql: r.op === "not_in_topic" ? `NOT ${inTopic}` : inTopic, args: [v, v, v] };
    }
  }
  throw new Error(`Unhandled rule ${r.field}/${r.op}`); // unreachable for validated filters
}

/** A validated filter → `(cond AND|OR cond ...)` over contacts aliased `alias`, plus its bound args in order. */
export function compileFilter(filter: SegmentFilter, alias = "c"): Compiled {
  if (!/^[a-z][a-z0-9_]*$/i.test(alias)) throw new Error("Bad alias");
  const parts = filter.rules.map((r) => compileRule(r, alias));
  const glue = filter.match === "any" ? " OR " : " AND ";
  return { sql: `(${parts.map((p) => `(${p.sql})`).join(glue)})`, args: parts.flatMap((p) => p.args) };
}

/**
 * The membership condition for a segment, as a boolean SQL expression over `contacts <alias>` (use it in WHERE / ON).
 * Dynamic segment: the compiled filter. Static segment: a contact_segments lookup. One place so every audience
 * resolver (lists, counts, broadcast eligibility and snapshots) agrees.
 */
export function segmentMemberQuery(segment: { id: string; filter: string | null }, alias = "c"): Compiled {
  const f = parseStoredFilter(segment.filter);
  if (f) return compileFilter(f, alias);
  return {
    sql: `EXISTS (SELECT 1 FROM contact_segments mcs WHERE mcs.contact_id = ${alias}.id AND mcs.segment_id = ?)`,
    args: [segment.id],
  };
}

/** Loads the segment's filter and returns its membership condition. An unknown id yields a static (empty) lookup. */
export async function loadSegmentMember(db: D1Database, segmentId: string, alias = "c"): Promise<Compiled> {
  const row = await db.prepare("SELECT filter FROM segments WHERE id = ?").bind(segmentId).first<{ filter: string | null }>();
  return segmentMemberQuery({ id: segmentId, filter: row?.filter ?? null }, alias);
}

/** Membership in any of several segments (OR). A contact in two of them still counts once: callers query `contacts`. */
export async function loadSegmentsMember(db: D1Database, segmentIds: string[], alias = "c"): Promise<Compiled> {
  if (segmentIds.length === 1) return loadSegmentMember(db, segmentIds[0]!, alias);
  const parts = await Promise.all(segmentIds.map((id) => loadSegmentMember(db, id, alias)));
  return { sql: `(${parts.map((p) => `(${p.sql})`).join(" OR ")})`, args: parts.flatMap((p) => p.args) };
}

/** Count of contacts matching a filter, how many of them can receive broadcasts, and a few sample emails. */
export async function previewFilter(db: D1Database, filter: SegmentFilter, sample = 5): Promise<{ count: number; subscribed_count: number; sample: string[] }> {
  const m = compileFilter(filter);
  const [counts, rows] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT COUNT(*) AS n,
                COALESCE(SUM(CASE WHEN c.unsubscribed = 0 AND NOT EXISTS (SELECT 1 FROM suppressions x WHERE x.email = c.email) THEN 1 ELSE 0 END), 0) AS sub
           FROM contacts c WHERE ${m.sql}`,
      )
      .bind(...m.args),
    db.prepare(`SELECT c.email FROM contacts c WHERE ${m.sql} ORDER BY c.created_at DESC, c.id DESC LIMIT ?`).bind(...m.args, sample),
  ]);
  const c0 = counts!.results[0] as { n: number; sub: number } | undefined;
  return { count: c0?.n ?? 0, subscribed_count: c0?.sub ?? 0, sample: (rows!.results as { email: string }[]).map((r) => r.email) };
}
