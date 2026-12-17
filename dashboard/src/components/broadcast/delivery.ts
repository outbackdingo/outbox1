/* Delivery maths for the composer and the detail page: a client port of the worker's projectRamp
   (src/worker/lib/ramp.ts), schedule-spec parsing with token-level errors, natural-language times,
   send-window arithmetic and the safety presets (src/worker/lib/safety.ts). Pure functions only. */
import type { BroadcastSafety, BroadcastWindow, RampDay, RampProjection, SafetyPreset, WarmupInput } from "../../api";

/* =====================================================================================
 * ramp
 * ===================================================================================== */

export type ScheduleItem = number | "rest";
export const MAX_SCHEDULE_ITEM = 50_000;

export function plannedForDay(cfg: WarmupInput, day: number): number {
  switch (cfg.mode) {
    case "flat": return cfg.daily_cap && cfg.daily_cap > 0 ? cfg.daily_cap : Infinity;
    case "multiplier": {
      if (!cfg.start || cfg.start <= 0) return Infinity;
      const m = cfg.multiplier && cfg.multiplier > 0 ? cfg.multiplier : 1;
      return Math.min(1e9, Math.round(cfg.start * m ** (day - 1)));
    }
    case "schedule": {
      const s = cfg.schedule ?? [];
      if (s.length === 0) return Infinity;
      const item = s[Math.min(day, s.length) - 1];
      return item === "rest" || item === undefined ? Infinity : item;
    }
    default: return Infinity;
  }
}

const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export function localDate(date: Date, tz = "UTC"): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** Window + pacing the cron honours (worker lib/ramp.ts RampTiming). */
export interface RampTiming { window_start?: string | null; window_end?: string | null; pacing_seconds?: number | null; hourly_cap?: number | null }

const hmMinutes = (s?: string | null) => { const m = s?.match(/^([01]\d|2[0-3]):([0-5]\d)$/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

function localMinutes(date: Date, tz: string): number {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz || "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date).map((x) => [x.type, x.value]));
    return (Number(p.hour) % 24) * 60 + Number(p.minute);
  } catch { return date.getUTCHours() * 60 + date.getUTCMinutes(); }
}

/** Port of the worker's rampClock: places ramp days the way the cron does (window, pacing, close + gap on a later date). */
export function rampClock(t: RampTiming = {}, gapHours?: number | null) {
  const s = hmMinutes(t.window_start), e = hmMinutes(t.window_end);
  const [ws, we] = s !== null && e !== null && e > s ? [s, e] : [0, 1440];
  const spacing = Math.max(1, Number(t.pacing_seconds) || 15);
  let perMin = spacing > 60 ? 60 / spacing : Math.min(20, Math.floor(60 / spacing) || 1);
  if (t.hourly_cap && t.hourly_cap > 0) perMin = Math.min(perMin, t.hourly_cap / 60);
  const gap = (gapHours != null && Number.isFinite(gapHours) && gapHours >= 0 ? gapHours : DEFAULT_DAY_GAP_HOURS) * 60;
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
    close(start: number, n: number): number {
      let at = start, left = n > 0 ? Math.ceil(n / perMin) : 0;
      for (let i = 0; i < 800 && left > 0; i++) {
        const c = Math.floor(at / 1440) * 1440 + we;
        if (at + left <= c) { at += left; left = 0; } else { left -= Math.max(0, c - at); at = open(c); }
      }
      return at + 1;
    },
    next: (closedAt: number) => open(closedAt + gap, Math.floor(closedAt / 1440)),
  };
}

/** Project `total` recipients over ramp days (worker projectRamp, no actuals). `domainCap` applies to every day when given. */
export function projectRamp(total: number, cfg: WarmupInput, start: Date, tz: string, domainCaps?: (number | null)[], dayGapHours?: number, timing?: RampTiming): RampProjection {
  const t0 = Number.isNaN(start.getTime()) ? new Date() : start;
  const firstDate = localDate(t0, tz);
  const clock = rampClock(timing, dayGapHours);
  let at = clock.open(localMinutes(t0, tz));
  const days: RampDay[] = [];
  let remaining = Math.max(0, Math.floor(total));
  let reached: string | null = null;
  let zeroRun = 0;
  for (let d = 1; remaining > 0 && d <= 366; d++) {
    const date = addDays(firstDate, Math.floor(at / 1440));
    const cap = domainCaps && domainCaps.length ? domainCaps[Math.min(d, domainCaps.length) - 1] ?? null : null;
    const planned = Math.max(0, Math.min(plannedForDay(cfg, d), remaining, cap ?? Infinity));
    days.push({ day: d, date, planned, cap_domain: cap, sent: null, delivered: null, bounced: null, complained: null, status: "planned" });
    remaining -= planned;
    if (remaining <= 0) reached = date;
    zeroRun = planned === 0 ? zeroRun + 1 : 0;
    if (zeroRun >= 30) break;
    at = clock.next(clock.close(at, planned));
  }
  return { days, reached_all_on: reached, total: Math.max(0, Math.floor(total)) };
}

export interface ScheduleParse { items: ScheduleItem[] | null; error: string | null; tokens: string[]; bad: number | null }

/** "50, 100, 150, rest" → [50, 100, 150, "rest"]. Errors name the bad token (index into `tokens`). */
export function parseScheduleText(text: string): ScheduleParse {
  const tokens = text.split(/[\s,]+/).filter(Boolean);
  if (!tokens.length) return { items: null, error: "Enter at least one daily volume, like 50, 100, 150, rest.", tokens, bad: null };
  if (tokens.length > 365) return { items: null, error: "At most 365 days.", tokens, bad: 365 };
  const items: ScheduleItem[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!.toLowerCase();
    if (t === "rest") {
      if (i !== tokens.length - 1) return { items: null, error: `"rest" can only be the last item.`, tokens, bad: i };
      items.push("rest");
      continue;
    }
    const n = Number(t);
    if (!/^\d+$/.test(t) || !Number.isInteger(n) || n < 1 || n > MAX_SCHEDULE_ITEM) {
      return { items: null, error: `"${tokens[i]}" isn't a whole number between 1 and 50,000.`, tokens, bad: i };
    }
    items.push(n);
  }
  return { items, error: null, tokens, bad: null };
}

/** "D1 50 · D2 150 · D3 rest (327)" */
export function daysLine(p: RampProjection, schedule?: ScheduleItem[] | null): string {
  return p.days.slice(0, 12).map((d) => {
    const item = schedule ? schedule[Math.min(d.day, schedule.length) - 1] : undefined;
    return item === "rest" ? `D${d.day} rest (${d.planned.toLocaleString("en-US")})` : `D${d.day} ${d.planned.toLocaleString("en-US")}`;
  }).join(" · ") + (p.days.length > 12 ? ` · … D${p.days.length}` : "");
}

/* =====================================================================================
 * delivery form (composer + adjust drawer)
 * ===================================================================================== */

export type DeliveryMode = "now" | "schedule" | "gradual";
export type Growth = "flat" | "1.25" | "1.5" | "2";
export const START_PRESETS = [25, 50, 100, 250, 500] as const;

export interface DeliveryForm {
  mode: DeliveryMode;
  /** schedule text (Schedule mode, or Gradual with start = schedule) */
  when: string;
  gradualStart: "now" | "schedule";
  plan: "preset" | "custom";
  presetStart: number;
  growth: Growth;
  custom: string;
  window: BroadcastWindow;
  pacing: number;
  /** Minimum hours between ramp days, 0-48. */
  dayGap: number;
  safety: BroadcastSafety;
  advanced: boolean;
}

export const SAFETY_PRESETS: Record<Exclude<SafetyPreset, "custom">, { max_bounce_rate: number; max_complaint_rate: number }> = {
  conservative: { max_bounce_rate: 0.02, max_complaint_rate: 0.0005 },
  balanced: { max_bounce_rate: 0.03, max_complaint_rate: 0.0007 },
  aggressive: { max_bounce_rate: 0.05, max_complaint_rate: 0.001 },
};
/* Built-in owner defaults. Settings > Broadcast defaults overrides them for new broadcasts (worker: lib/ramp.ts,
   lib/safety.ts BUILTIN_SAFETY); every broadcast can still change them in its Delivery section. */
export const DEFAULT_SAFETY: BroadcastSafety = { preset: "balanced", ...SAFETY_PRESETS.balanced, min_sample: 20, pause_on_complaint: true, pause_on_bounce: true };
export const DEFAULT_WARMUP_PLAN = "50, 100, 150, rest";
export const DEFAULT_DAY_GAP_HOURS = 8;
export const MAX_DAY_GAP_HOURS = 48;
export const DEFAULT_WINDOW = (): BroadcastWindow => ({ start: "09:00", end: "18:00", tz: browserTz() });
/** Lists above this start on the 50 × 1.5 preset: a plan ending in "rest" would send the bulk of a big list on one day. */
export const CUSTOM_PLAN_MAX_LIST = 2000;

export const dayGapValid = (h: number) => Number.isInteger(h) && h >= 0 && h <= MAX_DAY_GAP_HOURS;

export function warmupFromForm(f: DeliveryForm): WarmupInput {
  const gap = dayGapValid(f.dayGap) ? { day_gap_hours: f.dayGap } : {};
  if (f.mode !== "gradual") return { mode: "none", ...gap };
  if (f.plan === "custom") {
    const p = parseScheduleText(f.custom);
    return { mode: "schedule", schedule: p.items ?? [], ...gap };
  }
  if (f.growth === "flat") return { mode: "flat", daily_cap: f.presetStart, ...gap };
  return { mode: "multiplier", start: f.presetStart, multiplier: Number(f.growth), ...gap };
}

/** "50, 100, 150, rest" text for a schedule, or the built-in default when empty. */
export const planText = (schedule?: ScheduleItem[] | null) => (schedule?.length ? schedule.join(", ") : DEFAULT_WARMUP_PLAN);

/**
 * Plan defaults (§5.5.1): ≤ 2,000 eligible → Custom with the default warmup plan (Settings > Broadcast defaults,
 * built-in "50, 100, 150, rest"); above → Preset 50 × 1.5 with the same Custom text ready to switch to.
 */
export function defaultPlan(eligible: number, custom = DEFAULT_WARMUP_PLAN): Pick<DeliveryForm, "plan" | "presetStart" | "growth" | "custom"> {
  return { plan: eligible <= CUSTOM_PLAN_MAX_LIST ? "custom" : "preset", presetStart: 50, growth: "1.5", custom };
}

/** Settings > Broadcast defaults the composer seeds a form with (the worker already applied safety and gap to the draft). */
export interface FormDefaults { warmupPlan?: string; dayGap?: number }

export function formFromBroadcast(o: {
  ramp: { mode: string; start: number | null; multiplier: number | null; daily_cap: number | null; schedule: ScheduleItem[] | null; day_gap_hours?: number };
  window: BroadcastWindow | null; pacing_seconds: number; safety: BroadcastSafety;
}, scheduledAt: string | null, eligible: number, preferGradual: boolean, tz: string, defaults: FormDefaults = {}): DeliveryForm {
  const r = o.ramp;
  const plan = defaultPlan(eligible, defaults.warmupPlan || DEFAULT_WARMUP_PLAN);
  const mode: DeliveryMode = r.mode !== "none" ? "gradual" : scheduledAt ? "schedule" : preferGradual ? "gradual" : "now";
  const base: DeliveryForm = {
    mode,
    when: scheduledAt ? isoToWhenText(scheduledAt, tz) : "",
    gradualStart: scheduledAt ? "schedule" : "now",
    ...plan,
    window: o.window ?? DEFAULT_WINDOW(),
    pacing: o.pacing_seconds || 60,
    dayGap: r.day_gap_hours ?? defaults.dayGap ?? DEFAULT_DAY_GAP_HOURS,
    safety: { ...DEFAULT_SAFETY, ...o.safety },
    advanced: o.safety?.preset === "custom",
  };
  if (r.mode === "schedule" && r.schedule?.length) { base.plan = "custom"; base.custom = r.schedule.join(", "); }
  else if (r.mode === "multiplier" && r.start) { base.plan = "preset"; base.presetStart = r.start; base.growth = growthOf(r.multiplier); }
  else if (r.mode === "flat" && r.daily_cap) { base.plan = "preset"; base.presetStart = r.daily_cap; base.growth = "flat"; }
  return base;
}

function growthOf(m: number | null): Growth {
  if (!m || m <= 1) return "flat";
  if (m < 1.375) return "1.25";
  if (m < 1.75) return "1.5";
  return "2";
}

export function growthLabel(g: Growth) { return g === "flat" ? "Flat" : `${g}×`; }

/** "Gradual · 50 → 1.25× · Balanced · window 09:00-17:00 IST" */
export function deliverySummary(f: DeliveryForm): string {
  const preset = f.safety.preset === "custom" ? "Custom safety" : cap(f.safety.preset);
  if (f.mode === "now") return `Now · 1 every ${f.pacing}s · ${preset}${firstEvents(f.safety)}`;
  if (f.mode === "schedule") return `Scheduled · 1 every ${f.pacing}s · ${preset}${firstEvents(f.safety)}`;
  const plan = f.plan === "custom" ? f.custom.replace(/\s+/g, " ") : f.growth === "flat" ? `${f.presetStart}/day` : `${f.presetStart} → ${f.growth}×`;
  const gap = dayGapValid(f.dayGap) ? (f.dayGap === 0 ? "no minimum gap" : `≥ ${gapLabel(f.dayGap)} between days`) : null;
  return [`Gradual · ${plan}`, gap, `${preset}${firstEvents(f.safety)}`, `window ${f.window.start}-${f.window.end} ${tzAbbr(f.window.tz)}`].filter(Boolean).join(" · ");
}

/** " + pauses on 1st bounce / complaint" for the summary line, or "" when both are off. */
function firstEvents(s: BroadcastSafety): string {
  const on = [s.pause_on_bounce && "bounce", s.pause_on_complaint && "complaint"].filter(Boolean);
  return on.length ? `, pauses on 1st ${on.join(" or ")}` : ", no first-event pause";
}

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/* =====================================================================================
 * safety copy
 * ===================================================================================== */

/** Fixed-decimal rate for stat strips and tables, so "98.0%" sits next to "44.9%". */
export function statPct(r: number, digits = 1) {
  return `${(r * 100).toFixed(digits)}%`;
}

export function pctStr(r: number) {
  const v = r * 100;
  return `${Number(v.toFixed(v < 0.1 ? 3 : v < 1 ? 2 : 1))}%`;
}

/** The consequence sentence parts: [text, mono][] so the page can wrap numbers in <Num>. */
export function safetySentence(s: BroadcastSafety): (string | { n: string })[] {
  const parts: (string | { n: string })[] = [
    "Auto-pause if hard bounces pass ", { n: pctStr(s.max_bounce_rate) }, " of settled (delivered + bounced) or complaints pass ",
    { n: pctStr(s.max_complaint_rate) }, " of delivered, once ", { n: String(s.min_sample) }, " have settled.",
  ];
  if (s.pause_on_bounce && s.pause_on_complaint) parts.push(" The first hard bounce (any day) and the first spam complaint on day ", { n: "1" }, " pause immediately.");
  else if (s.pause_on_bounce) parts.push(" The first hard bounce pauses immediately, on any day.");
  else if (s.pause_on_complaint) parts.push(" The first spam complaint on day ", { n: "1" }, " pauses immediately.");
  parts.push(" Sending never resumes on its own.");
  return parts;
}

/** The small-list arithmetic line, or null when one bounce at min_sample doesn't trip the limit. */
export function smallListLine(s: BroadcastSafety): (string | { n: string })[] | null {
  // With Pause on first bounce on, the first bad address pauses anyway: the rate arithmetic adds nothing.
  if (s.pause_on_bounce) return null;
  const one = 1 / Math.max(1, s.min_sample);
  if (!(one > s.max_bounce_rate)) return null;
  return [
    "At ", { n: String(s.min_sample) }, " settled, ", { n: "1" }, " hard bounce is ", { n: pctStr(one) },
    ", above this limit: the first bad address in day ", { n: "1" }, " will likely pause the send. Preflight removes invalid and typo addresses first.",
  ];
}

/** "8 h" / "1 day 6 h" for the day-gap hint. */
export function gapLabel(h: number): string {
  if (h === 0) return "no minimum";
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24), r = h % 24;
  return `${d} day${d === 1 ? "" : "s"}${r ? ` ${r} h` : ""}`;
}

/* =====================================================================================
 * time zones + natural-language schedule
 * ===================================================================================== */

export function browserTz(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

const FALLBACK_TZS = ["UTC", "America/Los_Angeles", "America/Denver", "America/Chicago", "America/New_York", "America/Sao_Paulo", "Europe/London", "Europe/Paris", "Europe/Berlin", "Africa/Lagos", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney"];
export function timeZones(current?: string): string[] {
  let list: string[] = FALLBACK_TZS;
  try {
    const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    if (fn) list = fn("timeZone");
  } catch { /* old browser */ }
  const out = new Set(["UTC", ...list]);
  if (current) out.add(current);
  return [...out];
}

export function tzAbbr(tz: string, at = new Date()): string {
  try {
    const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(at).find((x) => x.type === "timeZoneName")?.value;
    if (p && !/^GMT[+-]/.test(p)) return p;
    if (tz === "Asia/Kolkata" || tz === "Asia/Calcutta") return "IST";
    return p ?? tz;
  } catch { return tz; }
}

interface Wall { y: number; m: number; d: number; h: number; mi: number; wd: number }
const WD = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export function wallParts(date: Date, tz: string): Wall {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" });
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(date)) p[x.type] = x.value;
  return { y: +p.year!, m: +p.month!, d: +p.day!, h: +p.hour! % 24, mi: +p.minute!, wd: WD.indexOf((p.weekday ?? "Sun").slice(0, 3).toLowerCase()) };
}

/** UTC instant for a wall-clock time in `tz`. */
export function zonedToUtc(y: number, m: number, d: number, h: number, mi: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const off = (t: number) => { const w = wallParts(new Date(t), tz); return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi) - t; };
  let t = guess - off(guess);
  t = guess - off(t);
  return new Date(t);
}

const pad2 = (n: number) => String(n).padStart(2, "0");
function addDaysWall(w: Wall, n: number): { y: number; m: number; d: number } {
  const t = new Date(Date.UTC(w.y, w.m - 1, w.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

function parseClock(s: string): { h: number; mi: number } | null {
  const t = s.trim().toLowerCase().replace(/\s+/g, "");
  if (t === "noon") return { h: 12, mi: 0 };
  if (t === "midnight") return { h: 0, mi: 0 };
  const m = /^(\d{1,2})(?::(\d{2}))?(am|pm|a|p)?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = m[2] ? Number(m[2]) : 0;
  const ap = m[3];
  if (mi > 59) return null;
  if (ap) { if (h < 1 || h > 12) return null; if (ap.startsWith("p") && h !== 12) h += 12; if (ap.startsWith("a") && h === 12) h = 0; }
  else if (h > 23) return null;
  return { h, mi };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * "tomorrow 9am", "Fri 3pm", "monday at 09:30", "in 1 hour", "in 2 days", "today 17:00", "9pm",
 * "Dec 10 9am", "2026-12-10 09:00". Returns null when unreadable. Day-only inputs default to 09:00.
 */
export function parseWhen(input: string, tz: string, now = new Date()): Date | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, " ").replace(/\bat\b/g, "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  if (s === "now") return now;
  const rel = /^in (\d+(?:\.\d+)?) ?(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)$/.exec(s);
  if (rel) {
    const n = Number(rel[1]);
    const u = rel[2]!;
    const ms = u.startsWith("m") ? 60e3 : u.startsWith("h") ? 3600e3 : u.startsWith("d") ? 86400e3 : 7 * 86400e3;
    return new Date(now.getTime() + n * ms);
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[ t](\d{1,2}):(\d{2}))?$/.exec(s);
  if (iso) return zonedToUtc(+iso[1]!, +iso[2]!, +iso[3]!, iso[4] ? +iso[4] : 9, iso[5] ? +iso[5] : 0, tz);
  const w = wallParts(now, tz);
  const parts = s.split(" ");
  let day: { y: number; m: number; d: number } | null = null;
  let rest = parts;
  const first = parts[0]!;
  if (first === "today") { day = addDaysWall(w, 0); rest = parts.slice(1); }
  else if (first === "tomorrow" || first === "tmrw" || first === "tmr") { day = addDaysWall(w, 1); rest = parts.slice(1); }
  else if (WD.some((x) => first.startsWith(x)) && /^[a-z]+$/.test(first)) {
    const target = WD.findIndex((x) => first.startsWith(x));
    let diff = (target - w.wd + 7) % 7;
    rest = parts.slice(1);
    const clock = rest.length ? parseClock(rest.join("")) : { h: 9, mi: 0 };
    if (diff === 0 && clock && clock.h * 60 + clock.mi <= w.h * 60 + w.mi) diff = 7;
    day = addDaysWall(w, diff);
  } else if (MONTHS.some((x) => first.startsWith(x)) && parts[1] && /^\d{1,2}$/.test(parts[1])) {
    const mo = MONTHS.findIndex((x) => first.startsWith(x)) + 1;
    const d = Number(parts[1]);
    let y = w.y;
    if (mo < w.m || (mo === w.m && d < w.d)) y++;
    day = { y, m: mo, d };
    rest = parts.slice(2);
  }
  const clock = rest.length ? parseClock(rest.join("")) : day ? { h: 9, mi: 0 } : null;
  if (!clock) return null;
  if (!day) {
    // time only: today if still ahead, else tomorrow
    const ahead = clock.h * 60 + clock.mi > w.h * 60 + w.mi;
    day = addDaysWall(w, ahead ? 0 : 1);
  }
  return zonedToUtc(day.y, day.m, day.d, clock.h, clock.mi, tz);
}

/** "2026-12-10 09:00" in `tz`, for prefilling the schedule input from an ISO timestamp. */
export function isoToWhenText(iso: string, tz: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const w = wallParts(d, tz);
  return `${w.y}-${pad2(w.m)}-${pad2(w.d)} ${pad2(w.h)}:${pad2(w.mi)}`;
}

/** "Thu, Dec 10 · 09:00" in tz. */
export function fmtWall(d: Date, tz: string, withYear = false): string {
  try {
    const day = d.toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}) });
    const time = d.toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    return `${day} · ${time}`;
  } catch { return d.toISOString(); }
}

export function fmtClock(d: Date, tz?: string): string {
  try { return d.toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); } catch { return ""; }
}

/** "Thu, Dec 10 · 09:00 Asia/Kolkata (03:30 UTC)" */
export function fmtWhenFull(d: Date, tz: string): string {
  return `${fmtWall(d, tz)} ${tz}${tz === "UTC" ? "" : ` (${fmtClock(d, "UTC")} UTC)`}`;
}

export interface WhenCheck { date: Date | null; error: string | null }
export function checkWhen(text: string, tz: string, now = new Date()): WhenCheck {
  if (!text.trim()) return { date: null, error: "Pick a time." };
  const d = parseWhen(text, tz, now);
  if (!d) return { date: null, error: "Couldn't read that time. Try 'tomorrow 9am' or 2026-12-10 09:00." };
  if (d.getTime() < now.getTime() - 60e3) return { date: d, error: "That time is in the past." };
  if (d.getTime() > now.getTime() + 30 * 86400e3) return { date: d, error: "Schedule at most 30 days ahead." };
  return { date: d, error: null };
}

/* ---------- send window ---------- */

const toMin = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };
export const windowMinutes = (w: BroadcastWindow) => Math.max(0, toMin(w.end) - toMin(w.start));
export const windowValid = (w: BroadcastWindow) => /^\d{2}:\d{2}$/.test(w.start) && /^\d{2}:\d{2}$/.test(w.end) && toMin(w.end) > toMin(w.start);

/** When the first batch actually goes, given a start instant and a send window. `outside` = start fell outside it. */
export function firstBatch(start: Date, w: BroadcastWindow | null): { at: Date; outside: boolean } {
  if (!w || !windowValid(w)) return { at: start, outside: false };
  const wall = wallParts(start, w.tz);
  const cur = wall.h * 60 + wall.mi;
  const s = toMin(w.start), e = toMin(w.end);
  if (cur >= s && cur < e) return { at: start, outside: false };
  const target = cur < s ? addDaysWall(wall, 0) : addDaysWall(wall, 1);
  return { at: zonedToUtc(target.y, target.m, target.d, Math.floor(s / 60), s % 60, w.tz), outside: true };
}

/** Hours needed to send `n` at one per `pacing` seconds. */
export const hoursFor = (n: number, pacing: number) => (n * Math.max(1, pacing)) / 3600;
