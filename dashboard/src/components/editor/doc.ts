/* EmailDoc construction, validation and the input sanitizers shared by the editor, the serializer and the
   parser. Pure TS. */
import { DEFAULT_STYLES, UNDERLINE, normalizeStyles } from "./styles";
import type { EmailDoc, EmailNode, EmailStyles } from "./types";

export const RESERVED_VARIABLES = ["first_name", "last_name", "email"] as const;
export const UNSUBSCRIBE_TAG = "{{{RESEND_UNSUBSCRIBE_URL}}}";
export const DEFAULT_UNSUBSCRIBE_TEXT = "You received this email because you signed up for updates from us.";

export function emptyDoc(styles: Partial<EmailStyles> = {}): EmailDoc {
  return { version: 1, styles: { ...DEFAULT_STYLES, ...styles }, content: { type: "doc", content: [{ type: "paragraph" }] } };
}

/** True when the doc has no meaningful content (a single empty paragraph, or nothing). */
export function isDocEmpty(doc: EmailDoc | EmailNode): boolean {
  const root = "version" in doc && (doc as EmailDoc).version === 1 ? (doc as EmailDoc).content : (doc as EmailNode);
  const blocks = root.content ?? [];
  if (blocks.length === 0) return true;
  if (blocks.length > 1) return false;
  const b = blocks[0]!;
  return b.type === "paragraph" && !(b.content ?? []).length;
}

const MAX_DEPTH = 24;
const MAX_NODES = 20000;

/** Node and mark types the editor schema knows (StarterKit subset + the email nodes). Anything else makes the
 *  stored doc unusable: Tiptap would silently open it as an empty doc, and the first keystroke would then
 *  overwrite the real HTML. */
export const KNOWN_NODES = new Set([
  "doc", "text", "paragraph", "heading", "bulletList", "orderedList", "listItem", "blockquote", "codeBlock", "horizontalRule", "hardBreak",
  "button", "image", "spacer", "columns", "column", "unsubscribe", "htmlBlock", "variable",
]);
export const KNOWN_MARKS = new Set(["bold", "italic", UNDERLINE, "strike", "code", "link", "textStyle"]);

function validNode(n: unknown, depth: number, budget: { n: number }): n is EmailNode {
  if (!n || typeof n !== "object" || Array.isArray(n)) return false;
  if (++budget.n > MAX_NODES || depth > MAX_DEPTH) return false;
  const o = n as EmailNode;
  if (typeof o.type !== "string" || !KNOWN_NODES.has(o.type)) return false;
  if (o.text !== undefined && typeof o.text !== "string") return false;
  if (o.type === "text" && !o.text) return false;
  if (o.attrs !== undefined && (o.attrs === null || typeof o.attrs !== "object" || Array.isArray(o.attrs))) return false;
  if (o.marks !== undefined) {
    if (!Array.isArray(o.marks)) return false;
    for (const m of o.marks) if (!m || typeof m !== "object" || !KNOWN_MARKS.has((m as { type?: unknown }).type as string)) return false;
  }
  if (o.content !== undefined) {
    if (!Array.isArray(o.content)) return false;
    for (const c of o.content) if (!validNode(c, depth + 1, budget)) return false;
  }
  return true;
}

/** Validate stored JSON (object or JSON string). Returns a normalised EmailDoc or null when invalid. */
export function parseEmailDoc(raw: unknown): EmailDoc | null {
  let v = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return null; }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (o.version !== 1) return null;
  const content = o.content as EmailNode;
  if (!validNode(content, 0, { n: 0 }) || content.type !== "doc") return null;
  const doc: EmailDoc = { version: 1, styles: normalizeStyles(o.styles), content };
  if (!content.content || content.content.length === 0) doc.content = { ...content, content: [{ type: "paragraph" }] };
  return doc;
}

/* ---------- sanitizers ---------- */

const CTRL = /[\u0000-\u001f\u007f]/g;
/** One whole merge tag, optionally followed by a path/query/fragment (`{{{contact.site}}}/pricing`). Same tag
 *  grammar as TAG_RE in components/broadcast/content.ts: the fallback cannot contain `}` or `"`. */
const MERGE_URL = /^\{\{\{?\s*[A-Za-z0-9_.]+\s*(?:\|\s*([^}"]*?))?\s*\}?\}\}([/?#][^\s"]*)?$/;

function mergeUrl(s: string, schemes: RegExp): string | null {
  const m = MERGE_URL.exec(s);
  if (!m) return null;
  // The fallback is what recipients without the property get, so it has to be a safe URL in its own right.
  const fb = (m[1] ?? "").trim();
  if (fb && !schemes.test(fb)) return null;
  return s;
}

const HREF_SCHEMES = /^(https?:\/\/|mailto:|tel:|#)/i;

/**
 * Link targets: http(s), mailto:, tel:, `#…`, or a merge tag (`{{{RESEND_UNSUBSCRIBE_URL}}}`, `{{{contact.url}}}`,
 * optionally with a safe fallback or a `/path` after it). A bare domain gets `https://`. Anything else
 * (javascript:, data:, vbscript:, relative paths, a tag with text glued on) becomes `#`.
 */
export function safeHref(raw: unknown): string {
  if (typeof raw !== "string") return "#";
  const s = raw.replace(CTRL, "").trim();
  if (!s) return "#";
  if (/^(https?:\/\/|mailto:|tel:)/i.test(s)) return s;
  if (s.startsWith("#")) return s;
  if (s.startsWith("{")) return mergeUrl(s, HREF_SCHEMES) ?? "#";
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(?::\d+)?([/?#].*)?$/i.test(s) && !/\s/.test(s)) return `https://${s}`;
  return "#";
}

/** Image sources: http(s) or a merge tag (with an http(s) fallback, if any); anything else → "" (the image is
 *  skipped in output and the canvas shows the URL placeholder). data:, blob:, cid: and relative paths are refused. */
export function safeSrc(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const s = raw.replace(CTRL, "").trim();
  if (/^https?:\/\/\S/i.test(s)) return s;
  if (s.startsWith("{")) return mergeUrl(s, /^https?:\/\//i) ?? "";
  if (/^\/\/\S/.test(s)) return `https:${s}`;
  return "";
}

/** Variable key: `[A-Za-z0-9_.]`, without the `contact.` prefix (the serializer adds it). */
export function sanitizeKey(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/^contact\./i, "").replace(/[^A-Za-z0-9_.]/g, "").slice(0, 64);
}

/** Fallback text: no braces, quotes, angle brackets, pipes, backslashes or newlines (TAG_RE stops at `}` and `"`). */
export function sanitizeFallback(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(CTRL, " ").replace(/[{}"<>|\\]/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
}

/** The merge tag a variable node serializes to. */
export function mergeTag(key: string, fallback?: string | null): string {
  const k = sanitizeKey(key);
  if (!k) return "";
  const fb = sanitizeFallback(fallback ?? "");
  return fb ? `{{{contact.${k}|${fb}}}}` : `{{{contact.${k}}}}`;
}
