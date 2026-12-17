import type { ReactNode } from "react";

/* Renders merge tags in list rows and subtitles: {{{contact.first_name|there}}} shows its fallback ("there"),
   a tag without a fallback shows as a muted mono token ("first_name"). The raw tag stays in the tooltip. */

const TAG = /\{\{\{?\s*([^}|]+?)\s*(?:\|([^}]*))?\}?\}\}/g;

const keyOf = (raw: string) => raw.replace(/^contact\./, "");

export function MergeText({ text }: { text: string | null | undefined }): ReactNode {
  if (!text) return text ?? null;
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TAG)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const fallback = m[2]?.trim();
    out.push(
      fallback
        ? <span key={at} className="text-muted" title={m[0]}>{fallback}</span>
        : <span key={at} className="mono text-[0.92em] text-faint" title={m[0]}>{keyOf(m[1] ?? "")}</span>,
    );
    last = at + m[0].length;
  }
  if (!out.length) return text;
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

/** Plain-text version for titles and aria labels. */
export function mergePlain(text: string | null | undefined): string {
  return (text ?? "").replace(TAG, (_m, k: string, f?: string) => (f?.trim() ? f.trim() : keyOf(k)));
}
