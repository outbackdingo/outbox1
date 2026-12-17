/* Send reliability tests (pure). Run: node --experimental-strip-types --test src/worker/lib/send-reliability.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  circuitBreakerDecision,
  countsTowardBreaker,
  decideRetry,
  emailWentOut,
  MAX_SEND_ATTEMPTS,
  retryAsync,
  retryBackoffMs,
} from "./send-reliability.ts";

const MIN = 60_000;

test("backoff doubles from 1 minute and caps at 16", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map(retryBackoffMs), [1 * MIN, 2 * MIN, 4 * MIN, 8 * MIN, 16 * MIN, 16 * MIN, 16 * MIN]);
  assert.equal(retryBackoffMs(0), MIN);
  assert.equal(retryBackoffMs(NaN), MIN);
});

test("decideRetry: schedules 1,2,4,8,16 min then fails on the 6th attempt", () => {
  const t0 = Date.parse("2026-12-11T10:00:00Z");
  const first = decideRetry(0, t0);
  assert.deepEqual(first, { action: "retry", attempts: 1, nextAttemptAt: new Date(t0 + MIN).toISOString() });
  const fifth = decideRetry(4, t0);
  assert.deepEqual(fifth, { action: "retry", attempts: 5, nextAttemptAt: new Date(t0 + 16 * MIN).toISOString() });
  assert.deepEqual(decideRetry(MAX_SEND_ATTEMPTS - 1, t0), { action: "fail", attempts: MAX_SEND_ATTEMPTS });
  assert.equal(decideRetry(null as unknown as number, t0).action, "retry");
});

test("circuit breaker: 5 failures in a row trips and requeues them", () => {
  assert.deepEqual(circuitBreakerDecision({ consecutiveFailures: 4, sent: 200, failed: 4 }), { trip: false });
  const d = circuitBreakerDecision({ consecutiveFailures: 5, sent: 200, failed: 5 });
  assert.equal(d.trip, true);
  if (d.trip) {
    assert.equal(d.rule, "consecutive");
    assert.equal(d.requeue, 5);
  }
});

test("circuit breaker: a success in between (counter reset) never trips on scattered failures", () => {
  assert.deepEqual(circuitBreakerDecision({ consecutiveFailures: 1, sent: 500, failed: 30 }), { trip: false });
});

test("circuit breaker: very high failure rate early trips even when interleaved", () => {
  const d = circuitBreakerDecision({ consecutiveFailures: 1, sent: 2, failed: 8 });
  assert.equal(d.trip, true);
  if (d.trip) {
    assert.equal(d.rule, "rate");
    assert.equal(d.requeue, 8);
  }
  assert.deepEqual(circuitBreakerDecision({ consecutiveFailures: 1, sent: 3, failed: 6 }), { trip: false }); // < 10 attempts
  assert.deepEqual(circuitBreakerDecision({ consecutiveFailures: 1, sent: 20, failed: 80 }), { trip: false }); // past the early window
  assert.deepEqual(circuitBreakerDecision({ consecutiveFailures: 1, sent: 4, failed: 6 }), { trip: false }); // 60% < 80%
});

test("emailWentOut: message id, sent_at or a post-send status", () => {
  assert.equal(emailWentOut({ message_id: "m1" }), true);
  assert.equal(emailWentOut({ sent_at: "2026-12-11T10:00:00Z", status: "queued" }), true);
  assert.equal(emailWentOut({ status: "delivered" }), true);
  assert.equal(emailWentOut({ status: "queued" }), false);
  assert.equal(emailWentOut({ status: "failed" }), false);
  assert.equal(emailWentOut({ message_id: null, sent_at: null, status: "suppressed" }), false);
});

test("retryAsync retries then succeeds, or rethrows the last error", async () => {
  let n = 0;
  assert.equal(await retryAsync(async () => { if (++n < 3) throw new Error("x"); return "ok"; }, 3, 0), "ok");
  assert.equal(n, 3);
  let m = 0;
  await assert.rejects(retryAsync(async () => { m++; throw new Error(`fail ${m}`); }, 3, 0), /fail 3/);
});

test("emailWentOut: attempted_at without a recorded error counts as sent; a recorded error does not", () => {
  assert.equal(emailWentOut({ status: "queued", attempted_at: "2026-12-11T10:00:00Z", error: null }), true);
  assert.equal(emailWentOut({ status: "queued", attempted_at: "2026-12-11T10:00:00Z", error: "validation_error: x" }), false);
  assert.equal(emailWentOut({ status: "queued", attempted_at: null }), false);
});

test("countsTowardBreaker: a recipient the breaker already requeued once does not count again", () => {
  assert.equal(countsTowardBreaker(0), true);
  assert.equal(countsTowardBreaker(null), true);
  assert.equal(countsTowardBreaker(1), false);
  assert.equal(countsTowardBreaker(true), false);
  // Five of them failing again must not reach the breaker: nothing is counted, so the run stays below the threshold.
  let consecutive = 0;
  for (let i = 0; i < 5; i++) if (countsTowardBreaker(1)) consecutive++;
  assert.deepEqual(circuitBreakerDecision({ consecutiveFailures: consecutive, sent: 0, failed: 0 }), { trip: false });
});
