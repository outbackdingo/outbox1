import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowCounterClockwise, ArrowLeft, CheckCircle, ClockCounterClockwise, Copy, DotsThree, Trash } from "@phosphor-icons/react";
import {
  Button, Callout, ChipInput, Drawer, ErrorState, Field, HoldButton, Input, Menu, NotFound, Num, Popover, Segmented, Skeleton, StatusChip, Tabs, Time, TypedConfirm,
  toast, useAction, useQueryParam, type MenuItem,
} from "../ui";
import { ApiError, templatesApi, useApi, type List, type Template, type TemplateInput, type TemplateVersion } from "../api";
import { href, navigate } from "../router";
import { RESERVED_VARIABLES, VARIABLE_KEY_RE, renderTags, usedKeys } from "../components/audience/merge";
import { EmailPreview } from "../components/audience/TemplatePreview";
import { HtmlEditor } from "../components/template/HtmlEditor";
import { TestStep, type Var } from "../components/template/TestStep";
import { FieldSkeleton } from "../components/audience/shared";
import {
  GeneratedBanner, SelectedBlockStrip, SizeMeter, StylesDisclosure, VisualCanvas, VisualHint, appendUnsubscribe, useMedia,
} from "../components/broadcast/VisualContent";
import { emailHtmlFromDoc, emptyDoc, isDocEmpty, parseEmailDoc, type EmailDoc, type EmailEditorHandle, type EmailStyles, type SelectedBlock } from "../components/editor";

/* #/templates/:id/edit. DESIGN_SPEC §5.9: editor left, preview right, autosave, publish with hold, version history. */

type PaneTab = "details" | "content" | "test";
const PANE_TABS: PaneTab[] = ["details", "content", "test"];
interface Draft {
  name: string; alias: string; subject: string; from: string; replyTo: string[]; html: string; text: string; vars: Var[];
  /** Visual editor document; null = hand-written HTML. Saved together with html. */
  editorJson: EmailDoc | null;
}

const uid = () => Math.random().toString(36).slice(2, 10);
const CHIP_SAMPLE: Record<string, string> = { first_name: "Inès", last_name: "Okafor", email: "ines@harbourline.co" };
const SAMPLE: Record<string, string> = {
  "contact.first_name": "Inès", "contact.last_name": "Okafor", "contact.email": "ines@harbourline.co",
  first_name: "Inès", last_name: "Okafor", email: "ines@harbourline.co",
};
const ALIAS_RE = /^[A-Za-z0-9_-]{1,64}$/;

function toDraft(t: Template): Draft {
  return {
    name: t.name, alias: t.alias ?? "", subject: t.subject ?? "", from: t.from ?? "", replyTo: t.reply_to ?? [],
    html: t.html ?? "", text: t.text ?? "", editorJson: parseEmailDoc(t.editor_json ?? null),
    vars: (t.variables ?? []).map((v) => ({ uid: v.id || uid(), key: v.key, type: v.type, fallback: v.fallback_value == null ? "" : String(v.fallback_value) })),
  };
}

function varError(v: Var, all: Var[]): string | null {
  if (!v.key) return "Required";
  if (!VARIABLE_KEY_RE.test(v.key)) return "Letters, digits and _ only";
  if (RESERVED_VARIABLES.includes(v.key.toLowerCase())) return "Reserved name";
  if (all.filter((x) => x.key === v.key).length > 1) return "Duplicate";
  if (v.type === "number" && v.fallback.trim() && !Number.isFinite(Number(v.fallback))) return "Fallback must be a number";
  return null;
}

/** `content`: send html + editor_json too. They travel together and only after a content edit in this session:
 *  the API reads html without editor_json as hand-written (detaching the visual doc), and a stored doc this client
 *  couldn't parse must not be rewritten by a name-only save. */
function toInput(d: Draft, content: boolean): Partial<TemplateInput> {
  const out: Partial<TemplateInput> = {
    name: d.name.trim() || "Untitled template",
    alias: d.alias.trim() || null,
    subject: d.subject || null,
    from: d.from.trim() || null,
    reply_to: d.replyTo.length ? d.replyTo : null,
    text: d.text.trim() ? d.text : null,
    variables: d.vars.map((v) => ({ key: v.key, type: v.type, fallback_value: v.fallback.trim() === "" ? null : v.type === "number" ? Number(v.fallback) : v.fallback })),
  };
  if (content) { out.html = d.html; out.editor_json = d.editorJson; }
  return out;
}

export default function TemplateDetail({ id }: { id: string }) {
  const q = useApi<Template>(templatesApi.getPath(id));
  if (q.loading) return <EditorSkeleton />;
  if (q.notFound) return <NotFound noun="Template" id={id} back={{ to: "/templates", label: "Templates" }} />;
  if (!q.data) {
    return (
      <div className="pad pt-6">
        <a href={href("/templates")} className="link-muted inline-flex items-center gap-1 text-[12px]"><ArrowLeft size={12} /> Templates</a>
        <div className="mt-4"><ErrorState title="Couldn't load this template" error={q.err} onRetry={q.reload} /></div>
      </div>
    );
  }
  return <Editor key={q.data.id} t={q.data} reload={q.reload} />;
}

function EditorSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading template">
      <div className="pad h-[48px] flex items-center gap-3 border-b border-line"><Skeleton w={16} h={16} /><Skeleton w={120} h={14} /></div>
      <div className="pad pt-6 grid gap-8 xl:grid-cols-[minmax(0,5fr)_7fr]">
        <div className="grid gap-5 content-start">{[0, 1, 2, 3].map((i) => <FieldSkeleton key={i} i={i} />)}<FieldSkeleton i={4} h={320} /></div>
        <div className="hidden xl:block"><Skeleton h={480} className="w-full max-w-[680px]" style={{ opacity: 0.4, borderRadius: 8 }} /></div>
      </div>
    </div>
  );
}

/* ---------- editor ---------- */

function Editor({ t, reload }: { t: Template; reload: () => void }) {
  const [d, setD] = useState<Draft>(() => toDraft(t));
  const [save, setSave] = useState<{ state: "idle" | "dirty" | "saving" | "saved" | "error"; at?: number; err?: ApiError }>({ state: "idle" });
  const [status, setStatus] = useState({ status: t.status, pending: !!t.has_unpublished_versions });
  const [view, setView] = useState<"edit" | "preview">("edit");
  const [bodyTab, setBodyTab] = useState<"visual" | "html">(() => (t.editor_json != null || !(t.html ?? "").trim() ? "visual" : "html"));
  const [pane, setPane] = useState<"edit" | "preview">("edit");
  const [tabQ, setTabQ] = useQueryParam("tab");
  // Opens on Content once the name and subject are filled in, on Details otherwise.
  const defaultTab = useRef<PaneTab>(t.name.trim() && (t.subject ?? "").trim() ? "content" : "details");
  const tab: PaneTab = PANE_TABS.includes(tabQ as PaneTab) ? (tabQ as PaneTab) : defaultTab.current;
  const goTab = (next: PaneTab, top = false) => { setTabQ(next); if (top) window.scrollTo({ top: 0 }); };
  const wide = useMedia("(min-width: 1280px)");
  const visual = useRef<EmailEditorHandle>(null);
  const [block, setBlock] = useState<SelectedBlock | null>(null);
  const blankDoc = useMemo(() => emptyDoc(), []);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const versions = useApi<List<TemplateVersion>>(templatesApi.versionsPath(t.id));
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(d);
  latest.current = d;
  const inflight = useRef<Promise<unknown> | null>(null);
  const contentTouched = useRef(false);
  // Bumped after a version restore so the canvas remounts on the restored doc.
  const [rev, setRev] = useState(0);

  const varErrors = d.vars.map((v) => varError(v, d.vars));
  const aliasErr = d.alias && !ALIAS_RE.test(d.alias) ? "Letters, digits, - and _ only" : null;
  const blocked = varErrors.some(Boolean) || !!aliasErr;

  const pendingSave = useRef(false);
  const flushRef = useRef<() => Promise<boolean>>(async () => false);
  const flush = useCallback(async (): Promise<boolean> => {
    window.clearTimeout(timer.current);
    // One PATCH at a time, in order: a slow earlier save must never land after (and undo) a newer one.
    while (inflight.current) await inflight.current.catch(() => {});
    if (!pendingSave.current) return true;
    const cur = latest.current;
    if (cur.vars.some((v) => varError(v, cur.vars)) || (cur.alias && !ALIAS_RE.test(cur.alias))) return false;
    pendingSave.current = false;
    setSave((s) => ({ ...s, state: "saving" }));
    const p = templatesApi.update(t.id, toInput(cur, contentTouched.current));
    inflight.current = p;
    try {
      await p;
      if (latest.current === cur) setSave({ state: "saved", at: Date.now() });
      else {
        // edited while saving: make sure that edit goes out too
        setSave({ state: "dirty" });
        pendingSave.current = true;
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => void flushRef.current(), 800);
      }
      setStatus((s) => (s.status === "published" ? { ...s, pending: true } : s));
      return true;
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError((e as Error).message, 0);
      pendingSave.current = true;
      setSave({ state: "error", err });
      if (!(err.status === 422 && err.field)) toast.error("Not saved", { body: err.message, action: { label: "Retry", onClick: () => void flushRef.current() } });
      return false;
    } finally { if (inflight.current === p) inflight.current = null; }
  }, [t.id]);
  flushRef.current = flush;

  const edit = (patch: Partial<Draft>) => {
    if ("html" in patch || "editorJson" in patch) contentTouched.current = true;
    pendingSave.current = true;
    setD((p) => ({ ...p, ...patch }));
    setSave((s) => ({ ...s, state: "dirty" }));
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 800);
  };
  /* visual editor */
  const visualDoc: EmailDoc | null = d.editorJson ?? (d.html.trim() ? null : blankDoc);
  // Templates always store the generated HTML (the API requires html), even for an empty doc.
  const onVisualChange = (doc: EmailDoc, html: string) => edit({ editorJson: doc, html });
  const setStyles = (styles: EmailStyles) => {
    const next = { ...(latest.current.editorJson ?? blankDoc), styles };
    edit({ editorJson: next, html: emailHtmlFromDoc(next) });
  };
  const addFooter = () => {
    const doc = latest.current.editorJson ?? (latest.current.html.trim() ? null : blankDoc);
    if (!doc) return;
    if (visual.current) { visual.current.insertUnsubscribeFooter(); return; }
    const next = appendUnsubscribe(doc);
    edit({ editorJson: next, html: emailHtmlFromDoc(next) });
  };
  const showCanvas = tab === "content" && bodyTab === "visual" && pane === "edit";
  useEffect(() => { if (!showCanvas) setBlock(null); }, [showCanvas]);
  const canvas = (
    <VisualCanvas
      key={rev} doc={visualDoc} html={d.html} onChange={onVisualChange} propertyKeys={[]} previewVars={CHIP_SAMPLE}
      handleRef={visual} onSelectedBlockChange={wide ? setBlock : undefined} htmlOf={emailHtmlFromDoc} noun="template"
    />
  );
  const htmlSize = useMemo(() => new TextEncoder().encode(d.html).length, [d.html]);
  const hasUnsubTag = /\{\{\{?\s*(RESEND_UNSUBSCRIBE_URL|UNSUBSCRIBE_URL)/i.test(d.html);

  // Leaving inside the debounce window (back link, sidebar, ⌘K) must not drop the edit: flush it fire-and-forget.
  useEffect(() => () => {
    window.clearTimeout(timer.current);
    if (!pendingSave.current) return;
    const cur = latest.current;
    if (cur.vars.some((v) => varError(v, cur.vars)) || (cur.alias && !ALIAS_RE.test(cur.alias))) return;
    void templatesApi.update(t.id, toInput(cur, contentTouched.current)).catch(() => toast.error("Your last template edit wasn't saved"));
  }, [t.id]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (save.state === "dirty" || save.state === "saving") e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [save.state]);

  const publish = useAction(async () => {
    if (save.state === "dirty" || save.state === "error" || pendingSave.current) { const ok = await flush(); if (!ok) throw new Error("Fix the highlighted fields before publishing."); }
    while (inflight.current) await inflight.current.catch(() => {});
    return templatesApi.publish(t.id);
  }, { success: "Published. New sends use this version.", onSuccess: () => { setStatus({ status: "published", pending: false }); versions.reload(); } });

  /* Version restore rewrites the draft on the server. Unsaved edits go out first (so they land in history), then
     nothing queued may run after the restore, and the page swaps to the restored content. */
  const beforeRestore = async () => {
    if (pendingSave.current) await flush();
    window.clearTimeout(timer.current);
    pendingSave.current = false;
    while (inflight.current) await inflight.current.catch(() => {});
  };
  const onRestored = async () => {
    versions.reload();
    try {
      const fresh = await templatesApi.get(t.id);
      window.clearTimeout(timer.current);
      pendingSave.current = false;
      contentTouched.current = false;
      const next = toDraft(fresh);
      latest.current = next;
      setD(next);
      setBlock(null);
      setBodyTab(fresh.editor_json != null || !(fresh.html ?? "").trim() ? "visual" : "html");
      setSave({ state: "idle" });
      setStatus({ status: fresh.status, pending: !!fresh.has_unpublished_versions });
      setRev((r) => r + 1);
    } catch {
      toast.error("Restored, but couldn't reload the template", { action: { label: "Reload", onClick: () => window.location.reload() } });
    }
    reload();
  };

  const duplicate = useAction(() => templatesApi.duplicate(t.id), { success: "Duplicated", onSuccess: (r) => navigate(`/templates/${r.id}/edit`) });
  const remove = useAction(() => templatesApi.remove(t.id), {
    toastOnError: false, success: "Template deleted", onSuccess: () => navigate("/templates"),
  });
  const usedBy = (remove.err?.body?.used_by ?? []) as { object: string; id: string; name: string; status: string }[];

  const publishedVersion = (versions.data?.data ?? []).filter((v) => v.published).sort((a, b) => b.version - a.version)[0];
  const menu: MenuItem[] = [
    { label: "Duplicate", icon: <Copy size={13} />, onSelect: () => void duplicate.run() },
    { label: "Version history", icon: <ClockCounterClockwise size={13} />, onSelect: () => setVersionsOpen(true) },
    { label: "Copy ID", icon: <Copy size={13} />, onSelect: () => { navigator.clipboard?.writeText(t.id).then(() => toast("ID copied"), () => toast.error("Couldn't copy the ID")); } },
    { label: "Delete", icon: <Trash size={13} />, danger: true, separator: true, onSelect: () => { remove.reset(); setDeleting(true); } },
  ];

  /* preview data */
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [mode, setMode] = useState<"light" | "dark">("light");
  const [invert, setInvert] = useState(false);
  const [testVals, setTestVals] = useState<Record<string, string>>({});
  const vars = useMemo(() => {
    const out: Record<string, string> = { ...SAMPLE };
    for (const v of d.vars) { const tv = testVals[v.key]; out[v.key] = tv != null && tv !== "" ? tv : v.fallback; }
    return out;
  }, [d.vars, testVals]);
  const renderedHtml = useMemo(() => renderTags(d.html, vars, { html: true }), [d.html, vars]);
  const renderedSubject = useMemo(() => renderTags(d.subject, vars), [d.subject, vars]);
  const undeclared = useMemo(() => {
    const declared = new Set(d.vars.map((v) => v.key));
    return usedKeys(`${d.subject}\n${d.html}\n${d.text}`).filter((k) => !declared.has(k));
  }, [d.subject, d.html, d.text, d.vars]);
  // Variables the email uses that have no default: undeclared, or declared with an empty fallback.
  const noDefault = useMemo(() => {
    const fb = new Map(d.vars.map((v) => [v.key, v.fallback.trim()]));
    return usedKeys(`${d.subject}\n${d.html}\n${d.text}`).filter((k) => !fb.get(k));
  }, [d.subject, d.html, d.text, d.vars]);
  const bodyEmpty = !d.html.trim() || (!!d.editorJson && isDocEmpty(d.editorJson));
  const issues: Record<PaneTab, boolean> = { details: !d.subject.trim() || !!aliasErr, content: bodyEmpty, test: noDefault.length > 0 || varErrors.some(Boolean) };
  const tabLabel = (label: string, issue: boolean) => (
    <span className="inline-flex items-center gap-[6px]">{label}{issue && <span className="inline-block w-[6px] h-[6px] rounded-full flex-none" style={{ background: "var(--warn)" }} role="img" aria-label="needs attention" />}</span>
  );
  const nextBtn = (to: PaneTab, label: string) => (
    <div className="mt-8 pt-4 border-t border-line flex justify-end">
      <Button size="sm" variant="ghost" onClick={() => goTab(to, true)}>Next: {label} →</Button>
    </div>
  );

  const visualPane = tab === "content" && bodyTab === "visual" && wide;
  const editing = visualPane && pane === "edit";
  const saveLabel: ReactNode = save.state === "saving" ? "Saving…" : save.state === "dirty" ? "Unsaved changes" : save.state === "error" ? <span className="text-danger">Not saved</span> : save.state === "saved" ? <>Saved <SinceNow at={save.at!} /></> : <>Edited <Time value={t.updated_at} /></>;

  return (
    <div className="min-w-0">
      {/* top bar */}
      <div className="sticky top-[52px] lg:top-0 z-20 bg-bg border-b border-line">
        <div className="pad h-[48px] flex items-center gap-2 min-w-0">
          <a href={href("/templates")} className="icon-btn flex-none" aria-label="Back to templates" title="Templates"><ArrowLeft size={15} /></a>
          <a href={href("/templates")} className="link-muted text-[13px] hidden sm:inline flex-none">Templates /</a>
          <input
            aria-label="Template name" value={d.name} onChange={(e) => edit({ name: e.target.value })}
            className="min-w-0 flex-1 sm:flex-none sm:w-[260px] sm:max-w-[260px] bg-transparent text-[13px] font-semibold text-fg h-[30px] px-2 rounded-[6px] border border-transparent hover:border-line focus:border-[var(--line-focus)] outline-none transition-colors"
          />
          <StatusChip tone={status.status === "published" ? (status.pending ? "warn" : "accent") : "neutral"} className="inline-flex flex-none">
            {status.status === "published" ? (status.pending ? "Edits pending" : "Published") : "Draft"}
          </StatusChip>
          <span className="text-[12px] text-faint hidden md:inline truncate relative" aria-live="polite">
            {saveLabel}
            {save.state === "saving" && <span className="refresh-edge absolute left-0 right-0 -bottom-[3px]" data-state="loading" />}
          </span>
          <span className="flex-1" />
          <Menu label="Template actions" triggerClass="icon-btn" align="right" width={200} trigger={<DotsThree size={16} weight="bold" />} items={menu} />
          <Popover
            align="right" width={340}
            trigger={({ toggle, open }) => <Button variant="accent" onClick={toggle} aria-expanded={open} disabled={blocked}>Publish</Button>}
          >
            {(close) => (
              <div className="p-4">
                <div className="text-[13px] font-semibold text-fg">Publish this draft?</div>
                <p className="text-[12.5px] text-fg-2 mt-1 leading-[1.5]">
                  {publishedVersion
                    ? <>Publishing replaces version <Num>{publishedVersion.version}</Num>. Emails sending with this template switch immediately.</>
                    : "Publishing makes it live. Emails can then send with this template's id or alias."}
                </p>
                {undeclared.length > 0 && <p className="text-[12px] text-warn mt-2">Undeclared variables without a fallback make sends fail: <span className="mono">{undeclared.join(", ")}</span></p>}
                <div className="mt-4 flex items-center gap-2">
                  <HoldButton busy={publish.busy} busyLabel="Publishing…" onConfirm={() => { void publish.run().then((r) => { if (r) close(); }); }}>Hold to publish</HoldButton>
                  <Button variant="ghost" onClick={close}>Cancel</Button>
                </div>
              </div>
            )}
          </Popover>
        </div>
      </div>

      {save.state === "error" && save.err && save.err.status === 422 && (
        <div className="pad pt-4"><Callout tone="danger" title="Not saved">{save.err.message}</Callout></div>
      )}

      <div className="pad pt-4 xl:hidden">
        <Segmented label="Editor view" value={view} onChange={setView} options={[{ id: "edit", label: "Edit" }, { id: "preview", label: "Preview" }]} />
      </div>

      <div className="pad pt-6 grid gap-x-10 gap-y-8 xl:grid-cols-[minmax(440px,5fr)_7fr] min-w-0">
        {/* left */}
        <div className={`min-w-0 ${view === "preview" ? "hidden xl:block" : ""}`}>
          <div className="sticky top-[100px] lg:top-[48px] z-10 -mx-[var(--gut)] px-[var(--gut)] pt-3 pb-3 -mt-6 bg-[var(--bg)] border-b border-line">
            <Tabs label="Template section" value={tab} onChange={(v) => goTab(v as PaneTab)} items={[
              { id: "details", label: tabLabel("Details", issues.details) },
              { id: "content", label: tabLabel("Content", issues.content) },
              { id: "test", label: tabLabel("Test", issues.test) },
            ]} />
          </div>

          {tab === "details" && (
            <section className="grid gap-4 pt-4">
              <div className="grid gap-4 sm:grid-cols-[1.2fr_1fr]">
                <Field label="Name" htmlFor="tp-name"><Input id="tp-name" value={d.name} onChange={(e) => edit({ name: e.target.value })} /></Field>
                <Field label="Alias" htmlFor="tp-alias" optional error={aliasErr ?? (save.err?.field === "alias" ? save.err.message : null)} hint={!aliasErr ? "Send by alias instead of id." : undefined}>
                  <Input id="tp-alias" mono value={d.alias} onChange={(e) => edit({ alias: e.target.value })} placeholder="order-shipped" invalid={!!aliasErr} />
                </Field>
              </div>
              <Field label="Subject" htmlFor="tp-subj" hint="Variables work here too."><Input id="tp-subj" value={d.subject} onChange={(e) => edit({ subject: e.target.value })} placeholder="Your order {{{ORDER_ID}}} has shipped" /></Field>
              <div className="grid gap-4">
                <Field label="From" htmlFor="tp-from" optional hint="Used when the send doesn't set one."><Input id="tp-from" value={d.from} onChange={(e) => edit({ from: e.target.value })} placeholder="Orders <orders@example.com>" /></Field>
                <Field label="Reply-to" optional><ChipInput label="Reply-to addresses" value={d.replyTo} onChange={(v) => edit({ replyTo: v })} placeholder="support@example.com" /></Field>
              </div>
            </section>
          )}

          {tab === "content" && (
            <section className="pt-4">
              <Segmented label="Body editor" value={bodyTab} onChange={(v) => { setBodyTab(v); if (v === "visual") setPane("edit"); }} options={[{ id: "visual", label: "Editor" }, { id: "html", label: "HTML" }]} />
              <div className="mt-3">
            {bodyTab === "visual" ? (
              <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
                {visualDoc ? (
                  <VisualHint size={htmlSize} extra={wide && pane === "preview" ? <><span className="text-faint">·</span><button type="button" className="text-fg hover:text-accent transition-colors" onClick={() => setPane("edit")}>Back to canvas</button></> : undefined} />
                ) : (
                  wide && <p className="text-[12px] text-muted flex items-center gap-2 min-h-[28px]"><span className="flex-1">This template is hand-written HTML. Convert it or start fresh on the canvas.</span><SizeMeter size={htmlSize} /></p>
                )}
                {!wide && <div className="min-w-0 -mx-[var(--gut)] sm:mx-0">{canvas}</div>}
                {wide && visualDoc && pane === "edit" && <SelectedBlockStrip block={block} styles={visualDoc.styles} handle={visual} />}
                {visualDoc && (
                  <p className="text-[12px] flex items-start gap-2">
                    {hasUnsubTag
                      ? <><CheckCircle size={13} weight="bold" className="text-ok mt-[2px] flex-none" /><span className="text-muted">Unsubscribe link found. Broadcasts add the one-click header on send.</span></>
                      : <><span className="text-muted flex-1">No unsubscribe link. Fine for receipts; a broadcast using this template gets Orangepost's footer appended.</span><button type="button" className="text-fg hover:text-accent transition-colors flex-none" onClick={addFooter}>Add footer</button></>}
                  </p>
                )}
                {visualDoc && d.vars.some((v) => v.key) && (
                  <p className="text-[12px] text-faint">Variable chips read contact properties. For template variables like <span className="mono text-muted">{`{{{${d.vars.find((v) => v.key)!.key}}}}`}</span>, add an HTML block from the <span className="inline-grid place-items-center min-w-[18px] h-[18px] px-1 rounded-[4px] bg-[var(--active)] text-muted font-mono text-[11px] leading-none">/</span> menu.</p>
                )}
                {visualDoc && <StylesDisclosure styles={visualDoc.styles} onChange={setStyles} />}
              </div>
            ) : (
              <>
                {d.editorJson && (
                  <div className="flex items-center gap-3">
                    <div className="flex-1 min-w-0"><GeneratedBanner onDetach={() => { setBlock(null); edit({ editorJson: null }); }} /></div>
                    <span className="mb-2"><SizeMeter size={htmlSize} /></span>
                  </div>
                )}
                <HtmlEditor value={d.html} onChange={(html) => edit({ html })} variables={d.vars.map((v) => v.key)} readOnly={!!d.editorJson} />
              </>
            )}
              </div>
            </section>
          )}

          {tab === "test" && (
            <TestStep
              vars={d.vars} errors={varErrors} undeclared={undeclared} onVars={(vars) => edit({ vars })}
              text={d.text} onText={(text) => edit({ text })} testVals={testVals} onTestVals={setTestVals}
            />
          )}

          {tab === "details" && nextBtn("content", "Content")}
          {tab === "content" && nextBtn("test", "Test")}
          <div className="h-16" />
        </div>

        {/* right: preview */}
        <div className={`min-w-0 ${editing ? "" : "xl:sticky xl:top-[64px] xl:self-start"} ${view === "edit" ? "hidden xl:block" : ""}`}>
          <div className="flex flex-wrap items-center gap-2 min-h-[28px]">
            {visualPane && <Segmented label="Canvas view" value={pane} onChange={setPane} options={[{ id: "edit", label: "Edit" }, { id: "preview", label: "Preview" }]} />}
            {!editing && <Segmented label="Device" value={device} onChange={setDevice} options={[{ id: "desktop", label: "Desktop" }, { id: "mobile", label: "Mobile" }]} />}
            {!editing && <Segmented label="Color scheme" value={mode} onChange={setMode} options={[{ id: "light", label: "Light" }, { id: "dark", label: "Dark" }]} />}
            {editing && <span className="text-[12px] text-faint ml-1 hidden min-[1440px]:inline">Variables show as chips here · <span className="text-muted">Preview</span> fills in test data</span>}
            {!editing && mode === "dark" && (
              <label className="inline-flex items-center gap-2 text-[12px] text-muted cursor-pointer select-none">
                <input type="checkbox" className="cb" checked={invert} onChange={(e) => setInvert(e.target.checked)} /> Simulate forced inversion
              </label>
            )}
          </div>
          <div className="mt-4 min-w-0">
            <div className="text-[13px] font-semibold text-fg truncate">{renderedSubject || <span className="text-faint font-normal">No subject</span>}</div>
            <div className="text-[12px] text-muted truncate">{d.from || "From is set per send"}</div>
          </div>
          {editing
            ? <div className="mt-6">{canvas}</div>
            : <EmailPreview html={renderedHtml} device={device} mode={mode} invert={invert} empty="Nothing to preview yet. Write the body on the Content tab." />}
        </div>
      </div>

      <VersionsDrawer open={versionsOpen} onClose={() => setVersionsOpen(false)} t={t} versions={versions.data?.data} loading={versions.loading} error={versions.err} onRetry={versions.reload}
        beforeRestore={beforeRestore} onRestored={onRestored} />
      <TypedConfirm
        open={deleting} onClose={() => setDeleting(false)} busy={remove.busy} onConfirm={() => void remove.run()}
        phrase="DELETE TEMPLATE" title="Delete this template?" confirmLabel="Delete template"
        body={<>Sends that use <span className="mono text-fg">{d.alias || t.id.slice(0, 8)}</span> will fail with <span className="mono">not_found</span>. Drafts and scheduled broadcasts that use it block the delete.</>}
        error={remove.error ? <>{remove.error}{usedBy.length > 0 && <> Used by: {usedBy.map((u, i) => <span key={u.id}>{i > 0 && ", "}<a className="link" href={href(`/broadcasts/${u.id}`)}>{u.name}</a></span>)}</>}</> : null}
      />
    </div>
  );
}

function SinceNow({ at }: { at: number }) {
  const [, tick] = useState(0);
  useEffect(() => { const i = window.setInterval(() => tick((x) => x + 1), 5000); return () => window.clearInterval(i); }, []);
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  return <span className="mono">{s < 60 ? `${s}s` : `${Math.round(s / 60)}m`} ago</span>;
}


/* ---------- version history ---------- */

function VersionsDrawer({ open, onClose, t, versions, loading, error, onRetry, beforeRestore, onRestored }: {
  open: boolean; onClose: () => void; t: Template; versions?: TemplateVersion[]; loading: boolean; error?: unknown; onRetry: () => void;
  beforeRestore: () => Promise<void>; onRestored: () => Promise<void>;
}) {
  const restore = useAction(async (vid: string) => { await beforeRestore(); return templatesApi.restore(t.id, vid); }, {
    success: "Restored as a new draft", onSuccess: () => { void onRestored(); onClose(); },
  });
  const list = [...(versions ?? [])].sort((a, b) => b.version - a.version);
  const live = list.find((v) => v.published);
  return (
    <Drawer open={open} onClose={onClose} title="Version history" sub="Restoring copies a version into the draft. Publish to make it live." tile={<span className="status-tile" style={{ width: 28, height: 28, borderRadius: 8, ["--tone" as string]: "var(--fg-2)" }}><ClockCounterClockwise size={15} /></span>}>
      {loading && <div className="grid gap-2">{[0, 1, 2].map((i) => <Skeleton key={i} h={44} i={i} />)}</div>}
      {!loading && error != null && <ErrorState ghost={false} title="Couldn't load versions" error={error} onRetry={onRetry} />}
      {!loading && !error && list.length === 0 && <p className="text-[13px] text-muted">No saved versions yet. Each save and publish writes one.</p>}
      <div className="divide-y divide-[var(--line)]">
        {list.map((v) => {
          const isLive = live?.id === v.id || v.id === t.current_version_id;
          return (
            <div key={v.id} className="flex items-center gap-3 min-h-[52px] py-2">
              <span className="relative flex-none h-[8px] w-[8px] rounded-full" style={{ background: v.published ? "var(--accent)" : "transparent", boxShadow: v.published ? undefined : "inset 0 0 0 1.25px var(--muted)" }} />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] text-fg flex items-center gap-2">Version <Num>{v.version}</Num>{isLive && <StatusChip tone="accent">current</StatusChip>}{!v.published && <span className="text-[12px] text-faint">draft</span>}</div>
                <Time value={v.created_at} absolute className="text-[12px] text-muted" />
              </div>
              {!isLive && <Button size="sm" icon={<ArrowCounterClockwise size={13} />} busy={restore.busy} onClick={() => void restore.run(v.id)}>Restore</Button>}
            </div>
          );
        })}
      </div>
    </Drawer>
  );
}
