// Pure send-reliability rules for the broadcast engine (no Env, no D1): per-recipient retry backoff, the
// circuit breaker that pauses a broadcast when failures hit everyone, and a small write-retry helper.

// ---------------------------------------------------------------- retry backoff

/** A recipient that hit a retryable error this many times is marked failed with the last error. */
export const MAX_SEND_ATTEMPTS = 6;
const BACKOFF_BASE_MS = 60_000;
const BACKOFF_MAX_MS = 16 * 60_000;

/** Delay before attempt number `attempts + 1`, where `attempts` failed so far (>= 1): 1, 2, 4, 8, 16 min, then capped. */
export function retryBackoffMs(attempts: number): number {
  const n = Math.max(1, Math.floor(Number.isFinite(attempts) ? attempts : 1));
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(n - 1, 10));
}

export type RetryDecision = { action: "retry"; attempts: number; nextAttemptAt: string } | { action: "fail"; attempts: number };

/** What to do with a recipient whose send just failed retryably. `previousAttempts` counts earlier failures. */
export function decideRetry(previousAttempts: number, nowMs: number): RetryDecision {
  const attempts = Math.max(0, Math.floor(previousAttempts || 0)) + 1;
  if (attempts >= MAX_SEND_ATTEMPTS) return { action: "fail", attempts };
  return { action: "retry", attempts, nextAttemptAt: new Date(nowMs + retryBackoffMs(attempts)).toISOString() };
}

/** Consecutive retryable errors in one tick (different recipients) that mean the provider is down, not the recipients. */
export const OUTAGE_RUN = 3;
/** How long a broadcast waits after such a run. */
export const OUTAGE_PAUSE_MS = 5 * 60_000;

// ---------------------------------------------------------------- circuit breaker

/** Recipient failures in a row, with no success between, that pause the broadcast. */
export const CIRCUIT_CONSECUTIVE_FAILURES = 5;
/** Early-rate rule: from this many attempts (sent + failed) ... */
export const CIRCUIT_MIN_ATTEMPTS = 10;
/** ... up to this many (a long-running send is judged by its safety thresholds, not this) ... */
export const CIRCUIT_WINDOW_ATTEMPTS = 40;
/** ... a failure share at or above this trips it. */
export const CIRCUIT_FAILURE_RATE = 0.8;

export interface CircuitInput {
  /** Recipients failed in a row since the last success. */
  consecutiveFailures: number;
  sent: number;
  failed: number;
}

export type CircuitDecision =
  | { trip: false }
  | { trip: true; rule: "consecutive" | "rate"; /** How many of the latest failed recipients to put back to pending. */ requeue: number; summary: string };

export function circuitBreakerDecision(i: CircuitInput): CircuitDecision {
  const consecutive = Math.max(0, i.consecutiveFailures);
  if (consecutive >= CIRCUIT_CONSECUTIVE_FAILURES)
    return { trip: true, rule: "consecutive", requeue: consecutive, summary: `${consecutive} recipients in a row failed to send` };
  const attempts = Math.max(0, i.sent) + Math.max(0, i.failed);
  if (attempts >= CIRCUIT_MIN_ATTEMPTS && attempts <= CIRCUIT_WINDOW_ATTEMPTS && i.failed / attempts >= CIRCUIT_FAILURE_RATE)
    return {
      trip: true,
      rule: "rate",
      requeue: Math.max(0, i.failed),
      summary: `${i.failed} of the first ${attempts} sends failed`,
    };
  return { trip: false };
}

// ---------------------------------------------------------------- idempotent reuse

/**
 * Whether an `emails` row (looked up by idempotency key) already went out, so a retry must not send again.
 * Shared by prepareEmail (broadcast key reuse) and the stuck-recipient reaper so both agree.
 * `attempted_at` is written before the provider call and cleared when the provider reports an error: set with no
 * error means the provider may have accepted it even though message_id/sent_at never got stored.
 */
export function emailWentOut(row: {
  message_id?: string | null;
  sent_at?: string | null;
  status?: string | null;
  attempted_at?: string | null;
  error?: string | null;
}): boolean {
  if (row.message_id || row.sent_at) return true;
  if (row.attempted_at && !row.error) return true;
  return !!row.status && !["queued", "scheduled", "failed", "suppressed", "canceled"].includes(row.status);
}

/**
 * Circuit breaker bookkeeping for a recipient's final failure. A recipient the breaker already put back once is
 * marked failed without counting again, so resuming cannot re-trip on the same bad addresses.
 */
export function countsTowardBreaker(requeuedByBreaker: boolean | number | null | undefined): boolean {
  return !requeuedByBreaker;
}

// ---------------------------------------------------------------- write retry

/** Run `fn` up to `tries` times with a short growing delay; rethrows the last error. */
export async function retryAsync<T>(fn: () => Promise<T>, tries = 3, baseDelayMs = 75): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i < tries - 1 && baseDelayMs > 0) await new Promise((r) => setTimeout(r, baseDelayMs * (i + 1)));
    }
  }
  throw last;
}
