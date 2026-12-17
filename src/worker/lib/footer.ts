// Content pipeline shared by real sends, test sends and every preview (FEATURE_PLAN §4.1 step 7, §4.7).
// Pure (no Env). Ported verbatim to dashboard/src/footer.ts so the preview shows exactly what is sent.
//
// Order (composeMessage): merge tags → auto unsubscribe footer (only when the source HTML has no unsubscribe
// tag; a postal-address-only line instead when it has its own unsubscribe link but not the address) → text part (given text merged + text footer, or generated from the final HTML) → hidden preheader.

import { htmlToText } from "./html-to-text";
import { renderMergeTags, type MergeVars, type PropertyValue } from "./merge";

export interface FooterOptions {
  unsubscribeUrl: string;
  /** settings['postal_address'] (CAN-SPAM); omitted from the footer when empty. */
  postalAddress?: string | null;
}

/** What the preview links point at instead of a real signed token. */
export const PREVIEW_UNSUBSCRIBE_URL = "#unsubscribe-preview";

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const UNSUB_TAG_RE = /\{\{\{?\s*(?:contact\.)?(?:unsubscribe_url|resend_unsubscribe_url|unsubscribe)\s*(?:\|[^}]*)?\}?\}\}/i;
const PREVIEW_LINK_RE = /href\s*=\s*["']?#unsubscribe-preview/i;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * True when the HTML already carries an unsubscribe merge tag (`{{{unsubscribe_url}}}`, `{{unsubscribe}}`...), the
 * preview placeholder, or a hosted-page link on THIS deployment (`<publicUrl>/u/<body>.<sig>`). A /u/ path on any
 * other host (a CDN file, a profile link) is not an unsubscribe link.
 */
export function hasUnsubscribeTag(html: string, publicUrl?: string | null): boolean {
  if (!html) return false;
  if (UNSUB_TAG_RE.test(html) || PREVIEW_LINK_RE.test(html)) return true;
  const base = (publicUrl ?? "").trim().replace(/\/+$/, "");
  if (!base) return false;
  return new RegExp(`href\\s*=\\s*["']?${escapeRe(base)}/u/[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+`, "i").test(html);
}

/** The minimal footer: `<a href="{unsubscribeUrl}">Unsubscribe</a>` + postal address, as HTML and text. */
export function buildFooter(opts: FooterOptions): { html: string; text: string } {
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

const addressLinesOf = (address: string | null | undefined) =>
  (address ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

const squash = (s: string) =>
  s.replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#160;/gi, " ").replace(/&amp;/gi, "&").replace(/&#39;|&apos;/gi, "'").replace(/&quot;/gi, '"').replace(/\s+/g, " ").trim().toLowerCase();

/** Whether `content` (HTML or text) already shows the postal address (every line, ignoring markup, case and spacing). */
export function containsPostalAddress(content: string, address: string | null | undefined): boolean {
  const lines = addressLinesOf(address);
  if (!lines.length) return true; // nothing to show
  const hay = squash(content);
  return lines.every((l) => hay.includes(squash(l)));
}

/**
 * A custom unsubscribe link replaces the whole footer, and the postal address (CAN-SPAM) went with it. Append just
 * the address, same look as the footer, when one is set and the content does not already show it.
 */
export function appendAddressOnly(html: string, text: string | null, address: string | null | undefined): { html: string; text: string | null; appended: boolean } {
  const lines = addressLinesOf(address);
  const needHtml = lines.length > 0 && !containsPostalAddress(html, address);
  const needText = lines.length > 0 && text !== null && !containsPostalAddress(text, address);
  if (!needHtml && !needText) return { html, text, appended: false };
  let outHtml = html;
  if (needHtml) {
    const block =
      `<div data-outbox-footer="" style="margin:32px auto 0;padding:16px 24px 24px;max-width:600px;` +
      `font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:12px;line-height:18px;` +
      `color:#8a8a8f;text-align:center">${lines.map(escapeHtml).join("<br>")}</div>`;
    const idx = html.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
    outHtml = idx >= 0 ? html.slice(0, idx) + block + html.slice(idx) : html + block;
  }
  const outText = needText ? `${text!.replace(/\s+$/, "")}\n\n--\n${lines.join("\n")}` : text;
  return { html: outHtml, text: outText, appended: needHtml || needText };
}

/** Append the footer to both parts (before </body> when present). `text` null stays null. */
export function appendFooter(html: string, text: string | null, opts: FooterOptions): { html: string; text: string | null } {
  const footer = buildFooter(opts);
  const idx = html.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
  const outHtml = idx >= 0 ? html.slice(0, idx) + footer.html + html.slice(idx) : html + footer.html;
  const outText = text === null ? null : `${text.replace(/\s+$/, "")}\n\n${footer.text}`;
  return { html: outHtml, text: outText };
}

/** appendFooter only when `hasUnsubscribeTag(html)` is false. `appended` says whether it did. */
export function ensureUnsubscribe(html: string, text: string | null, opts: FooterOptions): { html: string; text: string | null; appended: boolean } {
  if (hasUnsubscribeTag(html)) return { html, text, appended: false };
  return { ...appendFooter(html, text, opts), appended: true };
}

/** Hidden preheader right after <body> (or at the start): display:none div with the text + &#847;&zwnj;&nbsp; padding. */
export function injectPreheader(html: string, previewText: string | null | undefined): string {
  const pre = (previewText ?? "").replace(/\s+/g, " ").trim();
  if (!pre) return html;
  // Idempotent: a second call replaces the first preheader instead of stacking.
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

export interface ComposeInput {
  html: string;
  /** undefined/null → generated from HTML; "" → no text part (Resend's opt-out). */
  text?: string | null;
  subject?: string | null;
  previewText?: string | null;
}

export interface ComposeContext {
  /** Merge values. `unsubscribe_url` is also the footer link. */
  vars: MergeVars;
  postalAddress?: string | null;
  /** Template variables (P1) and strict mode, passed through to renderMergeTags. */
  templateVars?: Record<string, PropertyValue> | null;
  strict?: boolean;
  /** Skip the auto footer (transactional sends). Default false. */
  noFooter?: boolean;
  /** This deployment's public URL: only its /u/ links count as an existing unsubscribe link. */
  publicUrl?: string | null;
}

export interface ComposedMessage {
  html: string;
  text: string | null;
  subject: string;
  footer_appended: boolean;
}

/** The whole send-time content pipeline. Broadcast sends, test sends and previews must all call this. */
export function composeMessage(input: ComposeInput, ctx: ComposeContext): ComposedMessage {
  const opts = { vars: ctx.templateVars ?? null, strict: ctx.strict ?? false };
  const source = input.html ?? "";
  const needsFooter = !ctx.noFooter && !hasUnsubscribeTag(source, ctx.publicUrl);
  let html = renderMergeTags(source, ctx.vars, { ...opts, html: true });
  const footerOpts: FooterOptions = { unsubscribeUrl: ctx.vars.unsubscribe_url, postalAddress: ctx.postalAddress };
  if (needsFooter) html = appendFooter(html, null, footerOpts).html;
  // Own unsubscribe link: no footer, but the postal address must still be there.
  const addressOnly = !needsFooter && !ctx.noFooter && addressLinesOf(ctx.postalAddress).length > 0;
  let addressAdded = false;
  if (addressOnly) {
    const a = appendAddressOnly(html, null, ctx.postalAddress);
    html = a.html;
    addressAdded = a.appended;
  }

  let text: string | null;
  if (input.text === "") text = null;
  else if (typeof input.text === "string") {
    text = renderMergeTags(input.text, ctx.vars, opts);
    if (needsFooter) text = appendFooter("", text, footerOpts).text;
    else if (addressOnly) text = appendAddressOnly("", text, ctx.postalAddress).text;
  } else text = htmlToText(html) || null;

  const preview = input.previewText ? renderMergeTags(input.previewText, ctx.vars, opts) : null;
  html = injectPreheader(html, preview);
  // One header line: CR/LF/control characters from contact data collapse to a space.
  const subject = renderMergeTags(input.subject ?? "", ctx.vars, opts).replace(/[\u0000-\u001f\u007f]+/g, " ");
  return { html, text, subject, footer_appended: needsFooter || addressAdded };
}

export interface PreviewOptions {
  previewText?: string | null;
  postalAddress?: string | null;
  subject?: string | null;
  text?: string | null;
  /** Defaults to `#unsubscribe-preview` so a preview never carries a live token. */
  unsubscribeUrl?: string;
  templateVars?: Record<string, PropertyValue> | null;
  /** Inject `a{pointer-events:none}` so links in the preview iframe do nothing. Default true. */
  disableLinks?: boolean;
  noFooter?: boolean;
}

/**
 * Preview = composeMessage with a placeholder unsubscribe URL. `vars` may omit `unsubscribe_url`
 * and `email` (sample values are used). Used by B-engine's preview endpoint and the dashboard port.
 */
export function renderPreview(
  html: string,
  vars: Partial<MergeVars> | null | undefined,
  opts: PreviewOptions = {},
): ComposedMessage {
  const unsubscribeUrl = opts.unsubscribeUrl ?? PREVIEW_UNSUBSCRIBE_URL;
  const merged: MergeVars = { email: "preview@example.com", ...(vars ?? {}), unsubscribe_url: vars?.unsubscribe_url ?? unsubscribeUrl };
  const out = composeMessage(
    { html, text: opts.text, subject: opts.subject, previewText: opts.previewText },
    { vars: merged, postalAddress: opts.postalAddress, templateVars: opts.templateVars, noFooter: opts.noFooter },
  );
  if (opts.disableLinks !== false) {
    const style = `<style data-outbox-preview="">a{pointer-events:none;cursor:default}</style>`;
    const m = /<head\b[^>]*>/i.exec(out.html);
    out.html = m ? out.html.slice(0, m.index + m[0].length) + style + out.html.slice(m.index + m[0].length) : style + out.html;
  }
  return out;
}
