import { PAPER_STYLE } from "../paper";
/* Client ports of the worker content pipeline (src/worker/lib/merge.ts, footer.ts, html-to-text.ts).
   Kept byte-for-byte equivalent in behaviour so the composer preview shows exactly what is sent.
   If the worker files change, port the change here too. */

export type PropertyValue = string | number | null | undefined;

export interface MergeVars {
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  unsubscribe_url: string;
  properties?: Record<string, PropertyValue> | null;
  contact?: Record<string, unknown> | null;
  propertyDefs?: Record<string, PropertyValue> | null;
}

export interface MergeTag { raw: string; key: string; fallback: string | null; index: number }

export const RESERVED_MERGE_KEYS = ["first_name", "last_name", "email", "unsubscribe_url", "resend_unsubscribe_url", "unsubscribe"] as const;
const RESERVED = new Set<string>(RESERVED_MERGE_KEYS);

/** Same regex as the worker. Group 1 = key, group 3 = fallback. */
export const TAG_RE = () => /\{\{\{?\s*([A-Za-z0-9_.]+)(?:\s*\|\s*("?)([^}"]*)\2)?\s*\}?\}\}/g;

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const stripContact = (key: string) => (/^contact\./i.test(key) ? key.slice(8) : key);
const present = (v: unknown): v is string | number => v !== null && v !== undefined && String(v).trim() !== "";

export function parseMergeTags(template: string): MergeTag[] {
  const out: MergeTag[] = [];
  for (const m of template.matchAll(TAG_RE())) out.push({ raw: m[0], key: m[1]!, fallback: m[3] !== undefined ? m[3].trim() : null, index: m.index ?? 0 });
  return out;
}

/** True when the key resolves (reserved or a defined contact property). */
export function isKnownKey(key: string, propertyKeys: Set<string>): boolean {
  const k = stripContact(key);
  return RESERVED.has(k.toLowerCase()) || propertyKeys.has(k);
}

/** Tags that would render as-is: unknown key and no inline fallback (preflight `unknown_merge_tags`). */
export function findUnknownMergeTags(template: string, propertyKeys: Iterable<string> = []): string[] {
  const props = new Set(propertyKeys);
  const unknown = new Set<string>();
  for (const t of parseMergeTags(template)) {
    if (t.fallback !== null) continue;
    if (!isKnownKey(t.key, props)) unknown.add(t.key);
  }
  return [...unknown];
}

export function renderMergeTags(template: string, vars: MergeVars, opts: { html?: boolean } = {}): string {
  const reserved: Record<string, string> = {
    email: vars.email,
    first_name: (vars.first_name ?? "").trim(),
    last_name: (vars.last_name ?? "").trim(),
    unsubscribe_url: vars.unsubscribe_url,
    resend_unsubscribe_url: vars.unsubscribe_url,
    unsubscribe: vars.unsubscribe_url,
  };
  const props: Record<string, unknown> = { ...(vars.contact ?? {}), ...(vars.properties ?? {}) };
  const defs = vars.propertyDefs ?? {};
  const format = (val: string) => (opts.html ? escapeHtml(val) : val);
  const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
  return template.replace(TAG_RE(), (match, rawKey: string, _q: string, fb?: string) => {
    const fallback = fb !== undefined ? fb.trim() : undefined;
    const key = stripContact(rawKey);
    const lower = key.toLowerCase();
    if (RESERVED.has(lower)) return format(reserved[lower] || fallback || "");
    const pv = props[key];
    if (present(pv)) return format(String(pv));
    const dv = defs[key];
    if (present(dv)) return format(String(dv));
    if (fallback !== undefined) return format(fallback);
    if (has(defs, key) || has(props, key)) return "";
    return match;
  });
}

/* ---------- html → text ---------- */

const NAMED: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", zwnj: "", zwj: "", shy: "",
  mdash: "—", ndash: "–", hellip: "…", copy: "©", reg: "®", trade: "™",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", bull: "•", middot: "·",
  laquo: "«", raquo: "»", euro: "€", pound: "£", times: "×", rarr: "→", larr: "←",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, ent: string) => {
    if (ent[0] === "#") {
      const code = ent[1] === "x" || ent[1] === "X" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    const v = NAMED[ent.toLowerCase()];
    return v !== undefined ? v : m;
  });
}

const stripTags = (s: string) => s.replace(/<[^>]*>/g, "");
const encodeEntities = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Same as src/worker/lib/html-to-text.ts (keep the two in step). */
export function htmlToText(html: string): string {
  if (!html) return "";
  // <pre> keeps its line breaks and indentation: lift those blocks out before whitespace is collapsed.
  const pres: string[] = [];
  let s = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|style|script|title|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, "")
    // Hidden preheaders (ours and most builders'): a display:none element with no nested div.
    .replace(/<(div|span|p)\b[^>]*display\s*:\s*none[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (_m, inner: string) => {
      pres.push(stripTags(inner.replace(/<br\s*\/?>/gi, "\n")).replace(/^\n+|\n+$/g, ""));
      return `<p>\u0000${pres.length - 1}\u0000</p>`;
    })
    // Source whitespace is insignificant in HTML.
    .replace(/\s+/g, " ");

  // Links → "text (url)"; drop the url when it repeats the text or is not a real destination. Text and url stay
  // entity-encoded until the final decode, so a literal "<width>" in link text survives the last stripTags.
  s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_m, attrs: string, inner: string) => {
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const url = decodeEntities((href?.[1] ?? href?.[2] ?? href?.[3] ?? "").trim());
    const textEnc = stripTags(inner.replace(/<img\b[^>]*\balt\s*=\s*"([^"]*)"[^>]*>/gi, " $1 ")).replace(/\s+/g, " ").trim();
    const text = decodeEntities(textEnc);
    if (!url || url.startsWith("#") || /^javascript:/i.test(url)) return textEnc;
    const bare = url.replace(/^mailto:/i, "");
    if (!text || text === url || text === bare) return encodeEntities(bare);
    return `${textEnc} (${encodeEntities(url)})`;
  });

  s = s
    .replace(/<img\b[^>]*\balt\s*=\s*"([^"]+)"[^>]*>/gi, " $1 ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<hr\b[^>]*>/gi, "\n\n---\n\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(td|th)\s*>/gi, " ")
    .replace(/<\/(p|h[1-6]|blockquote|table|ul|ol|pre)\s*>/gi, "\n\n")
    .replace(/<(p|h[1-6]|blockquote|table|ul|ol|pre)\b[^>]*>/gi, "\n\n")
    .replace(/<(div|tr|section|article|header|footer|center)\b[^>]*>/gi, "\n")
    .replace(/<\/(div|tr|section|article|header|footer|center)\s*>/gi, "\n");

  s = decodeEntities(stripTags(s))
    // Preheader padding and other invisible characters.
    .replace(/[\u034f\u200b-\u200d\u2060\ufeff\u00ad]/g, "")
    .replace(/\u00a0/g, " ");

  return s
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .replace(/\u0000(\d+)\u0000/g, (_m, i: string) => decodeEntities(pres[Number(i)] ?? "").replace(/\u00a0/g, " "));
}

/* ---------- footer + preheader ---------- */

export const PREVIEW_UNSUBSCRIBE_URL = "#unsubscribe-preview";
export const UNSUBSCRIBE_SNIPPET = `<a href="{{{RESEND_UNSUBSCRIBE_URL}}}">Unsubscribe</a>`;

const UNSUB_TAG_RE = /\{\{\{?\s*(?:contact\.)?(?:unsubscribe_url|resend_unsubscribe_url|unsubscribe)\s*(?:\|[^}]*)?\}?\}\}/i;
const PREVIEW_LINK_RE = /href\s*=\s*["']?#unsubscribe-preview/i;
const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Mirrors the Worker's hasUnsubscribeTag (lib/footer.ts): a merge tag, the preview placeholder, or a hosted-page
 * link on THIS deployment. A /u/ path on another host is not an unsubscribe link, so the preview shows the footer
 * the send will append. The dashboard is served by the Worker, so its origin stands in for PUBLIC_URL.
 */
export function hasUnsubscribeTag(html: string, publicUrl: string | null = typeof window !== "undefined" ? window.location.origin : null): boolean {
  if (!html) return false;
  if (UNSUB_TAG_RE.test(html) || PREVIEW_LINK_RE.test(html)) return true;
  const base = (publicUrl ?? "").trim().replace(/\/+$/, "");
  if (!base) return false;
  return new RegExp(`href\\s*=\\s*["']?${escapeRe(base)}/u/[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+`, "i").test(html);
}

export function buildFooter(opts: { unsubscribeUrl: string; postalAddress?: string | null }): { html: string; text: string } {
  const address = (opts.postalAddress ?? "").trim();
  const addressLines = address.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const href = opts.unsubscribeUrl.replace(/&(?!amp;)/g, "&amp;").replace(/"/g, "&quot;");
  const html =
    `<div data-outbox-footer="" style="margin:32px auto 0;padding:16px 24px 24px;max-width:600px;` +
    `font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:12px;line-height:18px;` +
    `color:#8a8a8f;text-align:center">` +
    `<a href="${href}" style="color:#8a8a8f">Unsubscribe</a>` +
    (addressLines.length ? `<br>${addressLines.map(escapeHtml).join("<br>")}` : "") +
    `</div>`;
  const text = `--\nUnsubscribe: ${opts.unsubscribeUrl}` + (addressLines.length ? `\n${addressLines.join("\n")}` : "");
  return { html, text };
}

function appendFooterHtml(html: string, footerHtml: string): string {
  const idx = html.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
  return idx >= 0 ? html.slice(0, idx) + footerHtml + html.slice(idx) : html + footerHtml;
}

export function injectPreheader(html: string, previewText: string | null | undefined): string {
  const pre = (previewText ?? "").replace(/\s+/g, " ").trim();
  if (!pre) return html;
  const base = html.replace(/<div data-outbox-preheader=""[^>]*>[\s\S]*?<\/div>/i, "");
  const pad = "&#847;&zwnj;&nbsp;".repeat(Math.max(20, Math.min(110, 140 - pre.length)));
  const block =
    `<div data-outbox-preheader="" aria-hidden="true" style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;` +
    `opacity:0;overflow:hidden;mso-hide:all">${escapeHtml(pre)}${pad}</div>`;
  const m = /<body\b[^>]*>/i.exec(base);
  if (!m) return block + base;
  const at = m.index + m[0].length;
  return base.slice(0, at) + block + base.slice(at);
}

export interface PreviewResult { html: string; text: string | null; subject: string; previewText: string; footerAppended: boolean }

/** composeMessage with the preview unsubscribe placeholder and links disabled (worker renderPreview). */
export function renderPreview(html: string, vars: Partial<MergeVars>, opts: { subject?: string | null; previewText?: string | null; text?: string | null; postalAddress?: string | null } = {}): PreviewResult {
  const merged: MergeVars = { email: "preview@example.com", ...vars, unsubscribe_url: PREVIEW_UNSUBSCRIBE_URL };
  const source = html ?? "";
  const needsFooter = !hasUnsubscribeTag(source);
  let out = renderMergeTags(source, merged, { html: true });
  const footer = buildFooter({ unsubscribeUrl: merged.unsubscribe_url, postalAddress: opts.postalAddress });
  if (needsFooter) out = appendFooterHtml(out, footer.html);
  let text: string | null;
  if (opts.text === "") text = null;
  else if (typeof opts.text === "string") {
    text = renderMergeTags(opts.text, merged);
    if (needsFooter) text = `${text.replace(/\s+$/, "")}\n\n${footer.text}`;
  } else text = htmlToText(out) || null;
  const previewText = opts.previewText ? renderMergeTags(opts.previewText, merged) : "";
  out = injectPreheader(out, previewText);
  const style = `<style data-outbox-preview="">a{pointer-events:none;cursor:default}</style>`;
  const hm = /<head\b[^>]*>/i.exec(out);
  out = hm ? out.slice(0, hm.index + hm[0].length) + style + out.slice(hm.index + hm[0].length) : style + out;
  return { html: out, text, subject: renderMergeTags(opts.subject ?? "", merged), previewText, footerAppended: needsFooter };
}

/* ---------- dark / light / inversion transforms (DESIGN_SPEC §5.5.2) ---------- */

/** Light: strip prefers-color-scheme:dark blocks. Dark: force them on and set color-scheme:dark. */
export function themeHtml(html: string, theme: "light" | "dark", invert = false): string {
  const re = /@media[^{]*prefers-color-scheme\s*:\s*dark[^{]*\{/gi;
  let out = html;
  if (theme === "light") out = stripMediaBlocks(out, re);
  else out = out.replace(re, "@media all {");
  const head =
    (theme === "dark" ? `<style data-outbox-theme="">:root{color-scheme:dark}</style>` : `<style data-outbox-theme="">:root{color-scheme:light}</style>`) +
    (theme === "dark" && invert ? `<style data-outbox-invert="">html{filter:invert(1) hue-rotate(180deg)} img{filter:invert(1) hue-rotate(180deg)}</style>` : "") +
    PAPER_STYLE;
  const hm = /<head\b[^>]*>/i.exec(out);
  return hm ? out.slice(0, hm.index + hm[0].length) + head + out.slice(hm.index + hm[0].length) : head + out;
}

function stripMediaBlocks(css: string, re: RegExp): string {
  let out = "";
  let last = 0;
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    out += css.slice(last, m.index);
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < css.length && depth > 0) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
      i++;
    }
    last = i;
    re.lastIndex = i;
  }
  return out + css.slice(last);
}

/* ---------- light HTML formatter (Format button) ---------- */

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const INLINE = new Set(["a", "b", "strong", "i", "em", "span", "u", "small", "sup", "sub", "code", "br", "img", "font", "s"]);

/** Re-indents block-level tags by nesting depth (2 spaces). Inline content stays on its line. Never drops text. */
export function formatHtml(src: string): string {
  if (!src.trim()) return src;
  const tokens = src.replace(/>\s+</g, "><").split(/(<[^>]+>)/).filter((t) => t !== "");
  const lines: string[] = [];
  let depth = 0;
  let line = "";
  const flush = () => { if (line.trim()) lines.push("  ".repeat(Math.max(0, depth)) + line.trim()); line = ""; };
  for (const t of tokens) {
    const m = /^<\s*(\/)?\s*([a-zA-Z0-9-]+)/.exec(t);
    const isTag = t.startsWith("<");
    if (!isTag || !m || t.startsWith("<!") ) { line += isTag ? t : t.replace(/\s+/g, " "); if (t.startsWith("<!")) flush(); continue; }
    const name = m[2]!.toLowerCase();
    const closing = !!m[1];
    if (INLINE.has(name)) { line += t; continue; }
    flush();
    if (closing) { depth--; lines.push("  ".repeat(Math.max(0, depth)) + t); continue; }
    lines.push("  ".repeat(Math.max(0, depth)) + t);
    if (!VOID.has(name) && !t.endsWith("/>")) depth++;
  }
  flush();
  return lines.join("\n");
}

export function byteSize(s: string): number {
  return new TextEncoder().encode(s).length;
}
