/* HTML \u2192 EmailDoc, best effort. Used by "Import current HTML" / "Open in visual editor".
   Pure TS with its own tolerant tokenizer (no DOMParser), so it runs the same in the browser and in the node
   test. It understands paragraphs, headings, lists, quotes, pre, links, inline marks, images, hr, buttons drawn
   as links, merge tags, and the editor's own output (columns, spacers, dividers, HTML blocks, the unsubscribe
   footer and the paper styles), so emailHtmlFromDoc \u2192 docFromHtml \u2192 emailHtmlFromDoc is stable. */
import { DEFAULT_STYLES, UNDERLINE, normHex } from "./styles";
import { emptyDoc, sanitizeFallback, sanitizeKey } from "./doc";
import type { EmailDoc, EmailFont, EmailNode, EmailStyles } from "./types";

/* ---------- tokenizer / tree ---------- */

interface El { tag: string; attrs: Record<string, string>; children: Child[]; start: number; end: number }
type Child = El | string;

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "title", "textarea", "xmp", "noscript"]);
const CLOSES_P = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "table", "blockquote", "pre", "hr", "section", "header", "footer", "center"]);

function parseAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (const m of src.matchAll(re)) out[m[1]!.toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  return out;
}

export function parseTree(html: string): El {
  const root: El = { tag: "#root", attrs: {}, children: [], start: 0, end: html.length };
  const stack: El[] = [root];
  const top = () => stack[stack.length - 1]!;
  const closeTo = (tag: string, at: number) => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (stack[i]!.tag === tag) {
        while (stack.length > i) stack.pop()!.end = at;
        return;
      }
    }
  };
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt === -1) { top().children.push(html.slice(i)); break; }
    if (lt > i) top().children.push(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) {
      const e = html.indexOf("-->", lt + 4);
      i = e === -1 ? n : e + 3;
      continue;
    }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const e = html.indexOf(">", lt);
      i = e === -1 ? n : e + 1;
      continue;
    }
    const m = /^<(\/?)([A-Za-z][A-Za-z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(html.slice(lt, lt + 4000));
    if (!m) { top().children.push("<"); i = lt + 1; continue; }
    const tag = m[2]!.toLowerCase();
    const after = lt + m[0].length;
    if (m[1]) {
      closeTo(tag, lt);
      i = after;
      continue;
    }
    if (tag === "p" || tag === "li" || tag === "tr" || tag === "td" || tag === "th" || CLOSES_P.has(tag)) {
      const cur = top().tag;
      if (cur === "p" && CLOSES_P.has(tag)) closeTo("p", lt);
      else if (tag === "li" && cur === "li") closeTo("li", lt);
      else if ((tag === "td" || tag === "th") && (cur === "td" || cur === "th")) closeTo(cur, lt);
      else if (tag === "tr" && (cur === "td" || cur === "th" || cur === "tr")) closeTo("tr", lt);
    }
    const el: El = { tag, attrs: parseAttrs(m[3] ?? ""), children: [], start: after, end: after };
    top().children.push(el);
    if (RAW.has(tag)) {
      const close = html.toLowerCase().indexOf(`</${tag}`, after);
      const stop = close === -1 ? n : close;
      el.end = stop;
      const gt = close === -1 ? n : html.indexOf(">", close);
      i = gt === -1 ? n : gt + 1;
      continue;
    }
    if (!VOID.has(tag) && !m[3]!.trim().endsWith("/")) stack.push(el);
    i = after;
  }
  while (stack.length > 1) stack.pop()!.end = n;
  return root;
}

/* ---------- entities ---------- */

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "\u00a9", reg: "\u00ae", trade: "\u2122",
  mdash: "\u2014", ndash: "\u2013", hellip: "\u2026", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d",
  middot: "\u00b7", bull: "\u2022", zwnj: "\u200c", zwj: "\u200d", rarr: "\u2192", larr: "\u2190", times: "\u00d7", euro: "\u20ac", pound: "\u00a3",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/* ---------- helpers ---------- */

const css = (el: El, prop: string): string | null => {
  const st = el.attrs.style;
  if (!st) return null;
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, "i").exec(st);
  return m ? m[1]!.replace(/!important/i, "").trim() : null;
};
const classes = (el: El) => (el.attrs.class ?? "").split(/\s+/);
const hasClass = (el: El, c: string) => classes(el).includes(c);
const kids = (el: El) => el.children.filter((c): c is El => typeof c !== "string");

function colorOf(v: string | null | undefined): string | null {
  if (!v) return null;
  const hex = normHex(v);
  if (hex) return hex;
  const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(v);
  return m ? `#${[m[1], m[2], m[3]].map((x) => Math.min(255, Number(x)).toString(16).padStart(2, "0")).join("")}` : null;
}
const px = (v: string | null | undefined): number | null => {
  if (!v) return null;
  const m = /^(\d+(?:\.\d+)?)(px)?$/i.exec(v.trim());
  return m ? Math.round(Number(m[1])) : null;
};
const alignOf = (el: El): "left" | "center" | "right" | null => {
  const a = (el.attrs.align || css(el, "text-align") || "").toLowerCase();
  if (el.tag === "center") return "center";
  return a === "left" || a === "center" || a === "right" ? a : null;
};

function textContent(el: Child): string {
  return typeof el === "string" ? decodeEntities(el) : el.tag === "br" ? "\n" : el.children.map(textContent).join("");
}
function hidden(el: El): boolean {
  const d = css(el, "display");
  return (d !== null && /none/i.test(d)) || el.attrs.hidden !== undefined || (css(el, "max-height") === "0" && css(el, "overflow") === "hidden");
}

const MERGE_RE = /\{\{\{?\s*([A-Za-z0-9_.]+)(?:\s*\|\s*("?)([^}"]*)\2)?\s*\}?\}\}/g;
const VARIABLE_KEY = (k: string) => /^contact\./i.test(k) || /^(first_name|last_name|email)$/i.test(k);
const UNSUB_RE = /\{\{\{?\s*(?:RESEND_)?UNSUBSCRIBE(?:_URL)?\s*\}?\}\}/i;

/* ---------- walker ---------- */

type Mark = { type: string; attrs?: Record<string, any> };
interface Found { link?: string | null; button?: { bg: string; color: string; radius: number | null } | null }
interface State {
  blocks: EmailNode[];
  pending: EmailNode[];
  para: { type: "paragraph" | "heading"; attrs: Record<string, any> };
  textAlign: "left" | "center" | "right";
  blockAlign: "left" | "center" | "right";
  cw: number;
  found: Found;
}

const newState = (parent: Pick<State, "textAlign" | "blockAlign" | "cw" | "found">): State => ({
  blocks: [], pending: [], para: { type: "paragraph", attrs: {} }, textAlign: parent.textAlign, blockAlign: parent.blockAlign, cw: parent.cw, found: parent.found,
});

function sameMarks(a?: Mark[], b?: Mark[]) {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

/** Collapse whitespace, trim edges, merge text runs and split merge tags into variable nodes. */
function normalizeInline(nodes: EmailNode[]): EmailNode[] {
  const out: EmailNode[] = [];
  for (const n of nodes) {
    if (n.type !== "text") { out.push(n); continue; }
    const text = (n.text ?? "").replace(/[\t\n\r\f ]+/g, " ");
    const prev = out[out.length - 1];
    if (prev?.type === "text" && sameMarks(prev.marks, n.marks)) prev.text += text;
    else out.push({ ...n, text });
  }
  // trim around edges and hard breaks
  for (let i = 0; i < out.length; i++) {
    const n = out[i]!;
    if (n.type !== "text") continue;
    const before = i === 0 || out[i - 1]!.type === "hardBreak";
    const after = i === out.length - 1 || out[i + 1]!.type === "hardBreak";
    let t = n.text!.replace(/\u00a0/g, " ");
    if (before) t = t.replace(/^ +/, "");
    if (after) t = t.replace(/ +$/, "");
    n.text = t;
  }
  // collapse double spaces across node boundaries
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1]!, b = out[i]!;
    if (a.type === "text" && b.type === "text" && a.text!.endsWith(" ") && b.text!.startsWith(" ")) b.text = b.text!.slice(1);
  }
  const res: EmailNode[] = [];
  for (const n of out) {
    if (n.type !== "text") { res.push(n); continue; }
    const t = n.text ?? "";
    let last = 0;
    for (const m of t.matchAll(MERGE_RE)) {
      if (!VARIABLE_KEY(m[1]!)) continue;
      const idx = m.index ?? 0;
      if (idx > last) res.push({ ...n, text: t.slice(last, idx) });
      const v: EmailNode = { type: "variable", attrs: { key: sanitizeKey(m[1]!), fallback: m[3] !== undefined ? sanitizeFallback(m[3]) : "" } };
      if (n.marks?.length) v.marks = n.marks;
      res.push(v);
      last = idx + m[0].length;
    }
    if (last < t.length) res.push(last === 0 ? n : { ...n, text: t.slice(last) });
  }
  while (res.length && res[res.length - 1]!.type === "hardBreak") res.pop();
  while (res.length && res[0]!.type === "hardBreak") res.shift();
  return res.filter((n) => n.type !== "text" || (n.text ?? "") !== "");
}

function flush(st: State, keepEmpty = false) {
  const inline = normalizeInline(st.pending);
  st.pending = [];
  if (!inline.length) {
    if (keepEmpty && st.para.type === "paragraph") st.blocks.push({ type: "paragraph" });
    return;
  }
  const { type, attrs } = st.para;
  if (type === "paragraph") {
    const isUnsub = (n: EmailNode) => !!n.marks?.some((m) => m.type === "link" && UNSUB_RE.test(String(m.attrs?.href ?? "")));
    const hasLink = (n: EmailNode) => !!n.marks?.some((m) => m.type === "link");
    const unsub = inline.findIndex(isUnsub);
    // Only a plain "text … <a>Unsubscribe</a>" paragraph becomes the footer block: the block shows the link last
    // and keeps no other marks, so anything else (a second link, text after the link) stays a normal paragraph
    // with a link to the unsubscribe tag, which the worker still recognises.
    let lastRun = inline.length - 1;
    while (lastRun > unsub && inline[lastRun]!.type === "text" && !isUnsub(inline[lastRun]!) && !(inline[lastRun]!.text ?? "").trim()) lastRun--;
    const footerShaped = unsub !== -1 && isUnsub(inline[lastRun]!) && inline.every((n) => isUnsub(n) || !hasLink(n))
      && inline.slice(unsub, lastRun + 1).every(isUnsub);
    if (footerShaped) {
      const linkText = inline.filter(isUnsub).map((n) => n.text ?? "").join("").trim();
      const rest = inline
        .filter((n) => !isUnsub(n))
        .filter((n) => n.type === "text" || n.type === "variable")
        .map(({ marks: _m, ...n }) => n);
      if (rest.length && rest[rest.length - 1]!.type === "text") rest[rest.length - 1]!.text = rest[rest.length - 1]!.text!.replace(/\s+$/, "");
      const content = rest.filter((n) => n.type !== "text" || n.text);
      const node: EmailNode = { type: "unsubscribe", attrs: { linkText: linkText || "Unsubscribe" } };
      if (content.length) node.content = content;
      st.blocks.push(node);
      return;
    }
  }
  const a: Record<string, any> = { ...attrs };
  const align = attrs.textAlign ?? st.textAlign;
  if (align !== "left") a.textAlign = align;
  else delete a.textAlign;
  const node: EmailNode = { type, content: inline };
  if (Object.keys(a).length) node.attrs = a;
  st.blocks.push(node);
}

function pushText(st: State, text: string, marks: Mark[]) {
  if (!text) return;
  const n: EmailNode = { type: "text", text };
  if (marks.length) n.marks = marks;
  st.pending.push(n);
}

function isButtonLink(a: El, parent: El | null): boolean {
  if (hasClass(a, "button") || hasClass(a, "btn")) return true;
  const hasPad = !!(css(a, "padding") || css(a, "padding-top"));
  const hasBg = !!(css(a, "background-color") || css(a, "background") || (parent && (parent.attrs.bgcolor || css(parent, "background-color"))));
  return hasPad && hasBg;
}

function imageNode(img: El, st: State, href: string | null): EmailNode | null {
  const src = (img.attrs.src ?? "").trim();
  if (!src) return null;
  const maxW = px(css(img, "max-width"));
  const wAttr = px(img.attrs.width ?? null);
  const wCss = css(img, "width");
  const pctCss = wCss && /%$/.test(wCss) && !maxW ? Math.round(parseFloat(wCss)) : null;
  let width = 100;
  let widthUnit: "%" | "px" = "%";
  const pxW = maxW ?? wAttr ?? px(wCss);
  if (pctCss) width = Math.max(10, Math.min(100, pctCss));
  else if (pxW && pxW < st.cw) { width = pxW; widthUnit = "px"; }
  const m = css(img, "margin") ?? "";
  const align = /auto\s*$/.test(m) && /^0(px)?\s+auto/.test(m) ? "center" : /^0(px)?\s+0(px)?\s+0(px)?\s+auto/.test(m) ? "right" : (alignOf(img) ?? st.blockAlign);
  return { type: "image", attrs: { src, alt: img.attrs.alt ?? "", width, widthUnit, align, href: href ?? "" } };
}

function buttonNode(a: El, parent: El | null, st: State): EmailNode {
  const label = textContent(a).replace(/\s+/g, " ").trim() || "Button";
  const bg = colorOf(css(a, "background-color") ?? css(a, "background")) ?? colorOf(parent?.attrs.bgcolor) ?? colorOf(parent ? css(parent, "background-color") : null);
  const color = colorOf(css(a, "color"));
  const radius = px(css(a, "border-radius")) ?? (parent ? px(css(parent, "border-radius")) : null);
  if (!st.found.button && bg) st.found.button = { bg, color: color ?? DEFAULT_STYLES.buttonText, radius };
  const inline = normalizeInline([{ type: "text", text: label }]);
  return {
    type: "button",
    attrs: { href: a.attrs.href ?? "", align: st.blockAlign, bg: bg ?? null, color: color ?? null, fullWidth: /^block$/i.test(css(a, "display") ?? "") },
    content: inline,
  };
}

const INLINE_MARKS: Record<string, Mark> = {
  strong: { type: "bold" }, b: { type: "bold" }, em: { type: "italic" }, i: { type: "italic" }, u: { type: UNDERLINE }, ins: { type: UNDERLINE },
  s: { type: "strike" }, strike: { type: "strike" }, del: { type: "strike" }, code: { type: "code" }, kbd: { type: "code" }, tt: { type: "code" },
};
const SKIP = new Set(["head", "style", "script", "title", "meta", "link", "noscript", "xml", "template", "svg", "button", "input", "select", "form", "iframe", "object", "video", "audio"]);
const BLOCK_CONTAINERS = new Set(["div", "table", "tbody", "thead", "tfoot", "tr", "td", "th", "center", "section", "article", "header", "footer", "main", "aside", "nav", "body", "html", "figure", "figcaption", "address", "dl", "dd", "dt", "#root"]);

function walk(c: Child, st: State, marks: Mark[], parent: El | null, src: string) {
  if (typeof c === "string") { pushText(st, decodeEntities(c), marks); return; }
  const el = c;
  if (SKIP.has(el.tag) || el.tag.includes(":") || hidden(el)) return;
  const tag = el.tag;
  const each = (s: State, m: Mark[] = marks) => { for (const k of el.children) walk(k, s, m, el, src); };

  if (INLINE_MARKS[tag]) { each(st, [...marks, INLINE_MARKS[tag]!]); return; }
  switch (tag) {
    case "br": st.pending.push({ type: "hardBreak" }); return;
    case "span": case "font": case "small": case "sup": case "sub": case "label": case "abbr": case "mark": case "big": case "q": case "cite": {
      const m = [...marks];
      const color = colorOf(css(el, "color") ?? el.attrs.color);
      if (color) m.push({ type: "textStyle", attrs: { color } });
      const fw = css(el, "font-weight");
      if (fw && (/bold/i.test(fw) || Number(fw) >= 600)) m.push({ type: "bold" });
      if (/italic/i.test(css(el, "font-style") ?? "")) m.push({ type: "italic" });
      if (/line-through/i.test(css(el, "text-decoration") ?? "")) m.push({ type: "strike" });
      each(st, m);
      return;
    }
    case "a": {
      const href = el.attrs.href ?? "";
      const onlyImg = kids(el).length === 1 && kids(el)[0]!.tag === "img" && !textContent(el).trim();
      if (onlyImg) {
        flush(st);
        const img = imageNode(kids(el)[0]!, st, href);
        if (img) st.blocks.push(img);
        return;
      }
      if (isButtonLink(el, parent)) {
        flush(st);
        st.blocks.push(buttonNode(el, parent, st));
        return;
      }
      if (!st.found.link && !UNSUB_RE.test(href)) st.found.link = colorOf(css(el, "color"));
      each(st, href ? [{ type: "link", attrs: { href } }, ...marks.filter((m) => m.type !== "link")] : marks);
      return;
    }
    case "img": {
      flush(st);
      const img = imageNode(el, st, null);
      if (img) st.blocks.push(img);
      return;
    }
    case "p": case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": {
      flush(st);
      const level = tag === "p" ? 0 : Math.min(3, Number(tag[1]));
      const own = alignOf(el);
      st.para = level ? { type: "heading", attrs: { level, ...(own ? { textAlign: own } : {}) } } : { type: "paragraph", attrs: own ? { textAlign: own } : {} };
      each(st);
      flush(st, level === 0 && !kids(el).some((k) => k.tag === "img" || k.tag === "a"));
      st.para = { type: "paragraph", attrs: {} };
      return;
    }
    case "ul": case "ol": {
      flush(st);
      st.blocks.push(listNode(el, st, src));
      return;
    }
    case "blockquote": {
      flush(st);
      const sub = newState({ ...st, cw: st.cw - 19 });
      each(sub, []);
      flush(sub);
      st.blocks.push({ type: "blockquote", content: sub.blocks.length ? sub.blocks : [{ type: "paragraph" }] });
      return;
    }
    case "pre": {
      flush(st);
      const text = textContent(el).replace(/^\n/, "").replace(/\n$/, "");
      st.blocks.push(text ? { type: "codeBlock", content: [{ type: "text", text }] } : { type: "codeBlock" });
      return;
    }
    case "hr": flush(st); st.blocks.push({ type: "horizontalRule" }); return;
  }

  if (tag === "div" && hasClass(el, "ox-html")) {
    flush(st);
    st.blocks.push({ type: "htmlBlock", attrs: { html: src.slice(el.start, el.end) } });
    return;
  }
  if (tag === "table" && hasClass(el, "ox-spacer")) {
    flush(st);
    const td = findFirst(el, (e) => e.tag === "td");
    st.blocks.push({ type: "spacer", attrs: { height: Math.max(8, Math.min(64, px(td?.attrs.height ?? null) ?? px(td ? css(td, "height") : null) ?? 24)) } });
    return;
  }
  if (tag === "table" && hasClass(el, "ox-divider")) { flush(st); st.blocks.push({ type: "horizontalRule" }); return; }
  if (tag === "tr") {
    const cols = kids(el).filter((k) => (k.tag === "td" || k.tag === "th") && hasClass(k, "ox-col"));
    if (cols.length === 2) {
      flush(st);
      const w = cols.map((k) => px(k.attrs.width ?? null) ?? 1);
      const r = w[0]! / (w[0]! + w[1]!);
      const ratio = r < 0.42 ? "33/67" : r > 0.58 ? "67/33" : "50/50";
      const content = cols.map((col, i) => {
        const sub = newState({ ...st, cw: w[i]! > 1 ? w[i]! : Math.round(st.cw / 2), textAlign: "left" });
        for (const k of col.children) walk(k, sub, [], col, src);
        flush(sub);
        return { type: "column", content: sub.blocks.length ? sub.blocks : [{ type: "paragraph" }] };
      });
      st.blocks.push({ type: "columns", attrs: { ratio }, content });
      return;
    }
  }
  if (BLOCK_CONTAINERS.has(tag)) {
    flush(st);
    const saved = { textAlign: st.textAlign, blockAlign: st.blockAlign };
    const own = alignOf(el);
    if (tag === "table") st.textAlign = "left";
    const filled = tag === "td" && !!(el.attrs.bgcolor || css(el, "background-color"));
    if (own) { if (!filled) st.blockAlign = own; if (tag !== "table") st.textAlign = own; }
    each(st);
    flush(st);
    st.textAlign = saved.textAlign;
    st.blockAlign = saved.blockAlign;
    return;
  }
  each(st);
}

function findFirst(el: El, pred: (e: El) => boolean): El | null {
  for (const k of kids(el)) {
    if (pred(k)) return k;
    const f = findFirst(k, pred);
    if (f) return f;
  }
  return null;
}

function listNode(el: El, st: State, src: string): EmailNode {
  const items: EmailNode[] = [];
  for (const li of kids(el)) {
    if (li.tag !== "li") continue;
    const sub = newState({ ...st, textAlign: "left", cw: st.cw - 26 });
    const content: EmailNode[] = [];
    for (const k of li.children) {
      if (typeof k !== "string" && (k.tag === "ul" || k.tag === "ol")) {
        flush(sub);
        content.push(...sub.blocks.splice(0).map(toPara), listNode(k, sub, src));
      } else walk(k, sub, [], li, src);
    }
    flush(sub);
    content.push(...sub.blocks.map(toPara));
    if (!content.length || content[0]!.type !== "paragraph") content.unshift({ type: "paragraph" });
    items.push({ type: "listItem", content });
  }
  const node: EmailNode = { type: el.tag === "ol" ? "orderedList" : "bulletList", content: items.length ? items : [{ type: "listItem", content: [{ type: "paragraph" }] }] };
  const start = Number(el.attrs.start);
  if (el.tag === "ol" && start > 1) node.attrs = { start };
  return node;
}

/** List items only hold paragraphs and lists: flatten anything else into a paragraph. */
function toPara(n: EmailNode): EmailNode {
  if (n.type === "paragraph" || n.type === "bulletList" || n.type === "orderedList") return n;
  if (n.type === "heading") return { type: "paragraph", content: n.content };
  const inline = (n.content ?? []).filter((c) => c.type === "text" || c.type === "variable" || c.type === "hardBreak");
  return inline.length ? { type: "paragraph", content: inline } : { type: "paragraph" };
}

/* ---------- styles sniffing (editor output) ---------- */

function sniffStyles(root: El, found: Found): Partial<EmailStyles> {
  const out: Partial<EmailStyles> = {};
  const paper = findFirst(root, (e) => e.tag === "table" && hasClass(e, "ox-paper"));
  if (paper) {
    const w = px(paper.attrs.width ?? null);
    if (w) out.width = w;
    const p = colorOf(paper.attrs.bgcolor ?? css(paper, "background-color"));
    if (p) out.paper = p;
    const pad = findFirst(paper, (e) => e.tag === "td" && hasClass(e, "ox-pad"));
    if (pad) {
      const pv = px(css(pad, "padding"));
      if (pv) out.padding = pv;
      const t = colorOf(css(pad, "color"));
      if (t) out.text = t;
      const ff = (css(pad, "font-family") ?? "").toLowerCase();
      const font: EmailFont | null = /georgia|times|serif(?!.*sans)/.test(ff) && !/sans-serif/.test(ff) ? "serif" : /menlo|consolas|mono/.test(ff) ? "mono" : ff ? "sans" : null;
      if (font) out.font = font;
    }
  }
  const body = findFirst(root, (e) => e.tag === "body");
  const outer = body && findFirst(body, (e) => e.tag === "table");
  const bg = colorOf(outer?.attrs.bgcolor ?? (outer ? css(outer, "background-color") : null)) ?? (body ? colorOf(css(body, "background-color")) : null);
  if (bg && paper) out.background = bg;
  if (found.link) out.link = found.link;
  if (found.button) {
    out.buttonBg = found.button.bg;
    out.buttonText = found.button.color;
    if (found.button.radius !== null) out.radius = found.button.radius;
  }
  return out;
}

/** Drop button colours that equal the doc defaults so they keep following the global styles. */
function inheritButtonColors(nodes: EmailNode[] | undefined, s: EmailStyles) {
  for (const n of nodes ?? []) {
    if (n.type === "button" && n.attrs) {
      if (n.attrs.bg && normHex(n.attrs.bg) === s.buttonBg) n.attrs.bg = null;
      if (n.attrs.color && normHex(n.attrs.color) === s.buttonText) n.attrs.color = null;
    }
    inheritButtonColors(n.content, s);
  }
}

/** Best-effort import of existing HTML into an EmailDoc. Never throws. */
export function docFromHtml(html: string): EmailDoc {
  const doc = emptyDoc();
  if (typeof html !== "string" || !html.trim()) return doc;
  try {
    const root = parseTree(html);
    const found: Found = {};
    const pad = findFirst(root, (e) => e.tag === "td" && hasClass(e, "ox-pad"));
    const paperW = px(findFirst(root, (e) => e.tag === "table" && hasClass(e, "ox-paper"))?.attrs.width ?? null);
    const padPx = pad ? px(css(pad, "padding")) : null;
    const cw = paperW && padPx !== null ? paperW - padPx * 2 : DEFAULT_STYLES.width - DEFAULT_STYLES.padding * 2;
    const st = newState({ textAlign: "left", blockAlign: "left", cw, found });
    const body = findFirst(root, (e) => e.tag === "body") ?? root;
    for (const k of body.children) walk(k, st, [], body, html);
    flush(st);
    const styles = { ...DEFAULT_STYLES, ...sniffStyles(root, found) };
    inheritButtonColors(st.blocks, styles);
    return { version: 1, styles, content: { type: "doc", content: st.blocks.length ? st.blocks : [{ type: "paragraph" }] } };
  } catch {
    return doc;
  }
}
