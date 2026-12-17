import { useEffect, useState } from "react";
import { ArrowRight, ArrowUpRight, Funnel, PencilSimple, Trash } from "@phosphor-icons/react";
import {
  Button, CodeBlock, DataTable, Empty, ErrorState, Field, Input, Modal, NotFound, Num, PageHeader, Segmented, Skeleton, Textarea, Time, fmtInt, fmtRate, useAction, type Col,
} from "../../ui";
import { propertiesApi, segmentsApi, topicsApi, useApi, type ContactProperty, type List, type Segment, type Topic, type TopicInput } from "../../api";
import { href, navigate } from "../../router";
import { ContactsTable } from "./ContactsTable";
import { FilterBuilder, draftFrom, describeFilter, emptyDraft, toFilter, type FilterDraft } from "./FilterBuilder";
import { ApiButton } from "./shared";

/* Segments, Topics and Properties tabs, plus the segment detail view (#/audience/segments/:id). */

type SegmentRow = Segment & { subscribed_count?: number; broadcasts_count?: number };
type TopicRow = Topic & { subscribers?: number };
type PropertyRow = ContactProperty & { used_in?: number };

const origin = () => window.location.origin;

/* ---------- Segments ---------- */

export function SegmentsTab({ creating, onCreateDone }: { creating: boolean; onCreateDone: () => void }) {
  const list = useApi<List<SegmentRow>>(segmentsApi.listPath(), 60000);
  const cols: Col<SegmentRow>[] = [
    { id: "name", head: "Name", w: "minmax(180px, 2fr)", sort: (r) => r.name.toLowerCase(), cell: (r) => (
      <span className="flex items-center gap-2 min-w-0">
        <span className="truncate text-[13px] font-medium text-fg">{r.name}</span>
        {r.dynamic && r.filter && <span className="shrink-0 inline-flex items-center gap-1 text-[11.5px] text-muted" title={describeFilter(r.filter)}><Funnel size={11} />Filter</span>}
      </span>
    ) },
    { id: "contacts", head: "Contacts", w: "96px", right: true, sort: (r) => r.contacts_count ?? 0, cell: (r) => <Num className="text-[12.5px] text-fg-2">{fmtInt(r.contacts_count ?? 0)}</Num> },
    { id: "sub", head: "Subscribed", w: "104px", right: true, hideBelow: "md", sort: (r) => (r.contacts_count ? (r.subscribed_count ?? 0) / r.contacts_count : 0), cell: (r) => <Num className="text-[12.5px] text-muted">{fmtRate(r.subscribed_count ?? 0, r.contacts_count ?? 0)}</Num> },
    { id: "used", head: "Used by", w: "120px", right: true, hideBelow: "lg", cell: (r) => (r.broadcasts_count ? <span className="text-[12.5px] text-fg-2"><Num>{r.broadcasts_count}</Num> {r.broadcasts_count === 1 ? "broadcast" : "broadcasts"}</span> : <span className="text-faint">—</span>) },
    { id: "created", head: "Created", w: "96px", right: true, hideBelow: "md", sort: (r) => r.created_at, cell: (r) => <Time value={r.created_at} className="text-[12px] text-muted" /> },
  ];
  return (
    <>
      <DataTable<SegmentRow>
        rows={list.data?.data} rowKey={(r) => r.id} columns={cols} loading={list.loading} error={list.err} onRetry={list.reload} errorTitle="Couldn't load segments" noun="segment"
        rowHref={(r) => `/audience/segments/${r.id}`} rowLabel={(r) => `Open segment ${r.name}`}
        empty={<Empty title="No segments yet" description="A segment is the list a broadcast goes to. Import a CSV into one, or build it from a filter such as email ends with @example.com." action={<Button variant="primary" onClick={() => navigate("/audience/segments?new=1")}>New segment</Button>} />}
        sparse={{ link: <a className="link" href={href("/audience/import")}>Import contacts into a segment <ArrowRight size={12} /></a> }}
      />
      <SegmentModal open={creating} onClose={onCreateDone} onSaved={(id) => { list.reload(); if (id) navigate(`/audience/segments/${id}`); }} />
    </>
  );
}

/** Create a segment (by hand or by filter), or edit a filter segment's name and rules. */
function SegmentModal({ open, onClose, segment, onSaved }: { open: boolean; onClose: () => void; segment?: SegmentRow | null; onSaved: (id: string | null) => void }) {
  const [name, setName] = useState("");
  const [byFilter, setByFilter] = useState(false);
  const [draft, setDraft] = useState<FilterDraft>(emptyDraft);
  useEffect(() => {
    if (!open) return;
    setName(segment?.name ?? "");
    setByFilter(!!segment?.filter);
    setDraft(draftFrom(segment?.filter));
  }, [open, segment]);
  const filter = byFilter ? toFilter(draft) : null;
  const ready = !!name.trim() && (!byFilter || !!filter);
  const save = useAction(async () => {
    if (segment) { await segmentsApi.update(segment.id, { name: name.trim(), filter }); return segment.id; }
    return (await segmentsApi.create({ name: name.trim(), ...(filter ? { filter } : {}) })).id;
  }, { success: segment ? "Segment saved" : undefined, toastOnError: false, onSuccess: (id) => { onClose(); onSaved(id ?? null); } });
  const submit = () => { if (ready && !save.busy) void save.run(); };
  return (
    <Modal
      open={open} onClose={onClose} width={byFilter ? 680 : 480} title={segment ? "Edit segment" : "New segment"}
      sub={byFilter ? "Members are every contact that matches the rules, now and as contacts change." : "Group contacts for a broadcast. Add them by import or the bulk bar."}
      footer={<><Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button><Button variant="primary" busy={save.busy} disabled={!ready} onClick={submit}>{segment ? "Save" : "Create segment"}</Button></>}
    >
      <form className="grid gap-4 grid-cols-[minmax(0,1fr)]" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field label="Name" htmlFor="sg-name" error={save.field === "name" ? save.error : null}>
          <Input id="sg-name" autoFocus value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="Waitlist · December" invalid={save.field === "name"} />
        </Field>
        {!segment && (
          <Field label="Members" hint={byFilter ? "A filter segment can't be edited by hand: add or remove people by changing the rules." : "You choose who is in it."}>
            <Segmented label="How members are chosen" value={byFilter ? "filter" : "manual"} onChange={(v) => setByFilter(v === "filter")} options={[{ id: "manual", label: "Added by hand" }, { id: "filter", label: "By filter" }]} />
          </Field>
        )}
        {byFilter && <FilterBuilder value={draft} onChange={setDraft} />}
        {save.error && save.field !== "name" && <p className="field-error">{save.error}</p>}
      </form>
    </Modal>
  );
}

function NameModal({ open, onClose, title, sub, cta, placeholder, initial = "", onSubmit, onDone }: {
  open: boolean; onClose: () => void; title: string; sub?: string; cta: string; placeholder?: string; initial?: string;
  onSubmit: (name: string) => Promise<string | void>; onDone?: (id: string | void) => void;
}) {
  const [name, setName] = useState(initial);
  useEffect(() => { if (open) setName(initial); }, [open, initial]);
  const save = useAction(onSubmit, { toastOnError: false, onSuccess: (id) => { onClose(); onDone?.(id); } });
  const submit = () => { if (name.trim() && !save.busy) void save.run(name.trim()); };
  return (
    <Modal open={open} onClose={onClose} title={title} sub={sub} footer={<><Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button><Button variant="primary" busy={save.busy} disabled={!name.trim()} onClick={submit}>{cta}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field label="Name" htmlFor="nm-name" error={save.error}>
          <Input id="nm-name" autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder={placeholder} invalid={!!save.error} />
        </Field>
      </form>
    </Modal>
  );
}

export function SegmentDetail({ id }: { id: string }) {
  const seg = useApi<SegmentRow>(segmentsApi.getPath(id));
  const [renaming, setRenaming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const remove = useAction(() => segmentsApi.remove(id), { success: "Segment deleted. Contacts were kept.", onSuccess: () => navigate("/audience/segments") });
  if (seg.loading) return <><PageHeader.Skeleton back /><div className="pad"><Skeleton h={32} w="50%" /></div></>;
  if (seg.notFound) return <NotFound noun="Segment" id={id} back={{ to: "/audience/segments", label: "Segments" }} />;
  if (!seg.data) return <><PageHeader title="Segment" back={{ to: "/audience/segments", label: "Segments" }} /><div className="pad"><ErrorState title="Couldn't load this segment" error={seg.err} onRetry={seg.reload} /></div></>;
  const s = seg.data;
  const dyn = s.dynamic && s.filter ? s.filter : null;
  return (
    <>
      <PageHeader
        back={{ to: "/audience/segments", label: "Segments" }} eyebrow={dyn ? "Segment · filter" : "Segment"} title={s.name}
        sub={<>{dyn && <><span className="text-fg-2">{describeFilter(dyn)}</span> · </>}<Num>{fmtInt(s.contacts_count ?? 0)}</Num> contacts · <Num>{fmtInt(s.subscribed_count ?? 0)}</Num> can receive broadcasts{s.broadcasts_count ? <> · used by <Num>{s.broadcasts_count}</Num> {s.broadcasts_count === 1 ? "broadcast" : "broadcasts"}</> : null}</>}
        actions={
          <>
            <ApiButton title="Segment API" calls={[
              { method: "GET", path: `/segments/${s.id}/contacts`, node: `const { data } = await resend.contacts.list({ segmentId: "${s.id}" });` },
              { method: "PATCH", path: `/segments/${s.id}`, body: dyn ? { name: s.name, filter: dyn } : { name: s.name } },
            ]} />
            {dyn ? (
              <Button icon={<Funnel size={14} />} onClick={() => setEditing(true)}>Edit filter</Button>
            ) : (
              <Button icon={<PencilSimple size={14} />} onClick={() => setRenaming(true)}>Rename</Button>
            )}
            <Button variant="danger" icon={<Trash size={14} />} onClick={() => setDeleting(true)}>Delete</Button>
            {!dyn && <Button variant="primary" to={`/audience/import?segment=${encodeURIComponent(s.id)}`}>Import CSV</Button>}
          </>
        }
      />
      <ContactsTable segmentId={s.id} showStats={false} onEditFilter={dyn ? () => setEditing(true) : undefined} />
      <SegmentModal open={editing} onClose={() => setEditing(false)} segment={s} onSaved={() => seg.reload()} />
      <NameModal open={renaming} onClose={() => setRenaming(false)} title="Rename segment" cta="Save" initial={s.name} onSubmit={async (name) => { await segmentsApi.rename(s.id, name); seg.reload(); }} />
      <Modal
        open={deleting} onClose={() => setDeleting(false)} title="Delete this segment?"
        sub="Contacts are kept. Broadcasts that are drafts or scheduled against it block the delete."
        footer={<><Button variant="ghost" kbd="Esc" onClick={() => setDeleting(false)}>Cancel</Button><Button variant="danger-solid" busy={remove.busy} onClick={() => void remove.run()}>Delete segment</Button></>}
      >
        <p className="text-[13px] text-fg-2"><span className="text-fg">{s.name}</span> has <Num>{fmtInt(s.contacts_count ?? 0)}</Num> members. They stay in your contacts and any other segments.</p>
      </Modal>
    </>
  );
}

/* ---------- Topics ---------- */

function TopicModal({ open, onClose, topic, onSaved }: { open: boolean; onClose: () => void; topic: TopicRow | null; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [def, setDef] = useState<"opt_in" | "opt_out">("opt_out");
  const [vis, setVis] = useState<"public" | "private">("public");
  useEffect(() => {
    if (!open) return;
    setName(topic?.name ?? ""); setDesc(topic?.description ?? ""); setDef(topic?.default_subscription ?? "opt_out"); setVis(topic?.visibility ?? "public");
  }, [open, topic]);
  const save = useAction(async () => {
    if (topic) await topicsApi.update(topic.id, { name: name.trim(), description: desc.trim() || null, visibility: vis });
    else await topicsApi.create({ name: name.trim(), description: desc.trim() || null, default_subscription: def, visibility: vis } satisfies TopicInput);
  }, { success: topic ? "Topic saved" : "Topic created", toastOnError: false, onSuccess: () => { onSaved(); onClose(); } });
  const remove = useAction(() => topicsApi.remove(topic!.id), { success: "Topic deleted", onSuccess: () => { onSaved(); onClose(); } });
  return (
    <Modal
      open={open} onClose={onClose} title={topic ? "Edit topic" : "New topic"}
      sub="Topics are what contacts can opt out of on the preference page, without leaving everything."
      footer={
        <>
          {topic && <Button variant="danger" className="mr-auto" busy={remove.busy} onClick={() => void remove.run()} icon={<Trash size={14} />}>Delete</Button>}
          <Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={save.busy} disabled={!name.trim()} onClick={() => void save.run()}>{topic ? "Save" : "Create topic"}</Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="Name" htmlFor="tp-name" error={save.field === "name" ? save.error : null}><Input id="tp-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Product updates" /></Field>
        <Field label="Description" htmlFor="tp-desc" optional hint="Shown under the name on the preference page."><Textarea id="tp-desc" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Roughly one email a month when something ships." className="!min-h-[64px]" /></Field>
        <Field label="Default" hint={topic ? "Fixed after creation (Resend semantics)." : def === "opt_out" ? "Everyone receives it until they opt out." : "Nobody receives it until they opt in."}>
          <Segmented label="Default subscription" value={def} onChange={setDef} options={[{ id: "opt_out", label: "Opt-out", disabled: !!topic }, { id: "opt_in", label: "Opt-in", disabled: !!topic }]} />
        </Field>
        <Field label="Visibility" hint={vis === "public" ? "Listed on the preference page." : "Hidden from the preference page; set through the API only."}>
          <Segmented label="Visibility" value={vis} onChange={setVis} options={[{ id: "public", label: "Public" }, { id: "private", label: "Private" }]} />
        </Field>
        {save.error && save.field !== "name" && <p className="field-error">{save.error}</p>}
      </div>
    </Modal>
  );
}

export function TopicsTab({ creating, onCreateDone }: { creating: boolean; onCreateDone: () => void }) {
  const list = useApi<List<TopicRow>>(topicsApi.listPath(), 60000);
  const preview = useApi<{ path: string; url: string }>("/settings/preference-page/preview");
  const [editing, setEditing] = useState<TopicRow | null>(null);
  const [frameKey, setFrameKey] = useState(0);
  const cols: Col<TopicRow>[] = [
    { id: "name", head: "Name", w: "minmax(160px, 2fr)", cell: (r) => <span className="min-w-0 block"><span className="block truncate text-[13px] font-medium text-fg">{r.name}</span>{r.description && <span className="block truncate text-[12px] text-muted">{r.description}</span>}</span> },
    { id: "def", head: "Default", w: "92px", cell: (r) => <span className="text-[12.5px] text-fg-2">{r.default_subscription === "opt_in" ? "Opt-in" : "Opt-out"}</span> },
    { id: "vis", head: "Visibility", w: "88px", hideBelow: "xl", cell: (r) => <span className={`text-[12.5px] ${r.visibility === "private" ? "text-faint" : "text-fg-2"}`}>{r.visibility === "private" ? "Private" : "Public"}</span> },
    { id: "subs", head: "Subscribers", w: "100px", right: true, cell: (r) => <Num className="text-[12.5px] text-fg-2">{fmtInt(r.subscribers ?? 0)}</Num> },
    { id: "created", head: "Created", w: "88px", right: true, hideBelow: "xl", cell: (r) => <Time value={r.created_at} className="text-[12px] text-muted" /> },
  ];
  const saved = () => { list.reload(); setFrameKey((k) => k + 1); };
  return (
    <div className="grid gap-y-8 xl:grid-cols-[7fr_5fr] xl:gap-x-2 min-w-0">
      <div className="min-w-0">
        <DataTable<TopicRow>
          rows={list.data?.data} rowKey={(r) => r.id} columns={cols} loading={list.loading} error={list.err} onRetry={list.reload} errorTitle="Couldn't load topics" noun="topic"
          onRowClick={(r) => setEditing(r)}
          empty={<Empty title="No topics yet" description="Without topics, the preference page offers one choice: unsubscribe from everything. Add a topic so people can keep the mail they want." action={<Button variant="primary" onClick={() => navigate("/audience/topics?new=1")}>New topic</Button>} />}
          sparse={false}
        />
      </div>
      <div className="pad xl:pl-0 min-w-0">
        <div className="flex items-center justify-between mb-3 gap-3">
          <h2 className="t-h2">Preference page</h2>
          <a href={href("/settings")} className="link text-[12.5px]">Customize page <ArrowRight size={12} /></a>
        </div>
        {preview.loading ? (
          <Skeleton h={480} className="w-full" style={{ borderRadius: 12 }} />
        ) : preview.data ? (
          <>
            <iframe
              key={frameKey} title="Preference page preview" src={preview.data.path} loading="lazy"
              className="block w-full h-[480px] rounded-[12px] border border-line bg-bg" sandbox="allow-same-origin"
            />
            <p className="text-[12px] text-faint mt-2">What a contact sees at <span className="mono">/u/…</span>, with sample data. Accent stays <span className="mono">#ff8f3f</span>.</p>
          </>
        ) : (
          <div>
            <p className="text-[13px] text-muted">The preview isn't available{preview.err?.message ? <>: <span className="mono text-[12px]">{preview.err.message}</span></> : "."}</p>
            <a href={href("/settings")} className="link text-[12.5px] mt-2">Check the public URL in Settings <ArrowUpRight size={12} /></a>
          </div>
        )}
      </div>
      <TopicModal open={creating || !!editing} topic={editing} onClose={() => { setEditing(null); onCreateDone(); }} onSaved={saved} />
    </div>
  );
}

/* ---------- Properties ---------- */

const KEY_RE = /^[A-Za-z0-9_]{1,50}$/;

function PropertyModal({ open, onClose, prop, onSaved }: { open: boolean; onClose: () => void; prop: PropertyRow | null; onSaved: () => void }) {
  const [key, setKey] = useState("");
  const [type, setType] = useState<"string" | "number">("string");
  const [fallback, setFallback] = useState("");
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!open) return;
    setKey(prop?.key ?? ""); setType(prop?.type ?? "string"); setFallback(prop?.fallback_value == null ? "" : String(prop.fallback_value)); setTouched(false);
  }, [open, prop]);
  const keyErr = !prop && touched && !KEY_RE.test(key) ? "Letters, digits and _ only, up to 50 characters." : null;
  const fbErr = type === "number" && fallback.trim() && !Number.isFinite(Number(fallback)) ? "Must be a number." : null;
  const fb = fallback.trim() === "" ? null : type === "number" ? Number(fallback) : fallback;
  const save = useAction(async () => {
    if (prop) await propertiesApi.update(prop.id, { fallback_value: fb });
    else await propertiesApi.create({ key, type, fallback_value: fb });
  }, { success: prop ? "Property saved" : "Property created", toastOnError: false, onSuccess: () => { onSaved(); onClose(); } });
  const remove = useAction(() => propertiesApi.remove(prop!.id), { success: "Property deleted", onSuccess: () => { onSaved(); onClose(); } });
  const submit = () => { setTouched(true); if ((!prop && !KEY_RE.test(key)) || fbErr) return; void save.run(); };
  return (
    <Modal
      open={open} onClose={onClose} title={prop ? <span className="mono">{prop.key}</span> : "New property"}
      sub={<>Use it in content as <span className="mono text-fg-2">{`{{{contact.${key || "key"}|fallback}}}`}</span>.</>}
      footer={
        <>
          {prop && <Button variant="danger" className="mr-auto" busy={remove.busy} onClick={() => void remove.run()} icon={<Trash size={14} />}>Delete</Button>}
          <Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={save.busy} onClick={submit}>{prop ? "Save" : "Create property"}</Button>
        </>
      }
    >
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {!prop && (
          <Field label="Key" htmlFor="pr-key" error={keyErr ?? (save.field === "key" ? save.error : null)} hint="Letters, digits and underscores. Cannot be renamed later.">
            <Input id="pr-key" autoFocus mono value={key} onChange={(e) => setKey(e.target.value)} onBlur={() => key && setTouched(true)} placeholder="company" invalid={!!keyErr} />
          </Field>
        )}
        <Field label="Type" hint={prop ? "Fixed after creation." : undefined}>
          <Segmented label="Type" value={type} onChange={setType} options={[{ id: "string", label: "String", disabled: !!prop }, { id: "number", label: "Number", disabled: !!prop }]} />
        </Field>
        <Field label="Fallback" htmlFor="pr-fb" optional error={fbErr} hint="Used when a contact has no value and the tag has no inline fallback.">
          <Input id="pr-fb" mono value={fallback} onChange={(e) => setFallback(e.target.value)} placeholder={type === "number" ? "0" : "there"} invalid={!!fbErr} />
        </Field>
        {save.error && save.field !== "key" && <p className="field-error">{save.error}</p>}
      </form>
    </Modal>
  );
}

export function PropertiesTab({ creating, onCreateDone }: { creating: boolean; onCreateDone: () => void }) {
  const list = useApi<List<PropertyRow>>(propertiesApi.listPath(), 60000);
  const [editing, setEditing] = useState<PropertyRow | null>(null);
  const cols: Col<PropertyRow>[] = [
    { id: "key", head: "Key", w: "minmax(160px, 1.6fr)", cell: (r) => <span className="mono text-[12.5px] text-fg truncate block">{r.key}</span> },
    { id: "type", head: "Type", w: "88px", cell: (r) => <span className="text-[12.5px] text-fg-2">{r.type}</span> },
    { id: "fb", head: "Fallback", w: "minmax(0, 1fr)", hideBelow: "md", cell: (r) => (r.fallback_value == null || r.fallback_value === "" ? <span className="text-faint">none</span> : <span className="mono text-[12.5px] text-fg-2 truncate block">{String(r.fallback_value)}</span>) },
    { id: "used", head: "Used in", w: "96px", right: true, hideBelow: "lg", cell: (r) => <Num className="text-[12.5px] text-muted">{fmtInt(r.used_in ?? 0)}</Num> },
    { id: "created", head: "Created", w: "96px", right: true, hideBelow: "md", cell: (r) => <Time value={r.created_at} className="text-[12px] text-muted" /> },
  ];
  return (
    <>
      <DataTable<PropertyRow>
        rows={list.data?.data} rowKey={(r) => r.id} columns={cols} loading={list.loading} error={list.err} onRetry={list.reload} errorTitle="Couldn't load properties" noun="property"
        onRowClick={(r) => setEditing(r)}
        empty={
          <Empty
            title="No properties yet"
            description={<>Properties hold per-contact data like a company or plan, for merge tags such as <span className="mono text-fg-2">{"{{{contact.company|your team}}}"}</span>.</>}
            action={<Button variant="primary" onClick={() => navigate("/audience/properties?new=1")}>New property</Button>}
            code={<CodeBlock lang="bash" code={`curl -X POST ${origin()}/contact-properties \\\n  -H "Authorization: Bearer $ORANGEPOST_API_KEY" \\\n  -H 'Content-Type: application/json' \\\n  -d '{"key":"company","type":"string","fallback_value":"your team"}'`} />}
          />
        }
        sparse={{ text: <>That's all <Num>{list.data?.data.length ?? 0}</Num> {(list.data?.data.length ?? 0) === 1 ? "property" : "properties"}.</> }}
      />
      <PropertyModal open={creating || !!editing} prop={editing} onClose={() => { setEditing(null); onCreateDone(); }} onSaved={list.reload} />
    </>
  );
}

/** Tab counts for the header (lightweight: lengths of the default lists). */
export function useTabCounts() {
  const segs = useApi<List<Segment>>(segmentsApi.listPath(), 60000);
  const topics = useApi<List<Topic>>(topicsApi.listPath(), 60000);
  const props = useApi<List<ContactProperty>>(propertiesApi.listPath(), 60000);
  const stats = useApi<{ all: number }>("/contacts/stats", 60000);
  return {
    contacts: stats.data?.all ?? null,
    segments: segs.data ? segs.data.data.length : null,
    topics: topics.data ? topics.data.data.length : null,
    properties: props.data ? props.data.data.length : null,
  };
}

