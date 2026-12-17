import { useMemo, useRef } from "react";
import { BracketsCurly, CheckCircle, LinkSimple } from "@phosphor-icons/react";
import { Button, Menu, fmtBytes, type MenuItem } from "../../ui";
import { Gutter, WRAP, WrapMirror, useWrapRows } from "../broadcast/HtmlEditor";

/* ---------- HTML editor (textarea + line gutter, on the page background with one hairline) ---------- */

export function HtmlEditor({ value, onChange, variables, readOnly }: { value: string; onChange: (v: string) => void; variables: string[]; readOnly?: boolean }) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const logical = useMemo(() => value.split("\n"), [value]);
  const rows = useWrapRows(logical, mirror);
  // Size to the content (soft-wrapped rows) between 180px and 70vh, so a short email has no tall empty box.
  const height = Math.max(180, rows.reduce((a, b) => a + b, 0) * 20 + 22);
  const size = useMemo(() => new TextEncoder().encode(value).length, [value]);
  const hasUnsub = /\{\{\{?\s*(RESEND_UNSUBSCRIBE_URL|UNSUBSCRIBE_URL)/i.test(value);
  const insert = (text: string) => {
    const el = ta.current;
    if (!el) { onChange(value + text); return; }
    const a = el.selectionStart, b = el.selectionEnd;
    const next = value.slice(0, a) + text + value.slice(b);
    onChange(next);
    requestAnimationFrame(() => { el.focus(); el.selectionStart = el.selectionEnd = a + text.length; });
  };
  const items: MenuItem[] = [
    ...variables.filter(Boolean).map((k, i) => ({ key: `v-${k}`, label: <span className="mono">{k}</span>, group: i === 0 ? "Template variables" : undefined, onSelect: () => insert(`{{{${k}}}}`) })),
    ...["first_name", "last_name", "email"].map((k, i) => ({ key: `c-${k}`, label: <span className="mono">contact.{k}</span>, group: i === 0 ? "Contact" : undefined, separator: i === 0 && variables.length > 0, onSelect: () => insert(`{{{contact.${k}${k === "first_name" ? "|there" : ""}}}}`) })),
    { key: "unsub", label: <span className="mono">RESEND_UNSUBSCRIBE_URL</span>, separator: true, onSelect: () => insert("{{{RESEND_UNSUBSCRIBE_URL}}}") },
  ];
  return (
    <div>
      {!readOnly && <div className="flex flex-wrap items-center gap-1 mb-2 min-h-[28px]">
        {!readOnly && <Menu label="Insert variable" triggerClass="btn btn-ghost btn-sm" width={240} trigger={<><BracketsCurly size={13} /> Insert variable</>} items={items} />}
        {!readOnly && <Button size="sm" variant="ghost" icon={<LinkSimple size={13} />} onClick={() => insert(`<a href="{{{RESEND_UNSUBSCRIBE_URL}}}">Unsubscribe</a>`)}>Unsubscribe link</Button>}
        <span className="flex-1" />
        <span className={`mono text-[12px] ${size > 90 * 1024 ? "text-warn" : "text-faint"}`} title={size > 90 * 1024 ? "Gmail clips messages over 102 KB" : undefined}>{fmtBytes(size)}</span>
      </div>}
      <div className="flex rounded-[12px] border border-line overflow-hidden focus-within:border-[var(--line-focus)] transition-colors">
        <div ref={gutter} aria-hidden className="w-[36px] flex-none overflow-hidden py-[10px] text-right pr-2 select-none mono text-[12.5px] leading-[20px] text-faint" style={{ maxHeight: "70vh" }}>
          <Gutter rows={rows} />
        </div>
        <div className="relative flex-1 min-w-0 flex">
        <WrapMirror lines={logical} mirrorRef={mirror} padding="10px 12px 10px 0" font={{ fontFamily: "var(--font-mono)", fontSize: 12.5, lineHeight: "20px", tabSize: 2 }} />
        <textarea
          ref={ta} value={value} spellCheck={false} aria-label="HTML" readOnly={readOnly}
          onChange={(e) => onChange(e.target.value)}
          onScroll={(e) => { if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop; }}
          onKeyDown={(e) => { if (e.key === "Tab" && !e.shiftKey && !readOnly) { e.preventDefault(); insert("  "); } }}
          className="flex-1 min-w-0 max-h-[70vh] bg-transparent outline-none border-0 resize-none py-[10px] pr-3 mono text-[12.5px] leading-[20px] text-fg-2 overflow-y-auto overflow-x-hidden thin-scroll"
          style={{ ...WRAP, tabSize: 2, height }}
        />
        </div>
      </div>
      <p className={`text-[12px] mt-2 flex items-start gap-2 ${hasUnsub ? "text-muted" : "text-warn"}`}>
        {hasUnsub
          ? <><CheckCircle size={13} weight="bold" className="text-ok mt-[2px] flex-none" /><span>Unsubscribe link found. Broadcasts add the one-click header on send.</span></>
          : <>No unsubscribe link. Fine for receipts; a broadcast using this template gets Orangepost's footer appended.</>}
      </p>
    </div>
  );
}
