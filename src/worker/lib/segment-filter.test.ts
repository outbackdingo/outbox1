/* Segment filter compiler (pure) + behaviour against real SQLite (node:sqlite).
   Run: node --experimental-strip-types --test src/worker/lib/segment-filter.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const F = await import("./segment-filter.ts");
const rule = (field: string, op: string, value?: string | number, key?: string) => ({ field, op, ...(value === undefined ? {} : { value }), ...(key ? { key } : {}) });
const ok = (raw: unknown) => {
  const r = F.parseSegmentFilter(raw);
  assert.equal(r.ok, true, JSON.stringify(r));
  return (r as { ok: true; filter: import("./segment-filter.ts").SegmentFilter }).filter;
};
const err = (raw: unknown) => {
  const r = F.parseSegmentFilter(raw);
  assert.equal(r.ok, false, "expected a validation error");
  return (r as { ok: false; error: string }).error;
};

/* ---------- validation ---------- */

test("valid filters normalize values to strings and drop unused values", () => {
  const f = ok({ match: "all", rules: [rule("email", "contains", "@example.com"), rule("property", "equals", 5, "seats"), rule("first_name", "is_set", "ignored")] });
  assert.deepEqual(f.rules[1], { field: "property", op: "equals", value: "5", key: "seats" });
  assert.deepEqual(f.rules[2], { field: "first_name", op: "is_set" });
});

test("rejects bad shapes", () => {
  assert.match(err(null), /./);
  assert.match(err({}), /match/);
  assert.match(err({ match: "none", rules: [rule("email", "equals", "a")] }), /match/);
  assert.match(err({ match: "all", rules: [] }), /at least one/i);
  assert.match(err({ match: "all", rules: [rule("email", "equals", "a")], extra: 1 }), /./);
  assert.match(err({ match: "all", rules: [{ ...rule("email", "equals", "a"), sql: "1=1" }] }), /./);
});

test("caps rules at 20", () => {
  const rules = (n: number) => Array.from({ length: n }, (_, i) => rule("email", "contains", `a${i}`));
  ok({ match: "any", rules: rules(20) });
  assert.match(err({ match: "any", rules: rules(21) }), /20/);
});

test("field and op combinations are checked against the allowlist", () => {
  assert.match(err({ match: "all", rules: [rule("password", "equals", "x")] }), /field/);
  assert.match(err({ match: "all", rules: [rule("email", "before", "2026-01-01")] }), /not valid/);
  assert.match(err({ match: "all", rules: [rule("created_at", "equals", "2026-01-01")] }), /not valid/);
  assert.match(err({ match: "all", rules: [rule("status", "contains", "sub")] }), /not valid/);
  assert.match(err({ match: "all", rules: [rule("topic", "equals", "t1")] }), /not valid/);
  assert.match(err({ match: "all", rules: [rule("email", "in_topic", "t1")] }), /not valid/);
});

test("values: required, bounded, and type-specific", () => {
  assert.match(err({ match: "all", rules: [rule("email", "equals")] }), /required/);
  assert.match(err({ match: "all", rules: [rule("email", "equals", "  ")] }), /required/);
  assert.match(err({ match: "all", rules: [rule("email", "contains", "x".repeat(201))] }), /200/);
  assert.match(err({ match: "all", rules: [rule("created_at", "before", "yesterday")] }), /date/);
  assert.match(err({ match: "all", rules: [rule("created_at", "before", "2026-02-30")] }), /date/);
  assert.match(err({ match: "all", rules: [rule("status", "equals", "active")] }), /one of/);
  assert.match(err({ match: "all", rules: [rule("topic", "in_topic")] }), /required/);
  ok({ match: "all", rules: [rule("email", "is_not_set")] });
});

test("property rules need a safe key; other fields reject a key", () => {
  assert.match(err({ match: "all", rules: [rule("property", "equals", "x")] }), /key/);
  assert.match(err({ match: "all", rules: [rule("property", "equals", "x", "a.b")] }), /key/);
  assert.match(err({ match: "all", rules: [rule("property", "equals", "x", "a') OR 1=1 --")] }), /key/);
  assert.match(err({ match: "all", rules: [rule("property", "equals", "x", "k".repeat(51))] }), /key/);
  assert.match(err({ match: "all", rules: [rule("email", "equals", "x", "plan")] }), /key/);
  ok({ match: "all", rules: [rule("property", "equals", "pro", "Plan_2")] });
});

test("parseStoredFilter ignores null, junk and legacy values", () => {
  assert.equal(F.parseStoredFilter(null), null);
  assert.equal(F.parseStoredFilter(""), null);
  assert.equal(F.parseStoredFilter("not json"), null);
  assert.equal(F.parseStoredFilter("{}"), null);
  assert.equal(F.parseStoredFilter('{"tag":"vip"}'), null);
  assert.deepEqual(F.parseStoredFilter(JSON.stringify({ match: "any", rules: [rule("email", "equals", "a@b.co")] }))?.match, "any");
});

test("parseFilterDate", () => {
  assert.deepEqual(F.parseFilterDate("2026-03-01"), { iso: "2026-03-01T00:00:00.000Z", dayOnly: true });
  assert.deepEqual(F.parseFilterDate("2026-03-01T10:30:00Z"), { iso: "2026-03-01T10:30:00.000Z", dayOnly: false });
  assert.deepEqual(F.parseFilterDate("2026-03-01 10:30"), { iso: "2026-03-01T10:30:00.000Z", dayOnly: false });
  assert.equal(F.parseFilterDate("2026-13-01"), null);
  assert.equal(F.parseFilterDate("03/01/2026"), null);
});

/* ---------- compilation ---------- */

test("every value is a bound parameter; the SQL never contains user text", () => {
  const evil = "x'); DROP TABLE contacts; --";
  const f = ok({
    match: "all",
    rules: [rule("email", "equals", evil), rule("first_name", "contains", evil), rule("property", "starts_with", evil, "plan"), rule("status", "equals", "bounced"), rule("topic", "in_topic", evil)],
  });
  const c = F.compileFilter(f);
  assert.ok(!c.sql.includes("DROP"), c.sql);
  assert.ok(!c.sql.includes("plan"), "property key must be bound, not inlined");
  assert.equal((c.sql.match(/\?/g) ?? []).length, c.args.length);
  assert.ok(c.args.includes("$.plan"));
  assert.ok(c.args.filter((a) => a === evil).length >= 4); // email eq + topic x3 (contains/starts_with are wrapped in %)
});

test("match all joins with AND, any with OR, and the whole thing is parenthesized", () => {
  const rules = [rule("email", "contains", "a"), rule("last_name", "is_set")];
  assert.match(F.compileFilter(ok({ match: "all", rules })).sql, /^\(\(.*\) AND \(.*\)\)$/s);
  assert.match(F.compileFilter(ok({ match: "any", rules })).sql, /^\(\(.*\) OR \(.*\)\)$/s);
});

test("LIKE wildcards in values are escaped", () => {
  const c = F.compileFilter(ok({ match: "all", rules: [rule("email", "contains", "50%_off\\")] }));
  assert.deepEqual(c.args, ["%50\\%\\_off\\\\%"]);
  assert.match(c.sql, /ESCAPE/);
});

test("created_at after a whole day starts the next day; after a timestamp is strict", () => {
  assert.deepEqual(F.compileFilter(ok({ match: "all", rules: [rule("created_at", "after", "2026-01-31")] })).args, ["2026-02-01T00:00:00.000Z"]);
  assert.deepEqual(F.compileFilter(ok({ match: "all", rules: [rule("created_at", "after", "2026-01-31T12:00:00Z")] })).args, ["2026-01-31T12:00:00.000Z"]);
  assert.deepEqual(F.compileFilter(ok({ match: "all", rules: [rule("created_at", "before", "2026-01-31")] })).args, ["2026-01-31T00:00:00.000Z"]);
});

test("worst case stays under D1's 100 bound parameters", () => {
  const f = ok({ match: "any", rules: Array.from({ length: 20 }, (_, i) => rule(i % 2 ? "topic" : "property", i % 2 ? "in_topic" : "equals", "v", i % 2 ? undefined : "k")) });
  assert.ok(F.compileFilter(f).args.length <= 60);
});

test("alias must be a plain identifier", () => {
  const f = ok({ match: "all", rules: [rule("email", "equals", "a@b.co")] });
  assert.throws(() => F.compileFilter(f, "c; DROP TABLE x"));
  assert.match(F.compileFilter(f, "ct2").sql, /ct2\.email/);
});

test("segmentMemberQuery: static segments look up contact_segments, dynamic ones compile the filter", () => {
  const s = F.segmentMemberQuery({ id: "seg1", filter: null });
  assert.match(s.sql, /contact_segments/);
  assert.deepEqual(s.args, ["seg1"]);
  const d = F.segmentMemberQuery({ id: "seg2", filter: JSON.stringify({ match: "all", rules: [rule("email", "ends_with", "@example.com")] }) });
  assert.doesNotMatch(d.sql, /contact_segments/);
  assert.deepEqual(d.args, ["%@example.com"]);
  // an unusable stored filter falls back to static membership (never "everyone")
  assert.match(F.segmentMemberQuery({ id: "seg3", filter: '{"bogus":true}' }).sql, /contact_segments/);
});

/* ---------- behaviour on real SQLite ---------- */

function seed() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE contacts (id TEXT PRIMARY KEY, email TEXT UNIQUE, first_name TEXT, last_name TEXT, unsubscribed INTEGER NOT NULL DEFAULT 0, properties TEXT, created_at TEXT NOT NULL);
    CREATE TABLE suppressions (email TEXT PRIMARY KEY, origin TEXT);
    CREATE TABLE topics (id TEXT PRIMARY KEY, default_subscription TEXT);
    CREATE TABLE contact_topics (contact_id TEXT, topic_id TEXT, subscription TEXT);
    CREATE TABLE contact_segments (contact_id TEXT, segment_id TEXT);
  `);
  const ins = db.prepare("INSERT INTO contacts VALUES (?,?,?,?,?,?,?)");
  ins.run("1", "ada@example.com", "Ada", "Lovelace", 0, '{"plan":"pro","seats":5}', "2026-01-10T09:00:00.000Z");
  ins.run("2", "bob@example.com", "Bob", null, 0, '{"plan":"free"}', "2026-02-01T00:00:00.000Z");
  ins.run("3", "cy@other.org", "", "Stone", 1, null, "2026-03-05T12:00:00.000Z");
  ins.run("4", "dee@example.com", null, null, 0, "not json", "2026-03-20T12:00:00.000Z");
  ins.run("5", "50%_off@example.com", "Pct", "X", 0, '{"plan":"PRO"}', "2026-04-01T00:00:00.000Z");
  db.exec(`INSERT INTO suppressions VALUES ('bob@example.com','bounce'), ('dee@example.com','complaint');
    INSERT INTO topics VALUES ('news','opt_in'), ('beta','opt_out');
    INSERT INTO contact_topics VALUES ('1','news','opt_out'), ('2','beta','opt_in'), ('3','beta','opt_out');
    INSERT INTO contact_segments VALUES ('1','static'), ('3','static');`);
  return db;
}
const db = seed();
const match = (m: "all" | "any", ...rules: ReturnType<typeof rule>[]) => {
  const c = F.compileFilter(ok({ match: m, rules }));
  return (db.prepare(`SELECT c.id FROM contacts c WHERE ${c.sql} ORDER BY c.id`).all(...(c.args as never[])) as { id: string }[]).map((r) => r.id);
};

test("text rules on email and names (case-insensitive)", () => {
  assert.deepEqual(match("all", rule("email", "ends_with", "@EXAMPLE.com")), ["1", "2", "4", "5"]);
  assert.deepEqual(match("all", rule("email", "equals", "ADA@example.com")), ["1"]);
  assert.deepEqual(match("all", rule("email", "not_equals", "ada@example.com"), rule("email", "starts_with", "b")), ["2"]);
  assert.deepEqual(match("all", rule("email", "contains", "other")), ["3"]);
  assert.deepEqual(match("all", rule("email", "not_contains", "example")), ["3"]);
  assert.deepEqual(match("all", rule("email", "contains", "%")), ["5"]); // literal %, not a wildcard
  assert.deepEqual(match("all", rule("email", "contains", "_off")), ["5"]);
});

test("is_set / is_not_set treat null and empty the same", () => {
  assert.deepEqual(match("all", rule("first_name", "is_set")), ["1", "2", "5"]);
  assert.deepEqual(match("all", rule("first_name", "is_not_set")), ["3", "4"]);
  assert.deepEqual(match("all", rule("last_name", "is_not_set")), ["2", "4"]);
});

test("not_equals includes contacts with no value", () => {
  assert.deepEqual(match("all", rule("first_name", "not_equals", "Ada")), ["2", "3", "4", "5"]);
});

test("any vs all", () => {
  assert.deepEqual(match("any", rule("first_name", "equals", "Ada"), rule("last_name", "equals", "Stone")), ["1", "3"]);
  assert.deepEqual(match("all", rule("first_name", "equals", "Ada"), rule("last_name", "equals", "Stone")), []);
});

test("custom properties: strings, numbers, missing, malformed JSON, case", () => {
  assert.deepEqual(match("all", rule("property", "equals", "pro", "plan")), ["1", "5"]);
  assert.deepEqual(match("all", rule("property", "equals", "5", "seats")), ["1"]);
  assert.deepEqual(match("all", rule("property", "is_set", undefined, "seats")), ["1"]);
  assert.deepEqual(match("all", rule("property", "is_not_set", undefined, "seats")), ["2", "3", "4", "5"]);
  assert.deepEqual(match("all", rule("property", "not_equals", "pro", "plan")), ["2", "3", "4"]);
  assert.deepEqual(match("all", rule("property", "starts_with", "fr", "plan")), ["2"]);
});

test("a hostile property key can't reach SQL (rejected) and a hostile value is inert", () => {
  assert.match(err({ match: "all", rules: [rule("property", "equals", "x", "plan') OR 1=1 --")] }), /key/);
  assert.deepEqual(match("all", rule("property", "equals", "' OR 1=1 --", "plan")), []);
});

test("created_at before/after", () => {
  assert.deepEqual(match("all", rule("created_at", "before", "2026-02-01")), ["1"]);
  assert.deepEqual(match("all", rule("created_at", "after", "2026-03-05")), ["4", "5"]); // whole day: from 03-06
  assert.deepEqual(match("all", rule("created_at", "after", "2026-03-05T11:00:00Z")), ["3", "4", "5"]);
  assert.deepEqual(match("all", rule("created_at", "after", "2026-01-31"), rule("created_at", "before", "2026-03-06")), ["2", "3"]);
});

test("status", () => {
  assert.deepEqual(match("all", rule("status", "equals", "subscribed")), ["1", "5"]);
  assert.deepEqual(match("all", rule("status", "equals", "unsubscribed")), ["3"]);
  assert.deepEqual(match("all", rule("status", "equals", "bounced")), ["2"]);
  assert.deepEqual(match("all", rule("status", "equals", "complained")), ["4"]);
  assert.deepEqual(match("all", rule("status", "equals", "suppressed")), ["2", "4"]);
  assert.deepEqual(match("all", rule("status", "not_equals", "subscribed")), ["2", "3", "4"]);
});

test("topic membership follows the topic's default subscription", () => {
  // news is opt_in: everyone except explicit opt-outs
  assert.deepEqual(match("all", rule("topic", "in_topic", "news")), ["2", "3", "4", "5"]);
  assert.deepEqual(match("all", rule("topic", "not_in_topic", "news")), ["1"]);
  // beta is opt_out: only explicit opt-ins
  assert.deepEqual(match("all", rule("topic", "in_topic", "beta")), ["2"]);
  assert.deepEqual(match("all", rule("topic", "not_in_topic", "beta")), ["1", "3", "4", "5"]);
  // unknown topic: nobody is in it
  assert.deepEqual(match("all", rule("topic", "in_topic", "nope")), []);
});

test("combined: subscribed example.com contacts on the pro plan", () => {
  assert.deepEqual(match("all", rule("email", "ends_with", "@example.com"), rule("status", "equals", "subscribed"), rule("property", "equals", "pro", "plan")), ["1", "5"]);
});

test("segmentMemberQuery on SQLite: static and dynamic agree with their definitions", () => {
  const run = (seg: { id: string; filter: string | null }) => {
    const m = F.segmentMemberQuery(seg);
    return (db.prepare(`SELECT c.id FROM contacts c WHERE ${m.sql} ORDER BY c.id`).all(...(m.args as never[])) as { id: string }[]).map((r) => r.id);
  };
  assert.deepEqual(run({ id: "static", filter: null }), ["1", "3"]);
  assert.deepEqual(run({ id: "empty", filter: null }), []);
  assert.deepEqual(run({ id: "static", filter: JSON.stringify({ match: "all", rules: [rule("email", "equals", "bob@example.com")] }) }), ["2"]); // filter wins over stored rows
});
