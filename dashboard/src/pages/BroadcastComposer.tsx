import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowLeft, CheckCircle, LinkSimple, MagicWand, PaperPlaneRight, Warning, WarningOctagon } from "@phosphor-icons/react";
import {
  ApiError, broadcastsApi, contactsApi, domainsApi, emailsApi, propertiesApi, segmentsApi, settingsApi, templatesApi, topicsApi, useApi,
  type Broadcast, type BroadcastInput, type Contact, type ContactListItem, type ContactProperty, type Domain, type DomainWarmup,
  type EmailList, type List, type PreflightCheck, type Segment, type Settings, type Template, type Topic,
} from "../api";
import { navigate } from "../router";
import {
  Button, Callout, ChipInput, Combobox, MultiCombobox, Dot, ErrorState, Field, Input, Menu, Modal, NotFound, Num, OfflineBand, RefreshEdge, Segmented,
  Select, Skeleton, Tabs, Textarea, Toggle, healthColor, replaceRoute, toast, useOnline, useQueryParam, type MetaItem,
} from "../ui";
import { HtmlEditor, MergeMenu, type HtmlEditorHandle } from "../components/broadcast/HtmlEditor";
import { InboxLine, PreviewControls, PreviewEmpty, PreviewFrame, usePreview, type Device, type Theme } from "../components/broadcast/EmailPreview";
import { DeliveryAdvanced, PlanEditor, RampProjectionView, SafetyEditor, WindowEditor } from "../components/broadcast/DeliveryEditor";
import { ReviewDrawer } from "../components/broadcast/ReviewDrawer";
import { SendTestPopover } from "../components/broadcast/SendTest";
import { UNSUBSCRIBE_SNIPPET, byteSize, findUnknownMergeTags, formatHtml, hasUnsubscribeTag, htmlToText, type MergeVars } from "../components/broadcast/content";
import {
  GeneratedBanner, SelectedBlockStrip, SizeMeter, StylesDisclosure, VisualCanvas, appendUnsubscribe, htmlForDoc, useMedia,
} from "../components/broadcast/VisualContent";
import { emailHtmlFromDoc, emptyDoc, isDocEmpty, parseEmailDoc, type EmailDoc, type EmailEditorHandle, type EmailStyles, type SelectedBlock } from "../components/editor";
import {
  browserTz, checkWhen, dayGapValid, deliverySummary, firstBatch, fmtWall, fmtWhenFull, formFromBroadcast, parseScheduleText, planText, projectRamp, tzAbbr,
  warmupFromForm, windowValid, type DeliveryForm, type DeliveryMode,
} from "../components/broadcast/delivery";

/* Broadcast composer (DESIGN_SPEC §5.5): a takeover inside the frame. Left: tabs (Details, Content,
   Delivery). Right: the live preview. Autosave (PATCH, 800ms debounce), Send test, Review & send. */

const GMAIL_CLIP = 102 * 1024;
const SAMPLE: Partial<MergeVars> = { email: "imani.okafor@example.com", first_name: "Imani", last_name: "Okafor" };

interface DraftState {
  name: string; from: string; reply_to: string[]; subject: string; preview_text: string;
  html: string; text: string | null; segment_ids: string[]; topic_id: string | null; template_id: string | null;
  /** Visual editor document; null = hand-written HTML (or nothing yet). Saved with html in the same PATCH. */
  editor_json: EmailDoc | null;
}

type ContentTab = "visual" | "html" | "text" | "template";
/** Two steps: Write (subject, preview text, the email) then Send (who, from whom, when, safety). */
type PaneTab = "write" | "send";
/** Server preflight checks, by the tab that owns the fix. Ids not listed here show in the rail only. */
const CHECK_TAB: Record<string, PaneTab> = {
  from_domain: "send", no_recipients: "send", subject_caps: "write", health_suspended: "send",
  empty_content: "write", unknown_merge_tags: "write", no_unsubscribe_tag: "write", no_postal_address: "write",
  html_size: "write", http_links: "write", shorteners: "write", image_only: "write",
  now_on_new_domain: "send", events_flowing: "send", open_tracking_on: "send",
};

function draftFrom(b: Broadcast): DraftState {
  return {
    name: b.name ?? "", from: b.from ?? "", reply_to: b.reply_to ?? [], subject: b.subject ?? "", preview_text: b.preview_text ?? "",
    html: b.html ?? "", text: b.text ?? null, segment_ids: b.segment_ids?.length ? b.segment_ids : (b.segment_id || b.audience_id) ? [b.segment_id || b.audience_id] : [], topic_id: b.topic_id ?? null,
    template_id: b.outbox?.template_id ?? null,
    editor_json: parseEmailDoc(b.outbox?.editor_json ?? null),
  };
}

/* The schedule text and mode of a draft live only in the browser until launch (the API stores scheduled_at on send). */
const LOCAL = (id: string) => `outbox.compose.${id}`;
function readLocal(id: string): Partial<Pick<DeliveryForm, "mode" | "when" | "gradualStart">> {
  try { const v = JSON.parse(localStorage.getItem(LOCAL(id)) ?? "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}
function writeLocal(id: string, f: DeliveryForm) {
  try { localStorage.setItem(LOCAL(id), JSON.stringify({ mode: f.mode, when: f.when, gradualStart: f.gradualStart })); } catch { /* storage unavailable */ }
}

const addrOf = (from: string) => (/<([^>]+)>/.exec(from)?.[1] ?? from).trim();
const domainOf = (from: string) => addrOf(from).split("@")[1]?.toLowerCase() ?? "";

/* =====================================================================================
 * page
 * ===================================================================================== */

type LoadFail = { domains?: { reload: () => void }; segments?: { reload: () => void }; settings?: { reload: () => void } };

/** One-line inline load error with a Retry action (used inside pickers). */
function InlineLoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div className="flex items-center gap-2 text-[13px] text-fg-2 min-h-[32px]" role="alert">
      <Warning size={14} weight="bold" className="flex-none" style={{ color: "var(--danger)" }} />
      <span className="min-w-0">Couldn't load {what}.</span>
      <Button size="sm" variant="ghost" onClick={onRetry}>Retry</Button>
    </div>
  );
}

export default function BroadcastComposer({ id }: { id: string }) {
  const bq = useApi<Broadcast>(broadcastsApi.getPath(id));
  const domains = useApi<List<Domain>>(domainsApi.listPath());
  const segments = useApi<List<Segment>>(segmentsApi.listPath());
  // Settings > Broadcast defaults seed the delivery form, so the composer waits for them (falls back to built-ins on error).
  const settings = useApi<Settings>(settingsApi.path());
  const b = bq.data;
  const state = b?.outbox?.state;

  useEffect(() => {
    if (state && state !== "draft" && state !== "scheduled") replaceRoute(`/broadcasts/${id}?locked=1`); // the detail page explains why
  }, [state, id]);

  let body: ReactNode;
  if (bq.notFound) body = <div className="flex-1 overflow-y-auto"><NotFound noun="Broadcast" id={id} back={{ to: "/broadcasts", label: "Broadcasts" }} /></div>;
  else if (bq.err && !b) body = <div className="flex-1 overflow-y-auto pad pt-6"><ErrorState title="Couldn't load this broadcast" error={bq.err} onRetry={bq.reload} /></div>;
  else if (!b || (!domains.data && !domains.err) || (!segments.data && !segments.err) || (!settings.data && !settings.err) || (state !== "draft" && state !== "scheduled")) body = <ComposerSkeleton />;
  else {
    // A failed request must not look like an empty list: tell the pickers so they can show an error with Retry.
    const loadFail: LoadFail = {
      domains: domains.data ? undefined : domains.err ? { reload: domains.reload } : undefined,
      segments: segments.data ? undefined : segments.err ? { reload: segments.reload } : undefined,
      settings: settings.data ? undefined : settings.err ? { reload: settings.reload } : undefined,
    };
    body = <Composer b={b} reload={bq.reload} domains={domains.data?.data ?? []} segments={segments.data?.data ?? []} settings={settings.data ?? null} loadFail={loadFail} />;
  }

  return <Takeover>{body}</Takeover>;
}

/** Hides the sidebar: a fixed layer matching the frame (inset 10px + radius 16 at ≥1280px). */
function Takeover({ children }: { children: ReactNode }) {
  return (
    <div className="fixed inset-0 xl:inset-[10px] z-[45] flex flex-col overflow-hidden xl:rounded-[16px] xl:border" style={{ background: "var(--bg)", borderColor: "rgba(var(--tint),.06)", boxShadow: "var(--shadow-frame)" }}>
      <OfflineBand />
      {children}
    </div>
  );
}

function TopBarShell({ children }: { children: ReactNode }) {
  return <div className="relative flex-none h-[48px] flex items-center gap-2 px-[var(--gut)] border-b border-line">{children}</div>;
}

function ComposerSkeleton() {
  return (
    <>
      <TopBarShell>
        <a href="#/broadcasts" className="icon-btn" aria-label="Back to broadcasts"><ArrowLeft size={15} /></a>
        <span className="text-[13px] text-muted hidden sm:inline">Broadcasts /</span>
        <Skeleton w={120} h={14} />
      </TopBarShell>
      <div className="flex-1 min-h-0 grid min-[1200px]:grid-cols-[minmax(440px,5fr)_7fr]" aria-busy="true" aria-label="Loading broadcast">
        <div className="px-[var(--gut)] py-6 grid gap-6 content-start">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i}><Skeleton w={60} h={10} i={i} /><Skeleton h={32} className="mt-2 w-full" i={i} /></div>
          ))}
        </div>
        <div className="hidden min-[1200px]:block px-[var(--gut)] pt-6">
          <div style={{ width: "100%", maxWidth: 680, height: 480, background: "var(--ghost)", opacity: 0.4, borderRadius: 8 }} />
        </div>
      </div>
    </>
  );
}

/* =====================================================================================
 * composer
 * ===================================================================================== */

type SaveState = { status: "idle" | "saving" | "saved" | "error"; at?: number; error?: string };

function Composer({ b, reload, domains, segments, settings, loadFail }: { b: Broadcast; reload: () => void; domains: Domain[]; segments: Segment[]; settings: Settings | null; loadFail: LoadFail }) {
  const id = b.id;
  const readOnly = b.outbox.created_via === "api";
  const scheduled = b.outbox.state === "scheduled";
  const online = useOnline();

  const topics = useApi<List<Topic>>(topicsApi.listPath());
  const props = useApi<List<ContactProperty>>(propertiesApi.listPath());
  const templates = useApi<List<Template>>(templatesApi.listPath());
  const recent = useApi<EmailList>(emailsApi.listPath({ limit: 50 }));

  /* ---------- state ---------- */

  const [draft, setDraftState] = useState<DraftState>(() => draftFrom(b));
  const draftRef = useRef(draft);
  const domainFor = useCallback((from: string) => {
    const d = domainOf(from);
    return d ? domains.find((x) => x.name.toLowerCase() === d) ?? null : null;
  }, [domains]);
  const picked = segments.filter((s) => draft.segment_ids.includes(s.id));
  const segment = picked[0] ?? null;
  // Overlap between segments makes the plain sum an upper bound; the server count (below) dedupes.
  const audience = useApi<{ segment_total: number; eligible: number }>(draft.segment_ids.length > 1 ? `/broadcasts/${encodeURIComponent(b.id)}/eligibility?segment_ids=${draft.segment_ids.map(encodeURIComponent).join(",")}` : null);
  const pickedTotal = draft.segment_ids.length > 1 ? (audience.data?.segment_total ?? null) : (segment?.contacts_count ?? null);
  const eligibleGuess = (draft.segment_ids.length > 1 ? audience.data?.eligible : segment?.contacts_count) ?? b.outbox.counts.total ?? 0;
  const initialDomain = domainFor(b.from ?? "");
  const isNew = (d: Domain | null) => !d || d.outbox?.warmup_day != null || (d.emails ?? 0) < 1000;

  const [form, setFormState] = useState<DeliveryForm>(() => {
    const f = formFromBroadcast(b.outbox, b.scheduled_at, eligibleGuess, b.outbox.ramp.mode === "none" && !b.scheduled_at && settings?.defaults.delivery_mode !== "all_at_once" && isNew(initialDomain), b.outbox.window?.tz ?? browserTz(), {
      warmupPlan: settings?.defaults.warmup_schedule?.length ? planText(settings.defaults.warmup_schedule) : undefined,
      dayGap: settings?.defaults.day_gap_hours,
    });
    if (b.outbox.state !== "draft") return f;
    const local = readLocal(b.id);
    const mode = local.mode && (local.mode !== "gradual" || f.mode === "gradual") ? local.mode : f.mode;
    return { ...f, mode, when: local.when ?? f.when, gradualStart: local.gradualStart ?? f.gradualStart };
  });
  const formRef = useRef(form);

  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [dirty, setDirty] = useState(false);
  const pending = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const inflight = useRef<Promise<boolean> | null>(null);
  const stopped = useRef(false);
  // html and editor_json travel together, and only once the content was touched in this session: the API treats
  // html without editor_json as hand-written (it detaches the visual doc), and a doc this client couldn't parse is
  // never clobbered by an unrelated name or subject save.
  const contentTouched = useRef(false);
  const [eligible, setEligible] = useState<number | null>(null);

  /* ---------- autosave ---------- */

  const payload = useCallback((): BroadcastInput => {
    const d = draftRef.current;
    const f = formRef.current;
    const body: BroadcastInput = {
      name: d.name, from: d.from, reply_to: d.reply_to, subject: d.subject, preview_text: d.preview_text || null,
      text: d.text, topic_id: d.topic_id, template_id: d.template_id,
      pacing_seconds: f.pacing >= 1 && f.pacing <= 3600 ? f.pacing : undefined,
      safety: f.safety,
    };
    if (d.segment_ids.length > 1) body.segment_ids = d.segment_ids;
    else if (d.segment_ids.length === 1) body.segment_id = d.segment_ids[0];
    if (contentTouched.current) { body.html = d.html || null; body.editor_json = d.editor_json; }
    if (b.outbox.state === "draft") body.draft = true;
    const planOk = !(f.mode === "gradual" && f.plan === "custom" && parseScheduleText(f.custom).error);
    if (planOk) body.warmup = warmupFromForm(f);
    body.window = f.mode === "gradual" ? (windowValid(f.window) ? f.window : undefined) : null;
    if (scheduled) {
      const useWhen = f.mode === "schedule" || (f.mode === "gradual" && f.gradualStart === "schedule");
      const w = useWhen ? checkWhen(f.when, f.window.tz) : null;
      if (w?.date && !w.error) body.scheduled_at = w.date.toISOString();
    }
    return body;
  }, [b.outbox.state, scheduled]);

  const flush = useCallback(async (): Promise<boolean> => {
    window.clearTimeout(timer.current);
    if (inflight.current) await inflight.current;
    if (stopped.current) return false;
    if (!pending.current) return true;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
    pending.current = false;
    setDirty(false);
    setSave({ status: "saving" });
    const p = (async () => {
      try {
        await broadcastsApi.update(id, payload());
        setSave({ status: "saved", at: Date.now() });
        return true;
      } catch (e) {
        const ae = e instanceof ApiError ? e : new ApiError((e as Error).message, 0);
        if (ae.status === 409) {
          stopped.current = true;
          toast.warn("This broadcast already started. Edits were not saved.");
          replaceRoute(`/broadcasts/${id}?locked=1`); // the detail page explains why
          return false;
        }
        pending.current = true;
        setSave({ status: "error", error: ae.message });
        toast.error("Not saved", { body: ae.message, action: { label: "Retry", onClick: () => { void flushRef.current(); } } });
        return false;
      } finally {
        inflight.current = null;
      }
    })();
    inflight.current = p;
    return p;
  }, [id, payload]);
  const flushRef = useRef(flush);
  flushRef.current = flush;

  const queue = useCallback(() => {
    if (readOnly || stopped.current) return;
    pending.current = true;
    setDirty(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void flushRef.current(); }, 800);
  }, [readOnly]);

  // Closing or reloading the tab skips the unmount flush, so warn while an edit is unsaved.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (stopped.current || (!pending.current && !inflight.current)) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  useEffect(() => { if (online && pending.current) void flushRef.current(); }, [online]);
  useEffect(() => () => { window.clearTimeout(timer.current); if (pending.current && !stopped.current) void broadcastsApi.update(id, payload()).catch(() => {}); }, [id, payload]);

  const edit = useCallback((patch: Partial<DraftState>) => {
    if ("editor_json" in patch || "html" in patch) contentTouched.current = true;
    draftRef.current = { ...draftRef.current, ...patch };
    setDraftState(draftRef.current);
    queue();
  }, [queue]);
  const setForm = useCallback((patch: Partial<DeliveryForm>) => {
    formRef.current = { ...formRef.current, ...patch };
    setFormState(formRef.current);
    writeLocal(id, formRef.current);
    queue();
  }, [queue, id]);

  /* ---------- derived ---------- */

  const propList = props.data?.data ?? [];
  const propKeys = useMemo(() => new Set(propList.map((p) => p.key)), [propList]);
  const propDefs = useMemo(() => Object.fromEntries(propList.map((p) => [p.key, p.fallback_value])), [propList]);
  const domain = domainFor(draft.from);
  const newDomain = isNew(domain);
  const warmupQ = useApi<DomainWarmup>(domain?.id && domain.outbox?.warmup_day != null ? domainsApi.warmupPath(domain.id) : null);
  const total = eligible ?? eligibleGuess;

  const senders = useMemo(() => {
    const set = new Set<string>();
    for (const e of recent.data?.data ?? []) if (e.from) set.add(e.from);
    if (b.from) set.add(b.from);
    return [...set].slice(0, 12);
  }, [recent.data, b.from]);

  const whenTz = form.window.tz;
  const usesWhen = form.mode === "schedule" || (form.mode === "gradual" && form.gradualStart === "schedule");
  const when = useMemo(() => (usesWhen ? checkWhen(form.when, whenTz) : { date: null, error: null }), [usesWhen, form.when, whenTz]);
  const startAt = usesWhen && when.date && !when.error ? when.date : new Date(Date.now() + 120_000);
  const fb = form.mode === "gradual" ? firstBatch(startAt, windowValid(form.window) ? form.window : null) : { at: startAt, outside: false };

  const domainCaps = useMemo(() => {
    const w = warmupQ.data;
    if (w && w.start_cap > 0) {
      const d0 = Math.max(1, w.day);
      return Array.from({ length: 60 }, (_, i) => Math.min(w.max_cap || Infinity, Math.round(w.start_cap * (w.growth || 1) ** (d0 - 1 + i))));
    }
    const cap = domain?.outbox?.cap_today;
    return cap != null ? [cap, null] : undefined;
  }, [warmupQ.data, domain]);

  const warmup = warmupFromForm(form);
  const planErr = form.mode === "gradual" && form.plan === "custom" ? parseScheduleText(form.custom).error : null;
  const projection = useMemo(
    () => projectRamp(total, planErr ? { mode: "none" } : warmup, fb.at, form.window.tz, domainCaps, dayGapValid(form.dayGap) ? form.dayGap : undefined,
      form.mode === "gradual" ? { window_start: form.window.start, window_end: form.window.end, pacing_seconds: form.pacing } : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [total, JSON.stringify(warmup), planErr, fb.at.getTime(), form.window.tz, form.window.start, form.window.end, form.pacing, form.mode, domainCaps, form.dayGap],
  );
  const largest = projection.days.reduce<{ day: number; n: number } | null>((m, d) => (!m || d.planned > m.n ? { day: d.day, n: d.planned } : m), null);

  const unknownTags = useMemo(() => findUnknownMergeTags(`${draft.subject}\n${draft.preview_text}\n${draft.html}`, propKeys), [draft.subject, draft.preview_text, draft.html, propKeys]);
  const hasUnsub = hasUnsubscribeTag(draft.html);
  const size = useMemo(() => byteSize(draft.html), [draft.html]);

  // The lint rail shows the server preflight too (spec 5.5.4), re-run a moment after each save.
  const [serverChecks, setServerChecks] = useState<PreflightCheck[] | null>(null);
  const savedAt = save.status === "saved" ? save.at ?? 0 : 0;
  useEffect(() => {
    if (readOnly || b.outbox.state !== "draft") return;
    let live = true;
    const t = window.setTimeout(() => {
      broadcastsApi.preflight(id).then((r) => { if (live) setServerChecks(r.checks); }).catch(() => {});
    }, savedAt ? 1200 : 300);
    return () => { live = false; window.clearTimeout(t); };
  }, [id, savedAt, readOnly, b.outbox.state]);

  const blockers: string[] = [];
  if (usesWhen && when.error) blockers.push(when.error);
  if (planErr) blockers.push("Fix the daily volumes.");
  if (form.mode === "gradual" && !windowValid(form.window)) blockers.push("Fix the send window.");
  if (form.mode === "gradual" && !dayGapValid(form.dayGap)) blockers.push("Fix the minimum gap between days.");
  if (form.pacing < 1 || form.pacing > 3600) blockers.push("Fix the pacing.");

  /* ---------- tabs ---------- */

  const [tabQ, setTabQ] = useQueryParam("tab");
  // Always opens on Write (older links with ?tab=delivery land on Send).
  const tab: PaneTab = tabQ === "send" || tabQ === "delivery" ? "send" : "write";
  const leftScroll = useRef<HTMLDivElement>(null);
  const goTab = (t: PaneTab) => { setTabQ(t === "write" ? null : t); leftScroll.current?.scrollTo({ top: 0 }); };
  const serverTab = (t: PaneTab) => (serverChecks ?? []).some((c) => c.severity !== "ok" && CHECK_TAB[c.id] === t);
  const issues: Record<PaneTab, boolean> = {
    write: !draft.subject.trim() || !hasUnsub || unknownTags.length > 0 || size > GMAIL_CLIP || serverTab("write"),
    send: !draft.from.trim() || !draft.segment_ids.length || blockers.length > 0 || serverTab("send"),
  };
  const tabLabel = (t: string, issue: boolean) => (
    <span className="inline-flex items-center gap-[6px]">{t}{issue && <span className="inline-block w-[6px] h-[6px] rounded-full flex-none" style={{ background: "var(--warn)" }} role="img" aria-label="needs attention" />}</span>
  );

  /* ---------- preview ---------- */

  const previewContacts = useApi<List<ContactListItem>>(draft.segment_ids.length ? contactsApi.listPath({ segment_id: draft.segment_ids[0], limit: 5 }) : null);
  const [asContact, setAsContact] = useState("");
  const [device, setDevice] = useState<Device>("desktop");
  const [theme, setTheme] = useState<Theme>("light");
  const [invert, setInvert] = useState(false);
  const contactQ = useApi<Contact>(asContact ? contactsApi.getPath(asContact) : null);
  const vars = useMemo<Partial<MergeVars>>(() => {
    const c = asContact ? contactQ.data : null;
    if (!c) return { ...SAMPLE, propertyDefs: propDefs };
    const properties = Object.fromEntries(Object.entries(c.properties ?? {}).map(([k, v]) => [k, v.value]));
    return { email: c.email, first_name: c.first_name, last_name: c.last_name, properties, propertyDefs: propDefs };
  }, [asContact, contactQ.data, propDefs]);
  const preview = usePreview({ html: draft.html, subject: draft.subject, previewText: draft.preview_text || null, text: draft.text, vars, postalAddress: settings?.postal_address });

  /* ---------- actions ---------- */

  const editor = useRef<HtmlEditorHandle>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLInputElement>(null);
  const [review, setReview] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [narrowTab, setNarrowTab] = useState<"edit" | "preview">("edit");
  const [contentTab, setContentTab] = useState<ContentTab>(() =>
    draft.editor_json ? "visual" : draft.html.trim() ? (draft.template_id ? "template" : "html") : "visual");
  const [pane, setPane] = useState<"edit" | "preview">("edit");
  const wide = useMedia("(min-width: 1200px)");

  /* ---------- visual editor ---------- */

  const visual = useRef<EmailEditorHandle>(null);
  const [block, setBlock] = useState<SelectedBlock | null>(null);
  // A new, empty draft opens straight on the canvas; the blank doc is only saved once something is typed.
  const blankDoc = useMemo(() => emptyDoc(), []);
  const visualDoc: EmailDoc | null = draft.editor_json ?? (draft.html.trim() ? null : blankDoc);
  const onVisualChange = useCallback((doc: EmailDoc, html: string) => edit({ editor_json: doc, html: isDocEmpty(doc) ? "" : html }), [edit]);
  const setStyles = (styles: EmailStyles) => {
    const cur = draftRef.current.editor_json ?? blankDoc;
    const next = { ...cur, styles };
    edit({ editor_json: next, html: htmlForDoc(next) });
  };
  const detach = () => { setBlock(null); edit({ editor_json: null }); setContentTab("html"); };
  const previewVars = useMemo<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(vars.properties ?? {})) if (v != null) out[k] = String(v);
    if (vars.first_name) out.first_name = vars.first_name;
    if (vars.last_name) out.last_name = vars.last_name;
    if (vars.email) out.email = vars.email;
    return out;
  }, [vars]);
  const propKeyList = useMemo(() => propList.map((p) => p.key), [propList]);
  const showCanvas = tab === "write" && contentTab === "visual" && pane === "edit";
  // Block positions go stale once the canvas unmounts (tab or pane switch); the editor re-reports on its next transaction.
  useEffect(() => { if (!showCanvas) setBlock(null); }, [showCanvas]);
  const canvas = (
    <VisualCanvas
      doc={visualDoc} html={draft.html} onChange={onVisualChange} propertyKeys={propKeyList} previewVars={previewVars} readOnly={readOnly}
      handleRef={visual} onSelectedBlockChange={wide ? setBlock : undefined}
    />
  );

  const insertInto = (ref: RefObject<HTMLInputElement | null>, key: "subject" | "preview_text", tag: string) => {
    const el = ref.current;
    const v = draftRef.current[key];
    const s = el?.selectionStart ?? v.length, e = el?.selectionEnd ?? v.length;
    edit({ [key]: v.slice(0, s) + tag + v.slice(e) } as Partial<DraftState>);
    requestAnimationFrame(() => { if (el) { el.focus(); el.setSelectionRange(s + tag.length, s + tag.length); } });
  };

  const addUnsubscribe = () => {
    const d = draftRef.current;
    const doc = d.editor_json ?? (contentTab === "visual" && !d.html.trim() ? blankDoc : null);
    if (doc) {
      // Visual email: insert the footer block (through the live editor when it's on screen, so the caret follows).
      if (visual.current) { visual.current.insertUnsubscribeFooter(); return; }
      const next = appendUnsubscribe(doc);
      edit({ editor_json: next, html: emailHtmlFromDoc(next) });
      return;
    }
    const h = d.html;
    const snippet = `<p style="font-size:12px;color:#8a8a8f">${UNSUBSCRIBE_SNIPPET}</p>`;
    const at = h.search(/<\/body\s*>/i);
    edit({ html: at >= 0 ? `${h.slice(0, at)}${snippet}\n${h.slice(at)}` : `${h}${h && !h.endsWith("\n") ? "\n" : ""}${snippet}` });
  };

  const back = async () => {
    if (pending.current || inflight.current) {
      const ok = await flush();
      if (!ok) { setLeaving(true); return; }
    }
    navigate("/broadcasts");
  };

  const unschedule = async () => {
    try { await flush(); await broadcastsApi.cancel(id); toast.success("Moved back to drafts"); reload(); }
    catch (e) { toast.error("Couldn't unschedule", { body: (e as Error).message }); }
  };
  const duplicate = async () => {
    try { const r = await broadcastsApi.duplicate(id); navigate(`/broadcasts/${r.id}/edit`); }
    catch (e) { toast.error("Couldn't duplicate", { body: (e as Error).message }); }
  };
  const [replacing, setReplacing] = useState<{ id: string; name: string } | null>(null);
  const hasContent = () => {
    const d = draftRef.current;
    return !!d.html.trim() || (!!d.editor_json && !isDocEmpty(d.editor_json));
  };
  /** Copies the template's live (published) version, not its unpublished draft edits. */
  const applyTemplate = async (tid: string) => {
    try {
      const t = await templatesApi.get(tid);
      const src = t.current_version_id ? await templatesApi.version(t.id, t.current_version_id) : t;
      const doc = parseEmailDoc(src.editor_json ?? null);
      setBlock(null);
      edit({
        template_id: tid, html: src.html ?? (doc ? htmlForDoc(doc) : draftRef.current.html), text: src.text ?? null,
        // The template's blocks come along when it was built visually; otherwise the copied HTML is hand-written.
        editor_json: doc ?? (src.html != null ? null : draftRef.current.editor_json),
        subject: draftRef.current.subject || src.subject || "", from: draftRef.current.from || src.from || "",
      });
    } catch (e) { toast.error("Couldn't load the template", { body: (e as Error).message }); }
  };
  const chooseTemplate = (tid: string) => {
    if (tid === draftRef.current.template_id) return;
    if (hasContent()) setReplacing({ id: tid, name: templates.data?.data.find((t) => t.id === tid)?.name ?? "this template" });
    else void applyTemplate(tid);
  };

  const tz = form.window.tz;
  const schedIso = usesWhen && when.date && !when.error ? when.date.toISOString() : null;
  const recap: MetaItem[] = [
    { label: "From", value: draft.from || null, span: true },
    { label: "Reply-to", value: draft.reply_to.length ? draft.reply_to.join(", ") : null },
    { label: "Topic", value: topics.data?.data.find((t) => t.id === draft.topic_id)?.name ?? null },
    { label: "Subject", value: draft.subject || null, span: true },
    { label: "Preview", value: draft.preview_text || null, span: true },
    { label: picked.length > 1 ? "Segments" : "Segment", value: segment ? <>{picked.map((p) => p.name).join(", ")} · <Num>{total.toLocaleString("en-US")}</Num> will receive</> : null, span: true },
    { label: "Delivery", value: deliverySummary(form), span: true },
    { label: "Starts", value: schedIso ? <Num>{fmtWhenFull(new Date(schedIso), tz)}</Num> : "Now, after a 2-minute buffer", span: true },
  ];
  const firstPlanned = projection.days[0]?.planned ?? total;
  const firstBatchLine = form.mode === "gradual"
    ? <>First batch: {firstPlanned.toLocaleString("en-US")} on {fmtWall(fb.at, tz)} {tzAbbr(tz, fb.at)} · 1 every {form.pacing} s</>
    : <>{schedIso ? `Starts ${fmtWall(new Date(schedIso), tz)} ${tzAbbr(tz)}` : "Starts in 2 minutes"} · 1 every {form.pacing} s</>;

  const onLaunched = () => {
    const at = schedIso ? new Date(schedIso) : new Date(Date.now() + 120_000);
    toast.success(schedIso ? <>Scheduled for <Num>{fmtWall(at, tz)}</Num></> : <>Sending starts at <Num>{at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</Num>. Cancel within <Num>2</Num> minutes from this page.</>);
    replaceRoute(`/broadcasts/${id}?locked=1`); // the detail page explains why
  };

  /* ---------- render ---------- */

  const statusEl = save.status === "saving" ? <span className="text-muted">Saving…</span>
    : save.status === "error" ? <span className="text-danger">Not saved</span>
    : !online ? <span className="text-warn">Offline</span>
    : dirty ? <span className="text-muted">Unsaved…</span>
    : save.status === "saved" && save.at ? <SavedAgo at={save.at} /> : readOnly ? <span className="text-faint">Read-only</span> : null;

  const settingsWarn = loadFail.settings && (
    <Callout tone="warn" className="mb-4" actions={<Button size="sm" variant="ghost" onClick={loadFail.settings.reload}>Retry</Button>}>
      Couldn't load your settings. Broadcast defaults and the postal address check are unavailable until they load.
    </Callout>
  );

  /* ---------- step 1: write ---------- */

  const previewable = contentTab === "visual" || contentTab === "html";
  const showPreview = previewable && pane === "preview";
  const contactSelect = (
    <Select aria-label="Preview as" value={asContact} onChange={setAsContact} className="!w-auto max-w-[220px] !h-[28px] !text-[12.5px]">
      <option value="">Sample contact</option>
      {(previewContacts.data?.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.email}</option>)}
    </Select>
  );

  const contentBody = (
    <>
      {contentTab === "visual" && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
          {wide && visualDoc && <div className="sticky top-0 z-[5] bg-[var(--bg)]"><SelectedBlockStrip block={showCanvas ? block : null} styles={visualDoc.styles} handle={visual} readOnly={readOnly} /></div>}
          <div className="min-w-0">{canvas}</div>
          {visualDoc && <ContentLines size={size} hasUnsub={hasUnsub} unknownTags={unknownTags} onAddUnsub={addUnsubscribe} postal={!!settings?.postal_address} unsubLabel="Add footer" />}
          {visualDoc && <StylesDisclosure styles={visualDoc.styles} onChange={setStyles} readOnly={readOnly} />}
        </div>
      )}
      {contentTab === "html" && (
        <>
          {draft.editor_json ? (
            <div className="flex items-center gap-3"><div className="flex-1 min-w-0"><GeneratedBanner onDetach={detach} readOnly={readOnly} /></div><span className="mb-2"><SizeMeter size={size} /></span></div>
          ) : (
            <div className="flex flex-wrap items-center gap-1 mb-2">
              <MergeMenu properties={propList} onInsert={(t) => editor.current?.insert(t)} />
              <Button size="sm" variant="ghost" icon={<LinkSimple size={14} />} onClick={() => editor.current?.insert(UNSUBSCRIBE_SNIPPET)}>Unsubscribe link</Button>
              <Button size="sm" variant="ghost" icon={<MagicWand size={14} />} onClick={() => edit({ html: formatHtml(draftRef.current.html) })} disabled={!draft.html}>Format</Button>
              <span className="flex-1" />
              <SizeMeter size={size} />
            </div>
          )}
          <HtmlEditor ref={editor} value={draft.html} onChange={(v) => edit({ html: v })} propertyKeys={propKeys} readOnly={readOnly || !!draft.editor_json} placeholder="<p>Hi {{{contact.first_name|there}}},</p>" />
          <div className="mt-2"><ContentLines size={size} hasUnsub={hasUnsub} unknownTags={unknownTags} onAddUnsub={addUnsubscribe} postal={!!settings?.postal_address} unsubLabel={draft.editor_json ? "Add footer" : "Add link"} /></div>
        </>
      )}
      {contentTab === "text" && (
        <div className="grid gap-3">
          <label className="inline-flex items-center gap-2 text-[13px] text-fg-2">
            <Toggle checked={draft.text === null} onChange={(v) => edit({ text: v ? null : htmlToText(draftRef.current.html) })} label="Generate from HTML" />
            Generate from HTML
          </label>
          {draft.text === null ? (
            <pre className="m-0 mono text-[12.5px] leading-[20px] text-muted whitespace-pre-wrap break-words pl-3 border-l-2 border-line max-h-[420px] overflow-y-auto thin-scroll">
              {preview.text || "Nothing yet. Write HTML first."}
            </pre>
          ) : (
            <Textarea mono value={draft.text} onChange={(e) => edit({ text: e.target.value })} rows={14} aria-label="Plain-text part" />
          )}
        </div>
      )}
      {contentTab === "template" && (
        <TemplatePicker templates={templates.data?.data} loading={templates.loading} value={draft.template_id} visual={!!draft.editor_json} onChoose={chooseTemplate} onClear={() => edit({ template_id: null })} />
      )}
    </>
  );

  const writeStep = (
    <div className="max-w-[780px] mx-auto pt-6">
      {settingsWarn}
      <div className="border-b border-line pb-3">
        <div className="relative">
          <input
            ref={subjectRef} aria-label="Subject" value={draft.subject} onChange={(e) => edit({ subject: e.target.value })} placeholder="Subject"
            className="w-full bg-transparent border-0 outline-none text-[22px] leading-[30px] font-semibold text-fg placeholder:text-faint pr-[40px]"
          />
          <span className="absolute right-0 top-[1px]"><MergeMenu variant="icon" align="right" properties={propList} onInsert={(t) => insertInto(subjectRef, "subject", t)} /></span>
        </div>
        <div className="relative mt-1">
          <input
            ref={previewRef} aria-label="Preview text" value={draft.preview_text} onChange={(e) => edit({ preview_text: e.target.value })}
            placeholder="Preview text, shown after the subject in the inbox (optional)"
            className="w-full bg-transparent border-0 outline-none text-[14px] leading-[22px] text-fg-2 placeholder:text-faint pr-[40px]"
          />
          <span className="absolute right-0 top-[-3px]"><MergeMenu variant="icon" align="right" properties={propList} onInsert={(t) => insertInto(previewRef, "preview_text", t)} /></span>
        </div>
      </div>

      <div className="mt-4 mb-3 flex flex-wrap items-center gap-2">
        <Segmented<ContentTab> label="Content" value={contentTab} onChange={(t) => { setContentTab(t); setPane("edit"); }}
          options={[{ id: "visual", label: "Editor" }, { id: "html", label: "HTML" }, { id: "text", label: "Text" }, { id: "template", label: "Template" }]} />
        <span className="flex-1" />
        {showPreview && <PreviewControls device={device} setDevice={setDevice} theme={theme} setTheme={setTheme} invert={invert} setInvert={setInvert}>{contactSelect}</PreviewControls>}
        {previewable && <Segmented label="View" value={pane} onChange={setPane} options={[{ id: "edit", label: "Edit" }, { id: "preview", label: "Preview" }]} />}
      </div>

      <fieldset disabled={readOnly} className="min-w-0 border-0 p-0 m-0">
        {showPreview ? (
          <>
            <div className="mb-4"><InboxLine from={draft.from} subject={preview.subject} previewText={preview.previewText} /></div>
            {draft.html.trim() ? <PreviewFrame html={preview.html} device={device} theme={theme} invert={invert} /> : <PreviewEmpty />}
          </>
        ) : contentBody}
      </fieldset>

      <div className="mt-8 pt-4 border-t border-line flex items-center gap-3">
        <p className="flex-1 text-[12px] text-muted">{!draft.subject.trim() ? "Add a subject." : !hasUnsub ? "No unsubscribe link yet; a footer is added when sending." : "Looks good. Next, pick who gets it."}</p>
        <Button size="sm" variant="primary" onClick={() => goTab("send")}>Next: Send settings →</Button>
      </div>
      <div className="h-16" />
    </div>
  );

  /* ---------- step 2: send ---------- */

  const advancedOpen = (v: boolean) => setFormState((f) => (formRef.current = { ...f, advanced: v }));
  const gradual = form.mode === "gradual";
  const windowLine = gradual && windowValid(form.window) ? `${form.window.start}–${form.window.end} ${tzAbbr(tz)}` : undefined;

  const sendStep = (
    <>
      <div className="pt-2">{settingsWarn}</div>

      <SectionTitle title="Audience" first />
      <div className="grid gap-4">
        <Row label="To">
          {loadFail.segments ? <InlineLoadError what="segments" onRetry={loadFail.segments.reload} /> : (
          <MultiCombobox
            label="Segments" values={draft.segment_ids} placeholder="Pick segments" searchPlaceholder="Search segments…" width={340}
            onChange={(v) => { setEligible(null); setAsContact(""); edit({ segment_ids: v }); }}
            options={segments.map((s) => ({ value: s.id, label: s.name, meta: s.contacts_count != null ? s.contacts_count.toLocaleString("en-US") : undefined }))}
            meta={draft.segment_ids.length > 1 && pickedTotal != null ? pickedTotal.toLocaleString("en-US") : undefined}
            empty={<>No segments yet. <a className="text-fg" href="#/audience/segments">Create one →</a></>}
          />
          )}
          {segment && (
            <p className="mono text-[12px] text-muted mt-[6px]">
              {pickedTotal == null ? <span className="skeleton inline-block align-middle w-[64px] h-[10px]" /> : <>{pickedTotal.toLocaleString("en-US")} contacts</>}
              {eligible != null && <> · <span className="text-fg-2">{eligible.toLocaleString("en-US")} will receive</span></>}
            </p>
          )}
        </Row>
        <Row label="Topic">
          <Combobox
            label="Topic" value={draft.topic_id ?? "__none"} placeholder="No topic" searchPlaceholder="Search topics…"
            onChange={(v) => edit({ topic_id: v === "__none" ? null : v })}
            options={[{ value: "__none", label: "No topic" }, ...(topics.data?.data ?? []).map((t) => ({ value: t.id, label: t.name, description: t.default_subscription === "opt_in" ? "Opt-in" : "Opt-out" }))]}
          />
        </Row>
      </div>

      <SectionTitle title="Sender" />
      <div className="grid gap-4">
        <Row label="From" htmlFor="b-from">
          <div className="flex items-center gap-2">
            <Input id="b-from" value={draft.from} placeholder="Name <news@yourdomain.com>" onChange={(e) => edit({ from: e.target.value })} className="flex-1 min-w-0" />
            {senders.length > 0 && (
              <Menu label="Recent senders" align="right" width={280} triggerClass="tbtn !px-[8px]" trigger={<span className="text-[12px]">Recent</span>}
                items={senders.map((s) => ({ label: s, key: s, onSelect: () => edit({ from: s }), checked: s === draft.from }))} />
            )}
          </div>
          {draft.from && (loadFail.domains
            ? <div className="mt-[6px]"><InlineLoadError what="your domains" onRetry={loadFail.domains.reload} /></div>
            : <DomainLine from={draft.from} domain={domain} />)}
        </Row>
        <Row label="Reply-to"><ChipInput value={draft.reply_to} onChange={(v) => edit({ reply_to: v })} label="Reply-to" placeholder="Optional" /></Row>
      </div>

      <SectionTitle title="When" />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
        <div><Segmented<DeliveryMode> label="Delivery" value={form.mode} onChange={(v) => setForm({ mode: v })} options={[{ id: "now", label: "Now" }, { id: "schedule", label: "Schedule" }, { id: "gradual", label: "Gradual" }]} /></div>
        {form.mode === "now" && (
          <>
            <p className="text-[13px] text-muted -mt-2">Goes out <Num>2</Num> minutes after you confirm, so you can still cancel.</p>
            {newDomain && (
              <Callout tone="warn" title="This domain is new" actions={<Button size="sm" onClick={() => setForm({ mode: "gradual" })}>Use Gradual</Button>}>
                Sending <Num>{total.toLocaleString("en-US")}</Num> at once risks the spam folder.
              </Callout>
            )}
          </>
        )}
        {form.mode === "schedule" && <WhenField form={form} setForm={setForm} when={when} />}
        {gradual && (
          <>
            <Field label="Start">
              <Segmented label="Start" value={form.gradualStart} onChange={(v) => setForm({ gradualStart: v })} options={[{ id: "now", label: "Start now" }, { id: "schedule", label: "Schedule" }]} />
            </Field>
            {form.gradualStart === "schedule" && <WhenField form={form} setForm={setForm} when={when} />}
            {fb.outside && <p className="mono text-[12px] text-muted -mt-2">First batch: {fmtWall(fb.at, tz)} {tzAbbr(tz, fb.at)} (outside the window now)</p>}
            <PlanEditor form={form} set={setForm} disabled={readOnly} hideGap />
            {segment ? <RampProjectionView projection={projection} showDays={false} /> : <p className="text-[13px] text-muted">Pick a segment to see the ramp.</p>}
          </>
        )}
      </div>

      <SectionTitle title="Safety" />
      <SafetyEditor safety={form.safety} onChange={(s) => setForm({ safety: s })} onCustom={() => advancedOpen(true)} disabled={readOnly} compact />

      <div className="mt-6">
        <DeliveryAdvanced
          form={form} set={setForm} open={form.advanced} onOpenChange={advancedOpen} showGap={gradual} disabled={readOnly}
          lead={gradual ? <WindowEditor form={form} set={setForm} largestDay={largest} disabled={readOnly} hidePacing /> : undefined}
          leadSummary={windowLine} leadInvalid={gradual && !windowValid(form.window)}
        />
      </div>

      <div className="mt-8 pt-4 border-t border-line flex items-center gap-3">
        <Button size="sm" variant="ghost" onClick={() => goTab("write")}>← Write</Button>
        <p className="flex-1 text-[12px] text-muted text-right">{blockers.length ? blockers[0] : !draft.segment_ids.length ? "Pick who gets it." : !draft.from.trim() ? "Add a From address." : "Recipient checks run in review."}</p>
        <Button size="sm" variant="primary" disabled={readOnly || blockers.length > 0} onClick={() => setReview(true)}>Review &amp; send</Button>
      </div>
      <div className="h-16" />
    </>
  );

  const sendPreview = (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2 min-h-[28px]">
        <PreviewControls device={device} setDevice={setDevice} theme={theme} setTheme={setTheme} invert={invert} setInvert={setInvert}>{contactSelect}</PreviewControls>
      </div>
      <div className="mt-4 mb-1"><InboxLine from={draft.from} subject={preview.subject} previewText={preview.previewText} /></div>
      <div className="pt-6">{draft.html.trim() ? <PreviewFrame html={preview.html} device={device} theme={theme} invert={invert} /> : <PreviewEmpty />}</div>
      <LintRail hasUnsub={hasUnsub} unknown={unknownTags} subjectEmpty={!draft.subject.trim()} size={size} onAddUnsub={readOnly ? undefined : addUnsubscribe} textAuto={draft.text === null} server={serverChecks} stale={dirty || save.status === "saving"} />
    </div>
  );

  return (
    <>
      <TopBarShell>
        <button type="button" className="icon-btn flex-none" aria-label="Back to broadcasts" title="Back to broadcasts" onClick={() => void back()}><ArrowLeft size={15} /></button>
        <span className="text-[13px] text-muted hidden sm:inline flex-none">Broadcasts /</span>
        <input
          aria-label="Broadcast name" value={draft.name} disabled={readOnly} onChange={(e) => edit({ name: e.target.value })} placeholder="Untitled"
          className="min-w-0 flex-1 sm:flex-none sm:w-[260px] h-[28px] px-[6px] -ml-[2px] rounded-[6px] bg-transparent border-0 outline-none text-[13px] font-semibold text-fg hover:bg-[var(--hover)] focus:bg-[var(--sunk)] transition-colors"
        />
        <span className="text-[12px] hidden md:inline flex-none" aria-live="polite">{statusEl}</span>
        <span className="flex-1 hidden sm:block" />
        <Tabs label="Composer step" value={tab} onChange={(t) => goTab(t as PaneTab)} items={[
          { id: "write", label: tabLabel("1 · Write", issues.write) },
          { id: "send", label: tabLabel("2 · Send", issues.send) },
        ]} />
        <span className="flex-1 hidden sm:block" />
        <SendTestPopover broadcastId={id} contacts={previewContacts.data?.data ?? []} beforeSend={flush} onSent={reload} disabled={readOnly} />
        <Button variant="accent" icon={<PaperPlaneRight size={14} />} disabled={readOnly || blockers.length > 0} title={blockers[0]} onClick={() => setReview(true)}>
          <span className="sm:hidden">Review</span><span className="hidden sm:inline">Review &amp; send</span>
        </Button>
        <RefreshEdge loading={save.status === "saving"} error={save.status === "error"} className="absolute left-0 right-0 bottom-[-1px]" />
      </TopBarShell>

      {(scheduled || readOnly) && (
        <div className="flex-none px-[var(--gut)] pt-3">
          {readOnly ? (
            <Callout tone="neutral" title="Created through the API" actions={<Button size="sm" onClick={() => void duplicate()}>Duplicate</Button>}>Duplicate it to edit here.</Callout>
          ) : (
            <Callout tone="neutral" actions={<Button size="sm" onClick={() => void unschedule()}>Unschedule</Button>}>
              Scheduled for <Num className="text-fg">{b.scheduled_at ? `${fmtWall(new Date(b.scheduled_at), tz)} ${tzAbbr(tz)}` : "—"}</Num>. Edits save immediately and keep the schedule.
            </Callout>
          )}
        </div>
      )}

      {tab === "write" ? (
        <div ref={leftScroll} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden thin-scroll px-[var(--gut)]">{writeStep}</div>
      ) : (
        <>
          <div className="flex-none px-[var(--gut)] pt-3 pb-3 border-b border-line bg-[var(--bg)] min-[1200px]:hidden">
            <Segmented label="Composer view" value={narrowTab} onChange={setNarrowTab} options={[{ id: "edit", label: "Settings" }, { id: "preview", label: "Preview" }]} />
          </div>
          <div className="flex-1 min-h-0 grid min-[1200px]:grid-cols-[minmax(440px,5fr)_7fr]">
            <div ref={leftScroll} className={`min-h-0 overflow-y-auto overflow-x-hidden thin-scroll px-[var(--gut)] ${narrowTab === "edit" ? "" : "hidden"} min-[1200px]:block`}>
              <fieldset disabled={readOnly} className="min-w-0 border-0 p-0 m-0">{sendStep}</fieldset>
            </div>
            <div className={`min-h-0 overflow-y-auto overflow-x-hidden thin-scroll px-[var(--gut)] pt-6 pb-16 min-[1200px]:border-l border-line ${narrowTab === "preview" ? "" : "hidden"} min-[1200px]:block`}>{sendPreview}</div>
          </div>
        </>
      )}

      <ReviewDrawer
        open={review} onClose={() => setReview(false)} broadcastId={id} recap={recap} eligibleFallback={eligible ?? pickedTotal}
        firstBatch={firstBatchLine} scheduledAt={schedIso} gradual={form.mode === "gradual"}
        beforeLaunch={flush} onAddUnsubscribe={() => { if (!readOnly) addUnsubscribe(); }}
        onLaunched={(r) => { setEligible(r.eligible); onLaunched(); }}
        onEligible={setEligible}
      />

      <Modal
        open={replacing !== null} onClose={() => setReplacing(null)} title="Replace this email's content?"
        sub={replacing ? `The body is replaced with the published version of ${replacing.name}. Your subject and sender stay. Undo can't bring the current content back.` : undefined}
        footer={<><Button variant="ghost" onClick={() => setReplacing(null)}>Cancel</Button><Button variant="primary" onClick={() => { const r = replacing; setReplacing(null); if (r) void applyTemplate(r.id); }}>Replace content</Button></>}
      />

      <Modal
        open={leaving} onClose={() => setLeaving(false)} title="Leave without saving?" sub={save.error ?? "The latest edits haven't been saved."}
        footer={<><Button variant="ghost" onClick={() => setLeaving(false)}>Stay</Button><Button variant="danger-solid" onClick={() => { stopped.current = true; navigate("/broadcasts"); }}>Leave</Button></>}
      />
    </>
  );

}

/* =====================================================================================
 * pieces
 * ===================================================================================== */

/** Size warning, unsubscribe check and unknown-tag line under the content editor (HTML and Visual). */
function ContentLines({ size, hasUnsub, unknownTags, onAddUnsub, postal, unsubLabel }: {
  size: number; hasUnsub: boolean; unknownTags: string[]; onAddUnsub: () => void; postal: boolean; unsubLabel: string;
}) {
  return (
    <div className="grid gap-2">
      {size > 90 * 1024 && <p className="text-[12px] text-warn">Gmail clips messages over <Num>102</Num> KB{size > GMAIL_CLIP ? "; this one will be clipped" : ""}.</p>}
      <div className="text-[12px] flex items-start gap-2">
        {hasUnsub ? (
          <><CheckCircle size={13} weight="bold" className="text-ok mt-[2px] flex-none" /><span className="text-muted">Unsubscribe link found · List-Unsubscribe one-click header added on send</span></>
        ) : (
          <>
            <Warning size={13} weight="bold" className="text-warn mt-[2px] flex-none" />
            <span className="text-muted flex-1">No unsubscribe link. Orangepost will append a footer with one{postal ? " and your postal address" : " (and your postal address, if set in Settings)"}.</span>
            <button type="button" className="text-fg hover:text-accent transition-colors flex-none" onClick={onAddUnsub}>{unsubLabel}</button>
          </>
        )}
      </div>
      {unknownTags.length > 0 && (
        <p className="text-[12px] text-danger flex items-start gap-2">
          <WarningOctagon size={13} weight="bold" className="mt-[2px] flex-none" />
          <span>Not a contact property, so {unknownTags.length === 1 ? "it renders" : "they render"} as-is: {unknownTags.map((t, i) => <span key={t}>{i > 0 && ", "}<span className="mono">{t}</span></span>)}. Add a fallback like <span className="mono">{"{{{key|there}}}"}</span> or create the property.</span>
        </p>
      )}
    </div>
  );
}

function SectionTitle({ title, first }: { title: string; first?: boolean }) {
  return <h2 className={`t-h2 mb-4 ${first ? "mt-5" : "mt-8"}`}>{title}</h2>;
}

/** Label-left key/value row on wide screens, stacked on narrow. */
function Row({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-[6px] sm:grid-cols-[96px_minmax(0,1fr)] sm:gap-3 items-start">
      <label htmlFor={htmlFor} className="text-[12px] font-medium text-fg-2 sm:pt-[8px]">{label}</label>
      <div className="min-w-0">
        {children}
        {hint && <p className="field-hint">{hint}</p>}
      </div>
    </div>
  );
}

function DomainLine({ from, domain }: { from: string; domain: Domain | null }) {
  const name = domainOf(from);
  if (!name) return null;
  const o = domain?.outbox;
  return (
    <p className="mt-[6px] text-[12px] text-muted flex items-center gap-2 min-w-0">
      <Dot square size={7} color={domain ? healthColor(o?.health) : "var(--ghost)"} />
      <a href={`#/domains/${encodeURIComponent(name)}`} className="truncate hover:text-fg transition-colors">{name}</a>
      {!domain && <span className="text-faint">· not sent from yet</span>}
      {o?.warmup_day != null && <span>· warmup day <Num>{o.warmup_day}</Num></span>}
      {o?.cap_today != null && <span>· cap <Num>{o.cap_today.toLocaleString("en-US")}</Num>/day</span>}
      {domain && o?.warmup_day == null && <span>· <Num>{(domain.emails ?? 0).toLocaleString("en-US")}</Num> sent</span>}
    </p>
  );
}

function WhenField({ form, setForm, when }: { form: DeliveryForm; setForm: (p: Partial<DeliveryForm>) => void; when: { date: Date | null; error: string | null } }) {
  const tz = form.window.tz;
  const chips = ["Tomorrow 9am", "Monday 9am", "In 1 hour"];
  return (
    <Field label="Send at" htmlFor="b-when" error={form.when.trim() ? when.error : undefined}>
      <Input id="b-when" value={form.when} invalid={!!form.when.trim() && !!when.error} placeholder="tomorrow 9am, Fri 3pm, 2026-12-10 09:00" onChange={(e) => setForm({ when: e.target.value })} />
      {when.date && !when.error && <p className="mono text-[12px] text-fg-2 mt-[6px]">{fmtWhenFull(when.date, tz)}</p>}
      <div className="flex flex-wrap gap-1 mt-2">
        {chips.map((c) => (
          <button key={c} type="button" className="chip hover:text-fg transition-colors" onClick={() => setForm({ when: c.toLowerCase() })}>{c}</button>
        ))}
      </div>
    </Field>
  );
}

function TemplatePicker({ templates, loading, value, visual, onChoose, onClear }: { templates?: Template[]; loading: boolean; value: string | null; visual: boolean; onChoose: (id: string) => void; onClear: () => void }) {
  const published = (templates ?? []).filter((t) => t.status === "published");
  const current = useApi<Template>(value ? templatesApi.getPath(value) : null);
  if (loading) return <Skeleton h={32} className="w-full" />;
  if (!published.length) {
    return (
      <div>
        <p className="text-[13px] text-muted">No published templates yet. Templates you publish show up here.</p>
        <div className="mt-3"><Button size="sm" to="/templates">Open templates</Button></div>
      </div>
    );
  }
  const vars = current.data?.variables ?? [];
  return (
    <div className="grid gap-3">
      <div className="flex items-center gap-2">
        <Combobox label="Template" value={value} placeholder="Pick a published template" onChange={onChoose}
          options={published.map((t) => ({ value: t.id, label: t.name, description: t.alias ?? undefined }))} />
        {value && <Button size="sm" variant="ghost" onClick={onClear}>Detach</Button>}
      </div>
      {value && (
        <p className="text-[12px] text-muted">{visual
          ? "The template's blocks were copied into this broadcast. Edit them under Visual; variables resolve from contact properties with the same key, then the fallback."
          : "The template's HTML was copied into this broadcast. Edit it under HTML; variables resolve from contact properties with the same key, then the fallback."}</p>
      )}
      {vars.length > 0 && (
        <dl className="divide-y divide-line border-y border-line">
          {vars.map((v) => (
            <div key={v.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-2 items-center">
              <dt className="mono text-[12px] text-fg truncate">{v.key} <span className="text-faint">{v.type}</span></dt>
              <dd className="text-[12px] text-muted truncate max-w-[200px]">{v.fallback_value != null ? <>fallback <span className="text-fg-2">{String(v.fallback_value)}</span></> : <span className="text-faint">no fallback</span>}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** Server checks the client rail already covers in its own words. */
const CLIENT_COVERED = new Set(["unknown_merge_tags", "no_unsubscribe_tag", "html_size", "no_text_part"]);

function LintRail({ hasUnsub, unknown, subjectEmpty, size, onAddUnsub, textAuto, server, stale }: {
  hasUnsub: boolean; unknown: string[]; subjectEmpty: boolean; size: number; onAddUnsub?: () => void; textAuto: boolean;
  server: PreflightCheck[] | null; stale: boolean;
}) {
  const [open, setOpen] = useState(true);
  const items: { tone: "danger" | "warn" | "ok"; msg: ReactNode; fix?: ReactNode }[] = [];
  if (subjectEmpty) items.push({ tone: "danger", msg: "Subject is empty." });
  if (unknown.length) items.push({ tone: "danger", msg: <>Unknown merge {unknown.length === 1 ? "tag" : "tags"} with no fallback: {unknown.map((t, i) => <span key={t}>{i > 0 && ", "}<span className="mono">{t}</span></span>)}</> });
  if (!hasUnsub) items.push({ tone: "warn", msg: "No unsubscribe link; a footer will be appended.", fix: onAddUnsub ? <Button size="sm" onClick={onAddUnsub}>Add unsubscribe link</Button> : undefined });
  if (size > GMAIL_CLIP) items.push({ tone: "warn", msg: <>HTML is <Num>{(size / 1024).toFixed(0)}</Num> KB; Gmail clips over <Num>102</Num> KB.</> });
  for (const c of server ?? []) {
    if (c.severity === "ok" || CLIENT_COVERED.has(c.id)) continue;
    if (c.id === "empty_content" && subjectEmpty) continue;
    items.push({ tone: c.severity === "critical" ? "danger" : "warn", msg: c.message });
  }
  items.sort((a, b) => ({ danger: 0, warn: 1, ok: 2 })[a.tone] - ({ danger: 0, warn: 1, ok: 2 })[b.tone]);
  if (hasUnsub) items.push({ tone: "ok", msg: "Unsubscribe link present." });
  if (textAuto) items.push({ tone: "ok", msg: "Plain-text part generated from HTML." });
  const warns = items.filter((i) => i.tone !== "ok").length;
  return (
    <section className="mt-10 border-t border-line pt-3">
      <button type="button" className="flex items-center gap-2 text-[13px] font-medium text-fg-2 hover:text-fg transition-colors" aria-expanded={open} onClick={() => setOpen(!open)}>
        Checks <span className="text-muted font-normal">{warns ? <><Num>{warns}</Num> {warns === 1 ? "issue" : "issues"}</> : server === null || stale ? "checking…" : "all clear"}</span>
      </button>
      {open && (
        <ul className="mt-2 divide-y divide-line">
          {items.map((it, i) => (
            <li key={i} className="py-2 flex items-center gap-2 text-[12.5px] text-fg-2">
              {it.tone === "ok" ? <CheckCircle size={13} weight="bold" className="text-ok flex-none" /> : it.tone === "warn" ? <Warning size={13} weight="bold" className="text-warn flex-none" /> : <WarningOctagon size={13} weight="bold" className="text-danger flex-none" />}
              <span className="flex-1 min-w-0">{it.msg}</span>
              {it.fix}
            </li>
          ))}
          <li className="py-2 text-[12px] text-faint">{server ? "Recipient checks (suppressions, MX, typos) run again in Review & send." : "Full checks (recipients, MX, typos, events) run in Review & send."}</li>
        </ul>
      )}
    </section>
  );
}

function SavedAgo({ at }: { at: number }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = window.setInterval(() => tick((x) => x + 1), 5000); return () => window.clearInterval(t); }, []);
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  const label = s < 60 ? `${s}s` : `${Math.round(s / 60)}m`;
  return <span className="text-faint">Saved <Num>{label}</Num> ago</span>;
}
