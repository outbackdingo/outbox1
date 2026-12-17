import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Play } from "@phosphor-icons/react";
import { broadcastsApi, type Broadcast, type HealthStats, type RampDay } from "../../api";
import { Button, Callout, Drawer, Field, Input, Modal, Num, Popover, useAction } from "../../ui";
import { DeliveryAdvanced, PlanEditor, SafetyEditor, WindowEditor } from "./DeliveryEditor";
import { dayGapValid, firstBatch, fmtClock, fmtWall, formFromBroadcast, parseScheduleText, pctStr, tzAbbr, warmupFromForm, windowValid, type DeliveryForm } from "./delivery";

/* Pause callouts for every pause kind, the Resume control (typed confirm for hard stops) and the
   "Adjust settings" drawer (DESIGN_SPEC §5.6). */

const AUTO_KINDS = new Set(["auto", "hard_stop", "health", "no_events"]);

/** Clock time in the broadcast's zone, labelled when that zone differs from the viewer's (as the Activity feed does). */
function when(iso: string | null | undefined, tz?: string) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const label = tz && tz !== local && tzAbbr(tz, d) !== tzAbbr(local, d) ? ` ${tzAbbr(tz, d)}` : "";
  return fmtClock(d, tz) + label;
}
function dateOnly(iso: string | null | undefined) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function healthBlocks(h: HealthStats | undefined): boolean {
  return !!h && (h.level === "critical" || h.level === "suspended");
}

/** Danger for automatic kinds, warn for manual. Copy per pause.kind. */
export function PauseCallout({ b, actions, health }: { b: Broadcast; actions: ReactNode; health?: HealthStats }) {
  const o = b.outbox;
  const p = o.pause;
  const tz = o.window?.tz;
  const at = when(p.at, tz);
  const cancelOn = dateOnly(p.auto_cancel_at);
  const kind = p.kind ?? "manual";
  const tone = AUTO_KINDS.has(kind) ? "danger" : "warn";
  let title: ReactNode;
  let body: ReactNode = null;

  const metricLine = () => {
    if (p.metric === "first_complaint") return <>the first spam complaint arrived on day <Num>1</Num></>;
    if (p.metric === "first_bounce") return <>{(p.value ?? o.counts.bounced) > 1 ? <>the first hard bounces arrived (<Num>{p.value ?? o.counts.bounced}</Num>)</> : "the first hard bounce arrived"}</>;
    const label = p.metric === "complaint" ? "complaint rate" : "bounce rate";
    const sample = p.metric === "complaint"
      ? <> (<Num>{o.counts.complained}</Num> of <Num>{o.counts.delivered.toLocaleString("en-US")}</Num> delivered)</>
      : <> (<Num>{o.counts.bounced}</Num> of <Num>{o.rates.settled.toLocaleString("en-US")}</Num> delivered+bounced)</>;
    return <>{label} <Num className="text-fg">{p.value != null ? pctStr(p.value) : "—"}</Num> passed the <Num className="text-fg">{p.threshold != null ? pctStr(p.threshold) : "—"}</Num> limit{sample}</>;
  };

  switch (kind) {
    case "manual":
      // The cron also pauses with kind 'manual' when PUBLIC_URL is missing or a send fails systemically
      // (FEATURE_PLAN §4). The API only exposes bounce/complaint metrics, so tell them apart by the stored reason.
      if (p.reason?.startsWith("Public URL missing")) {
        title = <>Paused automatically{at && <> at <Num>{at}</Num></>}: no public URL for unsubscribe links.</>;
        body = <>Set <span className="mono text-fg">PUBLIC_URL</span> to the https address of this Worker, then resume.</>;
      } else if (p.reason?.startsWith("Sending failed:")) {
        title = <>Paused automatically{at && <> at <Num>{at}</Num></>}: sending failed.</>;
        body = <>{p.reason.slice("Sending failed:".length).trim()}</>;
      } else {
        title = <>Paused by you{at && <> at <Num>{at}</Num></>}.</>;
        body = p.reason ? <>{p.reason}</> : null;
      }
      break;
    case "auto":
      title = <>Paused automatically{at && <> at <Num>{at}</Num></>}: {metricLine()}.</>;
      if (p.metric === "first_bounce")
        body = <>Pause on first bounce is on. Resuming acknowledges it: later bounces only pause past the <Num>{pctStr(o.safety.max_bounce_rate)}</Num> bounce limit or the hard stop.</>;
      break;
    case "hard_stop":
      title = <>Hard stop{at && <> at <Num>{at}</Num></>}: <Num className="text-fg">{o.counts.bounced}</Num> of <Num className="text-fg">{o.counts.sent.toLocaleString("en-US")}</Num> sent bounced ({o.counts.sent > 0 ? <Num>{pctStr(o.counts.bounced / o.counts.sent)}</Num> : "—"}).</>;
      body = <>{p.reason?.includes("Reached after it was paused") && "More bounces arrived after the first pause and crossed the hard stop. "}Resume requires typing <span className="mono text-fg">RESUME</span> and lowering the daily cap.</>;
      break;
    case "health":
      title = <>Paused because account health reached {health?.level ? health.level.charAt(0).toUpperCase() + health.level.slice(1) : "Critical"}{health?.bounce_rate_7d != null && <> (bounce <Num>{pctStr(health.bounce_rate_7d)}</Num> over <Num>7</Num> days)</>}.</>;
      body = healthBlocks(health) ? "Resume unlocks once account health is back below Critical." : "Account health is below Critical again, so you can resume.";
      break;
    case "no_events":
      title = <>Paused: <Num className="text-fg">{o.counts.sent.toLocaleString("en-US")}</Num> sent but no delivery events arrived in <Num>30</Num> minutes.</>;
      body = <>Auto-pause can't protect this send without them. Resume is allowed once an event arrives.</>;
      break;
  }
  return (
    <Callout tone={tone} title={title} actions={actions}>
      {body && <div>{body}</div>}
      <div className={body ? "mt-1 text-muted" : "text-muted"}>
        Orangepost never resumes on its own.{cancelOn && <> If left paused, it is canceled on <Num>{cancelOn}</Num>.</>}
      </div>
    </Callout>
  );
}

/** Resume: a confirm popover stating where it picks up; hard stops open the typed-confirm modal. */
export function ResumeControl({ b, health, onDone, size = "md", rampDays }: { b: Broadcast; health?: HealthStats; onDone: () => void; size?: "sm" | "md"; rampDays?: RampDay[] }) {
  const o = b.outbox;
  const kind = o.pause.kind;
  const [modal, setModal] = useState(false);
  const resume = useAction((body: { confirm?: "RESUME"; daily_cap?: number }) => broadcastsApi.resume(b.id, body), { success: "Resumed", onSuccess: () => { setModal(false); onDone(); } });
  const blocked = kind === "health" && healthBlocks(health);
  // The engine resumes the current ramp batch with cap - ramp day_sent (not the calendar-day counter).
  const daySent = o.ramp.day_sent ?? o.sent_today;
  const batchDone = o.cap_today != null && (!!o.ramp.day_done_at || daySent >= o.cap_today);
  const left = o.cap_today != null && !batchDone ? Math.max(0, o.cap_today - daySent) : null;
  const nextDay = batchDone ? o.ramp.day + 1 : o.ramp.day;
  const nextCap = batchDone ? rampDays?.find((d) => d.day === nextDay)?.planned ?? null : null;
  const next = firstBatch(new Date(), o.window);
  const nextLabel = o.window ? fmtClock(next.at, o.window.tz) : "now";

  if (kind === "hard_stop") {
    return (
      <>
        <Button variant="accent" size={size} icon={<Play size={13} weight="fill" />} onClick={() => setModal(true)}>Resume</Button>
        <HardStopModal open={modal} onClose={() => setModal(false)} currentCap={o.cap_today ?? o.ramp.daily_cap ?? o.ramp.start ?? null} busy={resume.busy} error={resume.error}
          onConfirm={(cap) => void resume.run({ confirm: "RESUME", daily_cap: cap })} />
      </>
    );
  }
  if (blocked) {
    return <span title="Account health is still Critical or worse. Resume unlocks once it drops below Critical."><Button variant="accent" size={size} disabled icon={<Play size={13} weight="fill" />}>Resume</Button></span>;
  }
  return (
    <Popover
      align="right" width={320} className="max-w-[calc(100vw-24px)]"
      trigger={({ open, toggle }) => <Button variant="accent" size={size} aria-expanded={open} onClick={toggle} icon={<Play size={13} weight="fill" />}>Resume</Button>}
    >
      {(close) => (
        <div className="p-4">
          <p className="text-[13px] text-fg-2 leading-[1.55]">
            {batchDone ? <>Day <Num className="text-fg">{o.ramp.day}</Num>'s batch is done. Resumes with day <Num className="text-fg">{nextDay}</Num></> : <>Resumes at day <Num className="text-fg">{nextDay}</Num></>}
            {left != null ? <> with <Num className="text-fg">{left.toLocaleString("en-US")}</Num> left in this batch</> : nextCap != null ? <> (cap <Num className="text-fg">{nextCap.toLocaleString("en-US")}</Num>)</> : null}.
            {" "}Next batch at <Num className="text-fg">{nextLabel}</Num>{o.window ? (next.outside ? <> (<Num>{fmtWall(next.at, o.window.tz)}</Num>, outside the window now)</> : " (inside the window)") : null}.
          </p>
          <p className="text-[12px] text-muted mt-2">Resuming never resets counters or the ramp day.</p>
          <div className="flex justify-end gap-2 mt-4">
            <Button variant="ghost" size="sm" onClick={close}>Cancel</Button>
            <Button variant="accent" size="sm" busy={resume.busy} onClick={async () => { const r = await resume.run({}); if (r) close(); }}>Resume</Button>
          </div>
        </div>
      )}
    </Popover>
  );
}

function HardStopModal({ open, onClose, currentCap, onConfirm, busy, error }: {
  open: boolean; onClose: () => void; currentCap: number | null; onConfirm: (cap: number) => void; busy?: boolean; error?: string | null;
}) {
  const [cap, setCap] = useState("");
  const [phrase, setPhrase] = useState("");
  useEffect(() => { if (open) { setCap(currentCap ? String(Math.max(1, Math.floor(currentCap / 2))) : ""); setPhrase(""); } }, [open, currentCap]);
  const n = Number(cap);
  const capOk = Number.isInteger(n) && n >= 1 && (currentCap == null || n < currentCap);
  const ok = capOk && phrase.trim() === "RESUME";
  return (
    <Modal
      open={open} onClose={onClose} title="Resume after a hard stop"
      sub="Bounces passed the hard-stop limit. Lower the daily cap so the next batch is smaller."
      footer={<><Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button><Button variant="danger-solid" disabled={!ok} busy={busy} onClick={() => onConfirm(n)}>Resume</Button></>}
    >
      <div className="grid gap-4">
        <Field label="New daily cap" htmlFor="hs-cap" error={cap && !capOk ? <>Must be a whole number below <Num>{currentCap ?? "the current cap"}</Num>.</> : undefined}
          hint={currentCap != null ? <>Current cap <Num>{currentCap.toLocaleString("en-US")}</Num>. The rest of the plan becomes flat at this cap.</> : "The rest of the plan becomes flat at this cap."}>
          <Input id="hs-cap" mono inputMode="numeric" value={cap} invalid={!!cap && !capOk} onChange={(e) => setCap(e.target.value.replace(/[^\d]/g, ""))} />
        </Field>
        <div>
          <label className="label" htmlFor="hs-phrase">Type <span className="mono inline-flex items-center px-[6px] h-[20px] rounded-[4px] bg-active text-fg align-middle">RESUME</span> to confirm</label>
          <input id="hs-phrase" className="input mono" autoComplete="off" spellCheck={false} value={phrase} onChange={(e) => setPhrase(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && ok && !busy) onConfirm(n); }} />
        </div>
        {error && <p className="field-error !mt-0">{error}</p>}
      </div>
    </Modal>
  );
}

/** Adjust settings while paused: caps (plan), window, pacing, thresholds. */
export function AdjustDrawer({ b, open, onClose, onSaved }: { b: Broadcast; open: boolean; onClose: () => void; onSaved: () => void }) {
  // Seed once per open. The detail page re-polls `b` every 30s while paused; re-seeding on that would wipe edits.
  const seed = (bb: Broadcast): DeliveryForm => ({
    ...formFromBroadcast(bb.outbox, null, bb.outbox.counts.total, true, bb.outbox.window?.tz ?? "UTC"),
    mode: bb.outbox.ramp.mode === "none" ? "now" : "gradual",
  });
  const latest = useRef(b);
  latest.current = b;
  const [form, setForm] = useState<DeliveryForm>(() => seed(b));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (open) setForm(seed(latest.current)); }, [open]);
  const set = (patch: Partial<DeliveryForm>) => setForm((f) => ({ ...f, ...patch }));
  const gradual = form.mode === "gradual";
  const planErr = gradual && form.plan === "custom" && !!parseScheduleText(form.custom).error;
  const invalid = planErr || (gradual && (!windowValid(form.window) || !dayGapValid(form.dayGap))) || form.pacing < 1 || form.pacing > 3600;
  const save = useAction(
    () => broadcastsApi.update(b.id, {
      ...(gradual ? { warmup: warmupFromForm(form), window: form.window } : {}),
      pacing_seconds: form.pacing,
      safety: form.safety,
    }),
    { success: "Settings saved", onSuccess: () => { onSaved(); onClose(); } },
  );
  return (
    <Drawer
      open={open} onClose={onClose} title="Adjust settings" sub="Applies from the next batch. Counters and the ramp day are kept."
      footer={<><Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={invalid} busy={save.busy} onClick={() => void save.run()}>Save</Button></>}
    >
      <div className="grid gap-6">
        {gradual ? (
          <>
            <PlanEditor form={form} set={set} hideGap />
            <WindowEditor form={form} set={set} hidePacing />
          </>
        ) : (
          <p className="text-[13px] text-muted">This broadcast sends without a daily cap. Pacing and safety still apply.</p>
        )}
        <SafetyEditor safety={form.safety} onChange={(s) => set({ safety: s })} onCustom={() => set({ advanced: true })} />
        <DeliveryAdvanced form={form} set={set} open={form.advanced} onOpenChange={(v) => set({ advanced: v })} showGap={gradual} />
        <p className="text-[12px] text-faint">Window times are in <span className="mono">{form.window.tz}</span> ({tzAbbr(form.window.tz)}).</p>
        <a className="link-muted text-[12px] inline-flex items-center gap-1" href="#/settings">Broadcast defaults in Settings <ArrowRight size={11} /></a>
      </div>
    </Drawer>
  );
}
