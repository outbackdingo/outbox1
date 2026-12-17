import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowClockwise, ArrowRight, Check, DownloadSimple, FileCsv, Plus, UploadSimple, Warning, X } from "@phosphor-icons/react";
import {
  Button, Callout, Combobox, ErrorState, Field, Input, Modal, Num, PageHeader, Progress, Segmented, Select, Skeleton,
  fmtBytes, fmtInt, setQuery, toast, useAction, useQueryParam,
} from "../ui";
import {
  importsApi, propertiesApi, segmentsApi, statsApi, topicsApi, useApi,
  type ContactImport, type ContactProperty, type ImportColumnMap, type ImportInput, type List, type Segment, type SetupStatus, type Topic,
} from "../api";
import { href, navigate } from "../router";
import { CsvParseError, decodeUtf8, downloadText, parseCsv, toCsv } from "../components/audience/csv";
import { ApiButton, KV } from "../components/audience/shared";

/* #/audience/import. DESIGN_SPEC §5.8: upload → map → options → review → progress. */

type StepId = "upload" | "map" | "options" | "review" | "progress";
const STEPS: { id: StepId; title: string }[] = [
  { id: "upload", title: "Upload a CSV" },
  { id: "map", title: "Map columns" },
  { id: "options", title: "Options" },
  { id: "review", title: "Review" },
  { id: "progress", title: "Import" },
];

interface Limits { max_bytes: number; max_rows: number; r2: boolean }
interface Parsed { file: File; text: string; header: string[]; rows: string[][] }
type Target = "" | "ignore" | "email" | "first_name" | "last_name" | "unsubscribed" | "priority" | "tier" | `prop:${string}`;
interface Validation {
  total: number; valid: number; duplicates: number;
  invalid: { row: number; email: string | null; reason: string }[];
  suppressed: { row: number; email: string; origin: string }[];
  role: { row: number; email: string }[];
  typos: { row: number; email: string; suggestion: string }[];
  counts?: { invalid: number; duplicates: number; suppressed: number; role: number; typos: number; new: number; existing: number; existing_unsubscribed: number };
}
type ImportX = ContactImport & { filename?: string | null };

const BUILTIN: { value: Target; label: string }[] = [
  { value: "email", label: "Email" },
  { value: "first_name", label: "First name" },
  { value: "last_name", label: "Last name" },
  { value: "unsubscribed", label: "Unsubscribed" },
  { value: "priority", label: "Priority" },
  { value: "tier", label: "Tier" },
];

const norm = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
function autoTarget(header: string, props: ContactProperty[]): Target {
  const h = norm(header);
  if (["email", "emailaddress", "mail", "e-mail"].includes(h)) return "email";
  if (["first", "firstname", "given", "givenname", "fname"].includes(h)) return "first_name";
  if (["last", "lastname", "surname", "family", "familyname", "lname"].includes(h)) return "last_name";
  if (["unsubscribed", "unsubscribe", "optout", "optedout", "unsub"].includes(h)) return "unsubscribed";
  if (h === "priority") return "priority";
  if (h === "tier") return "tier";
  const p = props.find((x) => norm(x.key) === h);
  return p ? `prop:${p.key}` : "";
}
const slugKey = (s: string) => s.trim().replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "property";

export default function Import() {
  const [idParam] = useQueryParam("id");
  // Segment detail's "Import CSV" links here with ?segment=<id>.
  const [segParam] = useQueryParam("segment");
  const setup = useApi<SetupStatus & { import_limits?: Limits }>(statsApi.setupPath());
  const props = useApi<List<ContactProperty>>(propertiesApi.listPath());
  const segs = useApi<List<Segment>>(segmentsApi.listPath());
  const topics = useApi<List<Topic>>(topicsApi.listPath());
  const limits: Limits = setup.data?.import_limits ?? { max_bytes: Math.floor(1.5 * 1048576), max_rows: 50000, r2: false };

  const [step, setStep] = useState<StepId>(idParam ? "progress" : "upload");
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [map, setMap] = useState<Target[]>([]);
  const [segmentId, setSegmentId] = useState<string | null>(segParam || null);
  // ?segment= pointing at a filter segment (can't take imports): drop it once the list loads.
  useEffect(() => { if (segmentId && segs.data?.data.some((x) => x.id === segmentId && x.dynamic)) setSegmentId(null); }, [segs.data, segmentId]);
  const [onConflict, setOnConflict] = useState<"upsert" | "skip">("upsert");
  const [statusMode, setStatusMode] = useState<"csv" | "subscribed">("csv");
  const [topicId, setTopicId] = useState<string | null>(null);

  useEffect(() => { if (idParam) setStep("progress"); }, [idParam]);

  const propList = props.data?.data ?? [];
  const hasUnsubCol = map.includes("unsubscribed");
  useEffect(() => { if (!hasUnsubCol) setStatusMode("subscribed"); else setStatusMode("csv"); }, [hasUnsubCol]);

  const columnMap = useMemo<ImportColumnMap | null>(() => {
    if (!parsed) return null;
    const m: ImportColumnMap = { email: "" };
    const properties: NonNullable<ImportColumnMap["properties"]> = {};
    map.forEach((t, i) => {
      const col = parsed.header[i]!;
      if (t === "email") m.email = col;
      else if (t === "first_name") m.first_name = col;
      else if (t === "last_name") m.last_name = col;
      else if (t === "unsubscribed" && statusMode === "csv") m.unsubscribed = col;
      else if (t === "priority") m.priority = col;
      else if (t === "tier") m.tier = col;
      else if (t.startsWith("prop:")) {
        const key = t.slice(5);
        properties[key] = { column: col, type: propList.find((p) => p.key === key)?.type ?? "string" };
      }
    });
    if (Object.keys(properties).length) m.properties = properties;
    return m.email ? m : null;
  }, [parsed, map, statusMode, propList]);

  const input = (): ImportInput | null => (parsed && columnMap ? {
    file: parsed.file, column_map: columnMap, on_conflict: onConflict,
    segments: segmentId ? [{ id: segmentId }] : undefined,
    topics: topicId ? [{ id: topicId, subscription: "opt_in" }] : undefined,
  } : null);

  const startOver = () => { setParsed(null); setMap([]); setSegmentId(null); setTopicId(null); setOnConflict("upsert"); setStep("upload"); setQuery({ id: null }); };
  const idx = STEPS.findIndex((s) => s.id === step);
  const seg = segs.data?.data.find((s) => s.id === segmentId);
  const mappedCount = map.filter((t) => t && t !== "ignore").length;

  const summaries: Record<StepId, ReactNode> = {
    upload: parsed ? <><span className="text-fg">{parsed.file.name}</span> · <Num>{fmtInt(parsed.rows.length)}</Num> rows · <Num>{parsed.header.length}</Num> columns</> : idParam ? "From an earlier upload" : null,
    map: parsed ? <><Num>{mappedCount}</Num> mapped · email from <span className="mono text-fg-2">{columnMap?.email}</span></> : idParam ? "Saved with the import" : null,
    options: parsed ? <>{seg ? <>Into <span className="text-fg">{seg.name}</span></> : "No segment"} · {onConflict === "upsert" ? "update existing" : "skip existing"}</> : idParam ? "Saved with the import" : null,
    review: idParam && !parsed ? "Checked before import" : null,
    progress: null,
  };

  return (
    <>
      <PageHeader
        back={{ to: "/audience", label: "Contacts" }}
        title="Import contacts"
        sub="Upload a CSV, map its columns, pick a segment. Existing unsubscribes are always kept."
        actions={<ApiButton title="Import API" calls={[
          { method: "POST", path: "/contacts/imports", label: "multipart/form-data: file, column_map (JSON), on_conflict, segments (JSON), topics (JSON)", body: { column_map: { email: "email", first_name: "first_name" }, on_conflict: "upsert", segments: [{ id: segmentId ?? "<segment_id>" }] } },
          { method: "GET", path: `/contacts/imports/${idParam || "<import_id>"}` },
        ]} />}
      />
      <div className="pad">
        <ol className="max-w-[880px]">
          {STEPS.map((s, i) => {
            const state = i < idx ? "done" : i === idx ? "current" : "future";
            const canEdit = state === "done" && step !== "progress" && !!parsed;
            return (
              <StepRow key={s.id} n={i + 1} title={s.title} state={state} last={i === STEPS.length - 1}
                summary={state === "done" ? summaries[s.id] : null}
                onEdit={canEdit ? () => setStep(s.id) : undefined}
              >
                {state === "current" && s.id === "upload" && (
                  <UploadStep limits={limits} limitsLoading={setup.loading} onParsed={(p) => {
                    setParsed(p);
                    setMap(p.header.map((h) => autoTarget(h, propList)));
                    setStep("map");
                  }} />
                )}
                {state === "current" && s.id === "map" && parsed && (
                  <MapStep parsed={parsed} map={map} setMap={setMap} props={propList} onPropCreated={props.reload} onNext={() => setStep("options")} />
                )}
                {state === "current" && s.id === "options" && (
                  <OptionsStep
                    segments={segs.data?.data ?? []} topics={topics.data?.data ?? []} onSegmentsChanged={segs.reload}
                    segmentId={segmentId} setSegmentId={setSegmentId} onConflict={onConflict} setOnConflict={setOnConflict}
                    statusMode={statusMode} setStatusMode={setStatusMode} hasUnsubCol={hasUnsubCol} topicId={topicId} setTopicId={setTopicId}
                    onNext={() => setStep("review")}
                  />
                )}
                {state === "current" && s.id === "review" && parsed && (
                  <ReviewStep input={input} rows={parsed.rows.length} onImported={(id) => { setQuery({ id }); setStep("progress"); }} deps={`${JSON.stringify(columnMap)}|${onConflict}|${segmentId}|${topicId}`} />
                )}
                {state === "current" && s.id === "progress" && idParam && (
                  <ProgressStep id={idParam} segmentId={segmentId} onStartOver={startOver} />
                )}
              </StepRow>
            );
          })}
        </ol>
      </div>
    </>
  );
}

/* ---------- stepper row ---------- */

function StepRow({ n, title, state, last, summary, onEdit, children }: {
  n: number; title: string; state: "done" | "current" | "future"; last: boolean; summary?: ReactNode; onEdit?: () => void; children?: ReactNode;
}) {
  return (
    <li className="relative grid grid-cols-[28px_minmax(0,1fr)] gap-x-4" aria-current={state === "current" ? "step" : undefined}>
      {!last && <span aria-hidden className="absolute left-[13.5px] top-[26px] bottom-[2px] w-px bg-line" />}
      <span className="flex justify-center pt-[2px]">
        <span
          className="grid place-items-center h-[20px] w-[20px] rounded-full mono text-[11px]"
          style={
            state === "done" ? { background: "var(--accent)", color: "var(--accent-ink)" }
              : state === "current" ? { boxShadow: "inset 0 0 0 1.5px var(--fg)", color: "var(--fg)" }
                : { boxShadow: "inset 0 0 0 1px var(--line-strong)", color: "var(--faint)" }
          }
        >
          {state === "done" ? <Check size={11} weight="bold" /> : n}
        </span>
      </span>
      <div className={`min-w-0 ${last ? "" : "pb-8"}`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-[2px] min-h-[24px]">
          <h2 className={`text-[14px] font-semibold whitespace-nowrap ${state === "future" ? "text-faint" : "text-fg"}`}>{title}</h2>
          {onEdit && <button type="button" className="link-muted text-[12.5px] ml-auto flex-none sm:order-last" onClick={onEdit}>Edit</button>}
          {summary && <span className="text-[12.5px] text-muted truncate min-w-0 basis-full sm:basis-auto sm:flex-1">{summary}</span>}
        </div>
        {children && <div className="mt-4 reveal">{children}</div>}
      </div>
    </li>
  );
}

/* ---------- 1. upload ---------- */

function UploadStep({ limits, limitsLoading, onParsed }: { limits: Limits; limitsLoading: boolean; onParsed: (p: Parsed) => void }) {
  const [over, setOver] = useState(false);
  const [err, setErr] = useState<ReactNode>(null);
  const [name, setName] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const ref = useRef<HTMLInputElement>(null);

  const read = async (f: File) => {
    setErr(null); setName(f.name);
    if (!/\.csv$/i.test(f.name) && !["text/csv", "application/vnd.ms-excel", "text/plain"].includes(f.type)) { setErr(<>That's not a CSV. Export the sheet as <span className="mono">.csv</span> and try again.</>); return; }
    if (f.size > limits.max_bytes) {
      setErr(<><Num>{fmtBytes(f.size)}</Num> is over the <Num>{fmtBytes(limits.max_bytes)}</Num> limit. {limits.r2 ? "Split the file." : "Split the file or bind R2."}</>);
      return;
    }
    setReading(true);
    try {
      const text = decodeUtf8(await f.arrayBuffer());
      if (text === null) { setErr("Save as UTF-8 and try again."); return; }
      let all: string[][];
      try { all = parseCsv(text); } catch (e) {
        if (e instanceof CsvParseError) { setErr(<>Unclosed quote on row <Num>{e.row}</Num>.</>); return; }
        throw e;
      }
      const header = (all[0] ?? []).map((h) => h.trim());
      if (!header.length || header.every((h) => !h)) { setErr("The file is empty. It needs a header row, then one contact per row."); return; }
      if (header.length === 1 && /@/.test(header[0]!)) { setErr(<>The first row looks like an address, not a header. Add a header row such as <span className="mono">email</span>.</>); return; }
      const rows = all.slice(1).filter((r) => r.some((c) => c.trim() !== ""));
      if (!rows.length) { setErr("There's a header row but no contacts under it."); return; }
      if (rows.length > limits.max_rows) { setErr(<><Num>{fmtInt(rows.length)}</Num> rows is over the <Num>{fmtInt(limits.max_rows)}</Num> row limit. Split the file.</>); return; }
      onParsed({ file: f, text, header: header.map((h, i) => h || `column_${i + 1}`), rows });
    } catch (e) {
      setErr((e as Error).message);
    } finally { setReading(false); }
  };

  return (
    <div>
      <div
        role="button" tabIndex={0} aria-label="Drop a CSV or browse"
        onClick={() => ref.current?.click()}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ref.current?.click(); } }}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files?.[0]; if (f) void read(f); }}
        className="grid place-items-center h-[160px] rounded-[12px] border border-dashed cursor-pointer transition-colors outline-none focus-visible:border-[var(--line-focus)]"
        style={{ borderColor: err ? "var(--danger)" : over ? "var(--fg-2)" : "var(--line-strong)", background: over ? "var(--hover)" : "transparent" }}
        aria-busy={reading || undefined}
      >
        <div className="flex flex-col items-center gap-2 text-center px-4">
          {reading ? <FileCsv size={20} className="text-fg-2" /> : <UploadSimple size={20} className="text-muted" />}
          <span className="text-[13px] text-fg">{reading ? `Reading ${name}…` : over ? "Drop it" : <>Drop a CSV or <span className="text-accent">browse</span></>}</span>
          <span className="text-[12px] text-faint">
            {limitsLoading ? <Skeleton w={160} h={10} /> : limits.r2
              ? <>Up to <Num>{fmtInt(limits.max_rows)}</Num> rows / <Num>{fmtBytes(limits.max_bytes)}</Num></>
              : <>Up to <Num>{fmtBytes(limits.max_bytes)}</Num> (about <Num>20,000</Num> rows)</>}
          </span>
        </div>
        <input ref={ref} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void read(f); e.target.value = ""; }} />
      </div>
      {err && (
        <p className="field-error mt-2" role="alert"><Warning size={12} weight="bold" className="flex-none" />{name && <span className="text-fg-2 mr-1">{name}:</span>}{err}</p>
      )}
      <p className="text-[12px] text-muted mt-3">One contact per row, with a header. Only an <span className="mono">email</span> column is required; extra columns can become properties.</p>
    </div>
  );
}

/* ---------- 2. map ---------- */

function MapStep({ parsed, map, setMap, props, onPropCreated, onNext }: {
  parsed: Parsed; map: Target[]; setMap: (m: Target[]) => void; props: ContactProperty[]; onPropCreated: () => void; onNext: () => void;
}) {
  const [newFor, setNewFor] = useState<number | null>(null);
  const sample = (i: number) => parsed.rows.find((r) => (r[i] ?? "").trim())?.[i]?.trim() ?? "";
  const counts = map.reduce((m, t) => { m[t] = (m[t] ?? 0) + 1; return m; }, {} as Record<string, number>);
  const mapped = map.filter((t) => t && t !== "ignore").length;
  const ignored = map.filter((t) => t === "ignore").length;
  const pending = map.filter((t) => !t).length;
  const dupes = Object.entries(counts).filter(([t, n]) => t && t !== "ignore" && n > 1).map(([t]) => t);
  const emailOk = counts.email === 1;
  const options = [
    ...BUILTIN,
    ...props.map((p) => ({ value: `prop:${p.key}` as Target, label: `property: ${p.key}` })),
    { value: "__new" as Target, label: "+ New property…" },
    { value: "ignore" as Target, label: "Ignore" },
  ];
  const set = (i: number, v: string) => {
    if (v === "__new") { setNewFor(i); return; }
    const next = [...map]; next[i] = v as Target; setMap(next);
  };
  return (
    <div>
      <p className="text-[12.5px] mb-3 flex flex-wrap gap-x-2">
        <span className="text-accent inline-flex items-center gap-1"><Check size={12} weight="bold" /><Num>{mapped}</Num> mapped</span>
        <span className="text-muted">· <Num>{ignored}</Num> ignored</span>
        {pending > 0 && <span className="text-warn">· <Num>{pending}</Num> {pending === 1 ? "needs" : "need"} a choice</span>}
      </p>
      <div className="dt" role="table" aria-label="Column mapping">
        <div className="dt-head grid-cols-[minmax(0,1fr)_minmax(150px,1.1fr)] sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(150px,1fr)]" role="row" style={{ display: "grid" }}>
          <div className="dt-cell" role="columnheader">CSV column</div>
          <div className="dt-cell hidden sm:block" role="columnheader">Sample</div>
          <div className="dt-cell" role="columnheader">Maps to</div>
        </div>
        {parsed.header.map((h, i) => {
          const t = map[i] ?? "";
          const bad = !t || (t !== "ignore" && dupes.includes(t));
          return (
            <div key={i} role="row" className="dt-row grid-cols-[minmax(0,1fr)_minmax(150px,1.1fr)] sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(150px,1fr)]" style={{ display: "grid", background: bad ? "color-mix(in oklab, var(--warn-soft) 60%, transparent)" : undefined }}>
              <div className="dt-cell min-w-0 py-[6px]" role="cell">
                <div className="mono text-[12.5px] text-fg truncate" title={h}>{h}</div>
                {/* narrow: the sample folds under the column name so Maps to keeps its width */}
                <div className="sm:hidden text-[12px] text-muted truncate" title={sample(i)}>{sample(i) || <span className="text-faint">empty</span>}</div>
              </div>
              <div className="dt-cell text-[12.5px] text-muted truncate hidden sm:block" role="cell" title={sample(i)}>{sample(i) || <span className="text-faint">empty</span>}</div>
              <div className="dt-cell py-[6px]" role="cell">
                <Select aria-label={`Map ${h}`} value={t} onChange={(v) => set(i, v)} className="!h-[30px]" invalid={!!t && t !== "ignore" && dupes.includes(t)}>
                  {!t && <option value="" disabled>Choose…</option>}
                  {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              </div>
            </div>
          );
        })}
      </div>
      {!emailOk && <p className="field-error mt-3"><Warning size={12} weight="bold" />{counts.email ? "Map exactly one column to Email." : "Map one column to Email. It's the only required field."}</p>}
      {dupes.filter((d) => d !== "email").length > 0 && <p className="field-error mt-2"><Warning size={12} weight="bold" />Two columns map to the same field. Pick one, ignore the other.</p>}
      <div className="flex items-center gap-2 mt-5">
        <Button variant="primary" disabled={!emailOk || dupes.length > 0 || pending > 0} onClick={onNext} icon={<ArrowRight size={14} />}>Continue</Button>
        {pending > 0 && emailOk && <Button variant="ghost" onClick={() => setMap(map.map((t) => t || "ignore"))}>Ignore the rest</Button>}
      </div>
      <NewPropertyModal
        open={newFor !== null} suggested={newFor !== null ? slugKey(parsed.header[newFor]!) : ""}
        sampleIsNumber={newFor !== null && parsed.rows.slice(0, 20).every((r) => !(r[newFor] ?? "").trim() || Number.isFinite(Number(r[newFor])))}
        onClose={() => setNewFor(null)}
        onCreated={(key) => { onPropCreated(); if (newFor !== null) { const next = [...map]; next[newFor] = `prop:${key}`; setMap(next); } setNewFor(null); }}
      />
    </div>
  );
}

function NewPropertyModal({ open, suggested, sampleIsNumber, onClose, onCreated }: { open: boolean; suggested: string; sampleIsNumber: boolean; onClose: () => void; onCreated: (key: string) => void }) {
  const [key, setKey] = useState(suggested);
  const [type, setType] = useState<"string" | "number">("string");
  useEffect(() => { if (open) { setKey(suggested); setType(sampleIsNumber ? "number" : "string"); } }, [open, suggested, sampleIsNumber]);
  const ok = /^[A-Za-z0-9_]{1,50}$/.test(key);
  const create = useAction(() => propertiesApi.create({ key, type }), { success: "Property created", toastOnError: false, onSuccess: () => onCreated(key) });
  return (
    <Modal open={open} onClose={onClose} title="New property" sub="Values from this column are stored on each contact."
      footer={<><Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!ok} busy={create.busy} onClick={() => void create.run()}>Create and map</Button></>}>
      <div className="grid gap-4">
        <Field label="Key" htmlFor="np-key" error={!ok && key ? "Letters, digits and _ only, up to 50 characters." : create.error}>
          <Input id="np-key" autoFocus mono value={key} onChange={(e) => setKey(e.target.value)} invalid={!ok && !!key} />
        </Field>
        <Field label="Type"><Segmented label="Type" value={type} onChange={setType} options={[{ id: "string", label: "String" }, { id: "number", label: "Number" }]} /></Field>
      </div>
    </Modal>
  );
}

/* ---------- 3. options ---------- */

function OptionsStep(p: {
  segments: Segment[]; topics: Topic[]; onSegmentsChanged: () => void;
  segmentId: string | null; setSegmentId: (v: string | null) => void;
  onConflict: "upsert" | "skip"; setOnConflict: (v: "upsert" | "skip") => void;
  statusMode: "csv" | "subscribed"; setStatusMode: (v: "csv" | "subscribed") => void; hasUnsubCol: boolean;
  topicId: string | null; setTopicId: (v: string | null) => void; onNext: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const create = useAction(() => segmentsApi.create({ name: name.trim() }), {
    success: "Segment created", onSuccess: (r) => { p.onSegmentsChanged(); p.setSegmentId(r.id); setCreating(false); setName(""); },
  });
  return (
    <div className="grid gap-6 max-w-[560px]">
      <Field label="Add to segment" hint={p.segmentId ? "Every imported contact joins this segment, new or existing." : p.segments.some((s) => s.dynamic) ? "Filter segments aren't listed: their members come from their rules, so contacts can't be added by hand." : undefined}>
        <div className="flex flex-wrap items-center gap-2">
          <Combobox
            label="Segment" value={p.segmentId} onChange={(v) => p.setSegmentId(v)} placeholder="Choose a segment…" width={320}
            options={p.segments.filter((s) => !s.dynamic).map((s) => ({ value: s.id, label: s.name, meta: s.contacts_count != null ? fmtInt(s.contacts_count) : undefined }))}
            empty="No segments yet."
          />
          {p.segmentId && <Button size="sm" variant="ghost" icon={<X size={12} />} onClick={() => p.setSegmentId(null)}>Clear</Button>}
          {!creating && <Button size="sm" variant="ghost" icon={<Plus size={12} />} onClick={() => setCreating(true)}>Create new segment</Button>}
        </div>
        {creating && (
          <form className="flex items-center gap-2 mt-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void create.run(); }}>
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Waitlist · December" className="max-w-[280px]" aria-label="New segment name" />
            <Button size="sm" type="submit" busy={create.busy} disabled={!name.trim()}>Create</Button>
            <Button size="sm" variant="ghost" onClick={() => setCreating(false)}>Cancel</Button>
          </form>
        )}
        {!p.segmentId && <p className="text-[12px] text-warn mt-2 inline-flex items-center gap-1"><Warning size={12} weight="bold" />Without a segment these contacts can't be targeted by a broadcast.</p>}
      </Field>
      <Field label="On conflict" hint={p.onConflict === "upsert" ? "Existing contacts get the CSV's names and properties." : "Existing contacts are left exactly as they are (still added to the segment)."}>
        <Segmented label="On conflict" value={p.onConflict} onChange={p.setOnConflict} options={[{ id: "upsert", label: "Update existing" }, { id: "skip", label: "Skip existing" }]} />
      </Field>
      <Field label="Status for new contacts" hint="Existing unsubscribes are always kept.">
        <Segmented
          label="Status for new contacts" value={p.statusMode} onChange={p.setStatusMode}
          options={[{ id: "csv", label: "From CSV column", disabled: !p.hasUnsubCol, title: p.hasUnsubCol ? undefined : "No column is mapped to Unsubscribed" }, { id: "subscribed", label: "All subscribed" }]}
        />
      </Field>
      {p.topics.length > 0 && (
        <Field label="Topic opt-in" optional hint="Opt every imported contact in to this topic.">
          <div className="flex items-center gap-2">
            <Combobox label="Topic" value={p.topicId} onChange={(v) => p.setTopicId(v)} placeholder="No topic" width={300} options={p.topics.map((t) => ({ value: t.id, label: t.name, description: t.description ?? undefined }))} />
            {p.topicId && <Button size="sm" variant="ghost" icon={<X size={12} />} onClick={() => p.setTopicId(null)}>Clear</Button>}
          </div>
        </Field>
      )}
      <div><Button variant="primary" icon={<ArrowRight size={14} />} onClick={p.onNext}>Review</Button></div>
    </div>
  );
}

/* ---------- 4. review ---------- */

function ReviewStep({ input, rows, onImported, deps }: { input: () => ImportInput | null; rows: number; onImported: (id: string) => void; deps: string }) {
  const [state, setState] = useState<{ data?: Validation; err?: unknown; loading: boolean }>({ loading: true });
  const [open, setOpen] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const inp = input();
    if (!inp) return;
    let alive = true;
    setState({ loading: true });
    importsApi.validate(inp)
      .then((d) => { if (alive) setState({ data: d as unknown as Validation, loading: false }); })
      .catch((e) => { if (alive) setState({ err: e, loading: false }); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deps, n]);
  const run = useAction(async () => { const inp = input(); if (!inp) throw new Error("Nothing to import"); return importsApi.create(inp); }, {
    onSuccess: (r) => onImported(r.id), error: "Couldn't start the import",
  });

  const v = state.data;
  const c = v?.counts;
  type Fact = { id: string; n: number; label: string; tone: "fg" | "accent" | "warn" | "danger" | "muted"; rows?: { row: number; email: string | null; note: string }[] };
  const allFacts: Fact[] = v ? [
    { id: "rows", n: v.total, label: "rows", tone: "fg" },
    { id: "valid", n: v.valid, label: "valid", tone: "accent" },
    { id: "dup", n: c?.duplicates ?? v.duplicates, label: "duplicates in file (last row wins)", tone: "muted" },
    { id: "invalid", n: c?.invalid ?? v.invalid.length, label: "invalid syntax", tone: "danger", rows: v.invalid.map((r) => ({ row: r.row, email: r.email, note: r.reason })) },
    { id: "sup", n: c?.suppressed ?? v.suppressed.length, label: "already suppressed", tone: "warn", rows: v.suppressed.map((r) => ({ row: r.row, email: r.email, note: r.origin })) },
    { id: "role", n: c?.role ?? v.role.length, label: "role addresses", tone: "warn", rows: v.role.map((r) => ({ row: r.row, email: r.email, note: "role address" })) },
    { id: "typo", n: c?.typos ?? v.typos.length, label: "possible typo", tone: "warn", rows: v.typos.map((r) => ({ row: r.row, email: r.email, note: `did you mean ${r.suggestion}?` })) },
  ] : [];
  const facts = allFacts.filter((f) => f.id === "rows" || f.id === "valid" || f.n > 0);
  const toneColor = { fg: "var(--fg)", accent: "var(--accent)", warn: "var(--warn)", danger: "var(--danger)", muted: "var(--muted)" };
  const expanded = facts.find((f) => f.id === open);

  return (
    <div>
      {state.loading ? (
        <div className="grid gap-2" aria-busy="true" aria-label="Checking the file"><Skeleton h={14} w="80%" /><Skeleton h={12} w="40%" /></div>
      ) : state.err ? (
        <ErrorState ghost={false} title="Couldn't check this file" error={state.err} onRetry={() => setN((x) => x + 1)} />
      ) : v ? (
        <>
          <p className="text-[13px] leading-[24px] flex flex-wrap gap-x-1">
            {facts.map((f, i) => (
              <span key={f.id} className="inline-flex items-center">
                {i > 0 && <span className="text-faint mr-1">·</span>}
                {f.rows?.length ? (
                  <button type="button" className="inline-flex items-center gap-1 rounded-[6px] px-1 -mx-1 hover:bg-hover transition-colors" aria-expanded={open === f.id} onClick={() => setOpen(open === f.id ? null : f.id)} style={{ background: open === f.id ? "var(--active)" : undefined }}>
                    <Num style={{ color: toneColor[f.tone] }}>{fmtInt(f.n)}</Num><span className="text-fg-2">{f.label}</span>
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1"><Num style={{ color: toneColor[f.tone] }}>{fmtInt(f.n)}</Num><span className="text-fg-2">{f.label}</span></span>
                )}
              </span>
            ))}
          </p>
          {c && <p className="text-[12px] text-muted mt-1"><Num>{fmtInt(c.new)}</Num> new · <Num>{fmtInt(c.existing)}</Num> already contacts{c.existing_unsubscribed > 0 && <> (<Num>{fmtInt(c.existing_unsubscribed)}</Num> unsubscribed, kept that way)</>}</p>}
          {expanded?.rows && (
            <div className="mt-3 border-t border-line max-h-[240px] overflow-y-auto thin-scroll pop-in">
              {expanded.rows.slice(0, 200).map((r, i) => (
                <div key={i} className="grid grid-cols-[56px_minmax(0,1fr)_minmax(0,1fr)] gap-3 items-center min-h-[34px] border-b border-line text-[12.5px]">
                  <Num className="text-faint">row {r.row}</Num>
                  <span className="truncate text-fg">{r.email ?? <span className="text-faint">empty</span>}</span>
                  <span className="truncate text-muted">{r.note}</span>
                </div>
              ))}
              {expanded.rows.length < expanded.n && <p className="text-[12px] text-faint py-2">Showing the first <Num>{expanded.rows.length}</Num>.</p>}
            </div>
          )}
          {(c?.suppressed ?? v.suppressed.length) > 0 && <p className="text-[12px] text-muted mt-3">Suppressed addresses are imported as contacts but never receive mail.</p>}
        </>
      ) : null}
      <div className="flex items-center gap-3 mt-5">
        <Button variant="accent" disabled={!v || v.valid === 0} busy={run.busy} onClick={() => void run.run()}>
          {v ? <>Import <Num>{fmtInt(v.valid)}</Num> {v.valid === 1 ? "contact" : "contacts"}</> : "Import"}
        </Button>
        {v && v.valid < rows && <span className="text-[12px] text-faint">Invalid rows are skipped and listed in the report. A later duplicate of an address in the file updates the earlier row (the last one wins).</span>}
      </div>
    </div>
  );
}

/* ---------- 5. progress + report ---------- */

function ProgressStep({ id, segmentId, onStartOver }: { id: string; segmentId: string | null; onStartOver: () => void }) {
  const [poll, setPoll] = useState(1500);
  const imp = useApi<ImportX>(importsApi.getPath(id), poll);
  const d = imp.data;
  const terminal = d?.status === "completed" || d?.status === "failed";
  useEffect(() => { setPoll(terminal ? 0 : 1500); }, [terminal]);
  const retry = useAction(() => importsApi.retry(id), { success: "Import resumed", onSuccess: () => { setPoll(1500); imp.reload(); } });

  if (imp.loading) return <div className="grid gap-3" aria-busy="true"><Skeleton h={4} /><Skeleton w={120} h={12} /></div>;
  if (imp.notFound) return <Callout tone="neutral" title="That import doesn't exist" actions={<Button size="sm" onClick={onStartOver}>Start over</Button>}>It may have been from another deployment.</Callout>;
  if (!d) return <ErrorState ghost={false} title="Couldn't load the import" error={imp.err} onRetry={imp.reload} />;

  const k = d.counts;
  const done = k.created + k.updated + k.skipped + k.failed;
  const errs = d.errors ?? [];
  const downloadErrors = (name: string) => downloadText(name, toCsv(["row", "email", "reason"], errs.map((e) => [e.row, e.email ?? "", e.reason])));
  const contactsLink = segmentId ? `/audience/segments/${segmentId}` : "/audience";

  return (
    <div className="grid gap-5">
      <div>
        <div className="flex items-baseline justify-between gap-3 mb-2">
          <span className="text-[13px] text-fg-2">
            {d.status === "queued" && <>Waiting for the next cron tick (up to <Num>1</Num> min)</>}
            {d.status === "in_progress" && "Importing…"}
            {d.status === "completed" && (k.failed > 0 ? "Finished with some failures" : "Finished")}
            {d.status === "failed" && "Stopped"}
            {d.filename && <span className="text-faint"> · {d.filename}</span>}
          </span>
          <span className="mono text-[13px] text-fg">{fmtInt(done)} <span className="text-faint">/ {fmtInt(k.total)}</span></span>
        </div>
        <Progress value={done} max={Math.max(1, k.total)} live={d.status === "in_progress"} tone={d.status === "failed" ? "danger" : "accent"} label="Import progress" />
        {imp.err && <p className="text-[12px] text-warn mt-2 inline-flex items-center gap-1"><ArrowClockwise size={12} />Lost connection · retrying</p>}
        {!terminal && <p className="text-[12px] text-faint mt-2">You can leave this page. The import keeps going on the server.</p>}
      </div>

      {d.status === "failed" && (
        <Callout
          tone="danger" title={<>Import stopped at row <Num>{fmtInt(d.cursor ?? done)}</Num> of <Num>{fmtInt(k.total)}</Num>{d.failure_reason ? `: ${d.failure_reason}` : "."}</>}
          actions={
            <>
              <Button size="sm" busy={retry.busy} onClick={() => void retry.run()} icon={<ArrowClockwise size={13} />}>Retry from row <Num>{fmtInt(d.cursor ?? done)}</Num></Button>
              {errs.length > 0 && <Button size="sm" variant="ghost" icon={<DownloadSimple size={13} />} onClick={() => downloadErrors(`import-${id.slice(0, 8)}-errors.csv`)}>Error rows</Button>}
              <Button size="sm" variant="ghost" onClick={onStartOver}>Start over</Button>
            </>
          }
        >
          Rows before the stop were kept: <Num>{fmtInt(k.created)}</Num> created, <Num>{fmtInt(k.updated)}</Num> updated.
        </Callout>
      )}

      {d.status === "completed" && (
        <div className="max-w-[560px]">
          <KV k="Created" v={fmtInt(k.created)} mono />
          <KV k="Updated" v={fmtInt(k.updated)} mono />
          <KV k="Skipped" v={fmtInt(k.skipped)} mono />
          <KV k="Failed" v={<span style={{ color: k.failed ? "var(--danger)" : undefined }}>{fmtInt(k.failed)}</span>} mono />
          {k.failed > 0 && errs.length > 0 && (
            <div className="mt-4">
              <div className="eyebrow mb-1">First errors</div>
              {errs.slice(0, 5).map((e, i) => (
                <div key={i} className="grid grid-cols-[64px_minmax(0,1fr)_minmax(0,1.2fr)] gap-3 items-center min-h-[32px] border-b border-line text-[12.5px]">
                  <Num className="text-faint">row {e.row}</Num>
                  <span className="truncate text-fg">{e.email ?? <span className="text-faint">empty</span>}</span>
                  <span className="truncate text-danger">{e.reason}</span>
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 mt-5">
            <Button variant="primary" icon={<ArrowRight size={14} />} onClick={() => navigate(contactsLink)}>View contacts</Button>
            {errs.length > 0 && <Button icon={<DownloadSimple size={14} />} onClick={() => downloadErrors(`import-${id.slice(0, 8)}-skipped.csv`)}>Download skipped rows (CSV)</Button>}
            <Button variant="ghost" onClick={() => { onStartOver(); toast.info("Ready for another file"); }}>Import another</Button>
          </div>
        </div>
      )}
      {d.status !== "completed" && d.status !== "failed" && <a href={href(contactsLink)} className="link-muted text-[12.5px]">Go to contacts</a>}
    </div>
  );
}
