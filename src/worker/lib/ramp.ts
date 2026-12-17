import { ApiError } from "../errors";

/**
 * Per-broadcast ramp (AutoSend "Gradual Send"). Pure: shared by GET /broadcasts/:id/ramp,
 * POST /broadcasts/ramp-preview and the cron. See FEATURE_PLAN §4.1.
 *
 * Days are 1-based here and in the API/UI; the DB column `broadcasts.ramp_day` is 0-based.
 */

export type RampMode = "none" | "flat" | "multiplier" | "schedule";
export type ScheduleItem = number | "rest";

export interface RampConfig {
  mode: RampMode;
  /** flat: constant daily volume. */
  daily_cap?: number | null;
  /** multiplier: day-1 volume. */
  start?: number | null;
  /** multiplier: growth per day, 1.0-3.0. */
  multiplier?: number | null;
  /** schedule: positive integers, optionally ending in "rest" (= everything left that day). */
  schedule?: ScheduleItem[] | null;
}

export type RampDayStatus = "done" | "today" | "planned" | "paused";

export interface RampDay {
  day: number; // 1-based
  date: string; // YYYY-MM-DD in the broadcast's tz (projected; batches may slip past windows)
  planned: number;
  cap_domain: number | null;
  sent: number | null;
  delivered: number | null;
  bounced: number | null;
  complained: number | null;
  status: RampDayStatus;
}

export interface RampProjection {
  days: RampDay[];
  reached_all_on: string | null;
  total: number;
}

export interface RampDayActual {
  sent: number;
  delivered?: number | null;
  bounced?: number | null;
  complained?: number | null;
}

/** Domain caps per 1-based day: an array (index 0 = day 1; the last value repeats) or a function. */
export type DomainCaps = number[] | ((day: number, date: string) => number | null);

export interface ProjectOptions {
  /** 0-based ramp day the broadcast is on (DB `ramp_day`). Earlier days are "done", this one is "today". */
  currentDay?: number;
  /** Mark the current day "paused" instead of "today". */
  paused?: boolean;
  /** Actual per-day results, index 0 = day 1. Done days consume `sent` instead of `planned`. */
  actual?: (RampDayActual | null | undefined)[];
  /** Minimum hours between ramp days (default 8). */
  dayGapHours?: number;
  /** Window, pacing and hourly cap used to place each day on the calendar (rampClock). Default: all day, 1 per 15 s. */
  timing?: RampTiming;
}

export const MAX_SCHEDULE_ITEM = 50_000;
/** Built-in owner defaults (Settings > Broadcast defaults overrides them). */
export const DEFAULT_WARMUP_SCHEDULE: ScheduleItem[] = [50, 100, 150, "rest"];
export const DEFAULT_DAY_GAP_HOURS = 8;
export const MAX_DAY_GAP_HOURS = 48;

/** Window, pacing and hourly cap the cron honours; the projection places each day with them (rampClock). */
export interface RampTiming {
  window_start?: string | null;
  window_end?: string | null;
  pacing_seconds?: number | null;
  hourly_cap?: number | null;
}

const hmMinutes = (s?: string | null): number | null => {
  const m = s?.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Minutes since local midnight of `date` in `tz` (UTC on an unknown zone). */
export function localMinutes(date: Date, tz = "UTC"): number {
  try {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone: tz || "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date).map((x) => [x.type, x.value]),
    );
    return (Number(p.hour) % 24) * 60 + Number(p.minute);
  } catch {
    return date.getUTCHours() * 60 + date.getUTCMinutes();
  }
}

/**
 * Local-minute clock (minutes since 00:00 of the first local date; DST ignored) that places ramp days the way
 * the cron does (lib/broadcasts.ts processBroadcast): sends only inside the window at the pacing rate (≤ 20 a
 * minute, hourly cap), a day that does not fit spills into the next window, the day closes one tick after its
 * last send, and the next day starts at the first in-window time ≥ close + gap on a later local date
 * (nextSendTime) — mid-window when that is where the gap ends. With no window the next day starts exactly when the
 * gap has elapsed (no "later date" rule).
 */
export function rampClock(t: RampTiming = {}, gapHours?: number | null) {
  const s = hmMinutes(t.window_start);
  const e = hmMinutes(t.window_end);
  const [ws, we] = s !== null && e !== null && e > s ? [s, e] : [0, 1440];
  const spacing = Math.max(1, Number(t.pacing_seconds) || 15);
  let perMin = spacing > 60 ? 60 / spacing : Math.min(20, Math.floor(60 / spacing) || 1);
  if (t.hourly_cap && t.hourly_cap > 0) perMin = Math.min(perMin, t.hourly_cap / 60);
  const g = Number(gapHours);
  const gap = (gapHours != null && Number.isFinite(g) && g >= 0 ? g : DEFAULT_DAY_GAP_HOURS) * 60;

  /** First in-window minute ≥ `at`, on a local day index > `afterDay` when given. */
  const open = (at: number, afterDay = -Infinity): number => {
    for (let day = Math.max(Math.floor(at / 1440), afterDay + 1), i = 0; i < 800; day++, i++) {
      const o = day * 1440 + ws;
      if (at < o) return o;
      if (at < day * 1440 + we) return at;
    }
    return at;
  };
  return {
    open,
    /** When a day that starts at `start` and sends `n` closes. */
    close(start: number, n: number): number {
      let at = start;
      let left = n > 0 ? Math.ceil(n / perMin) : 0;
      for (let i = 0; i < 800 && left > 0; i++) {
        const c = Math.floor(at / 1440) * 1440 + we;
        if (at + left <= c) {
          at += left;
          left = 0;
        } else {
          left -= Math.max(0, c - at);
          at = open(c);
        }
      }
      return at + 1;
    },
    /**
     * When the next day starts after a day closed at `closedAt`. With a send window: the first in-window time >= close
     * + gap on a later local date. With no window (all day) and a gap > 0: exactly close + gap, not the next midnight. A 0 h gap keeps the later-date rule, or days would merge.
     */
    next(closedAt: number): number {
      if (ws === 0 && we === 1440 && gap > 0) return closedAt + gap;
      return open(closedAt + gap, Math.floor(closedAt / 1440));
    },
  };
}
const MAX_DAYS = 366;
const MAX_ZERO_RUN = 30;

const invalid = (msg: string) => new ApiError(422, "validation_error", msg);

/**
 * Parse a schedule from text (`"50, 150, rest"`, `"50 150 rest"`) or an array (`[50, "150", "rest"]`).
 * Rules: ≥1 item, positive integers ≤ 50,000, `"rest"` only as the last item. Throws `422 validation_error`.
 */
export function parseScheduleSpec(input: unknown): ScheduleItem[] {
  let parts: unknown[];
  if (typeof input === "string") parts = input.split(/[\s,]+/).filter(Boolean);
  else if (Array.isArray(input)) parts = input;
  else throw invalid("warmup.schedule must be an array like [50, 150, \"rest\"] or a string like \"50, 150, rest\"");

  if (parts.length === 0) throw invalid("warmup.schedule needs at least one day");
  if (parts.length > 365) throw invalid("warmup.schedule can have at most 365 days");

  return parts.map((p, i) => {
    if (typeof p === "string" && p.trim().toLowerCase() === "rest") {
      if (i !== parts.length - 1) throw invalid("\"rest\" can only be the last item of warmup.schedule");
      return "rest" as const;
    }
    const n = typeof p === "number" ? p : typeof p === "string" && p.trim() !== "" ? Number(p) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > MAX_SCHEDULE_ITEM)
      throw invalid(`warmup.schedule[${i}] must be a whole number between 1 and ${MAX_SCHEDULE_ITEM.toLocaleString("en-US")}, or "rest" as the last item`);
    return n;
  });
}

/**
 * Validate the `warmup` object of POST/PATCH /broadcasts into a RampConfig. Throws `422 validation_error`.
 * - flat needs `daily_cap`; multiplier needs `start` and `multiplier` (1.0-3.0); schedule needs `schedule`,
 *   or falls back to `defaults.schedule` (Settings > Broadcast defaults > Warmup plan) when given.
 * - A missing `mode` is inferred from the fields present (schedule > multiplier > daily_cap > none).
 * - `day_gap_hours` is not part of the RampConfig; routes read it separately.
 */
export function validateRampConfig(input: unknown, defaults: { schedule?: ScheduleItem[] } = {}): RampConfig {
  if (input == null) return { mode: "none" };
  if (typeof input !== "object" || Array.isArray(input)) throw invalid("warmup must be an object");
  const w = input as Record<string, unknown>;
  const mode: RampMode = (w.mode as RampMode | undefined) ??
    (w.schedule != null ? "schedule" : w.multiplier != null ? "multiplier" : w.daily_cap != null ? "flat" : "none");

  const posInt = (v: unknown, name: string): number => {
    const n = typeof v === "string" ? Number(v) : v;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 1_000_000)
      throw invalid(`warmup.${name} must be a whole number between 1 and 1,000,000`);
    return n;
  };

  switch (mode) {
    case "none":
      return { mode };
    case "flat":
      return { mode, daily_cap: posInt(w.daily_cap, "daily_cap") };
    case "multiplier": {
      const start = posInt(w.start, "start");
      const m = typeof w.multiplier === "string" ? Number(w.multiplier) : w.multiplier;
      if (typeof m !== "number" || !Number.isFinite(m) || m < 1 || m > 3)
        throw invalid("warmup.multiplier must be a number between 1.0 and 3.0");
      return { mode, start, multiplier: m };
    }
    case "schedule":
      return { mode, schedule: w.schedule == null && defaults.schedule?.length ? [...defaults.schedule] : parseScheduleSpec(w.schedule) };
    default:
      throw invalid("warmup.mode must be one of none, flat, multiplier, schedule");
  }
}

/**
 * Raw volume the config allows on a 1-based day, before clipping to remaining recipients or domain caps.
 * `Infinity` = unbounded (mode none, a "rest" day, or a missing/invalid parameter).
 */
export function plannedForDay(cfg: RampConfig, day: number): number {
  switch (cfg.mode) {
    case "flat":
      return cfg.daily_cap && cfg.daily_cap > 0 ? cfg.daily_cap : Infinity;
    case "multiplier": {
      if (!cfg.start || cfg.start <= 0) return Infinity;
      const m = cfg.multiplier && cfg.multiplier > 0 ? cfg.multiplier : 1;
      return Math.min(1e9, Math.round(cfg.start * m ** (day - 1)));
    }
    case "schedule": {
      const s = cfg.schedule ?? [];
      if (s.length === 0) return Infinity;
      // Past the end: "rest" means everything remaining, otherwise the last number repeats daily.
      const item = s[Math.min(day, s.length) - 1];
      return item === "rest" || item === undefined ? Infinity : item;
    }
    default:
      return Infinity;
  }
}

/** Volume for a 0-based ramp day given how many were already sent before it (no domain cap). */
export function rampDayPlanned(total: number, cfg: RampConfig, rampDay0: number, sentBefore: number): number {
  return Math.max(0, Math.min(plannedForDay(cfg, rampDay0 + 1), total - sentBefore));
}

/** YYYY-MM-DD of `date` in `tz` (falls back to UTC on an unknown zone). */
export function localDate(date: Date, tz = "UTC"): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function capFor(caps: DomainCaps | undefined, day: number, date: string): number | null {
  if (!caps) return null;
  if (typeof caps === "function") return caps(day, date);
  if (caps.length === 0) return null;
  const v = caps[Math.min(day, caps.length) - 1];
  return v === undefined ? null : v;
}

/**
 * Project how `total` recipients spread over ramp days.
 * Each day = min(config volume, remaining, domain cap). Stops when everyone is planned (or after 366 days).
 *
 * Examples (§7): schedule [50,150,"rest"] over 533 → 50,150,333; [50,150] over 533 → 50,150,150,150,33;
 * multiplier 50×1.25 over 1,572 → all reached on day 10.
 */
export function projectRamp(
  total: number,
  cfg: RampConfig,
  startDate: string | Date = new Date(),
  tz = "UTC",
  domainCaps?: DomainCaps,
  opts: ProjectOptions = {},
): RampProjection {
  const start = typeof startDate === "string" ? new Date(startDate) : startDate;
  const firstDate = localDate(Number.isNaN(start.getTime()) ? new Date() : start, tz);
  const days: RampDay[] = [];
  let remaining = Math.max(0, Math.floor(total));
  let reached: string | null = null;
  let zeroRun = 0;
  const clock = rampClock(opts.timing, opts.dayGapHours);
  let at = clock.open(localMinutes(Number.isNaN(start.getTime()) ? new Date() : start, tz));

  for (let d = 1; remaining > 0 && d <= MAX_DAYS; d++) {
    const date = addDays(firstDate, Math.floor(at / 1440));
    const cap = capFor(domainCaps, d, date);
    const planned = Math.max(0, Math.min(plannedForDay(cfg, d), remaining, cap ?? Infinity));
    const idx0 = d - 1;
    const actual = opts.actual?.[idx0] ?? null;
    let status: RampDayStatus = "planned";
    if (opts.currentDay !== undefined) {
      if (idx0 < opts.currentDay) status = "done";
      else if (idx0 === opts.currentDay) status = opts.paused ? "paused" : "today";
    }

    days.push({
      day: d,
      date,
      planned,
      cap_domain: cap,
      sent: actual ? actual.sent : null,
      delivered: actual?.delivered ?? null,
      bounced: actual?.bounced ?? null,
      complained: actual?.complained ?? null,
      status,
    });

    const consumed = status === "done" && actual ? Math.min(actual.sent, remaining) : planned;
    remaining -= consumed;
    if (remaining <= 0) reached = date;
    at = clock.next(clock.close(at, consumed));

    zeroRun = consumed === 0 ? zeroRun + 1 : 0;
    if (zeroRun >= MAX_ZERO_RUN) break;
  }

  return { days, reached_all_on: reached, total: Math.max(0, Math.floor(total)) };
}
