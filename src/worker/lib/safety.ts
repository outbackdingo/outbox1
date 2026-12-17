import { ApiError } from "../errors";

/**
 * Broadcast safety thresholds (FEATURE_PLAN §4.4) and the account/domain health ladder (§4.7).
 * Pure: shared by the events consumer, the cron day-advance gate, the routes and the dashboard numbers.
 */

export type ThresholdPreset = "conservative" | "balanced" | "aggressive" | "custom";
export type PauseKind = "auto" | "manual" | "hard_stop" | "health" | "no_events";

/** Preset values (data, from FEATURE_PLAN §4.4). */
export const SAFETY_PRESETS: Record<Exclude<ThresholdPreset, "custom">, { max_bounce_rate: number; max_complaint_rate: number }> = {
  conservative: { max_bounce_rate: 0.02, max_complaint_rate: 0.0005 },
  balanced: { max_bounce_rate: 0.03, max_complaint_rate: 0.0007 },
  aggressive: { max_bounce_rate: 0.05, max_complaint_rate: 0.001 },
};

export const DEFAULT_MIN_SAMPLE = 20;

/** Hard stop (not configurable): bounced ÷ sent above 10% (15% while sent < 500), once sent ≥ 20. */
export const HARD_STOP = { min_sent: 20, rate: 0.1, small_rate: 0.15, small_below: 500 } as const;

/** Counters + thresholds of one broadcast (a BroadcastRow satisfies this). */
export interface SafetyInput {
  sent_count: number;
  delivered_count: number;
  bounced_count: number; // hard bounces only
  complained_count: number;
  ramp_day: number; // 0-based
  max_bounce_rate: number;
  max_complaint_rate: number;
  min_sample: number;
  pause_on_complaint: number | boolean;
  /** Pause on the first hard bounce, any day, until a resume acknowledged one (see unacknowledged). Migration 0010. */
  pause_on_bounce: number | boolean;
}

export type SafetyMetric = "bounce" | "complaint" | "first_complaint" | "first_bounce";

export interface SafetyVerdict {
  kind: "auto" | "hard_stop";
  metric: SafetyMetric;
  value: number;
  threshold: number;
  sample: number;
  /** Human sentence for `pause_reason`, e.g. "Bounce rate 5.0% is above the 3.0% limit". */
  reason: string;
}

const pct = (v: number, digits = 1) => `${(v * 100).toFixed(digits)}%`;
const pctFine = (v: number) => pct(v, v < 0.01 ? 2 : 1);

/**
 * Rates exactly as the dashboard shows them (`outbox.rates`): bounce = bounced ÷ (delivered + bounced),
 * complaint = complained ÷ delivered; null below the denominator floor (`min_sample`).
 */
export function rates(b: SafetyInput): { bounce: number | null; complaint: number | null; settled: number } {
  const delivered = Math.max(0, b.delivered_count || 0);
  const bounced = Math.max(0, b.bounced_count || 0);
  const settled = delivered + bounced;
  const floor = Math.max(1, b.min_sample || DEFAULT_MIN_SAMPLE);
  return {
    bounce: settled >= floor ? bounced / settled : null,
    complaint: delivered >= floor ? (b.complained_count || 0) / delivered : null,
    settled,
  };
}

/**
 * Every threshold this broadcast is over, in priority order: hard stop (bounced ÷ sent > 10%, > 15% while
 * sent < 500, sent ≥ 20), first complaint on day 1 when `pause_on_complaint`, bounce rate strictly above
 * `max_bounce_rate` once settled ≥ min_sample, complaint rate above `max_complaint_rate` once
 * delivered ≥ min_sample, then the first hard bounce (any day) when `pause_on_bounce`. Empty when healthy.
 * `first_bounce` stays in this list after it was acknowledged; `unacknowledged` drops it.
 */
export function evaluateAll(b: SafetyInput): SafetyVerdict[] {
  const out: SafetyVerdict[] = [];
  const sent = Math.max(0, b.sent_count || 0);
  const bounced = Math.max(0, b.bounced_count || 0);
  const complained = Math.max(0, b.complained_count || 0);

  if (sent >= HARD_STOP.min_sent) {
    const limit = sent < HARD_STOP.small_below ? HARD_STOP.small_rate : HARD_STOP.rate;
    const value = bounced / sent;
    if (value > limit) {
      out.push({
        kind: "hard_stop",
        metric: "bounce",
        value,
        threshold: limit,
        sample: sent,
        reason: `Hard stop: ${bounced} of ${sent} sent hard-bounced (${pct(value)}), above the ${pct(limit, 0)} hard limit`,
      });
    }
  }

  if (b.pause_on_complaint && b.ramp_day === 0 && complained >= 1) {
    out.push({
      kind: "auto",
      metric: "first_complaint",
      value: complained,
      threshold: 0,
      sample: Math.max(0, b.delivered_count || 0),
      reason: "First spam complaint on day 1",
    });
  }

  const r = rates(b);
  if (r.bounce !== null && r.bounce > b.max_bounce_rate) {
    out.push({
      kind: "auto",
      metric: "bounce",
      value: r.bounce,
      threshold: b.max_bounce_rate,
      sample: r.settled,
      reason: `Bounce rate ${pct(r.bounce)} passed the ${pct(b.max_bounce_rate)} limit (${bounced} of ${r.settled} delivered+bounced)`,
    });
  }
  if (r.complaint !== null && r.complaint > b.max_complaint_rate) {
    out.push({
      kind: "auto",
      metric: "complaint",
      value: r.complaint,
      threshold: b.max_complaint_rate,
      sample: b.delivered_count,
      reason: `Complaint rate ${pctFine(r.complaint)} passed the ${pctFine(b.max_complaint_rate)} limit (${complained} of ${b.delivered_count} delivered)`,
    });
  }
  if (b.pause_on_bounce && bounced >= 1) {
    out.push({
      kind: "auto",
      metric: "first_bounce",
      value: bounced,
      threshold: 0,
      sample: r.settled,
      reason: bounced === 1 ? "First hard bounce" : `First hard bounces (${bounced})`,
    });
  }
  return out;
}

/** The highest-priority breach, or null when healthy (see evaluateAll). */
export function evaluate(b: SafetyInput): SafetyVerdict | null {
  return evaluateAll(b)[0] ?? null;
}

/**
 * Counts the owner already reviewed (snapshotted at the last resume). A breach only pauses when it has at
 * least one bad event the owner has not seen: otherwise a resume would re-pause on the very next delivery
 * (1 bounce in 21 settled is still above 2%) and the day-advance gate would block forever.
 */
export interface AckCounts {
  bounced: number;
  complained: number;
  /**
   * The resume confirmed a hard stop (typed RESUME + lower cap). Without it a hard-stop verdict is never treated
   * as reviewed, whatever the counts: bounces that arrive during an ordinary pause can't skip the hard stop.
   * Legacy acks (no field): true when that resume's previous_kind was hard_stop (lib/broadcasts.ts ackCounts).
   */
  hard_stop?: boolean;
  /**
   * The owner has seen a bounce pause (first_bounce, the bounce rate or a hard stop). Until then `first_bounce`
   * can still fire, even if bounces arrived during an unrelated pause. Legacy acks (no field): bounced > 0.
   */
  bounce_seen?: boolean;
}

/** Whether the owner has already reviewed a bounce pause (see AckCounts.bounce_seen). */
export function bounceSeen(ack: AckCounts | null): boolean {
  if (!ack) return false;
  return typeof ack.bounce_seen === "boolean" ? ack.bounce_seen : ack.bounced > 0;
}

/** Whether a hard-stop verdict at these counts is covered by a resume that confirmed the hard stop. */
export function hardStopAcknowledged(b: Pick<SafetyInput, "bounced_count">, ack: AckCounts | null): boolean {
  return Boolean(ack?.hard_stop) && b.bounced_count <= (ack?.bounced ?? 0);
}

/** The hard-stop verdict the owner has not confirmed yet, or null (resume requires RESUME + a lower cap for it). */
export function pendingHardStop(verdicts: SafetyVerdict[], b: SafetyInput, ack: AckCounts | null): SafetyVerdict | null {
  const hs = verdicts.find((v) => v.kind === "hard_stop");
  return hs && !hardStopAcknowledged(b, ack) ? hs : null;
}

/**
 * The first verdict with something the owner has not reviewed, or null.
 * - hard stop: reviewed only by a resume that confirmed a hard stop, and only up to the bounces it saw.
 * - `first_bounce`: one-time; fires until the owner has seen a bounce pause (AckCounts.bounce_seen). After that,
 *   further bounces are judged by the rate threshold and the hard stop only, so a resume does not re-pause on
 *   every new bounce.
 * - rates and `first_complaint`: need a bad event after the counts at the last resume.
 */
export function unacknowledged(verdicts: SafetyVerdict[], b: SafetyInput, ack: AckCounts | null): SafetyVerdict | null {
  if (!ack) return verdicts[0] ?? null;
  return (
    verdicts.find((v) => {
      if (v.kind === "hard_stop") return !hardStopAcknowledged(b, ack);
      if (v.metric === "first_bounce") return !bounceSeen(ack) && b.bounced_count > 0;
      return v.metric === "bounce" ? b.bounced_count > ack.bounced : b.complained_count > ack.complained;
    }) ?? null
  );
}

export interface ResolvedSafety {
  threshold_preset: ThresholdPreset;
  max_bounce_rate: number;
  max_complaint_rate: number;
  min_sample: number;
  pause_on_complaint: number;
  pause_on_bounce: number;
}

/** Built-in owner defaults, used when Settings > Broadcast defaults leaves a value unset. */
export const BUILTIN_SAFETY: ResolvedSafety = {
  threshold_preset: "balanced",
  ...SAFETY_PRESETS.balanced,
  min_sample: DEFAULT_MIN_SAMPLE,
  pause_on_complaint: 1,
  pause_on_bounce: 1,
};

/**
 * Validate the `safety` object of POST/PATCH /broadcasts against the current values.
 * A named preset sets both rates; explicit rates that differ from the preset make it `custom`.
 */
export function resolveSafety(input: unknown, current?: Partial<ResolvedSafety>): ResolvedSafety {
  const base: ResolvedSafety = {
    threshold_preset: current?.threshold_preset ?? BUILTIN_SAFETY.threshold_preset,
    max_bounce_rate: current?.max_bounce_rate ?? BUILTIN_SAFETY.max_bounce_rate,
    max_complaint_rate: current?.max_complaint_rate ?? BUILTIN_SAFETY.max_complaint_rate,
    min_sample: current?.min_sample ?? BUILTIN_SAFETY.min_sample,
    pause_on_complaint: current?.pause_on_complaint ?? BUILTIN_SAFETY.pause_on_complaint,
    pause_on_bounce: current?.pause_on_bounce ?? BUILTIN_SAFETY.pause_on_bounce,
  };
  if (input == null) return base;
  if (typeof input !== "object" || Array.isArray(input)) throw new ApiError(422, "validation_error", "safety must be an object");
  const s = input as Record<string, unknown>;
  const out = { ...base };

  if (s.preset !== undefined) {
    if (typeof s.preset !== "string" || !["conservative", "balanced", "aggressive", "custom"].includes(s.preset))
      throw new ApiError(422, "validation_error", "safety.preset must be conservative, balanced, aggressive or custom");
    out.threshold_preset = s.preset as ThresholdPreset;
    if (s.preset !== "custom") Object.assign(out, SAFETY_PRESETS[s.preset as Exclude<ThresholdPreset, "custom">]);
  }
  const rate = (v: unknown, name: string, max: number) => {
    const n = typeof v === "string" ? Number(v) : v;
    if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > max)
      throw new ApiError(422, "validation_error", `safety.${name} must be a fraction between 0 and ${max} (e.g. 0.03 for 3%)`);
    return n;
  };
  if (s.max_bounce_rate !== undefined) out.max_bounce_rate = rate(s.max_bounce_rate, "max_bounce_rate", 0.5);
  if (s.max_complaint_rate !== undefined) out.max_complaint_rate = rate(s.max_complaint_rate, "max_complaint_rate", 0.1);
  if (s.min_sample !== undefined) {
    const n = Number(s.min_sample);
    if (!Number.isInteger(n) || n < 1 || n > 100_000) throw new ApiError(422, "validation_error", "safety.min_sample must be a whole number between 1 and 100,000");
    out.min_sample = n;
  }
  if (s.pause_on_complaint !== undefined) out.pause_on_complaint = s.pause_on_complaint ? 1 : 0;
  if (s.pause_on_bounce !== undefined) out.pause_on_bounce = s.pause_on_bounce ? 1 : 0;

  if (out.threshold_preset !== "custom") {
    const p = SAFETY_PRESETS[out.threshold_preset];
    if (p.max_bounce_rate !== out.max_bounce_rate || p.max_complaint_rate !== out.max_complaint_rate) out.threshold_preset = "custom";
  }
  return out;
}

export type HealthLevel = "healthy" | "warning" | "flagged" | "critical" | "suspended" | "insufficient";

/** 7-day rolling window for one scope (account or domain). */
export interface HealthWindow {
  sent: number;
  delivered: number;
  bounced: number;
  complained: number;
}

export interface HealthResult {
  level: HealthLevel;
  bounce_rate: number; // bounced ÷ sent
  complaint_rate: number; // complained ÷ delivered
  /** Dimensions below their minimum sample (bounce: sent < 200, complaint: delivered < 1,000). */
  insufficient: ("bounce" | "complaint")[];
}

/** Ladder thresholds (lower bounds of warning, flagged, critical, suspended), half-open intervals. */
export const HEALTH_THRESHOLDS = {
  bounce: [0.02, 0.03, 0.05, 0.06],
  complaint: [0.0005, 0.0008, 0.001, 0.0015],
  min_sent: 200,
  min_delivered: 1000,
} as const;

const LADDER: HealthLevel[] = ["healthy", "warning", "flagged", "critical", "suspended"];
const EPS = 1e-12;

function grade(value: number, bounds: readonly number[]): number {
  let i = 0;
  // `value >= bound` with a tiny epsilon so 1/1000 lands on 0.10% exactly.
  while (i < bounds.length && value + EPS >= bounds[i]!) i++;
  return i;
}

/**
 * Account health ladder (§4.7 lib/safety.ts): half-open intervals per dimension, worse of the two wins;
 * an ungraded dimension counts as healthy; both ungraded → "insufficient".
 */
export function healthLevel(w: HealthWindow): HealthResult {
  const sent = Math.max(0, Number(w.sent) || 0);
  const delivered = Math.max(0, Number(w.delivered) || 0);
  const bounce_rate = sent > 0 ? (Number(w.bounced) || 0) / sent : 0;
  const complaint_rate = delivered > 0 ? (Number(w.complained) || 0) / delivered : 0;
  const insufficient: ("bounce" | "complaint")[] = [];

  let idx = 0;
  if (sent >= HEALTH_THRESHOLDS.min_sent) idx = Math.max(idx, grade(bounce_rate, HEALTH_THRESHOLDS.bounce));
  else insufficient.push("bounce");
  if (delivered >= HEALTH_THRESHOLDS.min_delivered) idx = Math.max(idx, grade(complaint_rate, HEALTH_THRESHOLDS.complaint));
  else insufficient.push("complaint");

  const level: HealthLevel = insufficient.length === 2 ? "insufficient" : LADDER[idx]!;
  return { level, bounce_rate, complaint_rate, insufficient };
}

/** Levels at which broadcasts pause (cron) and resume is refused. */
export const SEVERE_HEALTH: HealthLevel[] = ["critical", "suspended"];
