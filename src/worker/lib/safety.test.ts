/* Safety-rule tests (pure, no Worker runtime). Run from the repo root:
     node --experimental-strip-types --test src/worker/lib/safety.test.ts
   (Node >= 22.6; Node 23.6+ strips types by default.) Excluded from the worker tsconfig (it uses Node APIs).
   The hook lets Node resolve the extensionless relative imports that wrangler and tsc use, and swaps
   ../errors (parameter properties, which strip-only mode can't run) for an equivalent stub. */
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

const { evaluateAll, unacknowledged, pendingHardStop, resolveSafety, BUILTIN_SAFETY } = await import("./safety");
type Input = Parameters<typeof evaluateAll>[0];

/** A healthy broadcast on Balanced (3% bounce, 0.07% complaint, min sample 20) with both first-event rules on. */
const base = (over: Partial<Input> = {}): Input => ({
  sent_count: 0, delivered_count: 0, bounced_count: 0, complained_count: 0, ramp_day: 0,
  max_bounce_rate: 0.03, max_complaint_rate: 0.0007, min_sample: 20,
  pause_on_complaint: 1, pause_on_bounce: 1,
  ...over,
});
const metrics = (b: Input) => evaluateAll(b).map((v) => v.metric);

test("first_bounce: off by toggle, on fires at the first hard bounce (below min sample)", () => {
  assert.deepEqual(metrics(base({ sent_count: 5, delivered_count: 4 })), []);
  const b = base({ sent_count: 5, delivered_count: 4, bounced_count: 1 });
  assert.deepEqual(metrics(b), ["first_bounce"]);
  const v = unacknowledged(evaluateAll(b), b, null);
  assert.equal(v?.metric, "first_bounce");
  assert.equal(v?.kind, "auto");
  assert.match(v!.reason, /First hard bounce/);
  assert.deepEqual(metrics({ ...b, pause_on_bounce: 0 }), []);
  assert.equal(unacknowledged(evaluateAll({ ...b, pause_on_bounce: false }), b, null), null);
});

test("first_bounce applies on any ramp day, not only day 1", () => {
  const b = base({ ramp_day: 3, sent_count: 400, delivered_count: 399, bounced_count: 1 });
  assert.deepEqual(metrics(b), ["first_bounce"]);
  assert.equal(unacknowledged(evaluateAll(b), b, null)?.metric, "first_bounce");
});

test("first_bounce after a resume: fires if the resume saw 0 bounces, never after one was acknowledged", () => {
  // Resumed after a complaint pause with no bounces yet: the first bounce still pauses.
  const b1 = base({ ramp_day: 1, sent_count: 60, delivered_count: 58, bounced_count: 1, complained_count: 1 });
  assert.equal(unacknowledged(evaluateAll(b1), b1, { bounced: 0, complained: 1 })?.metric, "first_bounce");
  // Resumed after the first-bounce pause (ack.bounced = 1): a second and third bounce don't re-pause while the rate is fine.
  const b2 = base({ ramp_day: 1, sent_count: 200, delivered_count: 197, bounced_count: 3 });
  assert.ok(metrics(b2).includes("first_bounce"));
  assert.equal(unacknowledged(evaluateAll(b2), b2, { bounced: 1, complained: 0 }), null);
  // Same counts, owner never resumed: it pauses.
  assert.equal(unacknowledged(evaluateAll(b2), b2, null)?.metric, "first_bounce");
});

test("after acknowledging a bounce, the rate threshold and the hard stop still pause", () => {
  // 2 of 41 settled = 4.9% > 3%: the rate rule wins over the acknowledged first bounce.
  const rate = base({ ramp_day: 2, sent_count: 41, delivered_count: 39, bounced_count: 2 });
  assert.deepEqual(metrics(rate), ["bounce", "first_bounce"]);
  assert.equal(unacknowledged(evaluateAll(rate), rate, { bounced: 1, complained: 0 })?.metric, "bounce");
  // Hard stop: 5 of 25 sent bounced (20% > 15%).
  const hard = base({ ramp_day: 2, sent_count: 25, delivered_count: 20, bounced_count: 5 });
  const v = unacknowledged(evaluateAll(hard), hard, { bounced: 1, complained: 0 });
  assert.equal(v?.kind, "hard_stop");
  assert.equal(v?.metric, "bounce");
  // A resume that confirmed the hard stop (RESUME + lower cap) and saw all 5: nothing pauses, even over the rate.
  assert.equal(unacknowledged(evaluateAll(hard), hard, { bounced: 5, complained: 0, hard_stop: true, bounce_seen: true }), null);
  // ...until one more bounce arrives.
  const hard6 = { ...hard, sent_count: 25, bounced_count: 6 };
  assert.equal(unacknowledged(evaluateAll(hard6), hard6, { bounced: 5, complained: 0, hard_stop: true, bounce_seen: true })?.kind, "hard_stop");
});

test("first_bounce pause, then the rest of the batch bounces while paused: the hard stop is not skippable", () => {
  // Day 1 sent 30; the first bounce paused it (first_bounce). 9 more bounces arrive during the pause: 10 / 30 = 33% > 15%.
  const paused = base({ sent_count: 30, delivered_count: 20, bounced_count: 10 });
  assert.equal(evaluateAll(paused)[0]?.kind, "hard_stop");
  // No resume yet: resumeBroadcast sees a pending hard stop and demands RESUME + a lower cap.
  assert.equal(pendingHardStop(evaluateAll(paused), paused, null)?.kind, "hard_stop");
  // A plain resume (no hard-stop confirmation) that saw all 10 bounces does NOT acknowledge the hard stop.
  const plainAck = { bounced: 10, complained: 0, hard_stop: false, bounce_seen: true };
  assert.equal(pendingHardStop(evaluateAll(paused), paused, plainAck)?.kind, "hard_stop");
  assert.equal(unacknowledged(evaluateAll(paused), paused, plainAck)?.kind, "hard_stop");
  // A confirmed hard-stop resume does.
  const confirmed = { ...plainAck, hard_stop: true };
  assert.equal(pendingHardStop(evaluateAll(paused), paused, confirmed), null);
  assert.equal(unacknowledged(evaluateAll(paused), paused, confirmed), null);
});

test("a bounce that arrived during an unrelated pause still gets its first_bounce pause", () => {
  // Manual pause, first bounce arrives while paused, owner resumes: the ack has bounced 1 but no bounce pause was seen.
  const b = base({ sent_count: 15, delivered_count: 14, bounced_count: 1 });
  assert.equal(unacknowledged(evaluateAll(b), b, { bounced: 1, complained: 0, hard_stop: false, bounce_seen: false })?.metric, "first_bounce");
  // After resuming from that first_bounce pause (bounce_seen), a second bounce does not re-pause while the rate is fine.
  const b2 = base({ sent_count: 200, delivered_count: 197, bounced_count: 2 });
  assert.equal(unacknowledged(evaluateAll(b2), b2, { bounced: 1, complained: 0, hard_stop: false, bounce_seen: true }), null);
  // Off: nothing fires at all.
  assert.equal(unacknowledged(evaluateAll({ ...b, pause_on_bounce: 0 }), b, { bounced: 1, complained: 0, bounce_seen: false }), null);
});

test("coexists with first_complaint: complaint first, each acknowledged on its own counter", () => {
  // Below the minimum sample, so only the first-event rules can fire.
  const b = base({ sent_count: 15, delivered_count: 14, bounced_count: 1, complained_count: 1 });
  assert.deepEqual(metrics(b), ["first_complaint", "first_bounce"]);
  assert.equal(unacknowledged(evaluateAll(b), b, null)?.metric, "first_complaint");
  // The owner resumed with both acknowledged: neither first-event rule fires again.
  assert.equal(unacknowledged(evaluateAll(b), b, { bounced: 1, complained: 1 }), null);
  // Resumed after the complaint pause only (the bounce arrived later): the first bounce pauses.
  assert.equal(unacknowledged(evaluateAll(b), b, { bounced: 0, complained: 1 })?.metric, "first_bounce");
  // first_complaint stays day-1 only; first_bounce does not.
  assert.deepEqual(metrics({ ...b, ramp_day: 1 }), ["first_bounce"]);
  // Each toggle on its own.
  assert.deepEqual(metrics({ ...b, pause_on_bounce: 0 }), ["first_complaint"]);
  assert.deepEqual(metrics({ ...b, pause_on_complaint: 0 }), ["first_bounce"]);
  assert.deepEqual(metrics({ ...b, pause_on_bounce: 0, pause_on_complaint: 0 }), []);
});

test("resolveSafety: pause_on_bounce defaults on, accepts booleans, keeps the preset", () => {
  assert.equal(BUILTIN_SAFETY.pause_on_bounce, 1);
  assert.equal(resolveSafety(undefined).pause_on_bounce, 1);
  const off = resolveSafety({ pause_on_bounce: false });
  assert.equal(off.pause_on_bounce, 0);
  assert.equal(off.threshold_preset, "balanced");
  assert.equal(resolveSafety({ preset: "conservative" }, off).pause_on_bounce, 0);
  assert.equal(resolveSafety({ pause_on_bounce: true }, off).pause_on_bounce, 1);
});
