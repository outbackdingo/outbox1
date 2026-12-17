import { PAPER_STYLE } from "../paper";
/* Client-side port of the worker's merge-tag renderer (src/worker/lib/merge.ts, same regex) for live previews.
   {{{KEY}}}, {{{KEY|fallback}}}, {{{contact.first_name|there}}}. Unknown tags without a fallback render as-is. */

const TAG_RE = () => /\{\{\{?\s*([A-Za-z0-9_.]+)(?:\s*\|\s*("?)([^}"]*)\2)?\s*\}?\}\}/g;

/** Reserved names the worker fills itself; template variables may not use them. */
export const RESERVED_VARIABLES = ["first_name", "last_name", "email", "unsubscribe_url", "resend_unsubscribe_url", "contact", "this"];
export const VARIABLE_KEY_RE = /^[A-Za-z0-9_]{1,50}$/;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface MergeTag { key: string; fallback: string | null; raw: string }

export function parseTags(text: string): MergeTag[] {
  const out: MergeTag[] = [];
  for (const m of text.matchAll(TAG_RE())) out.push({ key: m[1]!, fallback: m[3] !== undefined && m[0].includes("|") ? m[3] : null, raw: m[0] });
  return out;
}

/** Unique keys used in the text, in order of first appearance (contact.* and reserved excluded when `customOnly`). */
export function usedKeys(text: string, customOnly = true): string[] {
  const seen = new Set<string>();
  for (const t of parseTags(text)) {
    const k = t.key;
    if (customOnly && (k.startsWith("contact.") || RESERVED_VARIABLES.includes(k.toLowerCase()) || k.toUpperCase() === "RESEND_UNSUBSCRIBE_URL" || k.toUpperCase() === "UNSUBSCRIBE_URL")) continue;
    seen.add(k);
  }
  return [...seen];
}

export function renderTags(text: string, vars: Record<string, string | number | null | undefined>, opts: { html?: boolean } = {}): string {
  return text.replace(TAG_RE(), (raw, key: string, _q: string, fb: string | undefined) => {
    const lower = key.toLowerCase();
    let v: string | number | null | undefined = vars[key];
    if (v === undefined) v = vars[lower];
    if (v === undefined && (lower === "resend_unsubscribe_url" || lower === "unsubscribe_url")) v = "#unsubscribe-preview";
    if (v === undefined || v === null || v === "") {
      if (raw.includes("|")) v = fb ?? "";
      else return raw;
    }
    const s = String(v);
    return opts.html ? esc(s) : s;
  });
}

/** Light: strip dark-mode blocks. Dark: force them on. Links disabled either way. */
export function previewDoc(html: string, mode: "light" | "dark", invert = false): string {
  let doc = html;
  const darkBlock = /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/gi;
  if (mode === "light") doc = stripDarkBlocks(doc);
  else doc = doc.replace(darkBlock, "@media all");
  const head = `${PAPER_STYLE}<style>a{pointer-events:none}${mode === "dark" ? ":root{color-scheme:dark}" : ""}${invert ? "html{filter:invert(1) hue-rotate(180deg)}img{filter:invert(1) hue-rotate(180deg)}" : ""}</style>`;
  if (/<head[^>]*>/i.test(doc)) return doc.replace(/<head[^>]*>/i, (m) => m + head);
  if (/<html[^>]*>/i.test(doc)) return doc.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
  return `<!doctype html><html><head><meta charset="utf-8">${head}</head><body style="font-family:-apple-system,Segoe UI,sans-serif">${doc}</body></html>`;
}

function stripDarkBlocks(css: string): string {
  const re = /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{/gi;
  let out = "";
  let last = 0;
  for (let m = re.exec(css); m; m = re.exec(css)) {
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
