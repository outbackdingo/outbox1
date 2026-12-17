/* Slash-menu catalogue and the fuzzy filter. */
import {
  ArrowsVertical, BracketsCurly, CodeBlock, Columns, CursorClick, EnvelopeSimple, FileHtml, Image, ListBullets, ListNumbers, Minus, Quotes,
  SidebarSimple, TextHOne, TextHThree, TextHTwo, TextT, type Icon,
} from "@phosphor-icons/react";
import type { InsertableBlock } from "./types";

export type SlashGroup = "Text" | "Media" | "Layout" | "Email";

export interface SlashItem {
  id: InsertableBlock;
  title: string;
  description: string;
  group: SlashGroup;
  icon: Icon;
  /** Markdown shortcut shown as a mono hint. */
  hint?: string;
  keywords: string;
}

export const SLASH_ITEMS: SlashItem[] = [
  { id: "paragraph", title: "Text", description: "Plain paragraph", group: "Text", icon: TextT, keywords: "paragraph body p" },
  { id: "heading1", title: "Heading 1", description: "Big section title", group: "Text", icon: TextHOne, hint: "#", keywords: "h1 title large" },
  { id: "heading2", title: "Heading 2", description: "Medium title", group: "Text", icon: TextHTwo, hint: "##", keywords: "h2 subtitle" },
  { id: "heading3", title: "Heading 3", description: "Small title", group: "Text", icon: TextHThree, hint: "###", keywords: "h3" },
  { id: "bulletList", title: "Bullet list", description: "Unordered list", group: "Text", icon: ListBullets, hint: "-", keywords: "ul unordered points" },
  { id: "orderedList", title: "Numbered list", description: "Ordered list", group: "Text", icon: ListNumbers, hint: "1.", keywords: "ol ordered numbers" },
  { id: "blockquote", title: "Quote", description: "Indented quotation", group: "Text", icon: Quotes, hint: ">", keywords: "blockquote citation" },
  { id: "codeBlock", title: "Code block", description: "Monospace block", group: "Text", icon: CodeBlock, hint: "```", keywords: "pre code snippet" },
  { id: "image", title: "Image", description: "Upload or paste a URL", group: "Media", icon: Image, keywords: "picture photo img logo" },
  { id: "button", title: "Button", description: "Call to action link", group: "Media", icon: CursorClick, keywords: "cta link action" },
  { id: "columns", title: "Two columns", description: "Side by side, stacks on mobile", group: "Layout", icon: Columns, keywords: "grid split layout 50" },
  { id: "columnsSidebar", title: "Sidebar columns", description: "One third and two thirds", group: "Layout", icon: SidebarSimple, keywords: "grid split layout 33 67 media" },
  { id: "divider", title: "Divider", description: "Horizontal rule", group: "Layout", icon: Minus, hint: "---", keywords: "hr line separator rule" },
  { id: "spacer", title: "Spacer", description: "Vertical breathing room", group: "Layout", icon: ArrowsVertical, keywords: "space gap padding empty" },
  { id: "variable", title: "Variable", description: "Contact property with fallback", group: "Email", icon: BracketsCurly, hint: "{{", keywords: "merge tag personalize name property" },
  { id: "unsubscribe", title: "Unsubscribe footer", description: "Required one-click link", group: "Email", icon: EnvelopeSimple, keywords: "footer optout opt out legal" },
  { id: "htmlBlock", title: "HTML", description: "Raw snippet, sent as is", group: "Email", icon: FileHtml, keywords: "raw code custom embed" },
];

export const GROUP_ORDER: SlashGroup[] = ["Text", "Media", "Layout", "Email"];

/** Subsequence score on a title: lower is better; null = no match. Bounded so "col" can't stitch letters from
 *  across a whole phrase. */
function titleScore(title: string, q: string): number | null {
  if (title.startsWith(q)) return 0;
  const words = title.split(/\s+/);
  if (words.some((w) => w.startsWith(q))) return 1;
  if (title.includes(q)) return 2;
  let i = 0;
  let gaps = 0;
  let last = -1;
  for (const ch of q) {
    const at = title.indexOf(ch, i);
    if (at === -1) return null;
    if (last !== -1) gaps += at - last - 1;
    last = at;
    i = at + 1;
  }
  if (gaps > 3) return null;
  return 4 + gaps + (title.startsWith(q[0]!) ? 0 : 2);
}

/** Keywords and descriptions only match on a word prefix ("/hr", "/cta", "/logo"). */
function keywordScore(words: string, q: string): number | null {
  return words.split(/\s+/).some((w) => w.startsWith(q)) ? 0 : null;
}

export function filterSlash(items: SlashItem[], query: string): SlashItem[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!q) return items;
  const scored: { item: SlashItem; s: number }[] = [];
  items.forEach((item, idx) => {
    const t = titleScore(item.title.toLowerCase(), q);
    const k = keywordScore(`${item.keywords} ${item.description}`.toLowerCase(), q);
    const s = t !== null ? t : k !== null ? k + 20 : null;
    if (s !== null) scored.push({ item, s: s * 100 + idx });
  });
  return scored.sort((a, b) => a.s - b.s).map((x) => x.item);
}
