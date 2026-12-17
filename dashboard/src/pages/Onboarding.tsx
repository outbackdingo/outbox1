import { createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ArrowUp, CaretRight, Check, Pause } from "@phosphor-icons/react";
import {
  apiKeysApi, settingsApi, statsApi, useApi,
  type SafetyPreset, type SetupStatus, type Settings,
} from "../api";
import { navigate } from "../router";
import {
  BrandMark, Button, type ButtonProps, Callout, CodeBlock, CopyButton, ErrorState, Field, Input, Num, Skeleton, Textarea, Toggle, isEmail, replaceRoute, useAction,
} from "../ui";
import { TestEmailForm } from "../components/TestEmailForm";
import { sdkTabs } from "./Setup";
import mascot from "../../../site/assets/mascot-sm.png";

/*
 * Full-screen welcome flow (#/welcome?step=sender). Runs once after first sign-in, and again from Setup or ⌘K.
 * Each step is a slide: a live faux-UI scene on the left (it reacts to what you type), the controls on the right,
 * dots and one big Continue at the bottom.
 */

const STEPS = [
  { id: "welcome", name: "Welcome" },
  { id: "sender", name: "Sender" },
  { id: "domain", name: "Domain and test" },
  { id: "safety", name: "Broadcast safety" },
  { id: "key", name: "API key" },
  { id: "done", name: "Done" },
] as const;
type StepId = (typeof STEPS)[number]["id"];

const PRESETS: { id: Exclude<SafetyPreset, "custom">; label: string; bounce: string; complaint: string; note: string }[] = [
  { id: "conservative", label: "Careful", bounce: "2%", complaint: "0.05%", note: "Pauses early. Best for a small or new list." },
  { id: "balanced", label: "Balanced", bounce: "3%", complaint: "0.07%", note: "Matches common provider guidance." },
  { id: "aggressive", label: "Fast", bounce: "5%", complaint: "0.1%", note: "Tolerates more noise before it pauses." },
];

const firstSentence = (s: string) => (s.split(/(?<=\.)\s/)[0] ?? s).slice(0, 140);
const byId = (s: SetupStatus | undefined, id: string) => s?.checks.find((c) => c.id === id);
const at = (i: number): CSSProperties => ({ ["--i" as string]: i });

/** Enter advances on steps without a form, unless focus is on a control that handles Enter itself. */
function useEnter(fn: () => void, enabled = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(el.tagName) || el.getAttribute("role") === "radio")) return;
      e.preventDefault();
      ref.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}

/* ---------- frame ---------- */

const Ob = createContext<{ idx: number; go: (i: number) => void }>({ idx: 0, go: () => {} });

function Tick({ ok, size = 18, label = true }: { ok: boolean; size?: number; label?: boolean }) {
  return ok ? (
    <span className="grid place-items-center rounded-full flex-none pop-in" style={{ width: size, height: size, background: "var(--accent)", color: "var(--accent-ink)" }} aria-label={label ? "Done" : undefined}>
      <Check size={size * 0.62} weight="bold" />
    </span>
  ) : (
    <span className="grid place-items-center flex-none" style={{ width: size, height: size }} aria-label={label ? "Pending" : undefined}>
      <span className="block rounded-full" style={{ width: size - 4, height: size - 4, border: "1.5px solid var(--line-strong)" }} />
    </span>
  );
}

/** Two-pane slide. `scene` is decorative (aria-hidden): everything it shows is also said in the pane. */
function Slide({ scene, children }: { scene: ReactNode; children: ReactNode }) {
  return (
    <div className="ob-grid">
      <div className="ob-stage" aria-hidden>
        <div className="ob-scene">{scene}</div>
      </div>
      <div className="ob-pane">
        <div className="ob-pane-inner reveal">{children}</div>
      </div>
    </div>
  );
}

function Head({ title, children }: { title: ReactNode; children?: ReactNode }) {
  const { idx } = useContext(Ob);
  return (
    <header>
      <Num className="text-[12px] text-faint">Step {idx + 1} of {STEPS.length}</Num>
      <h1 className="ob-title mt-3">{title}</h1>
      {children && <p className="ob-sub">{children}</p>}
    </header>
  );
}

function Dots() {
  const { idx, go } = useContext(Ob);
  return (
    <div className="ob-dots" role="group" aria-label={`Step ${idx + 1} of ${STEPS.length}`}>
      {STEPS.map((s, i) => (
        <button
          key={s.id} type="button" className="ob-dot" onClick={() => go(i)}
          aria-label={`${s.name}${i < idx ? ", done" : ""}`} aria-current={i === idx ? "step" : undefined} data-done={i < idx || undefined}
        />
      ))}
    </div>
  );
}

/** Dots, the one big call to action, then Back / a secondary action. */
function Foot({ onBack, extra, children }: { onBack?: () => void; extra?: ReactNode; children: ReactNode }) {
  return (
    <div className="ob-foot">
      <Dots />
      <div className="mt-4">{children}</div>
      {(onBack || extra) && (
        <div className="flex items-center justify-between mt-2 min-h-[32px]">
          {onBack ? (
            <button type="button" onClick={onBack} className="link-muted inline-flex items-center gap-[6px] text-[13px] h-8 px-1 -ml-1">
              <ArrowLeft size={13} /> Back
            </button>
          ) : <span />}
          {extra}
        </div>
      )}
    </div>
  );
}

const Cta = (p: ButtonProps) => <Button variant="primary" className="btn-cta" {...p} />;
const SoftLink = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button type="button" onClick={onClick} className="link-muted text-[13px] h-8 px-1 -mr-1">{children}</button>
);

/* ---------- scenes ---------- */

function WelcomeScene() {
  const bars = [18, 26, 22, 34, 30, 44, 39, 52, 47, 61, 58, 72];
  return (
    <div className="relative pt-14 pb-16">
      <div className="ob-card ob-card-ghost absolute left-[-6%] top-0 w-[54%] p-4 rotate-[-7deg] ob-in" style={at(0)}>
        <div className="text-[11px] text-faint">Delivered, 7 days</div>
        <Num className="block text-[20px] text-fg mt-1">12,847</Num>
        <div className="flex items-end gap-[3px] h-[38px] mt-3">
          {bars.map((h, i) => <span key={i} className="flex-1 rounded-[2px]" style={{ height: `${h}%`, background: i === bars.length - 1 ? "var(--accent)" : "var(--ghost)" }} />)}
        </div>
      </div>
      <div className="absolute right-[6%] top-3 w-[36%] ob-in" style={at(1)}>
        <img className="w-full h-auto ob-float-2" src={mascot} width="160" height="104" alt="" />
      </div>

      <div className="ob-card relative mx-auto w-[88%] mt-20 p-4 ob-in ob-float" style={at(2)}>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-faint mono">POST /emails</span>
          <span className="ml-auto text-[11px] text-faint">Resend SDK</span>
        </div>
        <div className="mono text-[12.5px] leading-[22px] mt-3 text-fg-2">
          <div><span className="text-faint">from:</span> "hello@mail.example.com"</div>
          <div><span className="text-faint">to:</span> "maya@example.net"</div>
          <div><span className="text-faint">subject:</span> "Your invite is ready"</div>
        </div>
        <div className="flex items-center gap-2 mt-4">
          <span className="ob-chip h-[24px] text-[11px]">Workers</span>
          <span className="ob-chip h-[24px] text-[11px]">D1</span>
          <span className="ob-chip h-[24px] text-[11px]">Queues</span>
          <span className="ml-auto grid place-items-center w-[30px] h-[30px] rounded-full" style={{ background: "var(--fg)", color: "var(--bg)" }}>
            <ArrowUp size={15} weight="bold" />
          </span>
        </div>
      </div>

      <div className="absolute left-1/2 -translate-x-1/2 bottom-2 ob-in" style={at(4)}>
        <span className="ob-chip ob-float-2"><Tick ok size={16} label={false} /> Delivered in <Num className="text-fg">184 ms</Num></span>
      </div>
    </div>
  );
}

function SenderScene({ name, alert, addr }: { name: string; alert: string; addr: string }) {
  const shown = name.trim() || "Your product";
  const initial = (name.trim()[0] ?? "Y").toUpperCase();
  const lines = addr.trim().split("\n").filter(Boolean);
  return (
    <div className="relative pt-10 pb-24">
      <div className="ob-card overflow-hidden ob-in" style={at(0)}>
        <div className="flex items-center h-11 px-4 border-b border-line">
          <span className="text-[13px] font-semibold text-fg">Inbox</span>
          <Num className="ml-auto text-[11px] text-faint">3</Num>
        </div>
        <div className="flex gap-3 px-4 py-[14px]" style={{ background: "var(--active)" }}>
          <span className="grid place-items-center w-9 h-9 rounded-full flex-none text-[14px] font-semibold" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>{initial}</span>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className={`text-[13.5px] font-semibold truncate ${name.trim() ? "text-fg" : "text-faint"}`}>{shown}</span>
              <Num className="ml-auto text-[11px] text-faint flex-none">9:41</Num>
            </div>
            <div className="text-[12.5px] text-fg-2 mt-[2px] truncate">What's new this month</div>
            <div className="text-[12px] text-faint mt-[2px] truncate">Three things we shipped, and one we took out.</div>
          </div>
        </div>
        {[0, 1].map((r) => (
          <div key={r} className="flex gap-3 px-4 py-[14px] border-t border-line">
            <span className="w-9 h-9 rounded-full flex-none" style={{ background: "var(--active)" }} />
            <div className="flex-1 pt-1">
              <span className="ob-line" style={{ width: r ? "38%" : "46%" }} />
              <span className="ob-line mt-2" style={{ width: r ? "64%" : "78%", opacity: 0.35 }} />
            </div>
          </div>
        ))}
      </div>

      <div className="ob-card absolute right-[-3%] bottom-0 w-[72%] p-4 rotate-[2deg] ob-in ob-float" style={at(2)}>
        <div className="text-[11px] text-faint">Email footer</div>
        <p className="text-[12px] text-fg-2 mt-2 leading-[1.5]">You get this because you signed up for {shown}.</p>
        {lines.length ? (
          <p className="text-[12px] text-muted mt-1 leading-[1.5]">{lines.slice(0, 3).join(", ")}</p>
        ) : (
          <span className="ob-line w-[62%] mt-2" style={{ opacity: 0.35 }} />
        )}
        <div className="text-[12px] mt-2"><span className="text-fg">Unsubscribe</span><span className="text-faint"> · Preferences</span></div>
      </div>

      {alert.trim() && isEmail(alert) && (
        <div className="absolute right-3 top-0 ob-in" style={at(3)}>
          <span className="ob-chip"><Pause size={12} weight="fill" className="text-accent" /> Alerts to <span className="mono text-fg truncate max-w-[150px]">{alert.trim()}</span></span>
        </div>
      )}
    </div>
  );
}

function DomainScene({ setup, polling }: { setup?: SetupStatus; polling: boolean }) {
  const steps = [
    { label: "Domain onboarded", meta: "Cloudflare", ok: !!byId(setup, "domain")?.ok },
    { label: "Test email sent", meta: "POST /emails", ok: !!byId(setup, "sent")?.ok },
    { label: "Delivery event received", meta: "queue", ok: !!byId(setup, "events")?.ok },
  ];
  const done = steps.filter((s) => s.ok).length;
  return (
    <div className="relative pt-16 pb-14">
      <div className="ob-card ob-card-ghost absolute left-[6%] right-[6%] top-0 p-4 rotate-[-3deg] ob-in" style={at(0)}>
        {["SPF", "DKIM", "DMARC"].map((r) => (
          <div key={r} className="flex items-center gap-3 h-7">
            <span className="mono text-[11px] text-muted w-[48px]">{r}</span>
            <span className="ob-line flex-1" style={{ opacity: 0.3 }} />
          </div>
        ))}
      </div>

      <div className="ob-card relative p-5 ob-in" style={at(1)}>
        <div className="flex items-center">
          <span className="text-[13px] font-semibold text-fg">First delivery</span>
          <Num className="ml-auto text-[12px] text-muted">{done} / 3</Num>
        </div>
        <ol className="mt-4">
          {steps.map((s, i) => (
            <li key={s.label} className="relative flex items-center gap-3 h-[46px]">
              {i < steps.length - 1 && (
                <span className="absolute left-[10px] top-[33px] w-[2px] h-[26px] rounded-full" style={{ background: s.ok && steps[i + 1]!.ok ? "var(--accent)" : "var(--line-strong)", transition: "background-color var(--t-slow) var(--ease)" }} />
              )}
              <Tick ok={s.ok} size={22} label={false} />
              <span className={`text-[13.5px] ${s.ok ? "text-fg" : "text-muted"}`}>{s.label}</span>
              <span className="ml-auto mono text-[11px] text-faint">{s.meta}</span>
            </li>
          ))}
        </ol>
      </div>

      <div className="absolute left-1/2 -translate-x-1/2 bottom-0 ob-in" style={at(3)}>
        <span className="ob-chip ob-float-2">
          {polling ? <><span className="w-[6px] h-[6px] rounded-full" style={{ background: "var(--accent)", animation: "breathe 1.6s ease-in-out infinite" }} /> Checking every <Num className="text-fg">5s</Num></>
            : done === 3 ? <><Tick ok size={16} label={false} /> Sending works</>
            : <>Cloudflare Email Sending</>}
        </span>
      </div>
    </div>
  );
}

function SafetyScene({ plan, preset, onBounce }: { plan: (number | "rest")[]; preset: SafetyPreset; onBounce: boolean }) {
  const nums = plan.filter((v): v is number => typeof v === "number");
  const max = Math.max(1, ...nums);
  const p = PRESETS.find((x) => x.id === preset) ?? PRESETS[1]!;
  return (
    <div className="relative pt-4 pb-24">
      <div className="ob-card p-5 ob-in" style={at(0)}>
        <div className="flex items-center">
          <span className="text-[13px] font-semibold text-fg">Warmup plan</span>
          <Num className="ml-auto text-[12px] text-muted">{plan.length} days</Num>
        </div>
        <div className="flex items-end gap-3 h-[150px] mt-5">
          {plan.map((v, i) => {
            const rest = v === "rest";
            const h = rest ? 100 : 18 + (v / max) * 62;
            return (
              <div key={i} className="flex-1 h-full flex flex-col justify-end items-center gap-2">
                <Num className={`text-[11px] ${rest ? "text-muted" : "text-fg-2"}`}>{rest ? "rest" : v}</Num>
                <span
                  className="w-full rounded-[6px] origin-bottom"
                  style={{
                    height: `${h}%`,
                    background: rest ? "repeating-linear-gradient(45deg, var(--accent-soft) 0 6px, transparent 6px 12px)" : "var(--accent)",
                    opacity: rest ? 1 : 0.45 + (i / Math.max(1, plan.length - 1)) * 0.5,
                    boxShadow: rest ? "inset 0 0 0 1px var(--accent-line)" : undefined,
                    animation: `grow 600ms var(--ease) ${150 + i * 80}ms both`,
                  }}
                />
              </div>
            );
          })}
        </div>
        <div className="flex gap-3 mt-2">
          {plan.map((_, i) => <Num key={i} className="flex-1 text-center text-[11px] text-faint">D{i + 1}</Num>)}
        </div>
      </div>

      <div className="ob-card absolute left-[-3%] bottom-0 w-[78%] p-4 rotate-[-2deg] ob-in ob-float" style={at(2)}>
        <div className="flex items-center gap-2">
          <span className="grid place-items-center w-6 h-6 rounded-full" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}><Pause size={11} weight="fill" /></span>
          <span className="text-[13px] font-semibold text-fg">Auto-pause armed</span>
          <span className="ml-auto text-[11px] text-accent">{p.label}</span>
        </div>
        <div className="text-[12px] text-muted mt-2 leading-[1.6]">
          Bounces over <Num className="text-fg">{p.bounce}</Num> or complaints over <Num className="text-fg">{p.complaint}</Num>
          {onBounce && <>, or the first hard bounce</>}.
        </div>
      </div>
    </div>
  );
}

function KeyScene({ origin, made, have }: { origin: string; made: MadeKey | null; have: boolean }) {
  const token = made ? `${made.token.slice(0, 12)}…` : "re_••••••••••";
  return (
    <div className="relative pt-6 pb-20">
      <div className="ob-card overflow-hidden ob-in" style={at(0)}>
        <div className="flex items-center gap-[6px] h-10 px-4 border-b border-line">
          {[0, 1, 2].map((i) => <span key={i} className="w-[9px] h-[9px] rounded-full" style={{ background: "var(--ghost)" }} />)}
          <span className="ml-2 text-[11px] text-faint">Terminal</span>
        </div>
        <div className="mono text-[12px] leading-[22px] p-4 text-fg-2 overflow-hidden">
          <div className="truncate"><span className="text-faint">$</span> curl {origin}/emails \</div>
          <div className="truncate pl-4">-H <span className="text-faint">"</span>Authorization: Bearer <span className={made ? "text-accent" : "text-muted"}>{token}</span><span className="text-faint">"</span> \</div>
          <div className="truncate pl-4">-d <span className="text-faint">'</span>{`{"from":"hello@mail.example.com",`}</div>
          <div className="truncate pl-8">{`"to":"maya@example.net",`}</div>
          <div className="truncate pl-8">{`"subject":"Hi"}`}<span className="text-faint">'</span></div>
        </div>
      </div>

      <div className="ob-card absolute right-[-3%] bottom-0 w-[64%] p-4 rotate-[2deg] ob-in ob-float" style={at(2)}>
        <div className="flex items-center gap-2">
          <span className="mono text-[11px] px-[7px] h-[20px] inline-flex items-center rounded-full" style={{ background: made || have ? "var(--accent-soft)" : "var(--active)", color: made || have ? "var(--accent)" : "var(--muted)" }}>
            {made || have ? "200" : "401"}
          </span>
          <span className="text-[12px] text-muted">{made || have ? "OK" : "Missing API key"}</span>
        </div>
        <div className="mono text-[12px] text-fg-2 mt-2 truncate">{made || have ? `{ "id": "4f1c9a2e-…" }` : `{ "name": "missing_api_key" }`}</div>
      </div>
    </div>
  );
}

function DoneScene({ recap, host }: { recap: { label: string; ok: boolean; detail: string }[]; host: string }) {
  return (
    <div className="relative py-6">
      <div className="ob-card ob-card-ghost absolute inset-x-[8%] top-0 h-[60px] rotate-[-3deg] ob-in" style={at(0)} />
      <div className="ob-card relative p-5 mt-6 ob-in" style={at(1)}>
        <div className="flex items-center gap-3">
          <span className="grid place-items-center w-11 h-11 rounded-full flex-none pop-in" style={{ background: "var(--accent)", color: "var(--accent-ink)" }}>
            <Check size={22} weight="bold" />
          </span>
          <div className="min-w-0">
            <div className="text-[15px] font-semibold text-fg">Orangepost is live</div>
            <div className="mono text-[12px] text-muted truncate">{host}</div>
          </div>
        </div>
        <ul className="mt-5 divide-y divide-line border-t border-line">
          {recap.map((r, i) => (
            <li key={r.label} className="flex items-center gap-3 h-[42px] ob-in" style={at(i + 2)}>
              <Tick ok={r.ok} size={16} label={false} />
              <span className="text-[13px] text-fg w-[120px] flex-none">{r.label}</span>
              <span className={`text-[12px] truncate ${r.ok ? "text-muted" : "text-faint"}`}>{r.detail}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ---------- 1 welcome ---------- */

function Welcome({ setup, next }: { setup: ReturnType<typeof useApi<SetupStatus>>; next: () => void }) {
  useEnter(next);
  const checks = [
    { title: "Admin token", c: byId(setup.data, "admin_token") },
    { title: "Events queue", c: byId(setup.data, "events") },
    { title: "Public URL", c: byId(setup.data, "public_url") },
  ];
  return (
    <Slide scene={<WelcomeScene />}>
      <Head title="Your email. Your infrastructure.">
        Connect your domain, test delivery and create an API key for your app. Everything runs on your Cloudflare account.
      </Head>
      <div className="mt-7">
        {setup.err && !setup.data ? (
          <ErrorState title="Couldn't read setup status" error={setup.err} onRetry={setup.reload} ghost={false} />
        ) : (
          <ul className="flex flex-wrap gap-x-5 gap-y-3" aria-label="Setup status" aria-busy={setup.loading || undefined}>
            {checks.map(({ c, title }, i) => (
              <li key={title} className="flex items-center gap-2" title={c ? firstSentence(c.detail) : undefined}>
                {setup.loading || !c ? <Skeleton w={16} h={16} style={{ borderRadius: 999 }} i={i} /> : <Tick ok={c.ok} size={16} />}
                <span className={`text-[13px] ${c?.ok ? "text-fg" : "text-muted"}`}>{title}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Foot><Cta kbd="↵" onClick={next}>Get started <ArrowRight size={15} /></Cta></Foot>
    </Slide>
  );
}

/* ---------- 2 sender ---------- */

function Sender({ settings, reload, back, next }: { settings: Settings; reload: () => void; back: () => void; next: () => void }) {
  const [name, setName] = useState(settings.sender_name ?? "");
  const [alert, setAlert] = useState(settings.admin_email ?? "");
  const [addr, setAddr] = useState(settings.postal_address ?? "");
  const [touched, setTouched] = useState(false);
  const emailOk = !alert.trim() || isEmail(alert);
  const save = useAction(
    () => settingsApi.update({ sender_name: name.trim() || null, admin_email: alert.trim() || null, postal_address: addr.trim() || null }),
    { toastOnError: false, onSuccess: () => { reload(); next(); } },
  );
  const submit = () => { setTouched(true); if (emailOk && !save.busy) void save.run(); };
  return (
    <Slide scene={<SenderScene name={name} alert={alert} addr={addr} />}>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Head title="Who is sending?">Your name goes on every broadcast and its footer. Watch the preview as you type.</Head>
        <div className="grid gap-5 mt-7">
          <Field label="Sender name" optional error={save.field === "sender_name" ? save.error : undefined}>
            <Input autoFocus maxLength={100} placeholder="Lumen" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field
            label="Alert email" optional
            hint="Gets an email when a broadcast pauses itself."
            error={(touched && !emailOk ? "Enter a valid email address." : undefined) ?? (save.field === "admin_email" ? save.error : undefined)}
          >
            <Input type="email" autoComplete="off" placeholder="ops@example.com" value={alert} onChange={(e) => setAlert(e.target.value)} onBlur={() => setTouched(true)} invalid={touched && !emailOk} />
          </Field>
          <Field
            label="Postal address" optional
            hint="Goes in the footer. Broadcasts to US recipients need one (CAN-SPAM)."
            error={save.field === "postal_address" ? save.error : undefined}
          >
            <Textarea rows={2} maxLength={500} placeholder={"548 Market St\nSan Francisco, CA 94104"} value={addr} onChange={(e) => setAddr(e.target.value)} />
          </Field>
          {save.error && !save.field && <Callout tone="danger" title="Couldn't save these">{save.error}</Callout>}
        </div>
        <Foot onBack={back} extra={<SoftLink onClick={next}>Skip this step</SoftLink>}>
          <Cta type="submit" busy={save.busy}>Continue <ArrowRight size={15} /></Cta>
        </Foot>
      </form>
    </Slide>
  );
}

/* ---------- 3 domain + test ---------- */

function DomainStep({ setup, onSent, polling, back, next }: { setup: ReturnType<typeof useApi<SetupStatus>>; onSent: () => void; polling: boolean; back: () => void; next: () => void }) {
  const dom = byId(setup.data, "domain");
  const link = dom?.action?.href;
  const internal = link?.startsWith("#") ? link.slice(1) : undefined;
  const allOk = !!dom?.ok && !!byId(setup.data, "sent")?.ok;
  return (
    <Slide scene={<DomainScene setup={setup.data} polling={polling} />}>
      <Head title="Send your first email.">
        Add a sending domain in Cloudflare under Email Sending, then send a test from it. The checklist ticks as it goes through.
      </Head>
      {dom && !dom.ok && link && (
        <div className="mt-4"><Button size="sm" to={internal ?? link} external={!internal}>{dom.action?.label ?? "Open Cloudflare"} <ArrowRight size={12} /></Button></div>
      )}
      <div className="mt-6"><TestEmailForm headless onSent={onSent} /></div>
      {!setup.loading && dom && !dom.ok && <p className="text-[12.5px] text-muted mt-3">{firstSentence(dom.detail)}</p>}
      <Foot onBack={back} extra={allOk ? undefined : <SoftLink onClick={next}>Do this later</SoftLink>}>
        <Cta onClick={next}>Continue <ArrowRight size={15} /></Cta>
      </Foot>
    </Slide>
  );
}

/* ---------- 4 safety ---------- */

function Safety({ settings, reload, back, next }: { settings: Settings; reload: () => void; back: () => void; next: () => void }) {
  const [preset, setPreset] = useState<SafetyPreset>(settings.defaults.safety_preset);
  const [onBounce, setOnBounce] = useState(settings.defaults.pause_on_bounce);
  const save = useAction(
    () => settingsApi.update({ defaults: { safety_preset: preset, pause_on_bounce: onBounce } }),
    { toastOnError: false, onSuccess: () => { reload(); next(); } },
  );
  useEnter(() => { if (!save.busy) void save.run(); });
  return (
    <Slide scene={<SafetyScene plan={settings.defaults.warmup_schedule} preset={preset} onBounce={onBounce} />}>
      <Head title="Send big lists without burning the domain.">
        Broadcasts ramp up day by day and pause on their own when bounces or complaints climb.
      </Head>
      <div role="radiogroup" aria-label="Safety preset" className="mt-7 grid gap-[2px] p-[3px] rounded-[12px]" style={{ background: "var(--sunk)", boxShadow: "inset 0 0 0 1px var(--line)" }}>
        {PRESETS.map((p) => {
          const on = preset === p.id;
          return (
            <button
              key={p.id} type="button" role="radio" aria-checked={on} onClick={() => setPreset(p.id)}
              onKeyDown={(e) => {
                const i = PRESETS.findIndex((x) => x.id === preset);
                if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); setPreset(PRESETS[(i + 1) % 3]!.id); }
                if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); setPreset(PRESETS[(i + 2) % 3]!.id); }
              }}
              className="w-full flex items-start gap-3 px-3 py-[10px] text-left rounded-[9px]"
              style={{ background: on ? "var(--active)" : undefined, boxShadow: on ? "inset 0 1px 0 rgba(255,255,255,0.05)" : undefined, transition: "background-color var(--t-fast) var(--ease)" }}
            >
              <span className="grid place-items-center rounded-full flex-none mt-[2px]" style={{ width: 16, height: 16, border: `1.5px solid ${on ? "var(--accent)" : "var(--line-strong)"}`, transition: "border-color var(--t-fast) var(--ease)" }}>
                <span className="block rounded-full" style={{ width: 8, height: 8, background: "var(--accent)", opacity: on ? 1 : 0, transform: on ? "scale(1)" : "scale(0.5)", transition: "opacity var(--t-fast) var(--ease), transform var(--t-fast) var(--ease)" }} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className={`text-[13.5px] font-semibold ${on ? "text-fg" : "text-fg-2"}`}>{p.label}</span>
                  {p.id === "balanced" && <span className="text-[12px] text-accent">Recommended</span>}
                  <span className="ml-auto mono text-[11.5px] text-faint">{p.bounce} · {p.complaint}</span>
                </span>
                <span className="block text-[12.5px] text-muted mt-[2px]">{p.note}</span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-4 mt-5">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-fg">Pause on first bounce</div>
          <div className="text-[12.5px] text-muted mt-[2px]">Stop at the first hard bounce so you can look before more go out.</div>
        </div>
        <Toggle checked={onBounce} onChange={setOnBounce} label="Pause on first bounce" />
      </div>
      <p className="text-[12.5px] text-faint mt-4">The warmup plan and everything else live in Settings.</p>

      {save.error && <Callout tone="danger" className="mt-4" title="Couldn't save">{save.error}</Callout>}
      <Foot onBack={back}>
        <Cta kbd="↵" busy={save.busy} onClick={() => save.run()}>Continue <ArrowRight size={15} /></Cta>
      </Foot>
    </Slide>
  );
}

/* ---------- 5 api key ---------- */

export interface MadeKey { id: string; name: string; token: string }

function KeyStep({ setup, made, setMade, origin, back, next }: {
  setup: ReturnType<typeof useApi<SetupStatus>>; made: MadeKey | null; setMade: (k: MadeKey) => void; origin: string; back: () => void; next: () => void;
}) {
  const have = byId(setup.data, "api_key");
  const [more, setMore] = useState(false);
  const [sdk, setSdk] = useState(false);
  const [name, setName] = useState("Production");
  const valid = name.trim().length > 0 && name.trim().length <= 50;
  const create = useAction(() => apiKeysApi.create({ name: name.trim(), permission: "full_access" }), {
    toastOnError: false,
    onSuccess: (r) => { setMade({ id: r.id, name: name.trim(), token: r.token }); setMore(false); setup.reload(); },
  });
  const showForm = !made && (more || (!setup.loading && !have?.ok));
  const ready = !!made || (!!have?.ok && !showForm);
  return (
    <Slide scene={<KeyScene origin={origin} made={made} have={!!have?.ok} />}>
      <Head title="Plug in your app.">
        Orangepost speaks Resend's API. Create a key, point the SDK here, and keep your code.
      </Head>

      <div className="mt-7">
        {setup.loading ? (
          <div className="grid gap-3"><Skeleton h={14} w="40%" /><Skeleton h={34} /></div>
        ) : made ? (
          <div className="pop-in">
            <Field label={<>API key <span className="text-faint font-normal">{made.name}</span></>}>
              <div className="flex items-center gap-2">
                <Input mono readOnly value={made.token} onFocus={(e) => e.currentTarget.select()} aria-label="New API key" />
                <CopyButton text={made.token} label="Copy" size="md" />
              </div>
            </Field>
            <Callout flat tone="warn" className="mt-3" title="You won't see this again.">Copy it now. If you lose it, delete the key and create another.</Callout>
          </div>
        ) : have?.ok && !showForm ? (
          <div className="flex items-center gap-3">
            <Tick ok />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium text-fg">You already have a key</div>
              <div className="text-[12.5px] text-muted mt-[2px] truncate">{have.detail}</div>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setMore(true)}>Create another</Button>
          </div>
        ) : null}

        {showForm && (
          <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (valid && !create.busy) void create.run(); }}>
            <Field label="Key name" hint="Full access. Make narrower keys under API keys later." error={create.field === "name" ? create.error : undefined}>
              <div className="flex items-center gap-2">
                <Input autoFocus={!have?.ok} maxLength={50} value={name} onChange={(e) => setName(e.target.value)} />
                <Button type="submit" variant="secondary" disabled={!valid} busy={create.busy}>Create key</Button>
              </div>
            </Field>
            {create.error && !create.field && <Callout tone="danger" title="Couldn't create the key">{create.error}</Callout>}
            {more && <div><Button size="sm" variant="ghost" onClick={() => setMore(false)}>Cancel</Button></div>}
          </form>
        )}
      </div>

      <div className="mt-6">
        <button type="button" onClick={() => setSdk((v) => !v)} aria-expanded={sdk} className="link-muted inline-flex items-center gap-[6px] text-[13px]">
          <CaretRight size={12} style={{ transform: sdk ? "rotate(90deg)" : undefined, transition: "transform var(--t-fast) var(--ease)" }} /> SDK snippet
        </button>
        {sdk && <div className="mt-3 reveal"><CodeBlock tabs={sdkTabs(origin)} /></div>}
      </div>

      <Foot onBack={back} extra={ready ? undefined : <SoftLink onClick={next}>Do this later</SoftLink>}>
        <Cta onClick={next}>Continue <ArrowRight size={15} /></Cta>
      </Foot>
    </Slide>
  );
}

/* ---------- 6 done ---------- */

function Done({ settings, setup, made, origin, back, finishError }: { settings: Settings; setup?: SetupStatus; made: MadeKey | null; origin: string; back: () => void; finishError: string | null }) {
  const senderDone = !!(settings.sender_name || settings.admin_email || settings.postal_address);
  const recap = [
    { label: "Sender", ok: senderDone, detail: senderDone ? [settings.sender_name, settings.admin_email].filter(Boolean).join(" · ") || "Postal address set" : "Skipped" },
    {
      label: "First email", ok: !!byId(setup, "domain")?.ok && !!byId(setup, "sent")?.ok,
      detail: byId(setup, "sent")?.ok ? "Sent" : byId(setup, "domain")?.ok ? "Domain ready, nothing sent yet" : "Skipped",
    },
    { label: "Broadcast safety", ok: true, detail: `${PRESETS.find((p) => p.id === settings.defaults.safety_preset)?.label ?? "Custom"}${settings.defaults.pause_on_bounce ? ", pause on first bounce" : ""}` },
    { label: "API key", ok: !!made || !!byId(setup, "api_key")?.ok, detail: made ? `${made.name} created` : byId(setup, "api_key")?.ok ? "Created" : "Skipped" },
  ];
  const actions = [
    { to: "/audience/import", title: "Import contacts", sub: "Upload a CSV and map the columns." },
    { to: "/", title: "Go to Overview", sub: "Volume, delivery and health at a glance." },
  ];
  return (
    <Slide scene={<DoneScene recap={recap} host={origin.replace(/^https?:\/\//, "")} />}>
      <Head title="You're set.">Everything here can be changed later in Settings. Skipped steps stay on the Setup page.</Head>
      <ul className="mt-7 divide-y divide-line border-y border-line">
        {actions.map((a) => (
          <li key={a.to}>
            <a href={`#${a.to}`} className="group flex items-center gap-3 px-1 py-3 hover:bg-hover transition-colors rounded-[6px]">
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-medium text-fg">{a.title}</span>
                <span className="block text-[12.5px] text-muted mt-[1px]">{a.sub}</span>
              </span>
              <ArrowRight size={14} className="text-faint group-hover:text-fg flex-none transition-[transform,color] group-hover:translate-x-[2px]" />
            </a>
          </li>
        ))}
      </ul>
      {finishError && <Callout tone="danger" className="mt-4" title="Couldn't mark setup as finished">{finishError}</Callout>}
      <Foot onBack={back}>
        <Cta to="/broadcasts/new">Write your first broadcast <ArrowRight size={15} /></Cta>
      </Foot>
    </Slide>
  );
}

/* ---------- shell ---------- */

export function Onboarding({ query }: { query: URLSearchParams }) {
  const idx = Math.max(0, STEPS.findIndex((s) => s.id === query.get("step")));
  const step: StepId = STEPS[idx]!.id;
  const go = useCallback((i: number) => replaceRoute(`/welcome${i > 0 ? `?step=${STEPS[Math.min(STEPS.length - 1, Math.max(0, i))]!.id}` : ""}`), []);

  const settings = useApi<Settings>("/settings", 0);
  const [fastUntil, setFastUntil] = useState(0);
  const [, tick] = useState(0);
  const polling = Date.now() < fastUntil;
  const setup = useApi<SetupStatus>(statsApi.setupPath(), polling ? 5000 : 0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const onSent = () => {
    setFastUntil(Date.now() + 120000);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => tick((x) => x + 1), 120050);
    setup.reload();
  };
  const [made, setMade] = useState<MadeKey | null>(null);

  const [finishError, setFinishError] = useState<string | null>(null);
  const finished = useRef(false);
  useEffect(() => {
    if (step !== "done" || finished.current) return;
    finished.current = true;
    settingsApi.update({ onboarded: true }).catch((e: Error) => { finished.current = false; setFinishError(e.message); });
  }, [step]);

  const skip = useAction(() => settingsApi.update({ onboarded: true }), { toastOnError: false, onSuccess: () => navigate("/") });

  const origin = setup.data?.public_url && (setup.data as { public_url_ok?: boolean }).public_url_ok ? setup.data.public_url.replace(/\/$/, "") : location.origin;
  const next = () => go(idx + 1);
  const back = () => go(idx - 1);

  let body: ReactNode;
  if (step === "welcome") body = <Welcome setup={setup} next={next} />;
  else if (settings.loading) {
    body = (
      <Slide scene={<Skeleton h={260} style={{ borderRadius: 16 }} />}>
        <div className="grid gap-4" aria-busy="true" aria-label="Loading"><Skeleton w={80} h={11} /><Skeleton w="80%" h={34} /><Skeleton w="60%" h={14} /><Skeleton h={36} className="mt-4" /><Skeleton h={36} /></div>
      </Slide>
    );
  } else if (!settings.data) {
    body = <Slide scene={null}><ErrorState title="Couldn't load settings" error={settings.err} onRetry={settings.reload} ghost={false} /></Slide>;
  } else if (step === "sender") body = <Sender settings={settings.data} reload={settings.reload} back={back} next={next} />;
  else if (step === "domain") body = <DomainStep setup={setup} onSent={onSent} polling={polling} back={back} next={next} />;
  else if (step === "safety") body = <Safety settings={settings.data} reload={settings.reload} back={back} next={next} />;
  else if (step === "key") body = <KeyStep setup={setup} made={made} setMade={setMade} origin={origin} back={back} next={next} />;
  else body = <Done settings={settings.data} setup={setup.data} made={made} origin={origin} back={back} finishError={finishError} />;

  return (
    <Ob.Provider value={{ idx, go }}>
      <div className="relative min-h-full" data-onboarding>
        <header className="absolute inset-x-0 top-0 z-10 flex items-center justify-between h-[60px] px-[var(--gut)] lg:px-8 pointer-events-none">
          <span className="pointer-events-auto"><BrandMark /></span>
          <span className="pointer-events-auto flex items-center gap-3">
            {skip.error && <span className="text-[12px] text-danger">{skip.error}</span>}
            {step !== "done" ? (
              <button type="button" onClick={() => skip.run()} disabled={skip.busy} aria-busy={skip.busy || undefined} className="link-muted inline-flex items-center gap-[2px] text-[13px] h-8 px-2">
                Skip <CaretRight size={12} />
              </button>
            ) : (
              <a href="#/" className="link-muted inline-flex items-center gap-[2px] text-[13px] h-8 px-2">Close <CaretRight size={12} /></a>
            )}
          </span>
        </header>
        <div key={step}>{body}</div>
      </div>
    </Ob.Provider>
  );
}
export default Onboarding;
