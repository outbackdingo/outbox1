import type { Env } from "../env";
import { effectiveTracking } from "./tracking-flags";
import { domainOf } from "./address";
import {
  CF_EVENT_TYPES,
  eligibleContacts,
  eligibility,
  getBroadcast,
  isPublicHttps,
  latestAccountHealth,
  segmentsOf,
  type BroadcastRow,
} from "./broadcasts";
import { emailTypoSuggestion, isRoleAddress, normalizeEmail } from "./contacts";
import { hasUnsubscribeTag } from "./footer";
import { htmlToText } from "./html-to-text";
import { findUnknownMergeTags } from "./merge";
import { getPublicUrl } from "./public-url";
import { SEVERE_HEALTH } from "./safety";
import { now } from "./util";

/**
 * The single source of truth for pre-launch checks (FEATURE_PLAN §4.7 lib/preflight.ts). The dashboard's
 * Review drawer only renders what this returns; `POST /broadcasts/:id/send` re-runs it server-side.
 */

export type PreflightSeverity = "ok" | "warning" | "critical";

export interface PreflightCheck {
  id: string; // public_url | events_flowing | from_domain | unknown_merge_tags | empty_content | no_recipients | ...
  severity: PreflightSeverity;
  overridable: boolean;
  message: string;
  count?: number;
  sample?: string[];
  fix?: { kind: "add_unsubscribe" | "suppress" | "open_setup" | "open_settings" | "replace"; label: string; emails?: string[] };
}

/** Same shape as `PreflightResult` in DESIGN_SPEC §8 (+ `[ext] audience` for the eligibility line). */
export interface PreflightResult {
  status: PreflightSeverity;
  eligible: number;
  checks: PreflightCheck[];
  audience?: { segment_total: number; unsubscribed: number; suppressed: number; topic_excluded: number; eligible: number };
}

export const OVERRIDE_PHRASE = "SEND ANYWAY";

/** Above this many recipients, missing delivery events block the launch (no override), ramp or not. */
export const EVENTS_REQUIRED_ABOVE = 100;

const SHORTENERS = [
  "bit.ly", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly", "rebrand.ly", "cutt.ly", "shorturl.at", "tiny.cc",
  "rb.gy", "bl.ink", "short.io", "lnkd.in", "s.id", "t.ly", "v.gd",
];

// A compact list of the most common throwaway domains (the full ~3k list is a P1 follow-up).
const DISPOSABLE = new Set([
  "mailinator.com", "guerrillamail.com", "guerrillamail.net", "sharklasers.com", "10minutemail.com", "10minutemail.net",
  "tempmail.com", "temp-mail.org", "tempmailo.com", "throwawaymail.com", "yopmail.com", "yopmail.net", "getnada.com", "nada.email",
  "trashmail.com", "trashmail.de", "dispostable.com", "maildrop.cc", "mailnesia.com", "mintemail.com", "fakeinbox.com",
  "emailondeck.com", "mohmal.com", "burnermail.io", "spamgourmet.com", "mytemp.email", "tempinbox.com", "moakt.com",
  "mailcatch.com", "inboxbear.com", "discard.email", "33mail.com", "spambox.us", "tempr.email", "emailfake.com",
  "harakirimail.com", "mailpoof.com", "getairmail.com", "tmail.ws", "1secmail.com", "1secmail.net", "linshiyouxiang.net",
  "byom.de", "dropmail.me", "minuteinbox.com", "tempail.com", "fexpost.com", "kzccv.com", "cmail.club", "chacuo.net",
]);

const MAX_MX_LOOKUPS = 50;
const MX_CACHE_MS = 86_400_000;

const sev = (failing: boolean, s: Exclude<PreflightSeverity, "ok">): PreflightSeverity => (failing ? s : "ok");

function stripText(html: string): string {
  try {
    return htmlToText(html);
  } catch {
    return html.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
  }
}

/** DoH MX lookup with a 24 h cache in `settings` (`mx:<domain>` → "1" | "0"). Unknown on error. */
async function hasMx(env: Env, domain: string, budget: { left: number }): Promise<boolean | null> {
  const key = `mx:${domain}`;
  try {
    const row = await env.DB.prepare("SELECT value, updated_at FROM settings WHERE key = ?").bind(key).first<{ value: string; updated_at: string }>();
    if (row && Date.now() - Date.parse(row.updated_at) < MX_CACHE_MS) return row.value === "1";
  } catch {
    // ignore
  }
  if (budget.left <= 0) return null;
  budget.left--;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`, {
      headers: { accept: "application/dns-json" },
      signal: ctrl.signal,
    }).finally(() => clearTimeout(timer));
    if (!res.ok) return null;
    const body = (await res.json()) as { Status?: number; Answer?: { type: number }[] };
    // NXDOMAIN (3) or no MX answers → no MX. (An A-record fallback exists in SMTP, but no MX is a strong signal.)
    const ok = body.Status === 0 && (body.Answer ?? []).some((a) => a.type === 15);
    await env.DB.prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
      .bind(key, ok ? "1" : "0", now())
      .run();
    return ok;
  } catch {
    return null;
  }
}

async function setting(env: Env, key: string): Promise<string | null> {
  try {
    return (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>())?.value?.trim() || null;
  } catch {
    return null;
  }
}

async function propertyKeys(env: Env): Promise<string[]> {
  try {
    const { results } = await env.DB.prepare("SELECT key FROM contact_properties").all<{ key: string }>();
    return results.map((r) => r.key);
  } catch {
    return [];
  }
}

async function scalar(env: Env, sql: string, ...args: unknown[]): Promise<number> {
  try {
    return (await env.DB.prepare(sql).bind(...args).first<{ n: number }>())?.n ?? 0;
  } catch {
    return 0;
  }
}

/** Lowercase gmail-style canonical form: strip +tags, and dots for Gmail. */
function canonical(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  let l = local.split("+")[0] ?? local;
  if (domain === "gmail.com" || domain === "googlemail.com") l = l.replace(/\./g, "");
  return `${l}@${domain === "googlemail.com" ? "gmail.com" : domain}`;
}

const SAMPLE = 5;
const listCheck = (
  id: string,
  emails: string[],
  okMsg: string,
  failMsg: (n: number) => string,
  sample?: string[],
): PreflightCheck =>
  emails.length
    ? {
        id,
        severity: "warning",
        overridable: true,
        message: failMsg(emails.length),
        count: emails.length,
        sample: (sample ?? emails).slice(0, SAMPLE),
        fix: { kind: "suppress", label: `Suppress ${emails.length}`, emails },
      }
    : { id, severity: "ok", overridable: true, message: okMsg };

/**
 * Run every pre-launch check for a broadcast. `POST /broadcasts/:id/preflight` returns this, and
 * `POST /broadcasts/:id/send` re-runs it and refuses failing criticals unless overridden.
 */
export async function runPreflight(env: Env, broadcastId: string, opts: { publicUrl?: string | null } = {}): Promise<PreflightResult> {
  const b = await getBroadcast(env, broadcastId);
  if (!b) throw new Error("Broadcast not found");
  return runPreflightFor(env, b, opts);
}

export async function runPreflightFor(env: Env, b: BroadcastRow, opts: { publicUrl?: string | null } = {}): Promise<PreflightResult> {
  const checks: PreflightCheck[] = [];
  const gradual = b.ramp_mode !== "none";
  const segmentIds = segmentsOf(b);
  const segmentId = segmentIds[0] ?? null;

  // ---------------------------------------------------------------- critical, not overridable
  const publicUrl = opts.publicUrl !== undefined ? opts.publicUrl : await getPublicUrl(env);
  const urlOk = isPublicHttps(publicUrl);
  checks.push({
    id: "public_url",
    severity: sev(!urlOk, "critical"),
    overridable: false,
    message: urlOk
      ? `Unsubscribe links use ${publicUrl}`
      : !publicUrl
        ? "No public URL. Set PUBLIC_URL to the https address of this Worker so unsubscribe links and the one-click header work."
        : `The public URL ${publicUrl} is not a public https address. Unsubscribe links would be broken.`,
    ...(urlOk ? {} : { fix: { kind: "open_settings" as const, label: "Open Settings" } }),
  });

  let audience = { segment_total: 0, unsubscribed: 0, suppressed: 0, topic_excluded: 0, eligible: 0 };
  try {
    audience = await eligibility(env, segmentIds, b.topic_id);
  } catch {
    // unknown topic etc. → 0 eligible
  }
  // Without delivery events the bounce/complaint auto-pause is blind: a gradual ramp or a list above this size must have them.
  const recipients = ["draft", "scheduled"].includes(b.status) ? audience.eligible : Math.max(audience.eligible, b.total_recipients);
  const eventsRequired = gradual || recipients > EVENTS_REQUIRED_ABOVE;

  const since7 = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const placeholders = CF_EVENT_TYPES.map(() => "?").join(",");
  const [sent7, events7, everSent, everEvents] = await Promise.all([
    scalar(env, "SELECT COUNT(*) AS n FROM emails WHERE sent_at >= ? AND sent_at < ?", since7, new Date(Date.now() - 10 * 60_000).toISOString()),
    scalar(env, `SELECT COUNT(*) AS n FROM email_events WHERE created_at >= ? AND type IN (${placeholders})`, since7, ...CF_EVENT_TYPES),
    scalar(env, "SELECT COUNT(*) AS n FROM emails WHERE sent_at IS NOT NULL"),
    scalar(env, `SELECT COUNT(*) AS n FROM email_events WHERE type IN (${placeholders})`, ...CF_EVENT_TYPES),
  ]);
  const eventsBroken = (sent7 > 0 && events7 === 0) || (everSent === 0 && everEvents === 0) || (everSent > 0 && everEvents === 0);
  checks.push({
    id: "events_flowing",
    severity: sev(eventsBroken, eventsRequired ? "critical" : "warning"),
    overridable: !eventsRequired,
    message: !eventsBroken
      ? "Delivery events are arriving from Cloudflare"
      : everSent === 0
        ? "No email has been sent yet, so delivery events can't be confirmed. Send one test from Setup and wait for email.delivered: auto-pause depends on bounce and complaint events."
        : "Emails were sent but no delivery events came back in the last 7 days. The events queue subscription is probably missing; auto-pause can't work without it.",
    ...(eventsBroken ? { fix: { kind: "open_setup" as const, label: "Open Setup" } } : {}),
  });

  // ---------------------------------------------------------------- critical, overridable
  const fromDomain = b.from_addr ? domainOf(b.from_addr) : "";
  let domainStatus: string | null = null;
  try {
    domainStatus = (await env.DB.prepare("SELECT status FROM domains WHERE name = ?").bind(fromDomain).first<{ status: string }>())?.status ?? null;
  } catch {
    domainStatus = null;
  }
  const domainSends = fromDomain
    ? await scalar(env, "SELECT COUNT(*) AS n FROM emails WHERE sent_at IS NOT NULL AND lower(from_addr) LIKE ?", `%@${fromDomain}%`)
    : 0;
  const domainOk = !!fromDomain && (domainStatus === "verified" || domainSends > 0);
  checks.push({
    id: "from_domain",
    severity: sev(!domainOk, "critical"),
    overridable: true,
    message: !fromDomain
      ? "No From address."
      : domainOk
        ? `${fromDomain} has sent ${domainSends.toLocaleString("en-US")} emails`
        : `${fromDomain} has never been verified or sent from. Send a test from Setup first.`,
  });

  const keys = await propertyKeys(env);
  const unknown = [
    ...new Set([b.subject, b.preview_text, b.html, b.text].filter((s): s is string => !!s).flatMap((s) => findUnknownMergeTags(s, { propertyKeys: keys }))),
  ];
  checks.push({
    id: "unknown_merge_tags",
    severity: sev(unknown.length > 0, "critical"),
    overridable: true,
    message: unknown.length
      ? `${unknown.length} merge tag${unknown.length === 1 ? " is" : "s are"} not a contact property and ${unknown.length === 1 ? "has" : "have"} no fallback; ${unknown.length === 1 ? "it" : "they"} would render as-is: ${unknown.join(", ")}`
      : "Every merge tag resolves",
    ...(unknown.length ? { count: unknown.length, sample: unknown.slice(0, 10) } : {}),
  });

  const hasBody = !!(b.html?.trim() || b.text?.trim() || b.template_id);
  const emptyContent = !b.subject?.trim() || !hasBody;
  checks.push({
    id: "empty_content",
    severity: sev(emptyContent, "critical"),
    overridable: true,
    message: emptyContent ? (!b.subject?.trim() ? "The subject is empty." : "The email has no content.") : "Subject and content are set",
  });

  checks.push({
    id: "no_recipients",
    severity: sev(audience.eligible === 0, "critical"),
    overridable: true,
    message: !segmentId
      ? "No segment selected."
      : audience.eligible === 0
        ? "No eligible recipients (everyone is unsubscribed, suppressed or outside the topic)."
        : `${audience.eligible.toLocaleString("en-US")} will receive it`,
    count: audience.eligible,
  });

  const health = await latestAccountHealth(env);
  const healthBlocked = !!health && (SEVERE_HEALTH as string[]).includes(health.level);
  const healthRates = health ? `7-day bounce ${(health.bounce_rate_7d * 100).toFixed(1)}%, complaint ${(health.complaint_rate_7d * 100).toFixed(2)}%` : "";
  // Not overridable: "send anyway" cannot launch into a Critical or Suspended account.
  checks.push({
    id: "health_suspended",
    severity: sev(healthBlocked, "critical"),
    overridable: false,
    message: healthBlocked
      ? `Account health is ${health!.level === "suspended" ? "Suspended" : "Critical"} (${healthRates}). New broadcasts can't launch until it recovers.`
      : `Account health: ${health?.level ?? "no data yet"}`,
  });

  // ---------------------------------------------------------------- warnings: content
  const html = b.html ?? "";
  const unsubTag = (() => {
    try {
      return hasUnsubscribeTag(html, publicUrl) || (!html && hasUnsubscribeTag(b.text ?? "", publicUrl));
    } catch {
      return /unsubscribe/i.test(html);
    }
  })();
  checks.push({
    id: "no_unsubscribe_tag",
    severity: sev(!unsubTag, "warning"),
    overridable: true,
    message: unsubTag
      ? "Unsubscribe link found · List-Unsubscribe one-click header added on send"
      : "No unsubscribe link. Orangepost will append a footer with one (and your postal address, if set in Settings).",
    ...(unsubTag ? {} : { fix: { kind: "add_unsubscribe" as const, label: "Add unsubscribe link" } }),
  });

  // Settings > Require postal address: off (default) = a warning; on = a launch-blocking error.
  const [postal, requirePostal] = await Promise.all([setting(env, "postal_address"), setting(env, "require_postal_address")]);
  const postalRequired = requirePostal === "1";
  checks.push({
    id: "no_postal_address",
    severity: sev(!postal, postalRequired ? "critical" : "warning"),
    overridable: !postalRequired,
    message: postal
      ? "Postal address is set (CAN-SPAM)"
      : postalRequired
        ? "No postal address. Require before launch is on in Settings (CAN-SPAM)."
        : "No postal address in Settings. CAN-SPAM requires one in marketing email.",
    ...(postal ? {} : { fix: { kind: "open_settings" as const, label: "Open Settings" } }),
  });

  const newDomain = domainSends < 1000;
  checks.push({
    id: "now_on_new_domain",
    severity: sev(!gradual && newDomain && audience.eligible > 0, "warning"),
    overridable: true,
    message:
      !gradual && newDomain
        ? `This domain has sent fewer than 1,000 emails. Sending ${audience.eligible.toLocaleString("en-US")} at once risks the spam folder. Use Gradual.`
        : gradual
          ? "Gradual send ramps the volume"
          : "The domain has sending history",
  });

  const testStale = !b.last_test_at || (b.content_updated_at !== null && b.last_test_at < b.content_updated_at);
  checks.push({
    id: "no_test_since_edit",
    severity: sev(testStale, "warning"),
    overridable: true,
    message: testStale ? "No test sent for this version." : "A test was sent after the last edit",
  });

  checks.push({
    id: "no_text_part",
    severity: sev(!!html && !b.text, "warning"),
    overridable: true,
    message: !!html && !b.text ? "No text part. Orangepost generates one from the HTML when sending." : "Text part set",
  });

  const bytes = new TextEncoder().encode(html).length;
  checks.push({
    id: "html_size",
    severity: sev(bytes > 102 * 1024, "warning"),
    overridable: true,
    message: bytes > 102 * 1024 ? `HTML is ${Math.round(bytes / 1024)} KB. Gmail clips messages over 102 KB.` : `HTML is ${Math.round(bytes / 1024)} KB`,
  });

  const letters = (b.subject ?? "").replace(/\{\{[^}]*\}\}\}?/g, "").replace(/[^A-Za-z]/g, "");
  const caps = letters.replace(/[^A-Z]/g, "").length;
  const capsRatio = letters.length >= 8 ? caps / letters.length : 0;
  checks.push({
    id: "subject_caps",
    severity: sev(capsRatio > 0.4, "warning"),
    overridable: true,
    message: capsRatio > 0.4 ? `${Math.round(capsRatio * 100)}% of the subject is capitals. Spam filters dislike shouting.` : "Subject case looks normal",
  });

  const links = [...html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]!);
  const httpLinks = [...new Set(links.filter((l) => /^http:\/\//i.test(l)))];
  checks.push({
    id: "http_links",
    severity: sev(httpLinks.length > 0, "warning"),
    overridable: true,
    message: httpLinks.length ? `${httpLinks.length} link${httpLinks.length === 1 ? " uses" : "s use"} http:// instead of https://` : "All links use https",
    ...(httpLinks.length ? { count: httpLinks.length, sample: httpLinks.slice(0, SAMPLE) } : {}),
  });

  const short = [
    ...new Set(
      links.filter((l) => {
        try {
          const h = new URL(l).hostname.replace(/^www\./, "");
          return SHORTENERS.includes(h);
        } catch {
          return false;
        }
      }),
    ),
  ];
  checks.push({
    id: "shorteners",
    severity: sev(short.length > 0, "warning"),
    overridable: true,
    message: short.length ? "URL shorteners hurt deliverability. Link to the destination directly." : "No URL shorteners",
    ...(short.length ? { count: short.length, sample: short.slice(0, SAMPLE) } : {}),
  });

  const visibleText = html ? stripText(html) : "";
  const imageOnly = !!html && /<img\b/i.test(html) && visibleText.replace(/\s+/g, "").length < 50;
  checks.push({
    id: "image_only",
    severity: sev(imageOnly, "warning"),
    overridable: true,
    message: imageOnly ? "The body is almost only images. Add real text; image-only email is a spam signal." : "The body has text",
  });

  // Per-domain open tracking overrides the global default (see lib/tracking-flags.ts).
  const opens = (await effectiveTracking(env, b.from_addr)).opens;
  checks.push({
    id: "open_tracking_on",
    severity: sev(opens && gradual, "warning"),
    overridable: true,
    message: opens && gradual ? "Open tracking is on during warmup. The tracking pixel can hurt a new domain's reputation." : opens ? "Open tracking is on" : "Open tracking is off",
  });

  // ---------------------------------------------------------------- warnings: the list
  let contacts: { email: string }[] = [];
  if (segmentId) {
    try {
      contacts = await eligibleContacts(env, segmentIds, b.topic_id);
    } catch {
      contacts = [];
    }
  }
  const emails = contacts.map((c) => c.email);
  const invalid = emails.filter((e) => !normalizeEmail(e));
  const valid = emails.filter((e) => normalizeEmail(e));
  const role = valid.filter((e) => isRoleAddress(e));
  const typos = valid.map((e) => ({ e, s: emailTypoSuggestion(e) })).filter((x): x is { e: string; s: string } => !!x.s);
  const disposable = valid.filter((e) => DISPOSABLE.has(e.split("@")[1] ?? ""));
  const seen = new Map<string, string>();
  const dupes: string[] = [];
  for (const e of valid) {
    const k = canonical(e);
    if (seen.has(k)) dupes.push(e);
    else seen.set(k, e);
  }

  // MX: unique domains, consumer domains skipped (they obviously have MX), ≤ 50 DoH lookups per call.
  const domainCounts = new Map<string, string[]>();
  for (const e of valid) {
    const d = e.split("@")[1] ?? "";
    if (!d) continue;
    const list = domainCounts.get(d) ?? [];
    list.push(e);
    domainCounts.set(d, list);
  }
  const budget = { left: MAX_MX_LOOKUPS };
  const noMx: string[] = [];
  const noMxDomains: string[] = [];
  const known = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton|protonmail|pm|gmx|web|zoho|yandex|mail|fastmail|hey|qq|163|126)\./;
  const domainsByVolume = [...domainCounts.entries()].sort((a, b2) => b2[1].length - a[1].length);
  for (const [d, list] of domainsByVolume) {
    if (known.test(d) || typos.some((t) => t.e.endsWith(`@${d}`))) continue;
    const mx = await hasMx(env, d, budget);
    if (mx === false) {
      noMx.push(...list);
      noMxDomains.push(d);
    }
  }

  checks.push(listCheck("invalid_syntax", invalid, "Every address is well-formed", (n) => `${n} address${n === 1 ? " is" : "es are"} not valid`));
  checks.push(listCheck("role_addresses", role, "No role addresses", (n) => `${n} role address${n === 1 ? "" : "es"} (info@, admin@…). Shared inboxes complain more.`));
  checks.push(
    listCheck(
      "typos",
      typos.map((t) => t.e),
      "No likely typos",
      (n) => `${n} possible typo${n === 1 ? "" : "s"} in the domain`,
      typos.map((t) => `${t.e} → ${t.s.split("@")[1]}`),
    ),
  );
  checks.push(
    listCheck("no_mx", noMx, "Every checked domain accepts mail", (n) => `${n} address${n === 1 ? "" : "es"} on ${noMxDomains.length} domain${noMxDomains.length === 1 ? "" : "s"} with no MX record (will hard-bounce)`, noMxDomains),
  );
  checks.push(listCheck("disposable", disposable, "No disposable domains", (n) => `${n} disposable address${n === 1 ? "" : "es"}`));
  checks.push(listCheck("duplicates", dupes, "No duplicate inboxes", (n) => `${n} address${n === 1 ? " is a variant" : "es are variants"} of another (dots or +tags)`));

  const order: Record<PreflightSeverity, number> = { critical: 0, warning: 1, ok: 2 };
  checks.sort((a, c) => order[a.severity] - order[c.severity]);
  const status: PreflightSeverity = checks.some((c) => c.severity === "critical") ? "critical" : checks.some((c) => c.severity === "warning") ? "warning" : "ok";
  return { status, eligible: audience.eligible, checks, audience };
}

/**
 * Gate for /send (and create with send:true): failing criticals block unless every one is overridable and
 * the body says `override: "SEND ANYWAY"`. Returns the list of blocking check ids (empty = go).
 */
export function blockingChecks(result: PreflightResult, override: unknown): { blocked: PreflightCheck[]; hard: PreflightCheck[] } {
  const critical = result.checks.filter((c) => c.severity === "critical");
  const hard = critical.filter((c) => !c.overridable);
  if (hard.length) return { blocked: critical, hard };
  if (critical.length && override !== OVERRIDE_PHRASE) return { blocked: critical, hard: [] };
  return { blocked: [], hard: [] };
}
