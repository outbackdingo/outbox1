import { useEffect, useRef, useState } from "react";
import { PaperPlaneTilt } from "@phosphor-icons/react";
import { statsApi, useApi, type SetupStatus } from "../api";
import { Button } from "./Button";
import { Callout } from "./Layout";
import { Field, Input, isEmail } from "./Form";
import { useQueryParam } from "./query";
import { useAction } from "../ui";

/**
 * Send-a-test-email form shared by Setup and the welcome flow.
 * `focusOnParam`: when the hash query has ?test=1, scroll the form into view, focus To and clear the param (⌘K "Send test email").
 */
export function TestEmailForm({ onSent, focusOnParam, headless }: { onSent: () => void; focusOnParam?: boolean; headless?: boolean }) {
  const [to, setTo] = useState("");
  const [from, setFrom] = useState("");
  const setup = useApi<SetupStatus>(statsApi.setupPath());
  const defaultFrom = setup.data?.test_from ?? null;
  const [sent, setSent] = useState<{ id: string; to: string } | null>(null);
  const send = useAction(() => statsApi.testEmail({ to: to.trim(), ...(from.trim() ? { from: from.trim() } : {}) }), {
    toastOnError: false,
    onSuccess: (r) => { setSent({ id: r.id, to: to.trim() }); onSent(); },
  });
  const valid = isEmail(to);
  const [testParam, setTestParam] = useQueryParam("test");
  const toRef = useRef<HTMLInputElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focusOnParam || testParam !== "1") return;
    setTestParam(null);
    requestAnimationFrame(() => {
      sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      toRef.current?.focus({ preventScroll: true });
    });
  }, [focusOnParam, testParam, setTestParam]);
  return (
    <section ref={sectionRef} aria-labelledby={headless ? undefined : "test-h"} aria-label={headless ? "Send a test email" : undefined} className="scroll-mt-4">
      {!headless && (
        <>
          <h2 id="test-h" className="t-h2">Send a test email</h2>
          <p className="text-[13px] text-muted mt-1 leading-[1.55]">The fastest proof that sending works. The checks update as it goes through.</p>
        </>
      )}
      <form className={`grid gap-4 ${headless ? "" : "mt-4"}`} onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); if (valid) void send.run(); }}>
        <Field label="To" error={send.field === "to" ? send.error : undefined}>
          <Input ref={toRef} type="email" autoComplete="off" placeholder="you@example.com" value={to} onChange={(e) => setTo(e.target.value)} invalid={!!to && !valid} />
        </Field>
        <Field label="From" optional hint={defaultFrom ? "Leave empty to send from the address shown." : "Defaults to hello@ your most recent sending domain."} error={send.field === "from" ? send.error : undefined}>
          <Input autoComplete="off" placeholder={defaultFrom ?? "Orangepost <hello@mail.example.com>"} value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <div className="flex items-center gap-3">
          <Button type="submit" variant="primary" icon={<PaperPlaneTilt size={14} weight="bold" />} disabled={!valid} busy={send.busy}>Send test</Button>
          {sent && !send.busy && (
            <span className="text-[13px] text-muted pop-in min-w-0 truncate">
              Queued to {sent.to}. <a className="link" href={`#/emails/${sent.id}`}>Open email →</a>
            </span>
          )}
        </div>
        {send.error && send.field == null && <Callout tone="danger" title="Couldn't send the test">{send.error}</Callout>}
      </form>
    </section>
  );
}
