import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowElbowDownLeft, ClockCounterClockwise, Compass, Copy, EnvelopeSimple, FlowArrow, GearSix, Globe, Key, Layout, LinkSimple, ListChecks, MagnifyingGlass,
  Megaphone, PaperPlaneTilt, Plus, Prohibit, Sparkle, SquaresFour, UploadSimple, UserCircle, UsersThree, WebhooksLogo,
  ChartBar, Terminal,
  type Icon as PhIcon,
} from "@phosphor-icons/react";
import { api, type BroadcastListItem, type ContactListItem, type EmailList, type List } from "./api";
import { navigate } from "./router";
import { openChatGptDock } from "./components/ChatGptDock";
import { toast } from "./components/Toast";

/* ---------- destinations (shared with the shell) ---------- */

export interface NavDest { to: string; key: string; label: string; Icon: PhIcon; words: string; kbd?: string }

export const NAV: NavDest[] = [
  { to: "/", key: "", label: "Overview", Icon: SquaresFour, words: "home dashboard stats", kbd: "G O" },
  { to: "/emails", key: "emails", label: "Emails", Icon: EnvelopeSimple, words: "send messages inbound received inbox", kbd: "G E" },
  { to: "/broadcasts", key: "broadcasts", label: "Broadcasts", Icon: Megaphone, words: "campaigns marketing newsletter", kbd: "G B" },
  { to: "/automations", key: "automations", label: "Automations", Icon: FlowArrow, words: "workflows triggers actions conditions delays events drip if this then that", kbd: "G A" },
  { to: "/templates", key: "templates", label: "Templates", Icon: Layout, words: "html layouts" },
  { to: "/audience", key: "audience", label: "Audience", Icon: UsersThree, words: "audience segments topics properties", kbd: "G C" },
  { to: "/suppressions", key: "suppressions", label: "Suppressions", Icon: Prohibit, words: "bounces complaints blocklist" },
  { to: "/domains", key: "domains", label: "Domains", Icon: Globe, words: "dns warmup health", kbd: "G D" },
  { to: "/webhooks", key: "webhooks", label: "Webhooks", Icon: WebhooksLogo, words: "endpoints events", kbd: "G W" },
  { to: "/api-keys", key: "api-keys", label: "API keys", Icon: Key, words: "tokens developers", kbd: "G K" },
  { to: "/logs", key: "logs", label: "Logs", Icon: Terminal, words: "requests api calls errors debug" },
  { to: "/usage", key: "usage", label: "Usage", Icon: ChartBar, words: "volume quota month counts" },
  { to: "/settings", key: "settings", label: "Settings", Icon: GearSix, words: "postal address alerts preference page" },
  { to: "/setup", key: "setup", label: "Setup", Icon: ListChecks, words: "checks onboarding test email" },
];

/* ---------- recent detail pages (memory only) ---------- */

interface Recent { path: string; label: string }
let recent: Recent[] = [];
const LABEL: Record<string, string> = {
  emails: "Email", broadcasts: "Broadcast", automations: "Automation", templates: "Template", domains: "Domain", webhooks: "Webhook", audience: "Contact", contacts: "Contact",
};

/** Called by the shell on navigation; keeps the last 5 detail pages. */
export function pushRecent(segs: string[]) {
  if (segs.length < 2) return;
  const [section, a, b] = segs;
  if (!section || a === "new" || a === "import" || (section === "audience" && a !== "contacts")) return;
  const id = section === "audience" ? b : a;
  if (!id) return;
  const path = "/" + segs.map(encodeURIComponent).join("/");
  const short = id.length > 14 && /^[0-9a-f-]{20,}$/i.test(id) ? `${id.slice(0, 8)}…` : id;
  const label = `${LABEL[section] ?? section} ${short}${segs[segs.length - 1] === "edit" ? " (edit)" : ""}`;
  recent = [{ path, label }, ...recent.filter((r) => r.path !== path)].slice(0, 5);
}

/* ---------- palette ---------- */

type Item = { id: string; group: string; label: string; sub?: string; hint?: string; Icon: PhIcon; run: () => void };

function useSearch(q: string) {
  const [res, setRes] = useState<{ emails: EmailList["data"]; contacts: ContactListItem[]; broadcasts: BroadcastListItem[] }>({ emails: [], contacts: [], broadcasts: [] });
  const all = useRef<BroadcastListItem[] | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    api<List<BroadcastListItem>>("/broadcasts?limit=100", { signal: ac.signal }).then((r) => { all.current = r.data ?? []; }).catch(() => { all.current = []; });
    return () => ac.abort();
  }, []);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setRes({ emails: [], contacts: [], broadcasts: [] }); return; }
    const ac = new AbortController();
    const timer = window.setTimeout(() => {
      const quiet = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
      Promise.all([
        quiet(api<EmailList>(`/emails?limit=5&q=${encodeURIComponent(t)}`, { signal: ac.signal }), { object: "list", has_more: false, data: [] } as EmailList),
        quiet(api<List<ContactListItem>>(`/contacts?limit=5&email=${encodeURIComponent(t)}`, { signal: ac.signal }), { object: "list", has_more: false, data: [] } as List<ContactListItem>),
      ]).then(([e, c]) => {
        const n = t.toLowerCase();
        setRes({
          emails: e.data ?? [],
          contacts: c.data ?? [],
          broadcasts: (all.current ?? []).filter((b) => `${b.name} ${b.subject ?? ""}`.toLowerCase().includes(n)).slice(0, 5),
        });
      });
    }, 160);
    return () => { window.clearTimeout(timer); ac.abort(); };
  }, [q]);
  return res;
}

/** ⌘K palette: Search results, Go to, Actions, Recent. Arrow keys, Enter, Escape. */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState("");
  const narrow = typeof window !== "undefined" && window.innerWidth < 640;
  const [idx, setIdx] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const prev = useRef<Element | null>(null);
  const found = useSearch(q);

  useEffect(() => {
    prev.current = document.activeElement;
    input.current?.focus();
    return () => { (prev.current as HTMLElement | null)?.focus?.(); };
  }, []);

  const items = useMemo<Item[]>(() => {
    const t = q.trim();
    const n = t.toLowerCase();
    const go = (to: string) => () => { onClose(); navigate(to); };
    const match = (s: string) => !n || s.toLowerCase().includes(n);

    const search: Item[] = t ? [
      { id: "q-emails", group: "Search", label: `Search emails for "${t}"`, Icon: MagnifyingGlass, run: go(`/emails?q=${encodeURIComponent(t)}`) },
      ...found.emails.map<Item>((e) => ({ id: `e-${e.id}`, group: "Search", label: e.to?.[0] ?? e.id, sub: e.subject || "(no subject)", hint: "Email", Icon: EnvelopeSimple, run: go(`/emails/${e.id}`) })),
      ...found.contacts.map<Item>((c) => ({ id: `c-${c.id}`, group: "Search", label: c.email, sub: [c.first_name, c.last_name].filter(Boolean).join(" ") || undefined, hint: "Contact", Icon: UserCircle, run: go(`/audience/contacts/${c.id}`) })),
      ...found.broadcasts.map<Item>((b) => ({ id: `b-${b.id}`, group: "Search", label: b.name || "Untitled", sub: b.subject, hint: "Broadcast", Icon: Megaphone, run: go(`/broadcasts/${b.id}`) })),
    ] : [];

    const nav = NAV.filter((p) => match(`${p.label} ${p.words}`)).map<Item>((p) => ({ id: `go-${p.to}`, group: "Go to", label: p.label, hint: p.kbd, Icon: p.Icon, run: go(p.to) }));

    const copyAdmin = () => {
      onClose();
      const url = window.location.origin + window.location.pathname;
      navigator.clipboard?.writeText(url).then(() => toast.success("Admin URL copied"), () => toast.error("Couldn't copy", { body: url }));
    };
    const actions: Item[] = ([
      { id: "a-broadcast", group: "Actions", label: "New broadcast", hint: "N B", Icon: Plus, run: go("/broadcasts/new") },
      { id: "a-automation", group: "Actions", label: "New automation", Icon: FlowArrow, run: go("/automations") },
      { id: "a-apps", group: "Actions", label: "Open ChatGPT side panel", hint: "⌘J", Icon: Sparkle, run: () => { onClose(); openChatGptDock(); } },
      { id: "a-import", group: "Actions", label: "Import contacts", Icon: UploadSimple, run: go("/audience/import") },
      { id: "a-key", group: "Actions", label: "Create API key", Icon: Key, run: go("/api-keys?new=1") },
      { id: "a-webhook", group: "Actions", label: "Add webhook", Icon: WebhooksLogo, run: go("/webhooks?new=1") },
      { id: "a-test", group: "Actions", label: "Send test email", Icon: PaperPlaneTilt, run: go("/setup?test=1") },
      { id: "a-tour", group: "Actions", label: "Run welcome tour", Icon: Compass, run: go("/welcome") },
      { id: "a-copy", group: "Actions", label: "Copy admin URL", Icon: Copy, run: copyAdmin },
    ] as Item[]).filter((a) => match(a.label));

    const rec = recent.filter((r) => match(r.label)).map<Item>((r) => ({ id: `r-${r.path}`, group: "Recent", label: r.label, Icon: ClockCounterClockwise, run: go(r.path) }));

    if (!t) return [...rec, ...nav, ...actions];
    // A query that names a page or action ("webh") ranks it above the generic "Search emails for …" row.
    const words = (s: string) => s.toLowerCase().split(/[\s/]+/);
    const named = [...NAV.filter((p) => match(`${p.label} ${p.words}`)).map((p) => `${p.label} ${p.words}`), ...actions.map((a) => String(a.label))]
      .some((s) => words(s).some((w) => w.startsWith(n)));
    return named ? [...nav, ...actions, ...search, ...rec] : [...search, ...nav, ...actions, ...rec];
  }, [q, onClose, found]);

  useEffect(() => setIdx(0), [q]);
  useEffect(() => { listRef.current?.querySelector(`#cmd-${idx}`)?.scrollIntoView({ block: "nearest" }); }, [idx]);

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
    else if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) { e.preventDefault(); setIdx((i) => (items.length ? (i + 1) % items.length : 0)); }
    else if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) { e.preventDefault(); setIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0)); }
    else if (e.key === "Enter") { e.preventDefault(); items[idx]?.run(); }
  }

  let lastGroup = "";
  return (
    <div className="fixed inset-0 z-[75] flex items-start justify-center pt-[18vh] px-4" role="dialog" aria-modal="true" aria-label="Command palette" onKeyDown={onKey}>
      <div className="absolute inset-0 fade-in" style={{ background: "var(--overlay)" }} onClick={onClose} />
      <div className="palette relative">
        <div className="flex items-center gap-[10px] px-4 h-[48px] border-b border-line">
          <MagnifyingGlass size={16} className="text-muted flex-none" />
          <input
            ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder={narrow ? "Search or jump to…" : "Search emails, contacts, broadcasts, or jump to…"}
            className="flex-1 min-w-0 bg-transparent text-[14px] placeholder:text-faint" style={{ outline: "none" }}
            role="combobox" aria-expanded="true" aria-controls="cmd-list" aria-activedescendant={items[idx] ? `cmd-${idx}` : undefined} aria-label="Command"
          />
          <kbd className="kbd">Esc</kbd>
        </div>
        <div ref={listRef} id="cmd-list" role="listbox" className="p-1 max-h-[min(400px,60vh)] overflow-y-auto thin-scroll">
          {items.length === 0 && (
            <div className="px-3 py-8 text-[13px] text-muted flex items-center gap-2"><LinkSimple size={14} /> Nothing matches “{q}”.</div>
          )}
          {items.map((it, i) => {
            const head = it.group !== lastGroup ? it.group : null;
            lastGroup = it.group;
            return (
              <div key={it.id}>
                {head && <div className="palette-group" role="presentation">{head}</div>}
                <button
                  id={`cmd-${i}`} type="button" role="option" aria-selected={i === idx} className="palette-item"
                  onMouseMove={() => i !== idx && setIdx(i)} onClick={it.run}
                >
                  <it.Icon size={16} className="flex-none text-muted" />
                  <span className="truncate">{it.label}</span>
                  {it.sub && <span className="truncate text-faint text-[12px]">{it.sub}</span>}
                  <span className="flex-1" />
                  {it.hint && (it.hint.includes(" ") && it.hint.length <= 3
                    ? <span className="flex gap-[3px]">{it.hint.split(" ").map((k) => <kbd key={k} className="kbd">{k}</kbd>)}</span>
                    : <span className="text-[12px] text-faint">{it.hint}</span>)}
                  {i === idx && <ArrowElbowDownLeft size={13} className="text-muted flex-none" />}
                </button>
              </div>
            );
          })}
        </div>
        <div className="flex items-center gap-4 h-[32px] px-4 border-t border-line text-[11px] text-faint">
          <span className="flex items-center gap-1"><kbd className="kbd">↑</kbd><kbd className="kbd">↓</kbd> move</span>
          <span className="flex items-center gap-1"><kbd className="kbd">↵</kbd> open</span>
          <span className="flex items-center gap-1"><kbd className="kbd">G</kbd><kbd className="kbd">E</kbd> jump anywhere</span>
        </div>
      </div>
    </div>
  );
}
