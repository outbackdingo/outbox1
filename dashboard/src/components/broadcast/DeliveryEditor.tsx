import { useEffect, useMemo, useState, type ReactNode } from "react";
import { CaretDown, CaretRight, Warning } from "@phosphor-icons/react";
import type { BroadcastSafety, RampProjection, SafetyPreset } from "../../api";
import { Field, Input, Num, RampChart, Segmented, Select, Toggle } from "../../ui";
import {
  DEFAULT_WARMUP_PLAN, MAX_DAY_GAP_HOURS, SAFETY_PRESETS, START_PRESETS, dayGapValid, daysLine, gapLabel, hoursFor, parseScheduleText,
  safetySentence, smallListLine, timeZones, windowMinutes, windowValid, type DeliveryForm, type Growth, type ScheduleItem,
} from "./delivery";

/* Delivery fields shared by the composer (§5.5.1 section 4) and the detail "Adjust settings" drawer. */

export type SetForm = (patch: Partial<DeliveryForm>) => void;

/** Renders sentence parts, wrapping {n} in <Num> (rule 9). */
export function Sentence({ parts, strong }: { parts: (string | { n: string })[]; strong?: boolean }) {
  return (
    <>
      {parts.map((p, i) => (typeof p === "string" ? <span key={i}>{p}</span> : <Num key={i} className={strong ? "text-fg" : "text-fg-2"}>{p.n}</Num>))}
    </>
  );
}

/* ---------- plan ---------- */

export function PlanEditor({ form, set, disabled, hideGap }: { form: DeliveryForm; set: SetForm; disabled?: boolean; /** The gap lives in DeliveryAdvanced when the caller places it there. */ hideGap?: boolean }) {
  const parsed = useMemo(() => parseScheduleText(form.custom), [form.custom]);
  return (
    <div className="grid gap-4">
      <Field label="Plan">
        <Segmented label="Plan" value={form.plan} onChange={(v) => !disabled && set({ plan: v })} options={[{ id: "preset", label: "Preset" }, { id: "custom", label: "Custom" }]} />
      </Field>
      {form.plan === "preset" ? (
        <div className="grid gap-4">
          <Field label="Starting volume" hint="Day 1 sends this many, then grows by the factor below.">
            <Segmented
              label="Starting volume" value={String(form.presetStart)} onChange={(v) => !disabled && set({ presetStart: Number(v) })}
              options={START_PRESETS.map((n) => ({
                id: String(n),
                label: <span className="inline-flex items-center gap-1"><Num>{n}</Num>{n === 50 && <span className="mono text-[10px] text-accent">rec</span>}</span>,
              }))}
            />
          </Field>
          <Field label="Growth">
            <Segmented<Growth>
              label="Growth" value={form.growth} onChange={(v) => !disabled && set({ growth: v })}
              options={[{ id: "flat", label: "Flat" }, { id: "1.25", label: <Num>1.25×</Num> }, { id: "1.5", label: <Num>1.5×</Num> }, { id: "2", label: <Num>2×</Num> }]}
            />
          </Field>
        </div>
      ) : (
        <Field
          label="Daily volumes"
          htmlFor="ramp-custom"
          error={parsed.error ? <span>{parsed.error}</span> : undefined}
          hint={<>Comma-separated. End with <span className="mono text-fg-2">rest</span> to send everything left that day; otherwise the last number repeats.</>}
        >
          <Input id="ramp-custom" mono value={form.custom} disabled={disabled} invalid={!!parsed.error} onChange={(e) => set({ custom: e.target.value })} placeholder={DEFAULT_WARMUP_PLAN} />
          {parsed.error && parsed.bad != null && (
            <div className="mono text-[12px] mt-[6px] flex flex-wrap gap-x-[6px]" aria-hidden>
              {parsed.tokens.map((t, i) => (
                <span key={i} style={i === parsed.bad ? { color: "var(--danger)", background: "var(--danger-soft)", borderRadius: 4, padding: "0 3px" } : { color: "var(--faint)" }}>{t}</span>
              ))}
            </div>
          )}
        </Field>
      )}
      {!hideGap && <DayGapField value={form.dayGap} onChange={(dayGap) => set({ dayGap })} disabled={disabled} />}
    </div>
  );
}

/** Minimum hours between ramp days (the day-advance gate). Shared by the composer, the adjust drawer and Settings. */
export function DayGapField({ value, onChange, disabled, id = "day-gap", label = "Minimum gap between days", explain = true }: {
  value: number; onChange: (h: number) => void; disabled?: boolean; id?: string; label?: ReactNode; explain?: boolean;
}) {
  // The text is local so an emptied field stays empty (value is NaN, invalid) instead of snapping to a number.
  const [text, setText] = useState(String(value));
  useEffect(() => { if (Number.isFinite(value) && Number(text) !== value) setText(String(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const bad = text === "" || !dayGapValid(value);
  return (
    <Field
      label={label}
      htmlFor={id}
      error={bad ? <>Between <Num>0</Num> and <Num>{MAX_DAY_GAP_HOURS}</Num> whole hours</> : undefined}
      hint={!bad && explain ? (
        value === 0 ? (
          <span style={{ color: "var(--warn)" }}>No minimum wait: the next day can start as soon as a later date's window opens, before the previous day's bounces and complaints have arrived.</span>
        ) : (
          <>The next day starts at least <Num className="text-fg-2">{gapLabel(value)}</Num> after the previous day's last batch, on a later date and inside the window (possibly mid-window), so most of its bounces and complaints arrive first.</>
        )
      ) : undefined}
    >
      <div className="flex items-center gap-2 text-[13px] text-fg-2">
        <Input id={id} mono inputMode="numeric" value={text} disabled={disabled} invalid={bad} style={{ width: 80 }}
          onChange={(e) => { const t = e.target.value.replace(/[^\d]/g, "").slice(0, 3); setText(t); onChange(t === "" ? NaN : Number(t)); }} />
        <span>hours</span>
      </div>
    </Field>
  );
}

/* ---------- window + pacing ---------- */

export function WindowEditor({ form, set, largestDay, disabled, hidePacing }: { form: DeliveryForm; set: SetForm; largestDay?: { day: number; n: number } | null; disabled?: boolean; /** Pacing lives in DeliveryAdvanced when the caller places it there. */ hidePacing?: boolean }) {
  const tzs = useMemo(() => timeZones(form.window.tz), [form.window.tz]);
  const valid = windowValid(form.window);
  const winH = windowMinutes(form.window) / 60;
  const need = largestDay ? hoursFor(largestDay.n, form.pacing) : 0;
  const pacingBad = !pacingValid(form.pacing);
  return (
    <div className="grid gap-4">
      <Field label="Send window" error={valid ? undefined : "The end must be later than the start (no overnight windows)."}>
        <div className="flex flex-wrap items-center gap-2">
          <Input type="time" mono aria-label="Window start" value={form.window.start} disabled={disabled} invalid={!valid} onChange={(e) => set({ window: { ...form.window, start: e.target.value } })} style={{ width: 132 }} />
          <span className="text-faint text-[12px]">to</span>
          <Input type="time" mono aria-label="Window end" value={form.window.end} disabled={disabled} invalid={!valid} onChange={(e) => set({ window: { ...form.window, end: e.target.value } })} style={{ width: 132 }} />
          <Select aria-label="Time zone" value={form.window.tz} disabled={disabled} onChange={(v) => set({ window: { ...form.window, tz: v } })} className="min-w-0 basis-full sm:basis-[180px] flex-1" style={{ maxWidth: 240 }}>
            {tzs.map((z) => <option key={z} value={z}>{z}</option>)}
          </Select>
        </div>
      </Field>
      {!hidePacing && <PacingField form={form} set={set} disabled={disabled} />}
      {largestDay && valid && !pacingBad && largestDay.n > 0 && (
        <p className="text-[12px] flex items-start gap-2" style={{ color: need > winH ? "var(--warn)" : "var(--muted)" }}>
          {need > winH && <Warning size={13} weight="bold" className="mt-[2px] flex-none" />}
          {need > winH ? (
            <span><Num className="text-fg-2">{largestDay.n.toLocaleString("en-US")}</Num> won't fit on day <Num>{largestDay.day}</Num>: it needs <Num>{fmtH(need)}</Num> at this pace and the window is <Num>{fmtH(winH)}</Num>. The rest spills to the next day.</span>
          ) : (
            <span>Day <Num>{largestDay.day}</Num> needs <Num className="text-fg-2">{fmtH(need)}</Num> at this pace; the window is <Num className="text-fg-2">{fmtH(winH)}</Num>.</span>
          )}
        </p>
      )}
    </div>
  );
}

const pacingValid = (n: number) => Number.isInteger(n) && n >= 1 && n <= 3600;

/** Seconds between emails. Works with or without a send window. */
export function PacingField({ form, set, disabled, id = "pacing" }: { form: DeliveryForm; set: SetForm; disabled?: boolean; id?: string }) {
  const bad = !pacingValid(form.pacing);
  return (
    <Field
      label="Pacing"
      htmlFor={id}
      error={bad ? "Between 1 and 3,600 seconds." : undefined}
      hint={!bad ? <>≈ <Num>{Math.floor(3600 / Math.max(1, form.pacing)).toLocaleString("en-US")}</Num>/hour</> : undefined}
    >
      <div className="flex items-center gap-2 text-[13px] text-fg-2">
        <span><Num>1</Num> email every</span>
        <Input id={id} mono inputMode="numeric" value={String(form.pacing)} disabled={disabled} invalid={bad} style={{ width: 80 }}
          onChange={(e) => { const n = Number(e.target.value.replace(/[^\d]/g, "")); set({ pacing: Number.isFinite(n) ? n : 0 }); }} />
        <span>s</span>
      </div>
    </Field>
  );
}

const fmtH = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${Number(h.toFixed(1))} h`);

/* ---------- safety ---------- */

const fmtPct = (r: number) => `${Number((r * 100).toFixed(3))}%`;

/** Preset, its one-line sentence and the first-event pauses (visible: they decide whether a bad list stops early). Custom rates live in DeliveryAdvanced. */
export function SafetyEditor({ safety, onChange, onCustom, disabled, compact }: {
  safety: BroadcastSafety; onChange: (s: BroadcastSafety) => void; /** Picking "Custom" has nothing to show here; the caller opens its Advanced section. */ onCustom?: () => void; disabled?: boolean;
  /** One short line instead of the full sentence (the exact rates sit in Advanced). */ compact?: boolean;
}) {
  const small = smallListLine(safety);
  return (
    <div className="grid gap-3">
      <Field label={compact ? undefined : "Safety"}>
        <Segmented<SafetyPreset>
          label="Safety preset" value={safety.preset === "custom" ? ("custom" as SafetyPreset) : safety.preset}
          onChange={(v) => { if (disabled) return; if (v === "custom") { onCustom?.(); return; } onChange({ ...safety, preset: v, ...SAFETY_PRESETS[v] }); }}
          options={[
            { id: "conservative", label: "Conservative" }, { id: "balanced", label: "Balanced" }, { id: "aggressive", label: "Aggressive" },
            ...(safety.preset === "custom" ? [{ id: "custom" as SafetyPreset, label: "Custom" }] : []),
          ]}
        />
      </Field>
      {compact ? (
        <p className="text-[12.5px] text-muted">Auto-pauses above <Num>{fmtPct(safety.max_bounce_rate)}</Num> bounces or <Num>{fmtPct(safety.max_complaint_rate)}</Num> complaints.</p>
      ) : <p className="text-[12.5px] text-muted leading-[1.55] max-w-[64ch]"><Sentence parts={safetySentence(safety)} /></p>}
      {!compact && small && <p className="text-[12px] text-faint leading-[1.55] max-w-[64ch]"><Sentence parts={small} /></p>}
      <div className="grid gap-[10px] pt-1">
        <PauseRule
          checked={safety.pause_on_bounce} disabled={disabled} onChange={(v) => !disabled && onChange({ ...safety, pause_on_bounce: v })}
          title="Pause on first bounce" note="Once. After you resume, only the rate limits pause it."
        />
        <PauseRule
          checked={safety.pause_on_complaint} disabled={disabled} onChange={(v) => !disabled && onChange({ ...safety, pause_on_complaint: v })}
          title="Pause on first complaint" note={<>Day <Num>1</Num> only.</>}
        />
      </div>
    </div>
  );
}

/** True when an Advanced field holds a value that blocks launch (so the section must be open). */
export function advancedInvalid(form: DeliveryForm, showGap: boolean): boolean {
  return !pacingValid(form.pacing) || (showGap && !dayGapValid(form.dayGap));
}

/** The collapsed row's one-line summary of every value inside Advanced. */
export function advancedSummary(form: DeliveryForm, showGap: boolean): string {
  const parts: string[] = [];
  if (showGap && dayGapValid(form.dayGap)) parts.push(form.dayGap === 0 ? "no gap" : `${gapLabel(form.dayGap)} gap`);
  parts.push(pacingValid(form.pacing) ? `1 every ${form.pacing} s` : "pacing invalid");
  if (form.safety.preset === "custom") parts.push("custom rates");
  return parts.join(" · ");
}

/** One disclosure for the fields most people never touch: day gap (gradual), pacing, custom rates. */
export function DeliveryAdvanced({ form, set, open, onOpenChange, showGap = true, disabled, lead, leadSummary, leadInvalid }: {
  form: DeliveryForm; set: SetForm; open: boolean; onOpenChange: (v: boolean) => void; showGap?: boolean; disabled?: boolean;
  /** Fields the caller moves in here (the send window), shown first; leadSummary joins the collapsed line. */
  lead?: ReactNode; leadSummary?: string; leadInvalid?: boolean;
}) {
  const safety = form.safety;
  const invalid = advancedInvalid(form, showGap) || !!leadInvalid;
  // An invalid field must never sit hidden behind a closed row.
  useEffect(() => { if (invalid && !open) onOpenChange(true); }, [invalid]); // eslint-disable-line react-hooks/exhaustive-deps
  const setNum = (k: "max_bounce_rate" | "max_complaint_rate", pctText: string) => {
    const v = Number(pctText) / 100;
    if (Number.isFinite(v) && v > 0 && v < 1) set({ safety: { ...safety, preset: "custom", [k]: v } });
  };
  const change = (s: BroadcastSafety) => set({ safety: s });
  return (
    <section className="border-t border-line">
      <button
        type="button" aria-expanded={open} aria-controls="delivery-advanced" onClick={() => onOpenChange(!open)}
        className="flex items-center gap-2 w-full min-w-0 py-[10px] text-left text-[13px] text-fg-2 hover:text-fg transition-colors"
      >
        {open ? <CaretDown size={11} className="flex-none" /> : <CaretRight size={11} className="flex-none" />}
        <span className="font-medium flex-none">Advanced</span>
        {!open && <span className="mono text-[12px] text-faint truncate min-w-0">{[leadSummary, advancedSummary(form, showGap)].filter(Boolean).join(" · ")}</span>}
        {!open && invalid && <Warning size={12} weight="bold" className="text-danger flex-none" />}
      </button>
      {open && (
        <div id="delivery-advanced" className="grid gap-4 pt-1 pb-1">
          {lead}
          {showGap && <DayGapField value={form.dayGap} onChange={(dayGap) => set({ dayGap })} disabled={disabled} />}
          <PacingField form={form} set={set} disabled={disabled} id="pacing-adv" />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Max bounce rate" hint="% of settled">
              <Input mono inputMode="decimal" disabled={disabled} defaultValue={String(Number((safety.max_bounce_rate * 100).toFixed(3)))} key={`b${safety.max_bounce_rate}`} onBlur={(e) => setNum("max_bounce_rate", e.target.value)} />
            </Field>
            <Field label="Max complaint rate" hint="% of delivered">
              <Input mono inputMode="decimal" disabled={disabled} defaultValue={String(Number((safety.max_complaint_rate * 100).toFixed(3)))} key={`c${safety.max_complaint_rate}`} onBlur={(e) => setNum("max_complaint_rate", e.target.value)} />
            </Field>
            <Field label="Minimum sample" hint="settled before rates arm">
              <Input mono inputMode="numeric" disabled={disabled} value={String(safety.min_sample)} onChange={(e) => { const n = Number(e.target.value.replace(/[^\d]/g, "")); change({ ...safety, preset: "custom", min_sample: Math.max(1, Math.min(10000, n || 1)) }); }} />
            </Field>
          </div>
        </div>
      )}
    </section>
  );
}

/** One first-event pause rule: switch, name, consequence. The preset is about rates, so these never change it. */
export function PauseRule({ checked, onChange, disabled, title, note }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title: string; note: ReactNode }) {
  return (
    <label className={`grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 items-start ${disabled ? "" : "cursor-pointer"}`}>
      <span className="pt-[1px]"><Toggle checked={checked} disabled={disabled} onChange={onChange} label={title} /></span>
      <span className="min-w-0">
        <span className="block text-[13px] text-fg-2">{title}</span>
        <span className="block text-[12px] text-faint leading-[1.5] mt-[1px]">{note}</span>
      </span>
    </label>
  );
}

/* ---------- ramp projection ---------- */

export function RampProjectionView({ projection, schedule, headline, showDays = true }: { projection: RampProjection; schedule?: ScheduleItem[] | null; headline?: ReactNode; /** The "D1 40 · D2 80" line; the chart already labels each bar. */ showDays?: boolean }) {
  return (
    <div className="min-w-0">
      <RampChart projection={projection} headline={headline} />
      {showDays && projection.days.length > 0 && <p className="mono text-[12px] text-muted mt-3 break-words">{daysLine(projection, schedule)}</p>}
    </div>
  );
}
