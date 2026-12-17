import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { href } from "../router";

/** Rule 9 for string labels: "14d" is all mono; "Last 14 days" gets mono digits. */
function numLabel(label: ReactNode): ReactNode {
  if (typeof label !== "string" || !/\d/.test(label)) return label;
  if (/^[\d.,]+[a-z×%]{0,3}$/i.test(label)) return <span className="mono">{label}</span>;
  return label.split(/(\d[\d,.:%]*)/).map((p, i) => (i % 2 ? <span key={i} className="mono">{p}</span> : p));
}

/** Edge fades on a horizontally scrolling row, and the active item kept in view. */
function useScrollRow(value: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState<"" | "start" | "end" | "both">("");
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 1) { setEdge(""); return; }
      const atStart = el.scrollLeft <= 1, atEnd = el.scrollLeft >= max - 1;
      setEdge(atStart ? "end" : atEnd ? "start" : "both");
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => { el.removeEventListener("scroll", measure); ro?.disconnect(); };
  }, []);
  useEffect(() => {
    const el = ref.current;
    const on = el?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!el || !on || el.scrollWidth <= el.clientWidth) return;
    const l = on.offsetLeft - el.offsetLeft, r = l + on.offsetWidth;
    if (l < el.scrollLeft + 24) el.scrollLeft = Math.max(0, l - 24);
    else if (r > el.scrollLeft + el.clientWidth - 24) el.scrollLeft = r - el.clientWidth + 24;
  }, [value]);
  return { ref, edge };
}

/* Active = pill fill. Both use role="tablist" with arrow-key navigation. */

export interface TabItem { id: string; label: ReactNode; to?: string; count?: number | null; disabled?: boolean }

function arrowNav(e: KeyboardEvent<HTMLElement>) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[data-tab]:not([disabled])"));
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (i < 0 && e.key !== "Home" && e.key !== "End") return;
  e.preventDefault();
  const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
  items[next]?.click();
}

/** Page-level views. Items with `to` render as links (hash routes); otherwise buttons calling onChange. */
export function Tabs({ items, value, onChange, label, className = "" }: {
  items: TabItem[]; value: string; onChange?: (id: string) => void; label: string; className?: string;
}) {
  const row = useScrollRow(value);
  return (
    <div ref={row.ref} className={`tabs ${className}`} data-edge={row.edge || undefined} role="tablist" aria-label={label} onKeyDown={arrowNav}>
      {items.map((t) => {
        const on = t.id === value;
        const body = (
          <>
            {t.label}
            {t.count != null && <span className="tab-count">{t.count.toLocaleString("en-US")}</span>}
          </>
        );
        return t.to ? (
          <a key={t.id} data-tab href={href(t.to)} role="tab" className="tab" aria-selected={on} aria-current={on ? "page" : undefined} tabIndex={on ? 0 : -1}>{body}</a>
        ) : (
          <button key={t.id} data-tab type="button" role="tab" className="tab" aria-selected={on} tabIndex={on ? 0 : -1} disabled={t.disabled} onClick={() => onChange?.(t.id)}>{body}</button>
        );
      })}
    </div>
  );
}

export interface SegOption<V extends string = string> { id: V; label: ReactNode; disabled?: boolean; title?: string }

/** Mode switch inside forms and charts: 24h/7d/14d/30d, Desktop/Mobile, cURL/Node/Python. */
export function Segmented<V extends string = string>({ options, value, onChange, label, className = "" }: {
  options: SegOption<V>[]; value: V; onChange: (v: V) => void; label: string; className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} className={`seg ${className}`} role="tablist" aria-label={label} onKeyDown={arrowNav}>
      {options.map((o) => (
        <button
          key={o.id} data-tab type="button" role="tab" className="seg-item" title={o.title}
          aria-selected={o.id === value} tabIndex={o.id === value ? 0 : -1} disabled={o.disabled}
          onClick={() => onChange(o.id)}
        >
          {numLabel(o.label)}
        </button>
      ))}
    </div>
  );
}
