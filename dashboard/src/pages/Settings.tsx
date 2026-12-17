import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowClockwise, PaperPlaneTilt, WarningCircle } from "@phosphor-icons/react";
import { settingsApi, useApi, type ApiError, type BroadcastDefaults, type Settings as SettingsT, type SettingsPatch } from "../api";
import { CloudflareConnection } from "../components/CloudflareConnection";
import { DayGapField, PauseRule } from "../components/broadcast/DeliveryEditor";
import { DEFAULT_DAY_GAP_HOURS, DEFAULT_WARMUP_PLAN, CUSTOM_PLAN_MAX_LIST, dayGapValid, parseScheduleText, planText } from "../components/broadcast/delivery";
import { useTheme, type ThemePref } from "../theme";
import {
  Button, ErrorState, Input, Num, PageHeader, Section, Segmented, Select, SettingRow, Skeleton, Tabs, Textarea, Toggle, useAction, useQueryParam,
} from "../ui";

/* The worker returns a few read-only extras beside the base Settings shape. */
type View = SettingsT & {
  public_url_source?: "env" | "learned" | null;
  admin_email_effective?: string | null;
  admin_email_source?: "settings" | "env" | null;
  sender_name_effective?: string;
  unsubscribe_mailto?: string | null;
};

const TAB_IDS = ["general", "broadcasts", "preference", "advanced"] as const;
type TabId = (typeof TAB_IDS)[number];

type SaveState = { s: "saving" | "saved" | "error"; msg?: string };

function useSaver(onSaved: (v: View) => void) {
  const [st, setSt] = useState<Record<string, SaveState>>({});
  const timers = useRef<Record<string, number>>({});
  useEffect(() => () => Object.values(timers.current).forEach((t) => window.clearTimeout(t)), []);
  const save = async (key: string, patch: SettingsPatch) => {
    window.clearTimeout(timers.current[key]);
    setSt((p) => ({ ...p, [key]: { s: "saving" } }));
    try {
      const v = (await settingsApi.update(patch)) as unknown as View;
      onSaved(v);
      setSt((p) => ({ ...p, [key]: { s: "saved" } }));
      timers.current[key] = window.setTimeout(() => setSt((p) => { const n = { ...p }; delete n[key]; return n; }), 2400);
      return true;
    } catch (e) {
      const msg = (e as ApiError).message ?? "Couldn't save";
      setSt((p) => ({ ...p, [key]: { s: "error", msg: msg.replace(/^[\w.]+: /, "") } }));
      return false;
    }
  };
  return { st, save };
}

function Saved({ s }: { s?: SaveState }) {
  if (!s) return null;
  if (s.s === "error") return <span className="field-error !mt-[6px]" role="alert"><WarningCircle size={12} weight="bold" className="flex-none" />{s.msg}</span>;
  return <span className="block text-[12px] text-faint mt-[6px] pop-in" aria-live="polite">{s.s === "saving" ? "Saving…" : "Saved"}</span>;
}

/** Text control that saves on blur (and Enter / ⌘↵) when the value changed. */
function TextSetting({ value, onCommit, multiline, placeholder, type = "text", mono, invalid, label, maxLength }: {
  value: string; onCommit: (v: string) => void; multiline?: boolean; placeholder?: string; type?: string; mono?: boolean; invalid?: (v: string) => string | null; label: string; maxLength?: number;
}) {
  const [v, setV] = useState(value);
  // Last value handed to onCommit: Enter then blur must not PATCH twice while the first save is in flight.
  const committed = useRef(value.trim());
  useEffect(() => { setV(value); committed.current = value.trim(); }, [value]);
  const err = v && invalid ? invalid(v.trim()) : null;
  const commit = () => {
    const next = v.trim();
    if (next === committed.current || err) return;
    committed.current = next;
    onCommit(next);
  };
  return (
    <>
      {multiline ? (
        <Textarea rows={2} value={v} placeholder={placeholder} aria-label={label} maxLength={maxLength} className="!min-h-[64px] resize-y" invalid={!!err}
          onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) commit(); }} />
      ) : (
        <Input type={type} value={v} placeholder={placeholder} aria-label={label} mono={mono} maxLength={maxLength} invalid={!!err} spellCheck={type === "text" && !mono}
          onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setV(value); }} />
      )}
      {err && <span className="field-error !mt-[6px]"><WarningCircle size={12} weight="bold" className="flex-none" />{err}</span>}
    </>
  );
}

function AppearanceGroup() {
  const [pref, , set] = useTheme();
  return (
    <Group title="Appearance">
      <SettingRow title="Theme" description="Saved in this browser. System follows your OS setting.">
        <Segmented<ThemePref> label="Theme" value={pref} onChange={set}
          options={[{ id: "system", label: "System" }, { id: "light", label: "Light" }, { id: "dark", label: "Dark" }]} />
      </SettingRow>
    </Group>
  );
}

function Group({ title, sub, children }: { title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <Section title={title} sub={sub}>
      <div className="divide-y divide-line border-t border-line">{children}</div>
    </Section>
  );
}

const isEmailish = (v: string) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? null : "Enter an email address.");
const isHttps = (v: string) => { try { return new URL(v).protocol === "https:" ? null : "Use an https:// URL."; } catch { return "Enter a full https:// URL."; } };

function timezones(): string[] {
  const f = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  try { return f ? f("timeZone") : ["UTC"]; } catch { return ["UTC"]; }
}

function RowsSkel({ n }: { n: number }) {
  return (
    <div className="divide-y divide-line border-t border-line" aria-busy="true">
      {Array.from({ length: n }).map((_, i) => (
        <div key={i} className="grid gap-3 py-4 md:grid-cols-[5fr_7fr] md:gap-8">
          <div><Skeleton w={120} h={13} i={i} /><Skeleton w="80%" h={11} className="mt-2" i={i} /></div>
          <Skeleton h={32} i={i} />
        </div>
      ))}
    </div>
  );
}

function WindowSetting({ value, onSave }: { value: View["defaults"]["window"]; onSave: (w: View["defaults"]["window"]) => void }) {
  const tzs = useMemo(timezones, []);
  const local = useMemo(() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return "UTC"; } }, []);
  const [on, setOn] = useState(!!value);
  const [start, setStart] = useState(value?.start ?? "09:00");
  const [end, setEnd] = useState(value?.end ?? "18:00");
  const [tz, setTz] = useState(value?.tz ?? local);
  useEffect(() => { setOn(!!value); if (value) { setStart(value.start); setEnd(value.end); setTz(value.tz); } }, [value?.start, value?.end, value?.tz, !!value]);
  const [err, setErr] = useState<string | null>(null);
  const push = (next: Partial<{ on: boolean; start: string; end: string; tz: string }>) => {
    const o = next.on ?? on, s = next.start ?? start, e = next.end ?? end, t = next.tz ?? tz;
    if (!o) { setErr(null); if (value) onSave(null); return; }
    if (!/^\d\d:\d\d$/.test(s) || !/^\d\d:\d\d$/.test(e)) return;
    // Broadcasts reject overnight windows, so a default that ends before it starts could never apply.
    if (e <= s) { setErr("The end must be later than the start (no overnight windows)."); return; }
    setErr(null);
    if (value && value.start === s && value.end === e && value.tz === t) return;
    onSave({ start: s, end: e, tz: t });
  };
  return (
    <div className="grid gap-3">
      <label className="flex items-center gap-3 cursor-pointer text-[13px] text-fg-2">
        <Toggle checked={on} label="Restrict sending to a window" onChange={(v) => { setOn(v); push({ on: v }); }} />
        {on ? "Only send inside this window" : "Send at any hour"}
      </label>
      {on && (
        <div className="flex flex-wrap items-center gap-2">
          <Input type="time" mono className="!w-[136px]" value={start} aria-label="Window start" invalid={!!err} onChange={(e) => setStart(e.target.value)} onBlur={() => push({})} />
          <span className="text-faint text-[13px]">to</span>
          <Input type="time" mono className="!w-[136px]" value={end} aria-label="Window end" invalid={!!err} onChange={(e) => setEnd(e.target.value)} onBlur={() => push({})} />
          <Select className="!w-auto min-w-0 max-w-full flex-1 basis-[180px]" value={tz} aria-label="Timezone" onChange={(v) => { setTz(v); push({ tz: v }); }}>
            {!tzs.includes(tz) && <option value={tz}>{tz}</option>}
            {tzs.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
          </Select>
        </div>
      )}
      {on && err && <span className="field-error !mt-0" role="alert"><WarningCircle size={12} weight="bold" className="flex-none" />{err}</span>}
    </div>
  );
}

/** Plan text that saves on blur when valid; shows the days it makes. Empty resets to the built-in plan. */
function PlanSetting({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  const committed = useRef(value);
  useEffect(() => { setV(value); committed.current = value; }, [value]);
  const parsed = useMemo(() => parseScheduleText(v.trim() || DEFAULT_WARMUP_PLAN), [v]);
  const commit = () => {
    const next = v.trim();
    if (parsed.error) return;
    const norm = next ? (parsed.items ?? []).join(", ") : "";
    if (norm === committed.current) { setV(norm || committed.current); return; }
    committed.current = norm || DEFAULT_WARMUP_PLAN;
    onCommit(norm);
  };
  const items = parsed.items ?? [];
  return (
    <>
      <Input mono value={v} placeholder={DEFAULT_WARMUP_PLAN} aria-label="Default warmup plan" invalid={!!parsed.error} spellCheck={false}
        onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setV(value); }} />
      {parsed.error ? (
        <span className="field-error !mt-[6px]"><WarningCircle size={12} weight="bold" className="flex-none" />{parsed.error}</span>
      ) : (
        <ol className="flex flex-wrap gap-x-3 gap-y-1 mt-2 text-[12px] text-muted" aria-label="Days in this plan">
          {items.slice(0, 10).map((it, i) => (
            <li key={i} className="inline-flex items-baseline gap-[5px]">
              <span className="mono text-faint">D{i + 1}</span>
              {it === "rest" ? <span className="text-fg-2">the rest</span> : <Num className="text-fg-2">{it.toLocaleString("en-US")}</Num>}
            </li>
          ))}
          {items.length > 10 && <li className="mono text-faint">… D{items.length}</li>}
          {items.length > 0 && items[items.length - 1] !== "rest" && <li className="text-faint">then <Num>{(items[items.length - 1] as number).toLocaleString("en-US")}</Num>/day</li>}
        </ol>
      )}
    </>
  );
}

/** Gap in hours with the shared field; saves on blur when valid. Emptying it resets to the built-in value (null). */
function GapSetting({ value, onCommit }: { value: number; onCommit: (h: number | null) => void }) {
  const [v, setV] = useState(value);
  // Remount the field on a reset so its local text snaps back to the built-in value even when it didn't change.
  const [gen, setGen] = useState(0);
  useEffect(() => setV(value), [value]);
  const blur = () => {
    if (Number.isNaN(v)) { setV(value); setGen((g) => g + 1); onCommit(null); return; }
    if (dayGapValid(v) && v !== value) onCommit(v);
  };
  return (
    <div onBlur={blur}>
      <DayGapField key={gen} id="default-day-gap" label={null} value={v} onChange={setV} explain={false} />
    </div>
  );
}

/** "1 email every [ ] s" like the composer's Pacing field; saves on blur, empty resets to the built-in value. */
function PacingSetting({ value, onCommit }: { value: number | null; onCommit: (v: number | null) => void }) {
  const [v, setV] = useState(value != null ? String(value) : "");
  useEffect(() => setV(value != null ? String(value) : ""), [value]);
  const n = v ? Number(v) : null;
  const bad = n !== null && !(Number.isInteger(n) && n >= 1 && n <= 3600);
  const shown = n ?? 60;
  const commit = () => { if (!bad && n !== value) onCommit(n); };
  return (
    <>
      <div className="flex items-center gap-2 text-[13px] text-fg-2">
        <span><Num>1</Num> email every</span>
        <Input mono inputMode="numeric" value={v} placeholder="60" aria-label="Pacing in seconds" invalid={bad} style={{ width: 80 }}
          onChange={(e) => setV(e.target.value.replace(/[^\d]/g, "").slice(0, 4))} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
        <span>s</span>
      </div>
      {bad
        ? <span className="field-error !mt-[6px]"><WarningCircle size={12} weight="bold" className="flex-none" />Between 1 and 3,600 seconds.</span>
        : <span className="block text-[12px] text-faint mt-[6px]">≈ <Num>{Math.floor(3600 / Math.max(1, shown)).toLocaleString("en-US")}</Num>/hour</span>}
    </>
  );
}

export function Settings() {
  const res = useApi<View>(settingsApi.path());
  const preview = useApi<{ path: string; url: string }>("/settings/preference-page/preview");
  const [frameKey, setFrameKey] = useState(0);
  const { st, save } = useSaver((v) => res.mutate(() => v));
  const s = res.data;
  const testAlert = useAction(() => settingsApi.testAlert() as Promise<{ id: string; to?: string }>, {
    success: (r) => <>Test alert sent{r.to ? <> to {r.to}</> : null}</>,
  });
  const savePref = async (key: string, patch: SettingsPatch) => { if (await save(key, patch)) setFrameKey((k) => k + 1); };
  const saveDefault = (key: string, patch: NonNullable<SettingsPatch["defaults"]>) => save(key, { defaults: patch });
  /** Optimistic switch or segment for one default; rolls back if the save fails. */
  const setDefault = <K extends "delivery_mode" | "safety_preset" | "pause_on_bounce" | "pause_on_complaint">(key: string, field: K, v: BroadcastDefaults[K]) => {
    const prev = s?.defaults[field];
    res.mutate((x) => (x ? { ...x, defaults: { ...x.defaults, [field]: v } } : x));
    void saveDefault(key, { [field]: v }).then((ok) => { if (!ok) res.mutate((x) => (x ? { ...x, defaults: { ...x.defaults, [field]: prev } } : x)); });
  };

  const logo = s?.preference_page.logo_url;
  const presetLabel: Record<string, string> = { conservative: "Conservative", balanced: "Balanced", aggressive: "Aggressive" };
  const presetHint: Record<string, ReactNode> = {
    conservative: <>Pauses at <Num>2%</Num> bounces or <Num>0.05%</Num> complaints.</>,
    balanced: <>Pauses at <Num>3%</Num> bounces or <Num>0.07%</Num> complaints.</>,
    aggressive: <>Pauses at <Num>5%</Num> bounces or <Num>0.1%</Num> complaints.</>,
  };

  const [tabRaw, setTab] = useQueryParam("tab", "general");
  const tab: TabId = (TAB_IDS as readonly string[]).includes(tabRaw) ? (tabRaw as TabId) : "general";
  const goTab = (id: string) => setTab(id === "general" ? null : id);
  const dot = (label: string, show: boolean, why: string) => (
    <>{label}{show && <span className="inline-block w-[6px] h-[6px] rounded-full ml-[6px] align-middle" style={{ background: "var(--warn)" }} title={why} role="img" aria-label={why} />}</>
  );
  const tabs = [
    { id: "general", label: dot("General", !!s && !s.postal_address, "Postal address is empty") },
    { id: "broadcasts", label: "Broadcasts" },
    { id: "preference", label: "Preference page" },
    { id: "advanced", label: dot("Advanced", !!s && !s.public_url_ok, "Public URL is not a public https URL") },
  ];

  return (
    <div className="pb-12">
      <PageHeader title="Settings" sub="Delivery details for marketing email, the hosted preference page, and defaults for new broadcasts. Each field saves on its own."
        tabs={<Tabs label="Settings sections" items={tabs} value={tab} onChange={goTab} />} />

      {res.err && !s ? (
        <div className="pad"><ErrorState title="Couldn't load settings" error={res.err} onRetry={res.reload} /></div>
      ) : (
        <div className={tab === "preference" ? "max-w-[1240px]" : "max-w-[1040px]"}>
          {tab === "general" && (
            <Group title="Delivery">
              {!s ? <RowsSkel n={3} /> : (
                <>
                  <SettingRow title="Sender name" description="Shown on the preference page and in the footer line.">
                    <TextSetting label="Sender name" value={s.sender_name ?? ""} maxLength={100} placeholder={s.sender_name_effective || "Lumen"} onCommit={(v) => void savePref("sender", { sender_name: v || null })} />
                    <Saved s={st.sender} />
                  </SettingRow>
                  <SettingRow title="Alert email" description="Where pause and hard-stop alerts go. Overrides ADMIN_EMAIL in wrangler.jsonc.">
                    <div className="flex flex-wrap items-start gap-2">
                      <div className="flex-1 min-w-[200px]">
                        <TextSetting type="email" label="Alert email" value={s.admin_email ?? ""} invalid={isEmailish} maxLength={320}
                          placeholder={s.admin_email_source === "env" && s.admin_email_effective ? s.admin_email_effective : "you@example.com"}
                          onCommit={(v) => void save("alert", { admin_email: v || null })} />
                      </div>
                      <Button variant="ghost" icon={<PaperPlaneTilt size={14} />} busy={testAlert.busy} disabled={!s.admin_email_effective} onClick={() => testAlert.run()}
                        title={s.admin_email_effective ? `Send to ${s.admin_email_effective}` : "Set an alert email first"}>
                        Send test alert
                      </Button>
                    </div>
                    {s.admin_email_source === "env" && !s.admin_email && <span className="block text-[12px] text-faint mt-[6px]">Using <span className="text-fg-2">{s.admin_email_effective}</span> from wrangler.jsonc.</span>}
                    <Saved s={st.alert} />
                  </SettingRow>
                  <SettingRow title="Daily digest" description="One short email a day to the alert address: yesterday's sent, delivered, bounced and complained counts, broadcasts in flight, health and failures. Off by default.">
                    <Toggle
                      checked={!!s.digest_enabled}
                      label="Send a daily digest"
                      onChange={(v) => {
                        res.mutate((x) => (x ? { ...x, digest_enabled: v } : x));
                        void save("digest", { digest_enabled: v }).then((ok) => { if (!ok) res.mutate((x) => (x ? { ...x, digest_enabled: !v } : x)); });
                      }}
                    />
                    {s.digest_enabled && !s.admin_email_effective && <span className="block text-[12px] text-faint mt-[6px]">Set an alert email above, or nothing is sent.</span>}
                    <Saved s={st.digest} />
                  </SettingRow>
                  <SettingRow title="Postal address" description="Required by CAN-SPAM in marketing email. Added to the auto footer.">
                    <TextSetting multiline label="Postal address" maxLength={500} value={s.postal_address ?? ""} placeholder={"Lumen Labs, 2261 Market St #4120\nSan Francisco, CA 94114"}
                      onCommit={(v) => void save("postal", { postal_address: v || null })} />
                    <Saved s={st.postal} />
                  </SettingRow>
                </>
              )}
            </Group>
          )}

          {tab === "general" && <AppearanceGroup />}

          {tab === "broadcasts" && (
            <Group title="Broadcast defaults" sub="What a new broadcast starts with. Each one can change any of these in its Delivery section.">
              {!s ? <RowsSkel n={3} /> : (
                <>
                  <SettingRow title="Delivery" description={s.defaults.delivery_mode === "gradual" ? "New broadcasts ramp up over several days using the warmup plan below. Safest for a new domain." : "New broadcasts go to everyone as fast as pacing allows. Only for a warmed-up domain."}>
                    <Segmented label="Default delivery" value={s.defaults.delivery_mode}
                      onChange={(v) => setDefault("delivery", "delivery_mode", v)}
                      options={[{ id: "gradual", label: "Gradual" }, { id: "all_at_once", label: "All at once" }]} />
                    <Saved s={st.delivery} />
                  </SettingRow>
                  <SettingRow title="Warmup plan" description={<>Daily volumes for a gradual send from a new domain. Lists above <Num>{CUSTOM_PLAN_MAX_LIST.toLocaleString("en-US")}</Num> start on the <Num>50</Num> × <Num>1.5</Num> preset instead. Clear the field to reset.</>}>
                    <PlanSetting value={planText(s.defaults.warmup_schedule)} onCommit={(v) => void saveDefault("plan", { warmup_schedule: v || null })} />
                    <Saved s={st.plan} />
                  </SettingRow>
                  <SettingRow title="Safety preset" description={presetHint[s.defaults.safety_preset] ?? "Auto-pause thresholds for new broadcasts."}>
                    <Segmented label="Default safety preset" value={s.defaults.safety_preset}
                      onChange={(v) => setDefault("preset", "safety_preset", v)}
                      options={(["conservative", "balanced", "aggressive"] as const).map((p) => ({ id: p, label: presetLabel[p] }))} />
                    <Saved s={st.preset} />
                  </SettingRow>
                  <SettingRow title="Send window" description="New broadcasts only send between these hours, in this timezone.">
                    <WindowSetting value={s.defaults.window} onSave={(w) => void save("window", { defaults: { window: w } })} />
                    <Saved s={st.window} />
                  </SettingRow>
                </>
              )}
              <p className="py-3 text-[12px] text-faint">
                Gap between days, pacing and first-event pauses are in <button type="button" className="link" onClick={() => goTab("advanced")}>Advanced →</button>
              </p>
            </Group>
          )}

          {tab === "preference" && (
            <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[5fr_7fr] lg:items-start">
              <Group title="Preference page" sub={<>What recipients see at <span className="mono">/u/…</span> when they unsubscribe or manage topics.</>}>
                {!s ? <RowsSkel n={3} /> : (
                  <>
                    <SettingRow title="Page title" description="Defaults to Email preferences.">
                      <TextSetting label="Page title" value={s.preference_page.title ?? ""} maxLength={100} placeholder="Email preferences" onCommit={(v) => void savePref("title", { preference_page: { title: v || null } })} />
                      <Saved s={st.title} />
                    </SettingRow>
                    <SettingRow title="Description" description="One or two sentences under the title.">
                      <TextSetting multiline label="Description" value={s.preference_page.description ?? ""} maxLength={500} placeholder="Choose which updates you get from us." onCommit={(v) => void savePref("desc", { preference_page: { description: v || null } })} />
                      <Saved s={st.desc} />
                    </SettingRow>
                    <SettingRow title="Logo URL" description="https only. Leave empty for no logo.">
                      <div className="flex items-center gap-3">
                        <div className="flex-1 min-w-0">
                          <TextSetting mono label="Logo URL" value={logo ?? ""} invalid={isHttps} maxLength={2000} placeholder="https://cdn.example.com/logo.png" onCommit={(v) => void savePref("logo", { preference_page: { logo_url: v || null } })} />
                        </div>
                        <span className="grid place-items-center w-[40px] h-[40px] flex-none rounded-[8px] overflow-hidden" style={{ background: logo ? "transparent" : "var(--active)" }} aria-label="Logo preview">
                          {logo ? <img src={logo} alt="" className="max-w-full max-h-full object-contain" /> : <span className="text-[11px] text-faint">None</span>}
                        </span>
                      </div>
                      <Saved s={st.logo} />
                    </SettingRow>
                  </>
                )}
              </Group>

              <section className="pad lg:sticky lg:top-4" aria-label="Preference page preview">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h3 className="text-[13px] font-medium">Live preview</h3>
                    <p className="text-[12px] text-muted mt-[2px]">An inert test link. Saving here never changes a contact.</p>
                  </div>
                  <Button size="sm" variant="ghost" icon={<ArrowClockwise size={13} />} onClick={() => { preview.reload(); setFrameKey((k) => k + 1); }}>Reload</Button>
                </div>
                {preview.loading ? <Skeleton h={480} style={{ borderRadius: 12 }} /> : preview.data ? (
                  <iframe
                    key={frameKey} title="Preference page preview" src={preview.data.path} loading="lazy"
                    className="block w-full h-[480px] rounded-[12px]" style={{ border: "1px solid var(--line)", background: "var(--bg)" }}
                  />
                ) : (
                  <div className="h-[56px] flex items-center border-y border-line text-[13px] text-muted">
                    {preview.err?.message ? <>Couldn't build a preview link: <span className="mono text-fg-2 ml-1">{preview.err.message}</span></> : "Preview unavailable."}
                    <button type="button" className="link ml-2" onClick={preview.reload}>Retry</button>
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === "advanced" && (
            <>
              <p className="pad pt-1 text-[13px] text-muted">Most setups never need these.</p>
              <Group title="Delivery">
                {!s ? <RowsSkel n={2} /> : (
                  <>
                    <SettingRow title="Public URL" description={<>Used for unsubscribe links, the one-click header and tracking. Change it with <span className="mono text-fg-2">PUBLIC_URL</span> in wrangler.jsonc.</>}>
                      <div className="min-w-0">
                        <div className="mono text-[13px] text-fg break-all">{s.public_url ?? <span className="text-faint">Not known yet</span>}</div>
                        <div className="text-[12px] text-faint mt-1">{s.public_url_source === "env" ? "Set in wrangler.jsonc" : s.public_url_source === "learned" ? "Learned from the first request to this host" : "Learned from the first request to a public host"}</div>
                        {!s.public_url_ok && (
                          <p className="field-error !mt-2"><WarningCircle size={12} weight="bold" className="flex-none" />Not a public https URL. Broadcasts can't launch until unsubscribe links resolve.</p>
                        )}
                      </div>
                    </SettingRow>
                    <SettingRow title="Postal address" description="Whether a broadcast can launch without one.">
                      <PauseRule
                        title="Require before launch"
                        checked={s.require_postal_address}
                        onChange={(v) => {
                          res.mutate((x) => (x ? { ...x, require_postal_address: v } : x));
                          void save("postalReq", { require_postal_address: v }).then((ok) => { if (!ok) res.mutate((x) => (x ? { ...x, require_postal_address: !v } : x)); });
                        }}
                        note={s.require_postal_address
                          ? "On: a broadcast can't launch until an address is set in General."
                          : "Off: Review & send warns when it's missing, and the broadcast can still launch."}
                      />
                      <Saved s={st.postalReq} />
                    </SettingRow>
                  </>
                )}
              </Group>

              <Group title="Broadcast pacing">
                {!s ? <RowsSkel n={2} /> : (
                  <>
                    <SettingRow title="Minimum gap between days" description={<>A ramp day waits at least this long after the previous one finishes, so its bounces and complaints arrive first. Clear the field to reset to <Num>{DEFAULT_DAY_GAP_HOURS}</Num> h.</>}>
                      <GapSetting value={s.defaults.day_gap_hours} onCommit={(h) => void saveDefault("gap", { day_gap_hours: h })} />
                      <Saved s={st.gap} />
                    </SettingRow>
                    <SettingRow title="Pacing" description="Spacing between emails inside a ramp day. Clear the field to reset to 60 s.">
                      <PacingSetting value={s.defaults.pacing_seconds} onCommit={(v) => void save("pacing", { defaults: { pacing_seconds: v } })} />
                      <Saved s={st.pacing} />
                    </SettingRow>
                  </>
                )}
              </Group>

              <Group title="Auto-pause">
                {!s ? <RowsSkel n={1} /> : (
                  <SettingRow title="First-event pauses" description="Stop a send at the first sign of a bad list, before the rates have enough data.">
                    <div className="grid gap-3">
                      <PauseRule title="Pause on first bounce" checked={s.defaults.pause_on_bounce} onChange={(v) => setDefault("bounce", "pause_on_bounce", v)}
                        note="Any day. After you resume, later bounces only pause on the rate limit or the hard stop." />
                      <PauseRule title="Pause on first complaint" checked={s.defaults.pause_on_complaint} onChange={(v) => setDefault("complaint", "pause_on_complaint", v)}
                        note={<>Day <Num>1</Num> only, when one complaint is the clearest sign of a cold list.</>} />
                    </div>
                    <Saved s={st.bounce ?? st.complaint} />
                  </SettingRow>
                )}
              </Group>

              <Group title="Cloudflare connection">
                {!s ? <RowsSkel n={1} /> : (
                  <SettingRow title="API token" description="Optional. Lets Add domain turn on Email Sending and subscribe delivery events for you. Without it, run npm run setup.">
                    <CloudflareConnection
                      cf={s.cloudflare ?? { connected: false, source: null, token_last4: null, account_id: null, account_name: null, verified_at: null, missing_permissions: [], accounts: null, events_queue: "outbox-events" }}
                      onChange={(cloudflare) => res.mutate((x) => (x ? { ...x, cloudflare } : x))}
                    />
                  </SettingRow>
                )}
              </Group>

              <Group title="Onboarding">
                <SettingRow title="Run the welcome tour again" description="A short walkthrough of sending, domains and broadcasts.">
                  <Button variant="ghost" to="/welcome">Run tour</Button>
                </SettingRow>
              </Group>
            </>
          )}

          {res.err && s && <p className="pad mt-6 text-[12px] text-warn">Couldn't refresh settings: {res.err.message}</p>}
        </div>
      )}
    </div>
  );
}

export default Settings;
