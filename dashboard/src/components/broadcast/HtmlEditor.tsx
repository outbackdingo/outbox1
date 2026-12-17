import { forwardRef, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { BracketsCurly } from "@phosphor-icons/react";
import { Popover } from "../Menu";
import type { ContactProperty } from "../../api";
import { TAG_RE, isKnownKey } from "./content";

/* HTML editor (DESIGN_SPEC §5.5.1): a textarea overlaid on a highlighted <pre> with the same metrics,
   a 36px line-number gutter, 12.5/20 mono, Tab inserts 2 spaces. Merge tags: accent on accent-soft;
   unknown keys in danger. One surface: a 1px --line border, radius 12, on the page background. */

const FONT = { fontFamily: "var(--font-mono)", fontSize: 12.5, lineHeight: "20px", tabSize: 2 } as const;
const PAD = "12px 14px 12px 10px";

export interface HtmlEditorHandle { insert: (text: string) => void; focus: () => void }

/** Soft wrap for code: long lines wrap anywhere, so a one-line email never hides behind a horizontal scroll. */
export const WRAP: CSSProperties = { whiteSpace: "pre-wrap", overflowWrap: "anywhere", wordBreak: "break-all" };
const LINE = 20;

/**
 * Visual rows per logical line, measured from a hidden mirror with the editor's metrics, so the line-number
 * gutter stays aligned when lines soft-wrap. Render the mirror with <WrapMirror/> inside the content box.
 */
export function useWrapRows(lines: string[], mirror: RefObject<HTMLDivElement | null>): number[] {
  const [rows, setRows] = useState<number[]>(() => lines.map(() => 1));
  const [tick, setTick] = useState(0);
  useLayoutEffect(() => {
    const el = mirror.current;
    if (!el) return;
    const next = Array.from(el.children, (c) => Math.max(1, Math.round((c as HTMLElement).offsetHeight / LINE)));
    setRows((prev) => (prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next));
  }, [lines, mirror, tick]);
  useLayoutEffect(() => {
    const el = mirror.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let w = el.clientWidth;
    const ro = new ResizeObserver(() => { if (el.clientWidth !== w) { w = el.clientWidth; setTick((t) => t + 1); } });
    ro.observe(el);
    return () => ro.disconnect();
  }, [mirror]);
  return rows;
}

export function WrapMirror({ lines, mirrorRef, padding, font = FONT }: { lines: string[]; mirrorRef: RefObject<HTMLDivElement | null>; padding: string; font?: CSSProperties }) {
  return (
    <div ref={mirrorRef} aria-hidden className="absolute left-0 right-0 top-0 pointer-events-none" style={{ ...font, ...WRAP, padding, visibility: "hidden" }}>
      {lines.map((l, i) => <div key={i}>{l || "\u200b"}</div>)}
    </div>
  );
}

export function Gutter({ rows, className = "", style }: { rows: number[]; className?: string; style?: CSSProperties }) {
  return (
    <div aria-hidden className={className} style={style}>
      {rows.map((r, i) => <div key={i} style={{ height: r * LINE }}>{i + 1}</div>)}
    </div>
  );
}

function mergeSpans(s: string, known: Set<string>, k: string, base?: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of s.matchAll(TAG_RE())) {
    const at = m.index ?? 0;
    if (at > last) out.push(base ? <span key={`${k}t${at}`} style={{ color: base }}>{s.slice(last, at)}</span> : s.slice(last, at));
    const ok = m[3] !== undefined || isKnownKey(m[1]!, known);
    out.push(
      <span key={`${k}m${at}`} style={{ color: ok ? "var(--accent)" : "var(--danger)", background: ok ? "var(--accent-soft)" : "var(--danger-soft)", borderRadius: 4 }}>{m[0]}</span>,
    );
    last = at + m[0].length;
  }
  if (last < s.length) out.push(base ? <span key={`${k}e`} style={{ color: base }}>{s.slice(last)}</span> : s.slice(last));
  return out;
}

function tagSpans(tag: string, known: Set<string>, k: string): ReactNode[] {
  const out: ReactNode[] = [];
  const m = /^(<\/?)([a-zA-Z0-9-:!]*)([\s\S]*?)(\/?>)$/.exec(tag);
  if (!m) return mergeSpans(tag, known, k, "var(--muted)");
  out.push(<span key={`${k}a`} style={{ color: "var(--muted)" }}>{m[1]}</span>);
  out.push(<span key={`${k}b`} style={{ color: "var(--fg)" }}>{m[2]}</span>);
  const attrs = m[3]!;
  const re = /([^\s=]+)(\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)?|(\s+)/g;
  let last = 0;
  let i = 0;
  for (const a of attrs.matchAll(re)) {
    const at = a.index ?? 0;
    if (at > last) out.push(attrs.slice(last, at));
    if (a[4]) out.push(a[4]);
    else {
      out.push(<span key={`${k}n${i}`} style={{ color: "var(--fg-2)" }}>{a[1]}</span>);
      if (a[2]) out.push(<span key={`${k}e${i}`} style={{ color: "var(--muted)" }}>{a[2]}</span>);
      if (a[3]) out.push(...mergeSpans(a[3], known, `${k}v${i}`, "var(--tok-s)"));
    }
    last = at + a[0].length;
    i++;
  }
  if (last < attrs.length) out.push(attrs.slice(last));
  out.push(<span key={`${k}z`} style={{ color: "var(--muted)" }}>{m[4]}</span>);
  return out;
}

export function highlightHtml(src: string, known: Set<string>): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /<!--[\s\S]*?(?:-->|$)|<[^>]*>/g;
  let last = 0;
  let i = 0;
  for (const m of src.matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) out.push(...mergeSpans(src.slice(last, at), known, `x${i}`, "var(--fg-2)"));
    out.push(...(m[0].startsWith("<!--") ? [<span key={`c${i}`} style={{ color: "var(--faint)" }}>{m[0]}</span>] : tagSpans(m[0], known, `g${i}`)));
    last = at + m[0].length;
    i++;
  }
  if (last < src.length) out.push(...mergeSpans(src.slice(last), known, "tail", "var(--fg-2)"));
  return out;
}

export const HtmlEditor = forwardRef<HtmlEditorHandle, {
  value: string; onChange: (v: string) => void; propertyKeys: Set<string>; readOnly?: boolean; minHeight?: number; maxHeight?: number; placeholder?: string; label?: string;
}>(function HtmlEditor({ value, onChange, propertyKeys, readOnly, minHeight = 200, maxHeight = 560, placeholder, label = "HTML" }, ref) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const sel = useRef<[number, number]>([value.length, value.length]);
  const logical = useMemo(() => value.split("\n"), [value]);
  const rows = useWrapRows(logical, mirror);
  const nodes = useMemo(() => highlightHtml(value, propertyKeys), [value, propertyKeys]);

  const replace = (start: number, end: number, text: string) => {
    const next = value.slice(0, start) + text + value.slice(end);
    onChange(next);
    const caret = start + text.length;
    sel.current = [caret, caret];
    requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(caret, caret); } });
  };

  useImperativeHandle(ref, () => ({
    insert: (text) => { const [s, e] = sel.current; replace(Math.min(s, value.length), Math.min(e, value.length), text); },
    focus: () => ta.current?.focus(),
  }));

  return (
    <div className="relative rounded-[12px] border border-line overflow-auto thin-scroll" style={{ minHeight, maxHeight, background: "var(--bg)" }}>
      <div className="flex w-full" style={{ minHeight: minHeight - 2 }}>
        <Gutter rows={rows} className="flex-none text-right select-none border-r border-line" style={{ ...FONT, width: 36, padding: "12px 8px 12px 0", color: "var(--faint)", background: "var(--bg)" }} />
        <div className="relative flex-1 min-w-0">
          <WrapMirror lines={logical} mirrorRef={mirror} padding={PAD} />
          <pre aria-hidden className="m-0" style={{ ...FONT, ...WRAP, padding: PAD, color: "var(--fg-2)" }}>
            {nodes}
            {"\n"}
          </pre>
          {!value && placeholder && (
            <div aria-hidden className="absolute pointer-events-none" style={{ ...FONT, top: 12, left: 10, color: "var(--faint)" }}>{placeholder}</div>
          )}
          <textarea
            ref={ta}
            aria-label={label}
            value={value}
            readOnly={readOnly}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            wrap="soft"
            onChange={(e) => onChange(e.target.value)}
            onSelect={(e) => { sel.current = [e.currentTarget.selectionStart, e.currentTarget.selectionEnd]; }}
            onKeyUp={(e) => { sel.current = [e.currentTarget.selectionStart, e.currentTarget.selectionEnd]; }}
            onKeyDown={(e) => {
              if (e.key === "Tab" && !e.shiftKey && !readOnly) {
                e.preventDefault();
                replace(e.currentTarget.selectionStart, e.currentTarget.selectionEnd, "  ");
              }
            }}
            className="absolute inset-0 w-full h-full resize-none overflow-hidden bg-transparent outline-none border-0"
            style={{ ...FONT, ...WRAP, padding: PAD, color: "transparent", caretColor: "var(--fg)", WebkitTextFillColor: "transparent" }}
          />
        </div>
      </div>
    </div>
  );
});

/* ---------- merge tag menu ---------- */

const RESERVED_ROWS: { key: string; type: string; fallback: string | null; insert: string; hint: string }[] = [
  { key: "contact.first_name", type: "string", fallback: "there", insert: "contact.first_name", hint: "First name" },
  { key: "contact.last_name", type: "string", fallback: null, insert: "contact.last_name", hint: "Last name" },
  { key: "contact.email", type: "string", fallback: null, insert: "contact.email", hint: "Email address" },
  { key: "RESEND_UNSUBSCRIBE_URL", type: "url", fallback: null, insert: "RESEND_UNSUBSCRIBE_URL", hint: "Hosted unsubscribe link" },
];

/** `{} Insert variable` popover: reserved tags, then every contact property. Inserts `{{{key|fallback}}}`. */
export function MergeMenu({ properties, onInsert, variant = "label", disabled, align = "left" }: {
  properties: ContactProperty[]; onInsert: (tag: string) => void; variant?: "label" | "icon"; disabled?: boolean; align?: "left" | "right";
}) {
  const [fb, setFb] = useState("");
  const rows = [
    ...RESERVED_ROWS,
    ...properties.map((p) => ({ key: `contact.${p.key}`, type: p.type, fallback: p.fallback_value == null ? null : String(p.fallback_value), insert: `contact.${p.key}`, hint: "Contact property" })),
  ];
  return (
    <Popover
      width={340}
      align={align}
      className="max-w-[calc(100vw-32px)]"
      trigger={({ open, toggle }) =>
        variant === "icon" ? (
          <button type="button" className="icon-btn" aria-label="Insert variable" title="Insert variable" aria-expanded={open} disabled={disabled} onClick={toggle}>
            <BracketsCurly size={14} />
          </button>
        ) : (
          <button type="button" className="btn btn-ghost btn-sm" aria-expanded={open} disabled={disabled} onClick={toggle}>
            <BracketsCurly size={14} /> Insert variable
          </button>
        )
      }
    >
      {(close) => (
        <div>
          <div className="px-3 pt-3 pb-2 border-b border-line">
            <label className="label" htmlFor="merge-fallback">Fallback <span className="text-faint font-normal">used when the contact has no value</span></label>
            <input id="merge-fallback" className="input" value={fb} onChange={(e) => setFb(e.target.value)} placeholder="Leave empty to use the property's fallback" />
          </div>
          <div className="p-1 max-h-[300px] overflow-y-auto thin-scroll" role="listbox" aria-label="Variables">
            {rows.map((r, i) => {
              const fallback = r.key === "RESEND_UNSUBSCRIBE_URL" ? null : fb.trim() || r.fallback;
              return (
                <div key={r.key}>
                  {i === RESERVED_ROWS.length && <div className="menu-label">Contact properties</div>}
                  <button
                    type="button" role="option" aria-selected={false} className="menu-item !h-auto py-[6px]"
                    onClick={() => { onInsert(`{{{${r.insert}${fallback ? `|${fallback}` : ""}}}}`); close(); setFb(""); }}
                  >
                    <span className="flex-1 min-w-0">
                      <span className="block mono text-[12px] text-fg truncate">{r.key}</span>
                      <span className="block text-[11.5px] text-faint truncate">{r.hint}</span>
                    </span>
                    <span className="text-right flex-none">
                      <span className="block mono text-[11px] text-faint">{r.type}</span>
                      <span className="block text-[11px] text-faint truncate max-w-[110px]">{fallback ? <>or <span className="text-fg-2">{fallback}</span></> : "no fallback"}</span>
                    </span>
                  </button>
                </div>
              );
            })}
            {properties.length === 0 && <p className="px-3 py-2 text-[12px] text-faint">No custom contact properties yet. Add them under Audience → Properties.</p>}
          </div>
        </div>
      )}
    </Popover>
  );
}
