import { useMemo, useState, type ReactNode } from "react";
import { ArrowUpRight, DotsThree, PencilSimple, Prohibit, Trash, UserMinus, UserPlus, Copy } from "@phosphor-icons/react";
import {
  Chip, Combobox, Drawer, ErrorState, Input, Menu, MetaGrid, NotFound, PageHeader, Section, Skeleton, StatusChip, Time, Toggle, TypedConfirm, toast, useAction, type MenuItem,
} from "../../ui";
import {
  contactsApi, emailsApi, propertiesApi, segmentsApi, suppressionsApi, useApi,
  type Contact, type ContactProperty, type ContactTopic, type EmailList, type List, type Segment,
} from "../../api";
import { href, navigate } from "../../router";
import { ApiButton, contactStatus, fullName, Monogram, suppressedOrigin } from "./shared";
import { statusDef } from "../Status";

/* Contact quick view (drawer, `?drawer=contact:<id>`) and the full page (`#/contacts/:id`) share these sections. */

const tag = (k: string) => <span className="mono normal-case tracking-normal text-[11.5px]">{`{{{contact.${k}}}}`}</span>;

function statusTone(c: Contact) {
  const s = contactStatus(c);
  if (s.status === "subscribed") return { tone: "accent" as const, label: "Subscribed" };
  if (s.status === "bounced") return { tone: "danger" as const, label: "Bounced" };
  if (s.status === "complained") return { tone: "danger" as const, label: "Complained" };
  if (s.status === "suppressed") return { tone: "faint" as const, label: "Suppressed" };
  return { tone: "faint" as const, label: "Unsubscribed" };
}

function useContactActions(c: Contact | undefined, reload: () => void, onDeleted: () => void) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const toggleSub = useAction(() => contactsApi.update(c!.id, { unsubscribed: !c!.unsubscribed }), {
    success: () => (c?.unsubscribed ? "Resubscribed to broadcasts" : "Unsubscribed from broadcasts"), onSuccess: reload,
  });
  const suppress = useAction(() => suppressionsApi.add(c!.email), { success: "Added to suppressions", onSuccess: reload });
  const unsuppress = useAction(() => suppressionsApi.remove(c!.email), { success: "Removed from suppressions", onSuccess: reload });
  const remove = useAction(() => contactsApi.remove(c!.id), { success: "Contact deleted", onSuccess: () => { setConfirmDelete(false); onDeleted(); } });
  const sup = c ? suppressedOrigin(c) : null;
  const items: MenuItem[] = c ? [
    { label: "Copy ID", icon: <Copy size={13} />, onSelect: () => { void navigator.clipboard?.writeText(c.id); toast("ID copied"); } },
    c.unsubscribed
      ? { label: "Resubscribe", icon: <UserPlus size={13} />, onSelect: () => void toggleSub.run() }
      : { label: "Unsubscribe", icon: <UserMinus size={13} />, onSelect: () => void toggleSub.run() },
    sup
      ? { label: "Remove suppression", icon: <Prohibit size={13} />, onSelect: () => void unsuppress.run(), disabled: sup === "complaint", hint: sup === "complaint" ? "in Suppressions" : undefined }
      : { label: "Suppress", icon: <Prohibit size={13} />, onSelect: () => void suppress.run() },
    { label: "Delete", icon: <Trash size={13} />, danger: true, separator: true, onSelect: () => setConfirmDelete(true) },
  ] : [];
  const dialog = c && (
    <TypedConfirm
      open={confirmDelete} onClose={() => setConfirmDelete(false)} onConfirm={() => void remove.run()} busy={remove.busy}
      phrase="DELETE CONTACT" title="Delete this contact?" confirmLabel="Delete contact"
      body={<>Removes <span className="text-fg">{c.email}</span> from every segment and topic. Sent emails and suppressions are kept.</>}
    />
  );
  return { items, dialog };
}

/* ---------- sections ---------- */

function MetaSection({ c, drawer }: { c: Contact; drawer?: boolean }) {
  return (
    <MetaGrid
      drawer={drawer}
      items={[
        { key: "email", label: tag("email"), value: c.email, span: true },
        { key: "first", label: tag("first_name"), value: c.first_name || null },
        { key: "last", label: tag("last_name"), value: c.last_name || null },
        { key: "id", label: "ID", value: c.id, mono: true, copy: c.id },
        { key: "added", label: "Added", value: <Time value={c.created_at} /> },
        ...(c.priority != null ? [{ key: "pri", label: "Priority", value: c.priority, mono: true }] : []),
        ...(c.tier ? [{ key: "tier", label: "Tier", value: c.tier }] : []),
      ]}
    />
  );
}

function SegmentsSection({ c, reload }: { c: Contact; reload: () => void }) {
  const all = useApi<List<Segment>>(segmentsApi.listPath());
  const mine = c.segments ?? [];
  const add = useAction((sid: string) => contactsApi.addToSegment(c.id, sid), { success: "Added to segment", onSuccess: reload });
  const drop = useAction((sid: string) => contactsApi.removeFromSegment(c.id, sid), { success: "Removed from segment", onSuccess: reload });
  const options = (all.data?.data ?? []).filter((s) => !mine.some((m) => m.id === s.id)).map((s) => ({ value: s.id, label: s.name, meta: s.contacts_count?.toLocaleString("en-US") }));
  return (
    <div className="flex flex-wrap items-center gap-1">
      {mine.length === 0 && <span className="text-[13px] text-muted mr-2">In no segment, so no broadcast can reach this contact.</span>}
      {mine.map((s) => <Chip key={s.id} onRemove={() => void drop.run(s.id)}><a href={href(`/audience/segments/${s.id}`)} className="hover:text-fg transition-colors">{s.name}</a></Chip>)}
      <Combobox label="Add to segment" placeholder="+ Add" value={null} options={options} onChange={(v) => void add.run(v)} width={280} empty={all.loading ? "Loading…" : "No other segments."} />
    </div>
  );
}

function TopicsSection({ c }: { c: Contact }) {
  const topics = useApi<List<ContactTopic>>(contactsApi.topicsPath(c.id));
  const save = useAction((id: string, sub: "opt_in" | "opt_out") => contactsApi.updateTopics(c.id, [{ id, subscription: sub }]), {
    onSuccess: () => topics.reload(),
  });
  if (topics.loading) return <div className="grid gap-2">{[0, 1].map((i) => <Skeleton key={i} h={36} i={i} />)}</div>;
  if (topics.err) return <ErrorState ghost={false} title="Couldn't load topics" error={topics.err} onRetry={topics.reload} />;
  const list = topics.data?.data ?? [];
  if (!list.length) return <p className="text-[13px] text-muted">No topics yet. <a className="link" href={href("/audience/topics")}>Create one <ArrowUpRight size={12} /></a></p>;
  return (
    <div className="divide-y divide-[var(--line)]">
      {list.map((t) => (
        <div key={t.id} className="flex items-center gap-4 py-[10px]">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] text-fg truncate">{t.name}</div>
            {t.description && <div className="text-[12px] text-muted truncate">{t.description}</div>}
          </div>
          <Toggle
            checked={t.subscription === "opt_in"} label={`Subscribed to ${t.name}`}
            onChange={(v) => {
              topics.mutate((d) => d && { ...d, data: d.data.map((x) => (x.id === t.id ? { ...x, subscription: v ? "opt_in" : "opt_out" } : x)) });
              void save.run(t.id, v ? "opt_in" : "opt_out");
            }}
          />
        </div>
      ))}
    </div>
  );
}

function PropertyValueRow({ k, value, type, fallback, onSave }: { k: string; value: string | number | null; type: "string" | "number"; fallback: string | number | null | undefined; onSave: (v: string | number | null) => Promise<unknown> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const start = () => { setDraft(value == null ? "" : String(value)); setErr(null); setEditing(true); };
  const commit = async () => {
    const t = draft.trim();
    if (type === "number" && t && !Number.isFinite(Number(t))) { setErr("Must be a number"); return; }
    const next = t === "" ? null : type === "number" ? Number(t) : t;
    if (next === value) { setEditing(false); return; }
    await onSave(next);
    setEditing(false);
  };
  return (
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-3 min-h-[40px] border-b border-line">
      <span className="mono text-[12.5px] text-fg-2 truncate" title={type}>{k}</span>
      {editing ? (
        <div className="py-1">
          <Input
            autoFocus mono={type === "number"} value={draft} invalid={!!err} className="!h-[28px]"
            onChange={(e) => setDraft(e.target.value)} onBlur={() => void commit()}
            onKeyDown={(e) => { if (e.key === "Enter") void commit(); if (e.key === "Escape") { e.stopPropagation(); setEditing(false); } }}
          />
          {err && <p className="field-error">{err}</p>}
        </div>
      ) : (
        <button type="button" onClick={start} className="group flex items-center gap-2 min-w-0 text-left h-[32px] rounded-[6px] px-2 -mx-2 hover:bg-hover transition-colors">
          {value == null || value === ""
            ? <span className="text-faint text-[13px] truncate">{fallback != null ? <>fallback <span className="mono">{String(fallback)}</span></> : "Empty"}</span>
            : <span className={`text-[13px] text-fg truncate ${type === "number" ? "mono" : ""}`}>{String(value)}</span>}
          <PencilSimple size={12} className="text-faint opacity-0 group-hover:opacity-100 transition-opacity flex-none ml-auto" />
        </button>
      )}
    </div>
  );
}

function PropertiesSection({ c, reload }: { c: Contact; reload: () => void }) {
  const defs = useApi<List<ContactProperty>>(propertiesApi.listPath());
  const save = useAction((key: string, v: string | number | null) => contactsApi.update(c.id, { properties: { [key]: v } }), { success: "Saved", onSuccess: reload });
  const rows = useMemo(() => {
    const map = new Map<string, { value: string | number | null; type: "string" | "number"; fallback?: string | number | null }>();
    for (const d of defs.data?.data ?? []) map.set(d.key, { value: null, type: d.type, fallback: d.fallback_value });
    for (const [k, v] of Object.entries(c.properties ?? {})) map.set(k, { ...map.get(k), value: v.value, type: v.type });
    return [...map.entries()];
  }, [defs.data, c.properties]);
  if (defs.loading && !c.properties) return <Skeleton h={40} />;
  if (!rows.length) return <p className="text-[13px] text-muted">No properties defined. <a className="link" href={href("/audience/properties")}>Add one <ArrowUpRight size={12} /></a></p>;
  return <div className="border-t border-line">{rows.map(([k, v]) => <PropertyValueRow key={k} k={k} value={v.value} type={v.type} fallback={v.fallback} onSave={(nv) => save.run(k, nv)} />)}</div>;
}

interface ActivityItem { at: string; label: ReactNode; sub?: ReactNode; tone: "accent" | "danger" | "neutral" | "faint"; to?: string }

function ActivitySection({ c }: { c: Contact }) {
  const emails = useApi<EmailList>(emailsApi.listPath({ q: c.email, limit: 10 }));
  const items = useMemo<ActivityItem[]>(() => {
    const out: ActivityItem[] = [{ at: c.created_at, label: "Added to contacts", tone: "neutral" }];
    for (const e of emails.data?.data ?? []) {
      if (!e.to?.some((t) => t.toLowerCase() === c.email.toLowerCase())) continue;
      const bad = ["bounced", "complained", "failed"].includes(e.status);
      out.push({ at: e.sent_at ?? e.created_at, label: statusDef(e.status).label, sub: e.subject || "(no subject)", tone: bad ? "danger" : "accent", to: `/emails/${e.id}` });
    }
    return out.sort((a, b) => (a.at < b.at ? 1 : -1));
  }, [emails.data, c]);
  return (
    <div>
      {c.unsubscribed && (
        <div className="relative pl-6 pb-4">
          <span className="absolute left-0 top-[5px] h-[9px] w-[9px] rounded-full" style={{ boxShadow: "inset 0 0 0 1.5px var(--faint)" }} />
          <div className="text-[13px] text-fg-2">Unsubscribed from broadcasts</div>
          <div className="text-[12px] text-faint">Kept on every future import. Only you or the contact can resubscribe.</div>
        </div>
      )}
      {items.map((it, i) => (
        <div key={i} className="relative pl-6 pb-4">
          {i < items.length - 1 && <span className="timeline-line" />}
          <span className="absolute left-0 top-[5px] h-[9px] w-[9px] rounded-full" style={{ background: it.tone === "accent" ? "var(--accent)" : it.tone === "danger" ? "var(--danger)" : "var(--ghost)" }} />
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[13px] text-fg-2 min-w-0">{it.label}</span>
            <Time value={it.at} className="text-[11.5px] text-faint ml-auto flex-none" />
          </div>
          {it.sub && (it.to
            ? <a href={href(it.to)} className="link-muted text-[12.5px] truncate block">{it.sub}</a>
            : <div className="text-[12.5px] text-muted truncate">{it.sub}</div>)}
        </div>
      ))}
      {emails.loading && <Skeleton h={28} w="70%" />}
      {!emails.loading && !emails.err && items.length === 1 && <p className="text-[12px] text-faint pl-6">No emails sent to this address yet.</p>}
    </div>
  );
}

function Sub({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="mt-8 first:mt-0">
      <div className="flex items-center justify-between mb-3"><h3 className="t-h2">{title}</h3>{action}</div>
      {children}
    </section>
  );
}

/* ---------- drawer ---------- */

export function ContactDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged?: () => void }) {
  const q = useApi<Contact>(id ? contactsApi.getPath(id) : null);
  const c = q.data;
  const reload = () => { q.reload(); onChanged?.(); };
  const { items, dialog } = useContactActions(c, reload, () => { onClose(); onChanged?.(); });
  const st = c ? statusTone(c) : null;
  return (
    <>
      <Drawer
        open={!!id} onClose={onClose} label="Contact"
        tile={c ? <Monogram email={c.email} size={28} /> : <Skeleton w={28} h={28} style={{ borderRadius: 999 }} />}
        title={c ? c.email : q.loading ? <Skeleton w={180} h={14} /> : "Contact"}
        sub={c ? fullName(c) || undefined : undefined}
        actions={c && (
          <>
            {st && <StatusChip tone={st.tone === "faint" ? "neutral" : st.tone}>{st.label}</StatusChip>}
            <a href={href(`/contacts/${c.id}`)} className="icon-btn" aria-label="Open full page" title="Open full page"><ArrowUpRight size={14} /></a>
            <Menu label="Contact actions" triggerClass="icon-btn" align="right" width={200} trigger={<DotsThree size={16} weight="bold" />} items={items} />
          </>
        )}
      >
        {q.loading && <div className="grid gap-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} h={i === 0 ? 72 : 40} i={i} />)}</div>}
        {q.notFound && <p className="text-[13px] text-muted">This contact no longer exists. It may have been deleted.</p>}
        {q.err && !q.notFound && <ErrorState ghost={false} title="Couldn't load this contact" error={q.err} onRetry={q.reload} />}
        {c && (
          <div className="grid">
            <Sub title="Details"><MetaSection c={c} drawer /></Sub>
            <Sub title="Segments"><SegmentsSection c={c} reload={reload} /></Sub>
            <Sub title="Topics"><TopicsSection c={c} /></Sub>
            <Sub title="Properties"><PropertiesSection c={c} reload={reload} /></Sub>
            <Sub title="Activity"><ActivitySection c={c} /></Sub>
          </div>
        )}
      </Drawer>
      {dialog}
    </>
  );
}

/* ---------- full page ---------- */

export function ContactPage({ id }: { id: string }) {
  const q = useApi<Contact>(contactsApi.getPath(id));
  const c = q.data;
  const { items, dialog } = useContactActions(c, q.reload, () => navigate("/audience"));
  if (q.loading) {
    return (
      <>
        <PageHeader.Skeleton back tile />
        <div className="pad grid gap-6 lg:grid-cols-[7fr_5fr]">
          <div className="grid gap-4">{[0, 1, 2].map((i) => <Skeleton key={i} h={i ? 40 : 96} i={i} />)}</div>
          <div className="grid gap-3">{[0, 1, 2].map((i) => <Skeleton key={i} h={36} i={i} />)}</div>
        </div>
      </>
    );
  }
  if (q.notFound) return <NotFound noun="Contact" id={id} back={{ to: "/audience", label: "Contacts" }} />;
  if (!c) {
    return (
      <>
        <PageHeader title="Contact" back={{ to: "/audience", label: "Contacts" }} />
        <div className="pad"><ErrorState title="Couldn't load this contact" error={q.err} onRetry={q.reload} /></div>
      </>
    );
  }
  const st = statusTone(c);
  return (
    <>
      <PageHeader
        back={{ to: "/audience", label: "Contacts" }}
        eyebrow="Contact"
        tile={<Monogram email={c.email} size={40} />}
        title={c.email}
        chip={<StatusChip tone={st.tone === "faint" ? "neutral" : st.tone}>{st.label}</StatusChip>}
        sub={fullName(c) || undefined}
        actions={<>
          <ApiButton title="Contact API" calls={[
            { method: "GET", path: `/contacts/${c.id}`, label: "Get this contact" },
            { method: "PATCH", path: `/contacts/${c.id}`, label: "Update the contact", body: { first_name: c.first_name ?? "Ada", unsubscribed: c.unsubscribed } },
            { method: "GET", path: `/contacts/${c.id}/segments`, label: "List its segments" },
          ]} />
          <Menu label="Contact actions" triggerClass="btn btn-secondary btn-icon" align="right" width={200} trigger={<DotsThree size={16} weight="bold" />} items={items} />
        </>}
      />
      <div className="pad"><MetaSection c={c} /></div>
      <div className="pad grid gap-x-12 lg:grid-cols-[7fr_5fr] min-w-0">
        <div className="min-w-0">
          <Section pad={false} title="Segments"><SegmentsSection c={c} reload={q.reload} /></Section>
          <Section pad={false} title="Properties"><PropertiesSection c={c} reload={q.reload} /></Section>
          <Section pad={false} title="Activity"><ActivitySection c={c} /></Section>
        </div>
        <div className="min-w-0">
          <Section pad={false} title="Topics" sub="What this contact receives. Off means opted out."><TopicsSection c={c} /></Section>
        </div>
      </div>
      {dialog}
    </>
  );
}
