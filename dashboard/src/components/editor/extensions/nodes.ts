/* Custom Tiptap nodes: button, image, spacer, columns/column, unsubscribe footer, HTML block, variable.
   Paragraph, headings, lists, quote, code block, divider (horizontalRule) and the marks come from StarterKit.
   Every node has parseHTML/renderHTML (copy/paste between editors) and a serializer case in serialize.ts. */
import { InputRule, Node, mergeAttributes, nodePasteRule } from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { mergeTag, safeSrc, sanitizeFallback, sanitizeKey } from "../doc";
import { ButtonView, HtmlBlockView, ImageView, SpacerView, UnsubscribeView, VariableView } from "../NodeViews";

const attr = (name: string, fallback: unknown, parse: (v: string) => unknown = (v) => v) => ({
  default: fallback,
  parseHTML: (el: HTMLElement) => {
    const v = el.getAttribute(`data-${name}`);
    return v === null ? fallback : parse(v);
  },
  renderHTML: (attrs: Record<string, unknown>) => (attrs[name] === null || attrs[name] === undefined ? {} : { [`data-${name}`]: String(attrs[name]) }),
});
const toAlign = (v: string) => (v === "center" || v === "right" ? v : "left");
const toNum = (v: string) => Number(v) || 0;

/** Enter inside a single-line block (button label, footer text) jumps to a new paragraph below it. */
function exitBelow(this: { editor: import("@tiptap/core").Editor; name: string }) {
  const { state, view } = this.editor;
  const { $from } = state.selection;
  if ($from.parent.type.name !== this.name) return false;
  const after = $from.after();
  const tr = state.tr.insert(after, state.schema.nodes.paragraph!.create());
  tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView();
  view.dispatch(tr);
  return true;
}

export const EmailButton = Node.create({
  name: "button",
  group: "block",
  content: "(text | variable)*",
  marks: "",
  defining: true,
  isolating: true,
  selectable: true,
  addAttributes() {
    return {
      href: attr("href", ""),
      align: attr("align", "left", toAlign),
      bg: attr("bg", null),
      color: attr("color", null),
      fullWidth: attr("full-width", false, (v) => v === "true"),
    };
  },
  parseHTML() { return [{ tag: 'a[data-type="button"]', priority: 60 }]; },
  renderHTML({ HTMLAttributes }) { return ["a", mergeAttributes({ "data-type": "button" }, HTMLAttributes), 0]; },
  addNodeView() { return ReactNodeViewRenderer(ButtonView, { contentDOMElementTag: "span" }); },
  addKeyboardShortcuts() { return { Enter: exitBelow.bind(this) }; },
});

export const EmailImage = Node.create({
  name: "image",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      // Pasted data:/blob:/cid:/relative sources never reach editor_json (the serializer would drop them anyway,
      // and a pasted base64 screenshot can push the doc past the 1 MB save limit). The block shows its URL field.
      src: { default: "", parseHTML: (el) => safeSrc(el.getAttribute("src") ?? ""), renderHTML: (a) => ({ src: a.src || null }) },
      alt: { default: "", parseHTML: (el) => el.getAttribute("alt") ?? "", renderHTML: (a) => ({ alt: a.alt ?? "" }) },
      width: {
        default: 100,
        parseHTML: (el) => {
          const d = el.getAttribute("data-width");
          if (d) return toNum(d) || 100;
          const w = Number(el.getAttribute("width"));
          return w > 0 ? Math.round(w) : 100;
        },
        renderHTML: (a) => ({ "data-width": String(a.width) }),
      },
      widthUnit: {
        default: "%",
        parseHTML: (el) => el.getAttribute("data-width-unit") ?? (Number(el.getAttribute("width")) > 0 ? "px" : "%"),
        renderHTML: (a) => ({ "data-width-unit": a.widthUnit }),
      },
      align: attr("align", "center", toAlign),
      href: attr("href", ""),
    };
  },
  parseHTML() { return [{ tag: "img[src]" }]; },
  renderHTML({ HTMLAttributes }) { return ["img", mergeAttributes({ "data-type": "image" }, HTMLAttributes)]; },
  addNodeView() { return ReactNodeViewRenderer(ImageView); },
});

export const Spacer = Node.create({
  name: "spacer",
  group: "block",
  atom: true,
  selectable: true,
  addAttributes() { return { height: attr("height", 24, (v) => Math.min(64, Math.max(8, toNum(v) || 24))) }; },
  parseHTML() { return [{ tag: 'div[data-type="spacer"]' }]; },
  renderHTML({ node, HTMLAttributes }) {
    return ["div", mergeAttributes({ "data-type": "spacer", style: `height:${node.attrs.height}px` }, HTMLAttributes)];
  },
  addNodeView() { return ReactNodeViewRenderer(SpacerView); },
});

export const COLUMN_CONTENT = "(paragraph | heading | bulletList | orderedList | image | button | spacer | horizontalRule)+";

export const Columns = Node.create({
  name: "columns",
  group: "block",
  content: "column column",
  isolating: true,
  defining: true,
  selectable: true,
  addAttributes() { return { ratio: attr("ratio", "50/50", (v) => (v === "33/67" || v === "67/33" ? v : "50/50")) }; },
  parseHTML() { return [{ tag: 'div[data-type="columns"]' }]; },
  renderHTML({ HTMLAttributes }) { return ["div", mergeAttributes({ "data-type": "columns", class: "ox-columns" }, HTMLAttributes), 0]; },
});

export const Column = Node.create({
  name: "column",
  content: COLUMN_CONTENT,
  isolating: true,
  parseHTML() { return [{ tag: 'div[data-type="column"]' }]; },
  renderHTML({ HTMLAttributes }) { return ["div", mergeAttributes({ "data-type": "column", class: "ox-column" }, HTMLAttributes), 0]; },
});

export const Unsubscribe = Node.create({
  name: "unsubscribe",
  group: "block",
  content: "(text | variable)*",
  marks: "",
  defining: true,
  isolating: true,
  addAttributes() { return { linkText: attr("link-text", "Unsubscribe") }; },
  parseHTML() { return [{ tag: 'p[data-type="unsubscribe"]', priority: 60 }]; },
  renderHTML({ HTMLAttributes }) { return ["p", mergeAttributes({ "data-type": "unsubscribe" }, HTMLAttributes), 0]; },
  addNodeView() { return ReactNodeViewRenderer(UnsubscribeView, { contentDOMElementTag: "span" }); },
  addKeyboardShortcuts() { return { Enter: exitBelow.bind(this) }; },
});

export const HtmlBlock = Node.create({
  name: "htmlBlock",
  group: "block",
  atom: true,
  selectable: true,
  addAttributes() {
    return { html: { default: "", parseHTML: (el) => el.getAttribute("data-html") ?? "", renderHTML: (a) => ({ "data-html": a.html }) } };
  },
  parseHTML() { return [{ tag: 'div[data-type="html-block"]' }]; },
  renderHTML({ HTMLAttributes }) { return ["div", mergeAttributes({ "data-type": "html-block" }, HTMLAttributes)]; },
  addNodeView() { return ReactNodeViewRenderer(HtmlBlockView); },
});

const TAG_INPUT = /\{\{\{\s*(?:contact\.)?([A-Za-z0-9_.]+)\s*(?:\|\s*([^}"]*?))?\s*\}\}\}$/;
const TAG_PASTE = /\{\{\{?\s*(?:contact\.)?([A-Za-z0-9_.]+)\s*(?:\|\s*([^}"]*?))?\s*\}?\}\}/g;
const isVariableKey = (k: string) => !/^(RESEND_)?UNSUBSCRIBE(_URL)?$/i.test(k);

export const Variable = Node.create({
  name: "variable",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      key: { default: "", parseHTML: (el) => sanitizeKey(el.getAttribute("data-key") ?? ""), renderHTML: (a) => ({ "data-key": a.key }) },
      fallback: { default: "", parseHTML: (el) => sanitizeFallback(el.getAttribute("data-fallback") ?? ""), renderHTML: (a) => ({ "data-fallback": a.fallback }) },
    };
  },
  parseHTML() { return [{ tag: 'span[data-type="variable"]' }]; },
  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes({ "data-type": "variable" }, HTMLAttributes), mergeTag(node.attrs.key, node.attrs.fallback)];
  },
  renderText({ node }) { return mergeTag(node.attrs.key, node.attrs.fallback); },
  addNodeView() { return ReactNodeViewRenderer(VariableView, { as: "span", className: "ox-var-wrap" }); },
  addInputRules() {
    const type = this.type;
    return [
      new InputRule({
        find: TAG_INPUT,
        handler: ({ state, range, match }) => {
          if (!isVariableKey(match[1] ?? "")) return null;
          state.tr.replaceWith(range.from, range.to, type.create({ key: sanitizeKey(match[1]), fallback: sanitizeFallback(match[2] ?? "") }));
        },
      }),
    ];
  },
  addPasteRules() {
    return [
      nodePasteRule({
        find: TAG_PASTE,
        type: this.type,
        getAttributes: (m) => (isVariableKey(m[1] ?? "") ? { key: sanitizeKey(m[1]), fallback: sanitizeFallback(m[2] ?? "") } : false),
      }),
    ];
  },
});

export const EMAIL_NODES = [EmailButton, EmailImage, Spacer, Columns, Column, Unsubscribe, HtmlBlock, Variable];
