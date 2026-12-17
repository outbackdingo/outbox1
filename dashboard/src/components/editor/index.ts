/* Visual email editor: public API.

   Importing this module is cheap: Tiptap only loads when <EmailEditor> first renders (React.lazy, own chunk).
   Everything else here is pure TS or plain React.

   DATA
     type EmailDoc = { version: 1; styles: EmailStyles; content: JSONContent }   // store as editor_json
     DEFAULT_STYLES, emptyDoc(styles?)                // a new doc (one empty paragraph)
     parseEmailDoc(raw)  → EmailDoc | null           // validate stored JSON (object or string); styles normalised
     isDocEmpty(doc)                                  // single empty paragraph?
     normalizeStyles(raw)                             // clamp/validate any styles-ish object

   HTML
     emailHtmlFromDoc(doc) → string   full, email-safe, deterministic HTML document (inline styles, MSO fallbacks).
                                      Call it again whenever styles change (EmailStylesFields only edits styles).
     docFromHtml(html)     → EmailDoc best-effort import of existing HTML ("Import current HTML"). Never throws.

   EDITOR (lazy)
     <Suspense fallback={<EditorSkeleton />}>
       <EmailEditor
         ref={handle}                         // EmailEditorHandle (optional)
         value={doc}
         onChange={(doc, html) => edit({ editor_json: doc, html })}
         propertyKeys={["company", "plan"]}
         previewVars={{ first_name: "Ada" }}  // optional, shown on chip hover
         readOnly={!draft}
         onSelectedBlockChange={setBlock}     // optional: render <BlockAttributes> yourself
       />
     </Suspense>
     The editor renders its own canvas: styles.background around a white (styles.paper) sheet at styles.width.
     Give it a container; it grows with content. External `value.content` changes (template applied, import)
     are picked up; echoes of its own onChange are ignored, so storing the emitted doc never resets the caret.

   SELECTED BLOCK → LEFT COLUMN
     const handle = useRef<EmailEditorHandle>(null);
     const [block, setBlock] = useState<SelectedBlock | null>(null);
     <BlockAttributes block={block} styles={doc.styles}
       onChange={(attrs) => handle.current?.updateBlockAttributes(attrs, block!.pos)}
       onRemove={() => handle.current?.removeBlock(block!.pos)} />
     Without onSelectedBlockChange (or with attributes="inline") the editor shows the same fields in a small
     popover under the block instead.

   OTHER HANDLE METHODS
     focus(), insertBlock(type), insertVariable(key, fallback), insertUnsubscribeFooter(), hasUnsubscribeFooter(),
     selectBlock(pos), getSelectedBlock(), undo(), redo(), getDoc(), getHtml()

   STYLE CONTROLS
     <EmailStylesFields value={doc.styles} onChange={(styles) => { const next = { ...doc, styles };
       edit({ editor_json: next, html: emailHtmlFromDoc(next) }); }} />

   STARTERS
     STARTERS: Blank · Product update · Announcement · Newsletter (the canvas offers them when empty).

   Merge tags: variables serialize to {{{contact.KEY|FALLBACK}}} / {{{contact.KEY}}}; the unsubscribe footer links
   to {{{RESEND_UNSUBSCRIBE_URL}}}, which hasUnsubscribeTag() in components/broadcast/content.ts recognises. */
import { createElement, lazy } from "react";
import type { EmailEditorProps } from "./api";

export type { EmailDoc, EmailStyles, EmailNode, EmailFont, Align, ColumnRatio, BlockType, SelectedBlock, SelectedBlockType, InsertableBlock,
  ButtonAttrs, ImageAttrs, SpacerAttrs, ColumnsAttrs, HtmlBlockAttrs, UnsubscribeAttrs } from "./types";
export type { EmailEditorProps, EmailEditorHandle } from "./api";
export { DEFAULT_STYLES, FONT_STACKS, LIMITS, normalizeStyles } from "./styles";
export { emptyDoc, parseEmailDoc, isDocEmpty, mergeTag, safeHref, safeSrc, UNSUBSCRIBE_TAG, RESERVED_VARIABLES } from "./doc";
export { emailHtmlFromDoc } from "./serialize";
export { docFromHtml } from "./parse";
export { STARTERS, type Starter } from "./starters";
export { BlockAttributes, EmailStylesFields, ColorField, type BlockAttributesProps } from "./BlockPanel";

/** Lazy wrapper: Tiptap lands in its own chunk. Wrap in <Suspense fallback={<EditorSkeleton />}>. */
export const EmailEditor = lazy(() => import("./EmailEditor")) as React.LazyExoticComponent<(props: EmailEditorProps) => React.JSX.Element>;

/** Paper-shaped skeleton for the Suspense fallback (no spinner). */
export function EditorSkeleton({ width = 600 }: { width?: number }) {
  const line = (w: string, h = 12) => createElement("span", {
    key: w + h,
    style: {
      display: "block", width: w, height: h, borderRadius: 4, marginBottom: 14,
      background: "linear-gradient(90deg, rgba(0,0,0,0.06) 0%, rgba(0,0,0,0.025) 50%, rgba(0,0,0,0.06) 100%)", backgroundSize: "200% 100%", animation: "shimmer 1.4s linear infinite",
    },
  });
  return createElement(
    "div",
    { "aria-label": "Loading editor", style: { borderRadius: 8, background: "#f4f4f5", padding: "40px 48px 64px" } },
    createElement("div", { style: { width, maxWidth: "100%", margin: "0 auto", background: "#ffffff", padding: 40, boxSizing: "border-box" } },
      [line("46%", 22), line("92%"), line("84%"), line("61%"), line("30%", 36)]),
  );
}
