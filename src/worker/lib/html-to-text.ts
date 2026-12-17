// Plain-text part from HTML (FEATURE_PLAN §4.7). Pure, no dependencies; ported to the dashboard preview as-is.

const NAMED: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", zwnj: "", zwj: "", shy: "",
  mdash: "—", ndash: "–", hellip: "…", copy: "©", reg: "®", trade: "™",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", bull: "•", middot: "·",
  laquo: "«", raquo: "»", euro: "€", pound: "£", times: "×", rarr: "→", larr: "←",
};

/** Decode HTML entities (named subset + all numeric forms). */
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

/**
 * Plain-text part from HTML: drop <style>/<head>/<script> and hidden preheaders; <br>, </p>, </div>, </h*>,
 * <li> → newlines; links as `text (url)`; decode entities; collapse whitespace. Used by createEmail when
 * `text` is omitted and by broadcasts.
 */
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
