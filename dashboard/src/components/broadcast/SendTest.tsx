import { useRef, useState } from "react";
import { ArrowRight, Check, PaperPlaneTilt, WarningCircle } from "@phosphor-icons/react";
import { broadcastsApi, ApiError, type ContactListItem, type TestSendResult } from "../../api";
import { href } from "../../router";
import { Button, ChipInput, Num, Popover, Select, isEmail } from "../../ui";

/* Send test (DESIGN_SPEC §5.5.5): popover from the composer top bar. Up to 10 addresses (remembered
   per browser), merge values from a contact, results inline. Test sends never count toward the ramp. */

const KEY = "outbox.testTo";
function readTo(): string[] {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 10) : []; } catch { return []; }
}
function writeTo(v: string[]) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* storage unavailable */ } }

export function SendTestPopover({ broadcastId, contacts, beforeSend, onSent, disabled }: {
  broadcastId: string; contacts: ContactListItem[]; beforeSend: () => Promise<boolean>; onSent?: () => void; disabled?: boolean;
}) {
  const [to, setTo] = useState<string[]>(readTo);
  const [contactId, setContactId] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TestSendResult["data"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A typed address that hasn't been committed with Enter still counts, so one click sends.
  const [draft, setDraft] = useState("");
  const draftRef = useRef("");
  const withDraft = (list: string[], d: string) => {
    const extra = d.split(/[\s,;]+/).map((s) => s.trim()).filter((s) => s && !list.includes(s));
    return [...list, ...extra].slice(0, 10);
  };
  const recipients = withDraft(to, draft);
  const valid = recipients.length > 0 && recipients.every(isEmail);

  const send = async () => {
    const list = withDraft(to, draftRef.current);
    if (!list.length || !list.every(isEmail)) return;
    if (list.length !== to.length) setTo(list);
    setBusy(true); setError(null); setResult(null);
    try {
      const saved = await beforeSend();
      if (!saved) { setError("Couldn't save the latest edits, so the test was not sent."); return; }
      writeTo(list);
      const r = await broadcastsApi.test(broadcastId, { to: list, contact_id: contactId || undefined });
      setResult(r.data ?? []);
      if ((r.data ?? []).some((x) => "id" in x)) onSent?.();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Popover
      align="right"
      width={380}
      className="max-w-[calc(100vw-24px)]"
      trigger={({ open, toggle }) => (
        <Button aria-expanded={open} onClick={toggle} disabled={disabled} icon={<PaperPlaneTilt size={14} />}>
          <span className="hidden sm:inline">Send test</span>
        </Button>
      )}
    >
      <div className="p-4 grid gap-3">
        <div>
          <div className="text-[13px] font-semibold">Send a test</div>
          <p className="text-[12px] text-muted mt-[2px]">Same pipeline as the real send. Subject gets <span className="mono text-fg-2">[test]</span>; nothing counts toward the ramp.</p>
        </div>
        <div>
          <label className="label">To <span className="text-faint font-normal">up to <Num>10</Num></span></label>
          <ChipInput value={to} onChange={(v) => setTo(v.slice(0, 10))} onDraftChange={(d) => { draftRef.current = d; setDraft(d); }} max={10} label="Test recipients" placeholder="you@example.com" />
        </div>
        <div>
          <label className="label" htmlFor="test-contact">Use merge values from</label>
          <Select id="test-contact" value={contactId} onChange={setContactId}>
            <option value="">Sample contact</option>
            {contacts.map((c) => <option key={c.id} value={c.id}>{c.email}</option>)}
          </Select>
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button variant="primary" size="sm" busy={busy} disabled={!valid || busy} onClick={send}>Send test</Button>
        </div>
        {error && <p className="field-error !mt-0" role="alert"><WarningCircle size={12} weight="bold" className="flex-none" />{error}</p>}
        {result && (
          <ul className="divide-y divide-line border-t border-line -mx-4 px-4">
            {result.length === 0 && <li className="py-2 text-[12px] text-muted">Nothing was sent.</li>}
            {result.map((r, i) => (
              <li key={i} className="py-2 flex items-center gap-2 text-[12.5px] min-w-0">
                {"id" in r ? (
                  <>
                    <Check size={13} weight="bold" className="text-ok flex-none" />
                    <span className="truncate text-fg-2">{r.to}</span>
                    <span className="flex-1" />
                    <a href={href(`/emails/${r.id}`)} className="link-muted inline-flex items-center gap-1 flex-none">email <span className="mono">{r.id.slice(0, 4)}…</span><ArrowRight size={11} /></a>
                  </>
                ) : (
                  <>
                    <WarningCircle size={13} weight="bold" className="text-danger flex-none" />
                    <span className="truncate text-fg-2">{r.to}</span>
                    <span className="flex-1" />
                    <span className="text-danger flex-none">{r.error}{r.origin ? ` (${r.origin.replace("_", " ")})` : ""}</span>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Popover>
  );
}
