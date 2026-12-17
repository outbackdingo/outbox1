import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowsDownUp, CaretDown, CaretLeft, CaretRight, Check, DownloadSimple, MagnifyingGlass, SortAscending, SortDescending, X } from "@phosphor-icons/react";
import { Menu, Popover, type MenuItem } from "./Menu";
import { RefreshEdge } from "./Layout";
import { overlayOpen } from "./Overlay";

/* ---------- Toolbar ---------- */

/**
 * One 32px row directly under the tabs. No band, no borders. Children are laid out left to right;
 * put a <span className="flex-1" /> to push items right. `refreshing` / `failed` draw the 1px edge.
 */
export function Toolbar({ children, refreshing, failed, className = "" }: { children: ReactNode; refreshing?: boolean; failed?: boolean; className?: string }) {
  return (
    <div className={`pad ${className}`}>
      <div className="flex flex-wrap items-center gap-2 pb-2">{children}</div>
      <RefreshEdge loading={refreshing} error={failed} />
    </div>
  );
}

/* ---------- Search ---------- */

/** Grows (flex 1 1 280px, max 420). `/` focuses it. Debounced `onChange` (default 250ms). */
export function SearchInput({ value, onChange, placeholder = "Search…", shortPlaceholder, debounce = 250, className = "", autoFocus, shortcut = true }: {
  value: string; onChange: (v: string) => void; placeholder?: string; shortPlaceholder?: string; debounce?: number; className?: string; autoFocus?: boolean; shortcut?: boolean;
}) {
  // Phone width: a long placeholder would cut mid-word, so fall back to its first clause (or the short one given).
  const narrow = typeof window !== "undefined" && window.innerWidth < 640;
  const shown = narrow ? shortPlaceholder ?? placeholder.split(/[;,]/)[0]!.replace(/ (by|or) .*$/, "").replace(/…?$/, "…") : placeholder;
  const [v, setV] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const t = useRef<number | undefined>(undefined);
  useEffect(() => setV(value), [value]);
  useEffect(() => () => window.clearTimeout(t.current), []);
  useEffect(() => {
    if (!shortcut) return;
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || overlayOpen()) return;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      ref.current?.focus();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [shortcut]);
  const push = (next: string, now = false) => {
    setV(next);
    window.clearTimeout(t.current);
    if (now || !debounce) onChange(next);
    else t.current = window.setTimeout(() => onChange(next), debounce);
  };
  return (
    <label className={`relative flex items-center ${className}`} style={{ flex: "1 1 280px", maxWidth: 420 }}>
      <MagnifyingGlass size={15} className="absolute left-[10px] text-muted pointer-events-none" />
      <input
        ref={ref} className="input !pl-[32px] !pr-[30px]" value={v} placeholder={shown} autoFocus={autoFocus} aria-label={placeholder}
        onChange={(e) => push(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") push(v, true); if (e.key === "Escape" && v) { e.stopPropagation(); push("", true); } }}
      />
      {v ? (
        <button type="button" className="icon-btn absolute right-[2px] !w-[26px] !h-[26px]" aria-label="Clear search" onClick={() => push("", true)}><X size={12} /></button>
      ) : shortcut ? (
        <kbd className="kbd absolute right-[7px] pointer-events-none">/</kbd>
      ) : null}
    </label>
  );
}

/* ---------- Filter select ---------- */

export interface FilterOption { value: string; label: ReactNode; hint?: ReactNode }

/** Resend-style select button: "All statuses ⌄". When set: label goes --fg and an × clears it. */
export function FilterSelect({ label, allLabel, value, options, onChange, icon, width }: {
  label: string; allLabel: string; value: string; options: FilterOption[]; onChange: (v: string) => void; icon?: ReactNode; width?: number;
}) {
  const current = options.find((o) => o.value === value);
  const items: MenuItem[] = [
    { label: allLabel, checked: !value, onSelect: () => onChange(""), key: "__all" },
    ...options.map((o, i) => ({ label: o.label, hint: o.hint, checked: o.value === value, onSelect: () => onChange(o.value), separator: i === 0, key: o.value })),
  ];
  return (
    <span className="inline-flex items-center relative">
      <Menu
        label={label} width={width ?? 200}
        triggerClass={`tbtn ${value ? "!pr-[28px]" : ""}`}
        trigger={<>{icon}<span data-set={!!value} className={value ? "text-fg" : ""}>{current?.label ?? allLabel}</span>{!value && <CaretDown size={12} className="text-muted" />}</>}
        items={items}
      />
      {value && (
        <button type="button" className="icon-btn absolute right-[3px] !w-[22px] !h-[22px]" aria-label={`Clear ${label}`} onClick={() => onChange("")}><X size={11} /></button>
      )}
    </span>
  );
}

/* ---------- Sort ---------- */

export interface SortState { id: string; dir: "asc" | "desc" }

/** `pageOnly`: the list is paged server-side and sorting only reorders the loaded page; say so. */
export function SortMenu({ options, value, onChange, pageOnly }: { options: { id: string; label: string }[]; value: SortState | null; onChange: (s: SortState | null) => void; pageOnly?: boolean }) {
  const cur = value && options.find((o) => o.id === value.id);
  const items: MenuItem[] = [
    ...options.map((o) => ({ label: o.label, checked: value?.id === o.id, onSelect: () => onChange({ id: o.id, dir: value?.id === o.id ? value.dir : "desc" }), key: o.id })),
    { label: "Ascending", icon: <SortAscending size={13} />, checked: value?.dir === "asc", disabled: !value, onSelect: () => value && onChange({ ...value, dir: "asc" }), separator: true, key: "asc" },
    { label: "Descending", icon: <SortDescending size={13} />, checked: value?.dir === "desc", disabled: !value, onSelect: () => value && onChange({ ...value, dir: "desc" }), key: "desc" },
    ...(value ? [{ label: "Default order", onSelect: () => onChange(null), separator: true, key: "reset" } as MenuItem] : []),
  ];
  return (
    <Menu
      label={pageOnly ? "Sort this page" : "Sort"} width={220}
      header={pageOnly ? <div className="menu-label">Sorts the rows on this page</div> : undefined}
      trigger={<><ArrowsDownUp size={14} className="text-muted" /><span className={cur ? "text-fg" : ""}>{cur ? cur.label : pageOnly ? "Sort this page" : "Sort"}</span></>}
      items={items}
    />
  );
}

/* ---------- Date range ---------- */

export interface DateRangeValue { from: string; to: string; preset?: string }

const DAY = 86400e3;
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parseDay = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y!, (m ?? 1) - 1, d ?? 1); };
const short = (s: string) => parseDay(s).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export const DATE_PRESETS: { id: string; label: string; days: number; offset?: number }[] = [
  { id: "today", label: "Today", days: 1 },
  { id: "yesterday", label: "Yesterday", days: 1, offset: 1 },
  { id: "7d", label: "Last 7 days", days: 7 },
  { id: "14d", label: "Last 14 days", days: 14 },
  { id: "30d", label: "Last 30 days", days: 30 },
  { id: "90d", label: "Last 90 days", days: 90 },
];

/** Resolve a preset id ("14d") to {from, to}. */
export function presetRange(id: string): DateRangeValue {
  const p = DATE_PRESETS.find((x) => x.id === id) ?? DATE_PRESETS[3]!;
  const end = new Date(Date.now() - (p.offset ?? 0) * DAY);
  const start = new Date(end.getTime() - (p.days - 1) * DAY);
  return { from: isoDay(start), to: isoDay(end), preset: p.id };
}

export function rangeLabel(v: DateRangeValue | null | undefined, empty = "All time") {
  if (!v) return empty;
  const p = v.preset && DATE_PRESETS.find((x) => x.id === v.preset);
  if (p) return p.label;
  return v.from === v.to ? short(v.from) : `${short(v.from)} – ${short(v.to)}`;
}

/** Wraps digit runs in mono (rule 9): "Last 14 days" → Last <mono>14</mono> days. */
export function MonoDigits({ text }: { text: string }) {
  const parts = text.split(/(\d[\d,.:%]*)/);
  return <>{parts.map((p, i) => (i % 2 ? <span key={i} className="mono">{p}</span> : p))}</>;
}

/** Button "Last 14 days ⌄" with presets left and a month grid right. Output {from, to} as ISO days. */
export function DateRange({ value, onChange, allowClear = true, emptyLabel = "All time" }: {
  value: DateRangeValue | null; onChange: (v: DateRangeValue | null) => void; allowClear?: boolean; emptyLabel?: string;
}) {
  return (
    <Popover
      width={520}
      className="max-w-[calc(100vw-32px)]"
      trigger={({ open, toggle }) => (
        <button type="button" className="tbtn" aria-haspopup="dialog" aria-expanded={open} onClick={toggle}>
          <span className={value ? "text-fg" : ""}><MonoDigits text={rangeLabel(value, emptyLabel)} /></span>
          <CaretDown size={12} className="text-muted" />
        </button>
      )}
    >
      {(close) => <RangePicker value={value} onChange={(v) => { onChange(v); if (v?.preset || v === null) close(); }} onDone={close} allowClear={allowClear} emptyLabel={emptyLabel} />}
    </Popover>
  );
}

function RangePicker({ value, onChange, onDone, allowClear, emptyLabel }: {
  value: DateRangeValue | null; onChange: (v: DateRangeValue | null) => void; onDone: () => void; allowClear: boolean; emptyLabel: string;
}) {
  const [month, setMonth] = useState(() => { const d = value ? parseDay(value.to) : new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [anchor, setAnchor] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const today = isoDay(new Date());

  const cells = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const lead = (first.getDay() + 6) % 7; // weeks start Monday
    const n = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    return [...Array(lead).fill(null), ...Array.from({ length: n }, (_, i) => isoDay(new Date(month.getFullYear(), month.getMonth(), i + 1)))] as (string | null)[];
  }, [month]);

  const lo = anchor ? (hover && hover < anchor ? hover : anchor) : value?.from;
  const hi = anchor ? (hover && hover > anchor ? hover : anchor) : value?.to;

  const pick = (d: string) => {
    if (d > today) return;
    if (!anchor) { setAnchor(d); return; }
    const [from, to] = d < anchor ? [d, anchor] : [anchor, d];
    setAnchor(null);
    onChange({ from, to });
  };

  return (
    <div className="flex flex-col sm:flex-row">
      <div className="sm:w-[176px] p-1 sm:border-r border-b sm:border-b-0 border-line grid grid-cols-2 sm:flex sm:flex-col">
        {DATE_PRESETS.map((p) => (
          <button key={p.id} type="button" className="menu-item !w-full" aria-checked={value?.preset === p.id} onClick={() => onChange(presetRange(p.id))}>
            <span className="w-4 grid place-items-center">{value?.preset === p.id && <Check size={13} weight="bold" />}</span><span className="truncate"><MonoDigits text={p.label} /></span>
          </button>
        ))}
        {allowClear && (
          <button type="button" className="menu-item !w-full" aria-checked={!value} onClick={() => onChange(null)}>
            <span className="w-4 grid place-items-center">{!value && <Check size={13} weight="bold" />}</span>{emptyLabel}
          </button>
        )}
      </div>
      <div className="flex-1 p-3">
        <div className="flex items-center justify-between mb-2">
          <button type="button" className="icon-btn" aria-label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><CaretLeft size={13} /></button>
          <span className="text-[13px] font-medium">{month.toLocaleDateString("en-US", { month: "long" })} <span className="mono text-muted">{month.getFullYear()}</span></span>
          <button type="button" className="icon-btn" aria-label="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><CaretRight size={13} /></button>
        </div>
        <div className="grid grid-cols-7 gap-y-[2px] text-center" onMouseLeave={() => setHover(null)}>
          {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((w) => <span key={w} className="text-[11px] text-faint h-[24px] leading-[24px]">{w}</span>)}
          {cells.map((d, i) => {
            if (!d) return <span key={`e${i}`} />;
            const end = d === lo || d === hi;
            const mid = !!lo && !!hi && d > lo && d < hi;
            const future = d > today;
            return (
              <button
                key={d} type="button" disabled={future} onMouseEnter={() => setHover(d)} onClick={() => pick(d)}
                className="mono text-[12px] h-[30px] transition-colors disabled:opacity-30"
                style={{
                  background: end ? "var(--fg)" : mid ? "var(--active)" : undefined,
                  color: end ? "var(--bg)" : d === today ? "var(--fg)" : "var(--fg-2)",
                  borderRadius: end ? 6 : 0,
                  fontWeight: d === today ? 600 : undefined,
                }}
              >
                {Number(d.slice(8))}
              </button>
            );
          })}
        </div>
        <div className="flex items-center justify-between mt-3 text-[12px] text-muted">
          <span>{anchor ? "Pick an end date" : value && !value.preset ? rangeLabel(value) : "Pick a start date"}</span>
          <button type="button" className="btn btn-sm" onClick={onDone}>Done</button>
        </div>
      </div>
    </div>
  );
}

/* ---------- Export ---------- */

export function ExportButton({ onClick, label = "Export CSV", busy }: { onClick: () => void; label?: string; busy?: boolean }) {
  return (
    <button type="button" className="tbtn !w-[32px] !px-0 justify-center" aria-label={label} title={label} onClick={onClick} aria-busy={busy || undefined}>
      <DownloadSimple size={15} />
    </button>
  );
}

/** Download rows as CSV. Values are quoted when needed. */
export function downloadCsv(filename: string, rows: Record<string, unknown>[], columns?: string[]) {
  const cols = columns ?? Array.from(rows.reduce<Set<string>>((s, r) => { Object.keys(r).forEach((k) => s.add(k)); return s; }, new Set()));
  const esc = (v: unknown) => {
    const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- Bulk bar ---------- */

/** Horizontal centre of the content pane (spec 4.3: bottom-centre of the pane, not the viewport). */
function usePaneCenter(active: boolean) {
  const [x, setX] = useState<number | null>(null);
  useEffect(() => {
    if (!active) return;
    const pane = document.querySelector<HTMLElement>(".pane");
    if (!pane) return;
    const place = () => { const r = pane.getBoundingClientRect(); setX(Math.round(r.left + r.width / 2)); };
    place();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    ro?.observe(pane);
    window.addEventListener("resize", place);
    return () => { ro?.disconnect(); window.removeEventListener("resize", place); };
  }, [active]);
  return x;
}

export interface BulkAction { label: ReactNode; onClick: () => void; kbd?: ReactNode; danger?: boolean; icon?: ReactNode; disabled?: boolean }

/** Floating bar bottom-centre while ≥1 row is selected: "3 selected ×" | actions with kbd hints. */
export function BulkBar({ count, onClear, actions }: { count: number; onClear: () => void; actions: BulkAction[] }) {
  const center = usePaneCenter(count > 0);
  if (count <= 0) return null;
  return (
    <div className="bulk-bar" role="toolbar" aria-label="Bulk actions" style={center != null ? { left: center } : undefined}>
      <span className="text-[13px] px-2"><span className="mono">{count.toLocaleString("en-US")}</span> selected</span>
      <button type="button" className="icon-btn" aria-label="Clear selection" title="Clear selection (Esc)" onClick={onClear}><X size={13} /></button>
      <span className="w-px h-[20px] bg-line mx-1" />
      {actions.map((a, i) => (
        <button key={i} type="button" className={`btn btn-ghost btn-sm ${a.danger ? "!text-danger" : "!text-fg-2"}`} onClick={a.onClick} disabled={a.disabled}>
          {a.icon}{a.label}{a.kbd && <kbd className="kbd">{a.kbd}</kbd>}
        </button>
      ))}
    </div>
  );
}
