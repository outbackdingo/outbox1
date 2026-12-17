import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CaretDown, CaretRight, CheckCircle, PaperPlaneTilt, Warning, WarningOctagon } from "@phosphor-icons/react";
import { broadcastsApi, suppressionsApi, ApiError, type PreflightCheck, type PreflightResult } from "../../api";
import { navigate } from "../../router";
import { Button, Callout, Drawer, HoldButton, MetaGrid, Num, Skeleton, StatusTile, toast, type MetaItem } from "../../ui";

/* Review & send (DESIGN_SPEC §5.5.4): recap, preflight checklist (critical → warning → ok), overridable
   criticals behind a typed "SEND ANYWAY", and the hold-to-send button. */

const ORDER = { critical: 0, warning: 1, ok: 2 } as const;
const PHRASE = "SEND ANYWAY";

export function ReviewDrawer({ open, onClose, broadcastId, recap, eligibleFallback, firstBatch, scheduledAt, gradual, beforeLaunch, onAddUnsubscribe, onLaunched, extraWarnings, onEligible }: {
  open: boolean; onClose: () => void; broadcastId: string; recap: MetaItem[]; eligibleFallback: number | null;
  firstBatch: ReactNode; scheduledAt: string | null; gradual: boolean;
  beforeLaunch: () => Promise<boolean>; onAddUnsubscribe: () => void; onLaunched: (r: { eligible: number }) => void;
  /** client-side warnings shown above the server checklist (e.g. "Now" on a new domain) */
  extraWarnings?: ReactNode[];
  /** called with the eligible count after each successful preflight */
  onEligible?: (n: number) => void;
}) {
  const [res, setRes] = useState<PreflightResult | null>(null);
  const [err, setErr] = useState<ApiError | null>(null);
  const [running, setRunning] = useState(false);
  const [showOk, setShowOk] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [launching, setLaunching] = useState(false);
  const [launchErr, setLaunchErr] = useState<string | null>(null);
  const [fixing, setFixing] = useState<string | null>(null);

  const run = useCallback(async () => {
    setRunning(true); setErr(null);
    try {
      const saved = await beforeLaunch();
      if (!saved) throw new ApiError("Couldn't save the latest edits. Fix the save error, then run the checks again.", 0, "not_saved");
      const r = await broadcastsApi.preflight(broadcastId);
      setRes(r);
      onEligible?.(r.eligible);
    } catch (e) {
      setErr(e instanceof ApiError ? e : new ApiError((e as Error).message, 0));
      setRes(null);
    } finally {
      setRunning(false);
    }
  }, [beforeLaunch, broadcastId, onEligible]);

  useEffect(() => {
    if (!open) return;
    setPhrase(""); setLaunchErr(null); setShowOk(false); setRes(null);
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const checks = [...(res?.checks ?? [])].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  const criticals = checks.filter((c) => c.severity === "critical");
  const warnings = checks.filter((c) => c.severity === "warning");
  const oks = checks.filter((c) => c.severity === "ok");
  const hardBlocks = criticals.filter((c) => !c.overridable);
  const needsOverride = criticals.length > 0 && hardBlocks.length === 0;
  const overrideOk = !needsOverride || phrase.trim() === PHRASE;
  const eligible = res?.eligible ?? eligibleFallback ?? 0;
  const canLaunch = !!res && !running && hardBlocks.length === 0 && overrideOk && (eligible > 0 || needsOverride);

  const fix = async (c: PreflightCheck) => {
    if (!c.fix) return;
    switch (c.fix.kind) {
      case "add_unsubscribe": onAddUnsubscribe(); await run(); return;
      case "open_setup": navigate("/setup"); return;
      case "open_settings": navigate("/settings"); return;
      case "suppress": {
        if (!c.fix.emails?.length) return;
        setFixing(c.id);
        try {
          await suppressionsApi.addBatch(c.fix.emails);
          toast.success(<>Suppressed <Num>{c.fix.emails.length}</Num> {c.fix.emails.length === 1 ? "address" : "addresses"}</>);
          await run();
        } catch (e) {
          toast.error("Couldn't add suppressions", { body: (e as Error).message, action: { label: "Retry", onClick: () => { void fix(c); } } });
        } finally { setFixing(null); }
        return;
      }
      default: return;
    }
  };

  const launch = async () => {
    setLaunching(true); setLaunchErr(null);
    try {
      const saved = await beforeLaunch();
      if (!saved) throw new Error("Couldn't save the latest edits.");
      await broadcastsApi.send(broadcastId, { ...(scheduledAt ? { scheduled_at: scheduledAt } : {}), ...(needsOverride ? { override: PHRASE } : {}) });
      onLaunched({ eligible });
    } catch (e) {
      setLaunchErr((e as Error).message);
      setLaunching(false);
    }
  };

  return (
    <Drawer
      open={open} onClose={onClose} label="Review and send"
      tile={<StatusTile size={28} tone={criticals.length ? "danger" : warnings.length ? "warn" : "accent"} icon={<PaperPlaneTilt size={15} />} />}
      title="Review & send"
      sub={scheduledAt ? "Schedules the broadcast" : "Launches after a 2-minute buffer"}
      footer={
        <div className="w-full grid gap-2">
          {res && <div className="mono text-[12px] text-muted text-right">{firstBatch}</div>}
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button>
            <HoldButton onConfirm={launch} busy={launching} disabled={!canLaunch || launching} busyLabel={scheduledAt ? "Scheduling…" : "Sending…"}>
              {scheduledAt ? <>Hold to schedule for <Num>{eligible.toLocaleString("en-US")}</Num></> : <>Hold to send to <Num>{eligible.toLocaleString("en-US")}</Num></>}
            </HoldButton>
          </div>
        </div>
      }
    >
      <MetaGrid drawer items={recap} />

      <div className="mt-6 flex items-center justify-between">
        <h3 className="t-h2">Checks</h3>
        {res && !running && <button type="button" className="text-[12px] link-muted" onClick={() => void run()}>Run again</button>}
      </div>

      {(extraWarnings?.length ?? 0) > 0 && (
        <ul className="mt-2 divide-y divide-line">
          {extraWarnings!.map((w, i) => (
            <li key={i} className="py-3 flex items-start gap-2 text-[13px] text-fg-2"><Warning size={14} weight="bold" className="text-warn mt-[2px] flex-none" /><span>{w}</span></li>
          ))}
        </ul>
      )}

      {running && !res && (
        <ul className="mt-2 divide-y divide-line" aria-busy="true" aria-label="Running checks">
          {Array.from({ length: 6 }).map((_, i) => (
            <li key={i} className="py-3 flex items-center gap-3"><Skeleton w={14} h={14} i={i} /><Skeleton w={`${55 + ((i * 13) % 35)}%`} i={i} /></li>
          ))}
        </ul>
      )}

      {err && !running && (
        <Callout flat tone="danger" className="mt-3" title="Couldn't run checks" actions={<Button size="sm" onClick={() => void run()}>Retry</Button>}>
          <span className="mono text-[12px]">{err.message}{err.status ? ` · ${err.status}` : ""}</span>
          <div className="text-[12px] text-muted mt-1">Launching without checks is not possible.</div>
        </Callout>
      )}

      {res && (
        <ul className={`mt-2 divide-y divide-line ${running ? "opacity-60" : ""}`}>
          {[...criticals, ...warnings].map((c) => (
            <li key={c.id} className="py-3 flex items-start gap-3">
              {c.severity === "critical"
                ? <WarningOctagon size={14} weight="bold" className="text-danger mt-[2px] flex-none" />
                : <Warning size={14} weight="bold" className="text-warn mt-[2px] flex-none" />}
              <div className="min-w-0 flex-1">
                <div className="text-[13px] text-fg-2 leading-[1.5]">
                  {c.message}
                  {c.count != null && <> <Num className="text-faint">({c.count.toLocaleString("en-US")})</Num></>}
                </div>
                {c.sample?.length ? <div className="text-[12px] text-faint mt-[2px] truncate">{c.sample.slice(0, 4).join(", ")}{c.sample.length > 4 ? "…" : ""}</div> : null}
                {c.severity === "critical" && !c.overridable && (
                  <div className="text-[11.5px] text-danger mt-[2px]">
                    {c.id === "no_postal_address" ? "Add one in Settings, or turn off Require before launch." : <>Can't be overridden{gradual && c.id === "events_flowing" ? " for gradual sends" : ""}.</>}
                  </div>
                )}
              </div>
              {c.fix && c.fix.kind !== "replace" && (
                <Button size="sm" variant="secondary" busy={fixing === c.id} onClick={() => void fix(c)}>{c.fix.label}</Button>
              )}
            </li>
          ))}
          {oks.length > 0 && (
            <li className="py-3">
              <button type="button" className="flex items-center gap-2 text-[13px] text-muted hover:text-fg transition-colors" aria-expanded={showOk} onClick={() => setShowOk(!showOk)}>
                <CheckCircle size={14} weight="bold" className="text-ok" />
                <Num>{oks.length}</Num> {oks.length === 1 ? "check" : "checks"} passed
                {showOk ? <CaretDown size={11} /> : <CaretRight size={11} />}
              </button>
              {showOk && (
                <ul className="mt-2 pl-6 grid gap-[6px]">
                  {oks.map((c) => <li key={c.id} className="text-[12.5px] text-muted">{c.message}</li>)}
                </ul>
              )}
            </li>
          )}
          {checks.length === 0 && <li className="py-3 text-[13px] text-muted">No checks returned.</li>}
        </ul>
      )}

      {res && eligible === 0 && criticals.length === 0 && (
        <Callout flat tone="danger" className="mt-3" title="No one will receive this">Pick a segment with subscribed contacts.</Callout>
      )}

      {res && needsOverride && (
        <div className="mt-5 pl-3 border-l-2" style={{ borderColor: "var(--danger)" }}>
          <label className="label" htmlFor="send-anyway">
            Type <span className="mono inline-flex items-center px-[6px] h-[20px] rounded-[4px] bg-active text-fg align-middle">{PHRASE}</span> to launch with these issues
          </label>
          <input id="send-anyway" className="input mono" autoComplete="off" spellCheck={false} value={phrase} onChange={(e) => setPhrase(e.target.value)} />
        </div>
      )}
      {res && hardBlocks.length > 0 && (
        <p className="mt-4 text-[12.5px] text-danger">Fix the blocking {hardBlocks.length === 1 ? "issue" : "issues"} above to launch.</p>
      )}
      {launchErr && <Callout flat tone="danger" className="mt-4" title="Launch failed">{launchErr}</Callout>}
    </Drawer>
  );
}
