/* EmailDoc → email-safe HTML. Pure and deterministic: the same doc always yields the same string, so
   autosave never churns. Every visual style is inline (Gmail drops some head styles); the head <style> only
   carries resets and the mobile media query. Tested by serialize.test.ts. */
import { FONT_STACKS, MONO_STACK, UNDERLINE, clamp, normHex, normalizeStyles, tones } from "./styles";
import { mergeTag, safeHref, safeSrc, UNSUBSCRIBE_TAG } from "./doc";
import type { EmailDoc, EmailNode, EmailStyles } from "./types";

/* ---------- escaping ---------- */

export const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const escAttr = (s: string) => escText(s).replace(/"/g, "&quot;");

/** Merge tags as TAG_RE in components/broadcast/content.ts reads them, minus the quoted-fallback form (a `"`
 *  must never reach an attribute unescaped). */
const TAG_SPAN = /\{\{\{?\s*[A-Za-z0-9_.]+(?:\s*\|[^}"]*)?\s*\}?\}\}/g;

/**
 * A URL attribute value. Merge tags stay verbatim: the worker escapes the merged value (or the fallback) itself,
 * so escaping a fallback here would double-escape it (`&` → `&amp;amp;`). A tag cannot contain `"` or `}`, so
 * leaving it raw cannot break out of the attribute.
 */
export function escUrl(s: string): string {
  let out = "";
  let last = 0;
  for (const m of s.matchAll(TAG_SPAN)) {
    const at = m.index ?? 0;
    out += escAttr(s.slice(last, at)) + m[0];
    last = at + m[0].length;
  }
  return out + escAttr(s.slice(last));
}

/* ---------- metrics (shared with the canvas CSS in editor.css) ---------- */

export const TYPE = {
  p: { size: 16, line: 1.6 },
  h1: { size: 28, line: 1.25, weight: 700, top: 28, bottom: 12 },
  h2: { size: 22, line: 1.3, weight: 700, top: 24, bottom: 10 },
  h3: { size: 18, line: 1.4, weight: 600, top: 20, bottom: 8 },
  gap: 16,
  columnGap: 24,
} as const;

interface Ctx {
  s: EmailStyles;
  t: ReturnType<typeof tones>;
  font: string;
  /** Available content width in px at this nesting level. */
  cw: number;
}

const RATIOS: Record<string, [number, number]> = { "50/50": [1, 1], "33/67": [1, 2], "67/33": [2, 1] };
const ALIGNS = new Set(["left", "center", "right"]);
const align = (v: unknown, d = "left") => (typeof v === "string" && ALIGNS.has(v) ? v : d);
const TABLE = `role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"`;

const margin = (top: number, bottom: number, first: boolean, last: boolean) => `margin:${first ? 0 : top}px 0 ${last ? 0 : bottom}px;`;

/* ---------- inline content ---------- */

const MARK_ORDER = ["link", "textStyle", "bold", "italic", UNDERLINE, "strike", "code"] as const;
type MarkName = (typeof MARK_ORDER)[number];
interface OpenMark { type: MarkName; key: string; open: string; close: string }

function markTag(m: { type: string; attrs?: Record<string, any> }, ctx: Ctx): OpenMark | null {
  const type = m.type as MarkName;
  switch (type) {
    case "link": {
      const href = safeHref(m.attrs?.href);
      return { type, key: `link:${href}`, open: `<a href="${escUrl(href)}" target="_blank" style="color:${ctx.s.link};text-decoration:${UNDERLINE};">`, close: "</a>" };
    }
    case "textStyle": {
      const c = normHex(m.attrs?.color);
      return c ? { type, key: `color:${c}`, open: `<span style="color:${c};">`, close: "</span>" } : null;
    }
    case "bold": return { type, key: type, open: "<strong>", close: "</strong>" };
    case "italic": return { type, key: type, open: "<em>", close: "</em>" };
    case UNDERLINE: return { type, key: type, open: "<u>", close: "</u>" };
    case "strike": return { type, key: type, open: "<s>", close: "</s>" };
    case "code":
      return { type, key: type, open: `<code style="font-family:${MONO_STACK};font-size:0.88em;background-color:${ctx.t.codeBg};padding:1px 4px;border-radius:4px;">`, close: "</code>" };
    default: return null;
  }
}

function textHtml(s: string): string {
  // Keep runs of spaces visible (ProseMirror preserves them, HTML collapses them).
  return escText(s).replace(/ {2,}/g, (m) => " " + "&nbsp;".repeat(m.length - 1)).replace(/\n/g, "<br>");
}

/** Inline children → HTML, nesting marks canonically so adjacent nodes share one <a>/<strong>. */
export function inlineHtml(nodes: EmailNode[] | undefined, ctx: Ctx, allowMarks = true): string {
  let out = "";
  const stack: OpenMark[] = [];
  for (const n of nodes ?? []) {
    const want: OpenMark[] = [];
    if (allowMarks) {
      for (const name of MARK_ORDER) {
        const m = n.marks?.find((x) => x.type === name);
        const tag = m ? markTag(m, ctx) : null;
        if (tag) want.push(tag);
      }
    }
    let keep = 0;
    while (keep < stack.length && keep < want.length && stack[keep]!.key === want[keep]!.key) keep++;
    while (stack.length > keep) out += stack.pop()!.close;
    for (let i = keep; i < want.length; i++) { out += want[i]!.open; stack.push(want[i]!); }
    if (n.type === "text") out += textHtml(n.text ?? "");
    else if (n.type === "hardBreak") out += "<br>";
    else if (n.type === "variable") out += mergeTag(String(n.attrs?.key ?? ""), n.attrs?.fallback);
  }
  while (stack.length) out += stack.pop()!.close;
  return out;
}

/**
 * Estimated rendered width (px) of a button label at 15px / weight 600, for the fixed-width Outlook VML button.
 * Generous on purpose: too wide only adds padding in Outlook, too narrow wraps the label inside the fixed
 * 44px height and clips it. A variable reserves room for a longer real value than its fallback.
 */
function labelWidth(nodes: EmailNode[] | undefined): number {
  const ch = (c: string) => (/[A-Z0-9@#%&MWmw]/.test(c) ? 11.5 : /[il.,:;'|!\s]/.test(c) ? 5.5 : 9.5);
  let w = 0;
  for (const c of nodes ?? []) {
    if (c.type === "text") for (const x of c.text ?? "") w += ch(x);
    else if (c.type === "variable") w += Math.max(String(c.attrs?.fallback || c.attrs?.key || "").length, 14) * 10.5;
  }
  return w;
}

const isEmptyParagraph = (n: EmailNode) => n.type === "paragraph" && !(n.content ?? []).some((c) => c.type !== "text" || (c.text ?? "").trim() !== "");

/* ---------- blocks ---------- */

function blocksHtml(nodes: EmailNode[] | undefined, ctx: Ctx, sep = "\n"): string {
  const list = [...(nodes ?? [])];
  while (list.length > 1 && isEmptyParagraph(list[list.length - 1]!)) list.pop();
  if (list.length === 1 && isEmptyParagraph(list[0]!) && !(list[0]!.content ?? []).length) return "";
  return list.map((n, i) => blockHtml(n, ctx, i === 0, i === list.length - 1)).filter(Boolean).join(sep);
}

function textAlignCss(n: EmailNode): string {
  const a = align(n.attrs?.textAlign, "left");
  return a === "left" ? "" : `text-align:${a};`;
}

function blockHtml(n: EmailNode, ctx: Ctx, first: boolean, last: boolean): string {
  const { s, t, font } = ctx;
  switch (n.type) {
    case "paragraph": {
      const inner = inlineHtml(n.content, ctx);
      return `<p style="${margin(0, TYPE.gap, true, last)}font-family:${font};font-size:${TYPE.p.size}px;line-height:${TYPE.p.line};${textAlignCss(n)}">${inner || "&nbsp;"}</p>`;
    }
    case "heading": {
      const level = clamp(Number(n.attrs?.level) || 1, 1, 3) as 1 | 2 | 3;
      const m = TYPE[`h${level}`];
      return `<h${level} style="${margin(m.top, m.bottom, first, last)}font-family:${font};font-size:${m.size}px;line-height:${m.line};font-weight:${m.weight};color:${s.text};${textAlignCss(n)}">${inlineHtml(n.content, ctx) || "&nbsp;"}</h${level}>`;
    }
    case "bulletList":
    case "orderedList":
      return listHtml(n, ctx, margin(0, TYPE.gap, true, last));
    case "blockquote": {
      const inner = blocksHtml(n.content, { ...ctx, cw: ctx.cw - 19 });
      return `<blockquote style="${margin(0, TYPE.gap, true, last)}padding:2px 0 2px 16px;border-left:3px solid ${t.quoteRule};">\n${inner}\n</blockquote>`;
    }
    case "codeBlock": {
      const code = (n.content ?? []).map((c) => c.text ?? "").join("");
      return `<pre style="${margin(0, TYPE.gap, true, last)}padding:14px 16px;background-color:${t.codeBg};border-radius:6px;font-family:${MONO_STACK};font-size:13px;line-height:1.6;color:${s.text};white-space:pre-wrap;word-break:break-word;">${escText(code) || "&nbsp;"}</pre>`;
    }
    case "horizontalRule":
    case "divider":
      return `<table ${TABLE} class="ox-divider" style="${margin(8, 24, first, last)}"><tr><td style="border-top:1px solid ${t.rule};font-size:0;line-height:0;">&nbsp;</td></tr></table>`;
    case "spacer": {
      const h = clamp(Math.round(Number(n.attrs?.height) || 24), 8, 64);
      return `<table ${TABLE} class="ox-spacer"><tr><td height="${h}" style="height:${h}px;line-height:${h}px;font-size:1px;mso-line-height-rule:exactly;">&nbsp;</td></tr></table>`;
    }
    case "button": return buttonHtml(n, ctx, last);
    case "image": return imageHtml(n, ctx, last);
    case "columns": return columnsHtml(n, ctx, last);
    case "unsubscribe": {
      const text = inlineHtml(n.content, ctx, false);
      const linkText = escText(String(n.attrs?.linkText || "Unsubscribe").trim() || "Unsubscribe");
      const link = `<a href="${UNSUBSCRIBE_TAG}" target="_blank" style="color:${t.muted};text-decoration:${UNDERLINE};">${linkText}</a>`;
      return `<p class="ox-unsub" style="${margin(32, TYPE.gap, first, last)}font-family:${font};font-size:12px;line-height:1.6;color:${t.muted};text-align:center;">${text ? `${text} ` : ""}${link}</p>`;
    }
    case "htmlBlock": {
      const html = typeof n.attrs?.html === "string" ? n.attrs.html : "";
      return html.trim() ? `<div class="ox-html">${html}</div>` : "";
    }
    default:
      // Unknown block with inline content: degrade to a paragraph rather than dropping text.
      if (n.content?.some((c) => c.type === "text")) return blockHtml({ ...n, type: "paragraph" }, ctx, first, last);
      if (n.content?.length) return blocksHtml(n.content, ctx);
      return "";
  }
}

function listHtml(n: EmailNode, ctx: Ctx, marginCss: string): string {
  const tag = n.type === "orderedList" ? "ol" : "ul";
  const start = tag === "ol" && Number(n.attrs?.start) > 1 ? ` start="${Math.floor(Number(n.attrs!.start))}"` : "";
  const items = (n.content ?? []).filter((c) => c.type === "listItem");
  const lis = items.map((li, i) => {
    const parts = (li.content ?? []).map((c) =>
      c.type === "bulletList" || c.type === "orderedList" ? listHtml(c, { ...ctx, cw: ctx.cw - 26 }, "margin:4px 0 0;") : inlineHtml(c.content, ctx),
    );
    let body = "";
    parts.forEach((p, j) => {
      const prevIsText = j > 0 && !/^<(ul|ol)/.test(parts[j - 1]!);
      body += j > 0 && prevIsText && !/^<(ul|ol)/.test(p) ? `<br>${p}` : p;
    });
    return `<li style="margin:0 0 ${i === items.length - 1 ? 0 : 4}px;">${body || "&nbsp;"}</li>`;
  });
  return `<${tag}${start} style="${marginCss}padding:0 0 0 26px;font-family:${ctx.font};font-size:${TYPE.p.size}px;line-height:${TYPE.p.line};">\n${lis.join("\n")}\n</${tag}>`;
}

function buttonHtml(n: EmailNode, ctx: Ctx, last: boolean): string {
  const { s, font } = ctx;
  const a = n.attrs ?? {};
  const href = escUrl(safeHref(a.href));
  const bg = normHex(a.bg) ?? s.buttonBg;
  const fg = normHex(a.color) ?? s.buttonText;
  const full = a.fullWidth === true;
  const al = align(a.align, "left");
  const label = inlineHtml(n.content, ctx, false) || "Button";
  const r = s.radius;
  const height = 44;
  const vmlWidth = full ? ctx.cw : clamp(Math.round(labelWidth(n.content) + 56), 96, ctx.cw);
  const arc = Math.round((Math.min(r, height / 2) / height) * 100);
  const vml =
    `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${href}" style="height:${height}px;v-text-anchor:middle;width:${vmlWidth}px;" arcsize="${arc}%" stroke="f" fillcolor="${bg}">` +
    `<w:anchorlock/><center style="color:${fg};font-family:${font};font-size:15px;font-weight:600;">${label}</center></v:roundrect><![endif]-->`;
  const html =
    `<!--[if !mso]><!--><table role="presentation" ${full ? 'width="100%" ' : ""}cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;${al === "center" ? "margin:0 auto;" : al === "right" ? "margin:0 0 0 auto;" : ""}"><tr>` +
    `<td align="center" bgcolor="${bg}" style="background-color:${bg};border-radius:${r}px;">` +
    `<a href="${href}" target="_blank" style="display:${full ? "block" : "inline-block"};padding:12px 22px;font-family:${font};font-size:15px;font-weight:600;line-height:20px;color:${fg};text-decoration:none;border-radius:${r}px;">${label}</a>` +
    `</td></tr></table><!--<![endif]-->`;
  return `<table ${TABLE} class="ox-btn" style="${margin(0, TYPE.gap, true, last)}"><tr><td align="${al}">\n${vml}\n${html}\n</td></tr></table>`;
}

/** Rendered pixel width of an image node at a given content width. */
export function imagePixelWidth(attrs: Record<string, any> | undefined, cw: number): number {
  const w = Number(attrs?.width);
  if (attrs?.widthUnit === "px") return clamp(Math.round(Number.isFinite(w) && w > 0 ? w : cw), 16, cw);
  const pct = clamp(Number.isFinite(w) && w > 0 ? w : 100, 10, 100);
  return Math.round((cw * pct) / 100);
}

function imageHtml(n: EmailNode, ctx: Ctx, last: boolean): string {
  const a = n.attrs ?? {};
  const src = safeSrc(a.src);
  if (!src) return "";
  const px = imagePixelWidth(a, ctx.cw);
  const al = align(a.align, "center");
  const m = al === "center" ? "margin:0 auto;" : al === "right" ? "margin:0 0 0 auto;" : "";
  const alt = escAttr(typeof a.alt === "string" ? a.alt : "");
  let img = `<img src="${escUrl(src)}" alt="${alt}" width="${px}" style="display:block;width:100%;max-width:${px}px;height:auto;border:0;outline:none;text-decoration:none;${m}">`;
  const href = typeof a.href === "string" && a.href.trim() ? safeHref(a.href) : "";
  if (href) img = `<a href="${escUrl(href)}" target="_blank" style="text-decoration:none;">${img}</a>`;
  return `<table ${TABLE} class="ox-img" style="${margin(0, TYPE.gap, true, last)}"><tr><td align="${al}">${img}</td></tr></table>`;
}

function columnsHtml(n: EmailNode, ctx: Ctx, last: boolean): string {
  const [ra, rb] = RATIOS[String(n.attrs?.ratio)] ?? RATIOS["50/50"]!;
  const gap = TYPE.columnGap;
  const w1 = Math.round(((ctx.cw - gap) * ra) / (ra + rb));
  const w2 = ctx.cw - gap - w1;
  const cols = (n.content ?? []).filter((c) => c.type === "column").slice(0, 2);
  while (cols.length < 2) cols.push({ type: "column", content: [] });
  const td = (c: EmailNode, w: number) =>
    `<td class="ox-col" width="${w}" valign="top" style="width:${w}px;vertical-align:top;">\n${blocksHtml(c.content, { ...ctx, cw: w })}\n</td>`;
  return (
    `<table ${TABLE} class="ox-cols" style="${margin(0, TYPE.gap, true, last)}"><tr>\n` +
    `${td(cols[0]!, w1)}\n<td class="ox-gut" width="${gap}" style="width:${gap}px;font-size:0;line-height:0;">&nbsp;</td>\n${td(cols[1]!, w2)}\n` +
    `</tr></table>`
  );
}

/* ---------- document ---------- */

/** Full email-safe HTML document for an EmailDoc. */
export function emailHtmlFromDoc(doc: EmailDoc): string {
  const s = normalizeStyles(doc?.styles);
  const font = FONT_STACKS[s.font];
  const ctx: Ctx = { s, t: tones(s), font, cw: s.width - s.padding * 2 };
  const body = blocksHtml(doc?.content?.content, ctx);
  const bp = s.width + 40;
  const css =
    `:root{color-scheme:light;supported-color-schemes:light}` +
    `body{margin:0;padding:0;width:100%!important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}` +
    `table{border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt}` +
    `img{border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic}` +
    `a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important}` +
    `@media only screen and (max-width:${bp}px){` +
    `.ox-paper{width:100%!important}` +
    `.ox-pad{padding:${Math.min(s.padding, 28)}px 20px!important}` +
    `.ox-col{display:block!important;width:100%!important}` +
    `.ox-gut{display:block!important;width:100%!important;height:16px!important}` +
    `.ox-img img{width:100%!important;height:auto!important}` +
    `}`;
  return [
    `<!doctype html>`,
    `<html lang="en" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">`,
    `<head>`,
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<meta http-equiv="X-UA-Compatible" content="IE=edge">`,
    `<meta name="x-apple-disable-message-reformatting">`,
    `<meta name="format-detection" content="telephone=no,address=no,email=no,date=no,url=no">`,
    `<meta name="color-scheme" content="light">`,
    `<meta name="supported-color-schemes" content="light">`,
    `<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->`,
    `<style>${css}</style>`,
    `</head>`,
    `<body style="margin:0;padding:0;background-color:${s.background};">`,
    `<table ${TABLE} bgcolor="${s.background}" style="background-color:${s.background};"><tr><td align="center" style="padding:24px 12px;">`,
    `<!--[if mso]><table role="presentation" width="${s.width}" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->`,
    `<table role="presentation" class="ox-paper" width="${s.width}" align="center" cellpadding="0" cellspacing="0" border="0" bgcolor="${s.paper}" style="width:${s.width}px;max-width:${s.width}px;background-color:${s.paper};">`,
    `<tr><td class="ox-pad" style="padding:${s.padding}px;font-family:${font};font-size:${TYPE.p.size}px;line-height:${TYPE.p.line};color:${s.text};text-align:left;">`,
    body,
    `</td></tr></table>`,
    `<!--[if mso]></td></tr></table><![endif]-->`,
    `</td></tr></table>`,
    `</body>`,
    `</html>`,
  ].join("\n");
}

