/* Visual editor integration shared by the broadcast composer and the template editor.
   The editor itself lives in components/editor (lazy Tiptap chunk); this file is the glue:
   the canvas slot (editor or the "plain HTML" empty state), the left-column strip (hint, size,
   selected-block attributes, Styles disclosure), the generated-HTML banner and small doc helpers. */
import { Suspense, useEffect, useState, type ReactNode, type Ref } from "react";
import { ArrowsClockwise, CaretRight, FileHtml, PencilSimple, Sparkle } from "@phosphor-icons/react";
import {
  BlockAttributes, EditorSkeleton, EmailEditor, EmailStylesFields, docFromHtml, emailHtmlFromDoc, emptyDoc, isDocEmpty,
  type EmailDoc, type EmailEditorHandle, type EmailNode, type EmailStyles, type SelectedBlock,
} from "../editor";
import { Button } from "../Button";
import { Modal } from "../Overlay";

/* ---------- helpers ---------- */

/** HTML for a doc; an empty doc stores no HTML so "empty content" checks still fire. */
export function htmlForDoc(doc: EmailDoc): string {
  return isDocEmpty(doc) ? "" : emailHtmlFromDoc(doc);
}

/** The footer block JSON (same shape commands.ts creates), for when no editor is mounted. */
const UNSUB_NODE: EmailNode = {
  type: "unsubscribe",
  attrs: { linkText: "Unsubscribe" },
  content: [{ type: "text", text: "You received this email because you signed up for updates from us." }],
};

export function hasUnsubscribeNode(doc: EmailDoc): boolean {
  const walk = (n: EmailNode | undefined): boolean => !!n && (n.type === "unsubscribe" || (n.content ?? []).some(walk));
  return walk(doc.content);
}

/** Append the unsubscribe footer block to a doc (no-op if it already has one). Drops a trailing empty paragraph first. */
export function appendUnsubscribe(doc: EmailDoc): EmailDoc {
  if (hasUnsubscribeNode(doc)) return doc;
  const blocks = [...(doc.content.content ?? [])];
  const last = blocks[blocks.length - 1];
  if (last && last.type === "paragraph" && !(last.content ?? []).length && blocks.length > 1) blocks.pop();
  if (blocks.length === 1 && isDocEmpty(doc)) blocks.pop();
  return { ...doc, content: { ...doc.content, type: "doc", content: [...blocks, UNSUB_NODE] } };
}

/** Matches a CSS media query (re-renders on change). */
export function useMedia(query: string): boolean {
  const get = () => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query).matches : true);
  const [on, setOn] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const m = window.matchMedia(query);
    const fn = () => setOn(m.matches);
    fn();
    m.addEventListener("change", fn);
    return () => m.removeEventListener("change", fn);
  }, [query]);
  return on;
}

/* ---------- canvas slot ---------- */

export interface VisualCanvasProps {
  /** null = the content is hand-written HTML (or empty and not started): show the empty state. */
  doc: EmailDoc | null;
  /** Current HTML, for "Import current HTML" and the replace confirm. */
  html: string;
  onChange: (doc: EmailDoc, html: string) => void;
  propertyKeys: string[];
  previewVars?: Record<string, string>;
  readOnly?: boolean;
  handleRef?: Ref<EmailEditorHandle>;
  /** Set → block settings render in the host's left column; unset → small popover under the block. */
  onSelectedBlockChange?: (b: SelectedBlock | null) => void;
  /** Max width of the canvas column (the preview paper is 680). */
  maxWidth?: number;
  /** HTML for a freshly started doc (default: "" for an empty doc). Templates need non-empty HTML. */
  htmlOf?: (d: EmailDoc) => string;
  /** What the content is called in the empty state ("This email…" / "This template…"). */
  noun?: "email" | "template";
}

export function VisualCanvas({ doc, html, onChange, propertyKeys, previewVars, readOnly, handleRef, onSelectedBlockChange, maxWidth, htmlOf = htmlForDoc, noun = "email" }: VisualCanvasProps) {
  const width = maxWidth ?? Math.max(680, (doc?.styles.width ?? 600) + 80);
  if (!doc) {
    return (
      <div className="min-w-0" style={{ maxWidth: 680 }}>
        <VisualEmpty html={html} readOnly={readOnly} noun={noun} onStart={(d) => onChange(d, htmlOf(d))} />
      </div>
    );
  }
  return (
    <div className="ox-composer-canvas min-w-0" style={{ maxWidth: width }}>
      <Suspense fallback={<EditorSkeleton width={doc.styles.width} />}>
        <EmailEditor
          ref={handleRef} value={doc} onChange={onChange} propertyKeys={propertyKeys} previewVars={previewVars} readOnly={readOnly}
          onSelectedBlockChange={onSelectedBlockChange} attributes={onSelectedBlockChange ? "external" : "inline"}
        />
      </Suspense>
    </div>
  );
}

/** HTML → Visual when there is no editor doc yet: start blank or convert the current HTML. Both confirm over existing HTML. */
function VisualEmpty({ html, readOnly, noun, onStart }: { html: string; readOnly?: boolean; noun: "email" | "template"; onStart: (d: EmailDoc) => void }) {
  const [ask, setAsk] = useState<"scratch" | "import" | null>(null);
  const hasHtml = html.trim().length > 0;
  const run = (k: "scratch" | "import") => onStart(k === "scratch" ? emptyDoc() : docFromHtml(html));
  const go = (k: "scratch" | "import") => (hasHtml ? setAsk(k) : run(k));
  return (
    <div className="ox-visual-empty" aria-label="Visual editor not started">
      <div className="ox-ghost-paper" aria-hidden>
        <span style={{ width: "38%", height: 14 }} />
        <span style={{ width: "88%" }} />
        <span style={{ width: "79%" }} />
        <span style={{ width: "54%" }} />
        <span className="ox-ghost-btn" />
        <span style={{ width: "71%" }} />
        <span style={{ width: "44%" }} />
      </div>
      <div className="mt-6 max-w-[440px]">
        <div className="text-[14px] font-semibold text-fg flex items-center gap-2"><FileHtml size={16} className="text-muted" />{hasHtml ? `This ${noun} is hand-written HTML` : "Nothing here yet"}</div>
        <p className="text-[13px] text-muted mt-1 leading-[1.55]">
          {hasHtml
            ? "The visual editor works in blocks. Convert the current HTML into blocks, or start over on a blank page. Either way the layout may change."
            : "Start on a blank page and build the email from blocks."}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {hasHtml && <Button variant="primary" icon={<ArrowsClockwise size={14} />} disabled={readOnly} onClick={() => go("import")}>Import current HTML</Button>}
          <Button variant={hasHtml ? "secondary" : "primary"} icon={<Sparkle size={14} />} disabled={readOnly} onClick={() => go("scratch")}>Start from scratch</Button>
        </div>
      </div>
      <Modal
        open={ask !== null} onClose={() => setAsk(null)}
        title={ask === "import" ? "Convert this HTML to blocks?" : "Replace the HTML with a blank page?"}
        sub={ask === "import"
          ? "Orangepost imports text, headings, lists, links, images, buttons and dividers. Anything else becomes an HTML block, and spacing may shift."
          : "The current HTML is removed and the canvas starts empty. Undo won't bring it back."}
        footer={<>
          <Button variant="ghost" onClick={() => setAsk(null)}>Cancel</Button>
          <Button variant="primary" onClick={() => { if (ask) run(ask); setAsk(null); }}>{ask === "import" ? "Convert" : "Start blank"}</Button>
        </>}
      />
    </div>
  );
}

/* ---------- left column ---------- */

/** "Type / for blocks · {{ for variables" plus the size meter. */
export function VisualHint({ size, extra }: { size: number; extra?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted min-h-[28px]">
      <span className="inline-flex items-center gap-[6px]">Type <span className="inline-grid place-items-center min-w-[18px] h-[18px] px-1 rounded-[4px] bg-[var(--active)] text-muted font-mono text-[11px] leading-none">/</span> for blocks</span>
      <span className="text-faint">·</span>
      <span className="inline-flex items-center gap-[6px]"><span className="inline-grid place-items-center min-w-[18px] h-[18px] px-1 rounded-[4px] bg-[var(--active)] text-muted font-mono text-[11px] leading-none">{"{{"}</span> for variables</span>
      {extra}
      <span className="flex-1" />
      <SizeMeter size={size} />
    </div>
  );
}

export function SizeMeter({ size }: { size: number }) {
  const warn = size > 90 * 1024;
  return (
    <span className="mono text-[12px]" style={{ color: warn ? "var(--warn)" : "var(--faint)" }} title={warn ? "Gmail clips messages over 102 KB" : "HTML size"}>
      {(size / 1024).toFixed(1)} KB
    </span>
  );
}

/** Settings for the block selected in the canvas, or a one-line pointer when none is. */
export function SelectedBlockStrip({ block, styles, handle, readOnly }: {
  block: SelectedBlock | null; styles: EmailStyles; handle: { current: EmailEditorHandle | null }; readOnly?: boolean;
}) {
  if (!block) {
    return <p className="text-[12px] text-faint">Select a button, image, spacer or columns block to edit its settings here. <span className="whitespace-nowrap"><span className="kbd !inline-grid">⌥↵</span> jumps here from the canvas.</span></p>;
  }
  return (
    // ⌥↵ in the canvas jumps here; Esc goes back to the block.
    <div className="ox-block-strip" onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) handle.current?.selectBlock(block.pos); }}>
      <BlockAttributes
        block={block} styles={styles} readOnly={readOnly}
        onChange={(attrs) => handle.current?.updateBlockAttributes(attrs, block.pos)}
        onRemove={() => handle.current?.removeBlock(block.pos)}
      />
    </div>
  );
}

const FONT_LABEL: Record<EmailStyles["font"], string> = { sans: "Sans", serif: "Serif", mono: "Mono" };

/** Colour dot for the dark chrome; near-black colours get a stronger ring so they don't vanish. */
function SwatchDot({ color }: { color: string }) {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  const n = m ? parseInt(m[1]!, 16) : 0x808080;
  const l = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  return <span className="ox-swatch-dot" style={{ background: color, boxShadow: l < 0.16 ? "inset 0 0 0 1px rgba(255,255,255,.34)" : undefined }} />;
}

/** "Styles" disclosure: the global style rows, inline like the Envelope rows (no floating panel). */
export function StylesDisclosure({ styles, onChange, readOnly }: { styles: EmailStyles; onChange: (s: EmailStyles) => void; readOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-t border-line pt-2">
      <button type="button" className="w-full h-[32px] flex items-center gap-2 text-[13px] font-medium text-fg-2 hover:text-fg transition-colors" aria-expanded={open} onClick={() => setOpen(!open)}>
        <CaretRight size={12} weight="bold" className="text-muted transition-transform" style={{ transform: open ? "rotate(90deg)" : undefined }} />
        Styles
        <span className="flex-1" />
        <span className="flex items-center gap-2 text-[12px] font-normal text-muted">
          <SwatchDot color={styles.background} />
          <SwatchDot color={styles.buttonBg} />
          <span>{FONT_LABEL[styles.font]}</span>
          <span className="mono">{styles.width}px</span>
        </span>
      </button>
      {open && (
        <div className="pt-2 pb-1">
          <fieldset disabled={readOnly} className="border-0 p-0 m-0 min-w-0">
            <EmailStylesFields value={styles} onChange={onChange} disabled={readOnly} />
          </fieldset>
        </div>
      )}
    </div>
  );
}

/* ---------- HTML tab ---------- */

/** Shown above the read-only HTML when the visual editor owns it; "Edit HTML by hand" detaches after a confirm. */
export function GeneratedBanner({ onDetach, readOnly }: { onDetach: () => void; readOnly?: boolean }) {
  const [ask, setAsk] = useState(false);
  return (
    <div className="flex items-center gap-3 mb-2 min-h-[28px]">
      <span className="text-[12px] text-muted flex items-center gap-2 min-w-0">
        <span className="ox-swatch-dot" style={{ background: "var(--accent)", width: 7, height: 7 }} />
        <span className="truncate">Generated by the visual editor · read-only</span>
      </span>
      <span className="flex-1" />
      <Button size="sm" variant="ghost" icon={<PencilSimple size={13} />} disabled={readOnly} onClick={() => setAsk(true)}>Edit HTML by hand</Button>
      <Modal
        open={ask} onClose={() => setAsk(false)} title="Edit the HTML by hand?"
        sub="This detaches the email from the visual editor. The HTML stays exactly as it is, but the blocks are discarded, so later changes happen in code only."
        footer={<>
          <Button variant="ghost" onClick={() => setAsk(false)}>Cancel</Button>
          <Button variant="primary" onClick={() => { setAsk(false); onDetach(); }}>Detach and edit HTML</Button>
        </>}
      />
    </div>
  );
}
