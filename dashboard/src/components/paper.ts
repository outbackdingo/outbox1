/* One frame style for every email preview (composer, template editor, email detail): the paper gets a 24px
   inset and sizes to its content, so short emails don't sit flush left above a tall white void. */

export const PAPER_CSS = "html{margin:0;padding:0;height:auto}body{margin:0;padding:24px}";
export const PAPER_STYLE = `<style data-outbox-frame="">${PAPER_CSS}</style>`;

/** Height of the rendered content: the lowest body child plus the body's bottom padding. */
export function paperHeight(d: Document, min = 160, max = 4000): number {
  const b = d.body;
  if (!b) return min;
  const win = d.defaultView;
  const scrollY = win?.scrollY ?? 0;
  const pb = win ? parseFloat(win.getComputedStyle(b).paddingBottom) || 0 : 0;
  let bottom = 0;
  for (const k of Array.from(b.children) as HTMLElement[]) {
    const r = k.getBoundingClientRect();
    if (!r.height && !r.width) continue;
    const mb = win ? parseFloat(win.getComputedStyle(k).marginBottom) || 0 : 0;
    bottom = Math.max(bottom, r.bottom + scrollY + mb);
  }
  const h = bottom > 0 ? bottom + pb : b.scrollHeight;
  return Math.max(min, Math.min(max, Math.ceil(h)));
}
