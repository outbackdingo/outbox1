import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Check, Compass } from "@phosphor-icons/react";
import { statsApi, useApi, type SetupCheck, type SetupStatus } from "../api";
import { abs, rel } from "../format";
import {
  Button, Callout, CodeBlock, CommandLine, ErrorState, Num, PageHeader, Skeleton, Time, stagger,
} from "../ui";
import { TestEmailForm } from "../components/TestEmailForm";

const FAST_POLL = 5000;
const FAST_WINDOW = 120000;
const SLOW_POLL = 30000;

type SetupView = SetupStatus & { public_url_ok?: boolean; events_flowing?: boolean | { ok: boolean; last_event_at: string | null } };

/** Server copy is plain text; wrap standalone numbers in mono (rule 9). */
const ISO_RE = /(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)/;

function monoDigits(text: string): ReactNode {
  // ISO timestamps from the server read as relative mono time ("4m ago"), with the exact time on hover.
  return text.split(ISO_RE).map((chunk, j) => {
    if (j % 2 === 1) return <time key={`t${j}`} className="mono text-fg-2" dateTime={chunk} title={abs(chunk)}>{rel(chunk)}</time>;
    const parts = chunk.split(/(\b\d[\d,]*(?:\.\d+)?%?(?![\w.-]*[a-z@/]))/i);
    return parts.map((p, i) => (i % 2 === 1 ? <Num key={`${j}-${i}`}>{p}</Num> : p));
  });
}

function Glyph({ c }: { c: SetupCheck }) {
  if (c.ok) {
    return (
      <span className="grid place-items-center w-[20px] h-[20px] rounded-full pop-in" style={{ background: "var(--accent)", color: "var(--accent-ink)" }} aria-label="Done">
        <Check size={12} weight="bold" />
      </span>
    );
  }
  return (
    <span className="grid place-items-center w-[20px] h-[20px]" aria-label={c.optional ? "Optional, not done" : "Pending"}>
      <span className="block w-[14px] h-[14px] rounded-full" style={{ border: `1.5px ${c.optional ? "dashed" : "solid"} var(--line-strong)` }} />
    </span>
  );
}

function CheckRow({ c, n, i }: { c: SetupCheck; n: number; i: number }) {
  const href = c.action?.href;
  const internal = href?.startsWith("#") ? href.slice(1) : undefined;
  return (
    <li className="grid grid-cols-[20px_minmax(0,1fr)] gap-x-4 py-4 reveal" style={stagger(i)}>
      <span className="pt-[1px]"><Glyph c={c} /></span>
      <div className="min-w-0">
        <div className="flex items-baseline gap-2 flex-wrap">
          <Num className="text-[11px] text-faint">{String(n).padStart(2, "0")}</Num>
          <span className={`text-[14px] font-semibold ${c.ok ? "text-fg-2" : "text-fg"}`}>{c.title}</span>
          {c.optional && (c.blocks_broadcasts && !c.ok ? <span className="text-[12px] text-warn">Required</span> : <span className="text-[12px] text-faint">Optional</span>)}
        </div>
        {c.detail && <p className="text-[13px] text-muted mt-1 leading-[1.55] break-words max-w-[72ch]">{monoDigits(c.detail)}</p>}
        {!c.ok && c.action?.command && <div className="mt-3 max-w-[72ch]"><CommandLine command={c.action.command} /></div>}
        {!c.ok && href && (
          <div className="mt-3">
            <Button size="sm" to={internal ?? href} external={!internal}>{c.action?.label} <ArrowRight size={12} /></Button>
          </div>
        )}
      </div>
    </li>
  );
}

function Segments({ total, done }: { total: number; done: number }) {
  return (
    <span className="flex items-center gap-3" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="Setup progress">
      <span className="flex items-center gap-[3px]">
        {Array.from({ length: total }).map((_, i) => (
          <span key={i} className="block h-[4px] w-[24px] rounded-full" style={{ background: i < done ? "var(--accent)" : "var(--line-strong)", transition: "background-color var(--t-slow) var(--ease)" }} />
        ))}
      </span>
      <Num className="text-[13px] text-fg-2">{done} / {total}</Num>
    </span>
  );
}

export function sdkTabs(origin: string) {
  return [
    {
      id: "node", label: "Node", lang: "js",
      code: `// npm i resend\n// export RESEND_BASE_URL=${origin}\nimport { Resend } from "resend";\n\nconst resend = new Resend(process.env.ORANGEPOST_API_KEY); // ob_...\n\nconst { data, error } = await resend.emails.send({\n  from: "Lumen <hello@mail.example.com>",\n  to: ["ines@example.com"],\n  subject: "Your receipt",\n  html: "<p>Thanks for your order.</p>",\n});`,
    },
    {
      id: "curl", label: "cURL", lang: "bash",
      code: `curl -X POST ${origin}/emails \\\n  -H "Authorization: Bearer $ORANGEPOST_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{\n    "from": "Lumen <hello@mail.example.com>",\n    "to": ["ines@example.com"],\n    "subject": "Your receipt",\n    "html": "<p>Thanks for your order.</p>"\n  }'`,
    },
    {
      id: "python", label: "Python", lang: "python",
      code: `# pip install resend\nimport os, resend\n\nresend.api_key = os.environ["ORANGEPOST_API_KEY"]\n# export RESEND_BASE_URL=${origin}\n\nresend.Emails.send({\n    "from": "Lumen <hello@mail.example.com>",\n    "to": ["ines@example.com"],\n    "subject": "Your receipt",\n    "html": "<p>Thanks for your order.</p>",\n})`,
    },
  ];
}

export function Setup() {
  const [fastUntil, setFastUntil] = useState(0);
  const [, force] = useState(0);
  const fast = Date.now() < fastUntil;
  const res = useApi<SetupView>(statsApi.setupPath(), fast ? FAST_POLL : SLOW_POLL);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const onSent = () => {
    setFastUntil(Date.now() + FAST_WINDOW);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => force((x) => x + 1), FAST_WINDOW + 50);
    res.reload();
  };

  const checks = res.data?.checks ?? [];
  const required = checks.filter((c) => !c.optional);
  const optional = checks.filter((c) => c.optional);
  const done = required.filter((c) => c.ok).length;
  const origin = res.data?.public_url_ok && res.data.public_url ? res.data.public_url.replace(/\/$/, "") : location.origin;
  // Needs at least one required check: an empty list is "nothing to report", not "all passing".
  const allDone = !!res.data && required.length > 0 && done === required.length;

  return (
    <div>
      <PageHeader
        title="Setup"
        sub={res.data && required.length > 0
          ? <><Num>{required.length}</Num> checks between a fresh deploy and reliable delivery{optional.length ? <>, plus <Num>{optional.length}</Num> for broadcasts and webhooks</> : null}.</>
          : "The checks between a fresh deploy and reliable delivery."}
        actions={<>
          <Button variant="ghost" size="sm" to="/welcome" icon={<Compass size={14} />}>Welcome tour</Button>
          {res.data ? (required.length > 0 ? <Segments total={required.length} done={done} /> : null) : <Skeleton w={180} h={12} />}
        </>}
      />

      <div className="pad pb-12 grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] items-start">
        <div className="min-w-0">
          {allDone && (
            <Callout tone="accent" title="Ready to send" className="mb-2">
              Every required check passes. {optional.some((c) => !c.ok) ? "The optional ones below matter before your first broadcast." : "You're set for broadcasts too."}
            </Callout>
          )}
          {res.loading ? (
            <ol aria-busy="true" aria-label="Loading checks" className="divide-y divide-line">
              {Array.from({ length: 6 }).map((_, i) => (
                <li key={i} className="grid grid-cols-[20px_minmax(0,1fr)] gap-x-4 py-4">
                  <Skeleton w={20} h={20} style={{ borderRadius: 999 }} i={i} />
                  <div><Skeleton w={`${40 + (i % 3) * 12}%`} h={14} i={i} /><Skeleton w={`${70 - (i % 2) * 15}%`} h={12} className="mt-2" i={i} /></div>
                </li>
              ))}
            </ol>
          ) : res.err && !res.data ? (
            <ErrorState title="Couldn't load setup checks" error={res.err} onRetry={res.reload} />
          ) : checks.length === 0 ? (
            <div className="reveal py-10 text-[13px] text-muted">
              <p className="text-fg-2">No setup checks were returned.</p>
              <p className="mt-1">The API answered without any checks, so there is nothing to confirm yet.</p>
              <div className="mt-3"><Button size="sm" onClick={res.reload}>Check again</Button></div>
            </div>
          ) : (
            <>
              <ol className="divide-y divide-line" aria-label="Required checks">
                {required.map((c, i) => <CheckRow key={c.id} c={c} n={i + 1} i={i} />)}
              </ol>
              {optional.length > 0 && (
                <>
                  <h2 className="t-h2 mt-8 mb-1">Before your first broadcast</h2>
                  <ol className="divide-y divide-line" aria-label="Optional checks">
                    {optional.map((c, i) => <CheckRow key={c.id} c={c} n={required.length + i + 1} i={required.length + i} />)}
                  </ol>
                </>
              )}
              <p className="text-[12px] text-faint mt-4">
                {res.refreshing ? "Checking…" : res.updated ? <>Checked <Time value={new Date(res.updated).toISOString()} />{fast ? <> · rechecking every <Num>5s</Num></> : null}</> : null}
                {res.err && res.data ? <span className="text-warn"> · last check failed, retrying</span> : null}
              </p>
            </>
          )}
        </div>

        <aside className="min-w-0 grid grid-cols-[minmax(0,1fr)] gap-10 lg:sticky lg:top-4">
          <TestEmailForm focusOnParam onSent={onSent} />
          <section aria-labelledby="sdk-h">
            <h2 id="sdk-h" className="t-h2">Use the SDK</h2>
            <p className="text-[13px] text-muted mt-1 mb-3 leading-[1.55]">Orangepost speaks Resend's API. Point the SDK at this deployment and keep your code.</p>
            <CodeBlock tabs={sdkTabs(origin)} />
          </section>
          <section aria-labelledby="verify-h">
            <h2 id="verify-h" className="t-h2">Verify webhooks</h2>
            <p className="text-[13px] text-muted mt-1 leading-[1.6]">
              Each delivery carries <span className="mono text-fg-2">svix-id</span>, <span className="mono text-fg-2">svix-timestamp</span> and <span className="mono text-fg-2">svix-signature</span> headers.
              Verify them with <span className="mono text-fg-2">new Webhook(secret).verify(body, headers)</span> from the <span className="mono text-fg-2">svix</span> package, or any Resend verification helper.
              The <span className="mono text-fg-2">whsec_</span> secret is on each endpoint in <a className="link" href="#/webhooks">Webhooks</a>.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}

export default Setup;
