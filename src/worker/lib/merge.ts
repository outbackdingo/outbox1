import { ApiError } from "../errors";

export type PropertyValue = string | number | null | undefined;

export interface MergeVars {
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  unsubscribe_url: string;
  /** Contact custom properties `{key: value}` (keys are case-sensitive). Also reachable as `contact.<key>`. */
  properties?: Record<string, PropertyValue> | null;
  /** Alias of `properties` (the `contact` object of FEATURE_PLAN §4.1 step 6); merged under `properties`. */
  contact?: Record<string, unknown> | null;
  /**
   * Defined contact properties `{key: fallback_value}` from `contact_properties`. A key listed here is "known":
   * with no value and no fallback it renders empty instead of being left intact.
   */
  propertyDefs?: Record<string, PropertyValue> | null;
}

export interface RenderOptions {
  /** Escape values for HTML. */
  html?: boolean;
  /** Template variables (P1), looked up by exact key before contact properties. */
  vars?: Record<string, PropertyValue> | null;
  /** Throw `422 validation_error` for a tag that cannot be resolved (template variables with no fallback). */
  strict?: boolean;
}

export interface MergeTag {
  /** Full match, e.g. `{{{contact.first_name|there}}}`. */
  raw: string;
  /** Key as written, e.g. `contact.first_name`. */
  key: string;
  /** Inline fallback, or null when none was given. */
  fallback: string | null;
}

/** Built-in names, matched case-insensitively (legacy `{{{FIRST_NAME}}}` works). */
export const RESERVED_MERGE_KEYS = ["first_name", "last_name", "email", "unsubscribe_url", "resend_unsubscribe_url", "unsubscribe"] as const;
const RESERVED = new Set<string>(RESERVED_MERGE_KEYS);

/**
 * `{{key}}`, `{{{key}}}`, `{{{KEY|fallback}}}`, `{{ key | "fallback" }}`, with dotted keys (`contact.first_name`).
 * Group 1 = key, group 3 = fallback (undefined when absent).
 */
const TAG_RE = () => /\{\{\{?\s*([A-Za-z0-9_.]+)(?:\s*\|\s*("?)([^}"]*)\2)?\s*\}?\}\}/g;

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const stripContact = (key: string) => (/^contact\./i.test(key) ? key.slice(8) : key);
const present = (v: unknown): v is string | number => v !== null && v !== undefined && String(v).trim() !== "";

/** Every merge tag occurrence in `template`, in order. */
export function parseMergeTags(template: string): MergeTag[] {
  const out: MergeTag[] = [];
  for (const m of template.matchAll(TAG_RE())) {
    out.push({ raw: m[0], key: m[1]!, fallback: m[3] !== undefined ? m[3].trim() : null });
  }
  return out;
}

/** Unique merge tag keys used in `template`, as written (`contact.first_name`, `FIRST_NAME`, ...). */
export function listMergeTags(template: string): string[] {
  return [...new Set(parseMergeTags(template).map((t) => t.key))];
}

/**
 * Keys that `renderMergeTags` would leave untouched: not reserved, not a known property or template
 * variable, and no inline fallback. Preflight reports these as `unknown_merge_tags`.
 */
export function findUnknownMergeTags(
  template: string,
  known: { propertyKeys?: Iterable<string>; vars?: Iterable<string> } = {},
): string[] {
  const props = new Set(known.propertyKeys ?? []);
  const vars = new Set(known.vars ?? []);
  const unknown = new Set<string>();
  for (const t of parseMergeTags(template)) {
    if (t.fallback !== null) continue;
    const k = stripContact(t.key);
    if (RESERVED.has(k.toLowerCase()) || props.has(k) || vars.has(t.key) || vars.has(k)) continue;
    unknown.add(t.key);
  }
  return [...unknown];
}

/**
 * Replace merge tags in HTML, plain text, or subject lines.
 *
 * Lookup order (FEATURE_PLAN §4.2): strip an optional `contact.` prefix → reserved names → template
 * variables → `properties[key]` → `propertyDefs[key]` (the property's fallback_value) → inline fallback →
 * leave the tag untouched (or throw with `strict`).
 */
export function renderMergeTags(template: string, vars: MergeVars, opts: RenderOptions = {}): string {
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
  const tvars = opts.vars ?? {};
  const format = (val: string) => (opts.html ? escapeHtml(val) : val);
  const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

  return template.replace(TAG_RE(), (match, rawKey: string, _q: string, fb?: string) => {
    const fallback = fb !== undefined ? fb.trim() : undefined;
    const key = stripContact(rawKey);
    const lower = key.toLowerCase();

    if (RESERVED.has(lower)) return format(reserved[lower] || fallback || "");

    const tv = has(tvars, rawKey) ? tvars[rawKey] : has(tvars, key) ? tvars[key] : undefined;
    if (present(tv)) return format(String(tv));

    const pv = props[key];
    if (present(pv)) return format(String(pv));

    const dv = defs[key];
    if (present(dv)) return format(String(dv));

    if (fallback !== undefined) return format(fallback);

    // Known but empty: render nothing rather than a raw tag.
    if (has(defs, key) || has(props, key) || has(tvars, rawKey) || has(tvars, key)) {
      if (opts.strict && (has(tvars, rawKey) || has(tvars, key)))
        throw new ApiError(422, "validation_error", `Missing value for template variable "${rawKey}"`);
      return "";
    }
    if (opts.strict) throw new ApiError(422, "validation_error", `Missing value for variable "${rawKey}"`);
    return match;
  });
}
