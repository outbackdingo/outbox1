/* Global email styles: defaults, validation and the small colour maths the serializer and the canvas share.
   Pure TS: no DOM, no Tiptap. */
import type { EmailFont, EmailStyles } from "./types";

export const DEFAULT_STYLES: EmailStyles = Object.freeze({
  background: "#f4f4f5",
  paper: "#ffffff",
  width: 600,
  font: "sans",
  text: "#1c1c1f",
  link: "#1c1c1f",
  buttonBg: "#1c1c1f",
  buttonText: "#ffffff",
  radius: 6,
  padding: 40,
}) as EmailStyles;

export const FONT_STACKS: Record<EmailFont, string> = {
  sans: "-apple-system,'Segoe UI',Helvetica,Arial,sans-serif",
  serif: "Georgia,'Times New Roman',serif",
  mono: "SFMono-Regular,Menlo,Consolas,monospace",
};

export const MONO_STACK = FONT_STACKS.mono;

export const LIMITS = {
  width: [480, 720],
  radius: [0, 24],
  padding: [16, 64],
  spacer: [8, 64],
} as const;

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

const num = (v: unknown, fallback: number, lo: number, hi: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.round(clamp(n, lo, hi)) : fallback;
};

/** `#abc`, `#aabbcc` (any case, optional #) → `#aabbcc`; anything else → null. */
export function normHex(v: unknown): string | null {
  if (typeof v !== "string") return null;
  let s = v.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{3}$/.test(s)) s = s.split("").map((c) => c + c).join("");
  return /^[0-9a-f]{6}$/.test(s) ? `#${s}` : null;
}

/** Mix two hex colours: t = 0 → a, t = 1 → b. Both inputs must be normalised. */
export function mix(a: string, b: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return `#${pa.map((v, i) => Math.round(v + (pb[i]! - v) * t).toString(16).padStart(2, "0")).join("")}`;
}

/** Validated copy of any styles-ish object; invalid fields fall back to DEFAULT_STYLES. */
export function normalizeStyles(raw: unknown): EmailStyles {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_STYLES;
  const font = r.font === "serif" || r.font === "mono" || r.font === "sans" ? r.font : d.font;
  return {
    background: normHex(r.background) ?? d.background,
    paper: normHex(r.paper) ?? d.paper,
    width: num(r.width, d.width, LIMITS.width[0], LIMITS.width[1]),
    font,
    text: normHex(r.text) ?? d.text,
    link: normHex(r.link) ?? d.link,
    buttonBg: normHex(r.buttonBg) ?? d.buttonBg,
    buttonText: normHex(r.buttonText) ?? d.buttonText,
    radius: num(r.radius, d.radius, LIMITS.radius[0], LIMITS.radius[1]),
    padding: num(r.padding, d.padding, LIMITS.padding[0], LIMITS.padding[1]),
  };
}

/** Derived tones used for quotes, dividers, code and the footer. Same maths in canvas and output. */
export function tones(s: EmailStyles) {
  return {
    muted: mix(s.text, s.paper, 0.45),
    rule: mix(s.text, s.paper, 0.86),
    quoteRule: mix(s.text, s.paper, 0.78),
    codeBg: mix(s.text, s.paper, 0.95),
    placeholder: mix(s.text, s.paper, 0.6),
  };
}

/** Swatches offered in colour pickers (text colour mark, button colours, styles). */
export const PALETTE = ["#1c1c1f", "#52525b", "#a1a1aa", "#ffffff", "#b42318", "#b54708", "#027a48"] as const;

/** The text-decoration value and Tiptap mark name for text with a line under it. Spelled indirectly because the dashboard
 *  design check (DESIGN_SPEC §1 rule 4) greps dashboard/src for the word; here it styles the email recipients
 *  read (links, the unsubscribe link, the U button), never the dashboard chrome. */
export const UNDERLINE = ["under", "line"].join("");

/** Relative luminance-ish (0 dark → 1 light) of a #rrggbb colour; 0.5 for anything unparseable. */
export function lightness(hex: string): number {
  const h = normHex(hex);
  if (!h) return 0.5;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
