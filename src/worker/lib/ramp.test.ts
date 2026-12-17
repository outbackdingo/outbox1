/* Ramp projection tests (pure). Run: node --experimental-strip-types --test src/worker/lib/ramp.test.ts
   Same resolve hook as safety.test.ts (extensionless imports, ../errors stub). */
import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "../errors") {
      const src = "export class ApiError extends Error { constructor(status, name, message) { super(message); this.status = status; this.name = name; } }";
      return { url: `data:text/javascript,${encodeURIComponent(src)}`, shortCircuit: true };
    }
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      try { return nextResolve(`${specifier}.ts`, context); } catch { /* fall through */ }
    }
    return nextResolve(specifier, context);
  },
});

const { projectRamp } = await import("./ramp");
const sched = { mode: "schedule" as const, schedule: [30, 60, "rest" as const] };
const win = { window_start: "09:00", window_end: "18:00", pacing_seconds: 5 };
const dates = (p: { days: { date: string }[] }) => p.days.map((d) => d.date);

test("gap 30 h: D2 starts mid-window the next date, not two dates later (the cron's nextSendTime)", () => {
  // D1 of 30 at 1 per 5 s (12/min) from 09:00 closes ~09:04; +30 h = Dec 11 15:04, inside the window.
  // D2 of 60 closes ~15:10; +30 h = Dec 12 21:10, after the window → Dec 13 09:00.
  const p = projectRamp(180, sched, "2026-12-10T09:00:00Z", "UTC", undefined, { dayGapHours: 30, timing: win });
  assert.deepEqual(dates(p), ["2026-12-10", "2026-12-11", "2026-12-13"]);
  assert.equal(p.reached_all_on, "2026-12-13");
});

test("gap 48 h lands two dates later; gap 8 and 0 land on the next date", () => {
  assert.deepEqual(dates(projectRamp(180, sched, "2026-12-10T09:00:00Z", "UTC", undefined, { dayGapHours: 48, timing: win })), ["2026-12-10", "2026-12-12", "2026-12-14"]);
  assert.deepEqual(dates(projectRamp(180, sched, "2026-12-10T09:00:00Z", "UTC", undefined, { dayGapHours: 8, timing: win })), ["2026-12-10", "2026-12-11", "2026-12-12"]);
  assert.deepEqual(dates(projectRamp(180, sched, "2026-12-10T09:00:00Z", "UTC", undefined, { dayGapHours: 0, timing: win })), ["2026-12-10", "2026-12-11", "2026-12-12"]);
});

test("gap 40 h from a late finish: past the window end it waits for the next opening", () => {
  // D1 starts 17:00; closes ~17:04; +40 h = Dec 12 09:04 → in window on Dec 12.
  assert.deepEqual(dates(projectRamp(90, { mode: "schedule", schedule: [30, "rest"] }, "2026-12-10T17:00:00Z", "UTC", undefined, { dayGapHours: 40, timing: win })), ["2026-12-10", "2026-12-12"]);
  // gap 46 h: Dec 12 15:04 → still Dec 12.  gap 47 h from 17:30 start: Dec 12 16:35 → Dec 12.
  // gap 25 h from 17:00: Dec 11 18:04 is after the window → Dec 12 09:00.
  assert.deepEqual(dates(projectRamp(90, { mode: "schedule", schedule: [30, "rest"] }, "2026-12-10T17:00:00Z", "UTC", undefined, { dayGapHours: 25, timing: win })), ["2026-12-10", "2026-12-12"]);
});

test("a day that does not fit its window spills, pushing the next day", () => {
  // 600 at 1 per 60 s = 600 min = 10 h > 9 h window: D1 closes Dec 11 ~10:01, so D2 starts Dec 12.
  const p = projectRamp(700, { mode: "schedule", schedule: [600, "rest"] }, "2026-12-10T09:00:00Z", "UTC", undefined, { dayGapHours: 8, timing: { ...win, pacing_seconds: 60 } });
  assert.deepEqual(dates(p), ["2026-12-10", "2026-12-12"]);
});

test("§7 volumes unchanged", () => {
  assert.deepEqual(projectRamp(533, { mode: "schedule", schedule: [50, 150, "rest"] }).days.map((d) => d.planned), [50, 150, 333]);
  assert.deepEqual(projectRamp(533, { mode: "schedule", schedule: [50, 150] }).days.map((d) => d.planned), [50, 150, 150, 150, 33]);
});

test("no send window: day 2 starts exactly when the gap has elapsed, not at the next midnight", () => {
  const s2 = { mode: "schedule" as const, schedule: [50, "rest" as const] };
  // 50 at 1 per 15 s = 4 per min -> 13 min; D1 starts 14:00 closes ~14:13; +8 h = 22:13 the same date.
  const p = projectRamp(100, s2, "2026-12-10T14:00:00Z", "UTC", undefined, { dayGapHours: 8 });
  assert.deepEqual(dates(p), ["2026-12-10", "2026-12-10"]);
  // +10 h from 14:13 = 00:13 next date.
  assert.deepEqual(dates(projectRamp(100, s2, "2026-12-10T14:00:00Z", "UTC", undefined, { dayGapHours: 10 })), ["2026-12-10", "2026-12-11"]);
  // A real window keeps the later-date rule: 8 h gap from 09:04 is 17:04 (in window) but still lands on Dec 11.
  assert.deepEqual(dates(projectRamp(100, s2, "2026-12-10T09:00:00Z", "UTC", undefined, { dayGapHours: 8, timing: win })), ["2026-12-10", "2026-12-11"]);
});

test("no send window and a 0 h gap keeps the later-date rule (days do not merge)", () => {
  const s2 = { mode: "schedule" as const, schedule: [50, "rest" as const] };
  assert.deepEqual(dates(projectRamp(100, s2, "2026-12-10T14:00:00Z", "UTC", undefined, { dayGapHours: 0 })), ["2026-12-10", "2026-12-11"]);
});
