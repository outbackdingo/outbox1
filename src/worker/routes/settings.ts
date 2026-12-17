import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { ApiError } from "../errors";
import type { CloudflareView } from "../lib/cloudflare-api";
import { clearDashboardToken, cloudflareSettingsView, saveDashboardToken, verifyAndStore } from "../lib/cloudflare-config";
import { getPublicUrl } from "../lib/public-url";
import { DEFAULT_DAY_GAP_HOURS, DEFAULT_WARMUP_SCHEDULE, MAX_DAY_GAP_HOURS, parseScheduleSpec, type ScheduleItem } from "../lib/ramp";
import { BUILTIN_SAFETY, resolveSafety, type ResolvedSafety } from "../lib/safety";
import { createEmail } from "../lib/send";
import { PREVIEW_EMAIL, signUnsubToken } from "../lib/unsubscribe";
import { now } from "../lib/util";

// [ext] GET/PATCH /settings (FEATURE_PLAN §4.7, DESIGN_SPEC §5.17). Full access only (index.ts).
// Values live in the `settings(key, value, updated_at)` table; an empty value deletes the key.
export const settingsRoute = new Hono<AppEnv>();

/** Whitelisted keys of the `settings` table this route reads and writes. */
export const SETTINGS_KEYS = [
  "postal_address",
  "admin_email",
  "sender_name",
  "pref_title",
  "pref_description",
  "pref_logo_url",
  "default_safety_preset",
  "default_window_start",
  "default_window_end",
  "default_window_tz",
  "default_pacing_seconds",
  "default_warmup_schedule",
  "default_day_gap_hours",
  "default_delivery_mode",
  "default_pause_on_bounce",
  "default_pause_on_complaint",
  "require_postal_address",
  "onboarded_at",
  "digest_enabled",
] as const;
export type SettingsKey = (typeof SETTINGS_KEYS)[number];
export type SettingsMap = Partial<Record<SettingsKey, string>>;

/** Read every whitelisted setting (missing keys are absent). Never throws: a missing table reads as empty. */
export async function loadSettings(env: Env): Promise<SettingsMap> {
  try {
    const { results } = await env.DB.prepare(
      `SELECT key, value FROM settings WHERE key IN (${SETTINGS_KEYS.map(() => "?").join(",")})`,
    )
      .bind(...SETTINGS_KEYS)
      .all<{ key: SettingsKey; value: string }>();
    const out: SettingsMap = {};
    for (const r of results) if (r.value !== "") out[r.key] = r.value;
    return out;
  } catch {
    return {};
  }
}

/** One setting, or null. */
export async function getSetting(env: Env, key: SettingsKey): Promise<string | null> {
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
    return row?.value || null;
  } catch {
    return null;
  }
}

/** True when the URL can carry unsubscribe links: https and not localhost / *.local. */
export function isPublicUrlOk(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(u.hostname) && !u.hostname.endsWith(".local") && !u.hostname.endsWith(".localhost");
  } catch {
    return false;
  }
}

/** Sender display name for the preference page and footer: settings, else the most recent From name, else the domain. */
export async function resolveSenderName(env: Env, settings?: SettingsMap): Promise<string> {
  const s = settings ?? (await loadSettings(env));
  if (s.sender_name) return s.sender_name;
  try {
    const row = await env.DB.prepare("SELECT from_addr FROM emails WHERE broadcast_id IS NOT NULL OR sent_at IS NOT NULL ORDER BY created_at DESC LIMIT 1").first<{ from_addr: string }>();
    const from = row?.from_addr ?? "";
    const name = /^\s*"?([^"<]+?)"?\s*</.exec(from)?.[1]?.trim();
    if (name) return name;
    const domain = /@([^>\s]+)/.exec(from)?.[1];
    if (domain) return domain;
  } catch {
    /* emails table always exists; ignore */
  }
  return "the sender";
}

const PRESETS = ["conservative", "balanced", "aggressive"] as const;

const flag = (v: string | undefined, fallback: boolean) => (v === "1" ? true : v === "0" ? false : fallback);

/** Stored schedule text ("50, 100, 150, rest"), or null when unset or no longer valid. */
function storedSchedule(v: string | undefined): ScheduleItem[] | null {
  if (!v) return null;
  try {
    return parseScheduleSpec(v);
  } catch {
    return null;
  }
}

/** How a new broadcast is delivered when its creator says nothing: a warmup ramp, or everything at once. */
export type DeliveryMode = "gradual" | "all_at_once";
const DELIVERY_MODES = ["gradual", "all_at_once"] as const;

export interface BroadcastDefaults {
  /** Delivery for a broadcast created without a `warmup` field (built-in: gradual). */
  delivery_mode: DeliveryMode;
  /** Safety columns for a new broadcast (preset rates + pause rules). */
  safety: ResolvedSafety;
  /** Daily volumes for a gradual send that names no schedule. */
  warmup_schedule: ScheduleItem[];
  day_gap_hours: number;
}

/** Settings > Broadcast defaults, each falling back to the built-in owner default when unset. */
export function broadcastDefaults(s: SettingsMap): BroadcastDefaults {
  const preset = PRESETS.find((p) => p === s.default_safety_preset) ?? BUILTIN_SAFETY.threshold_preset;
  const gap = s.default_day_gap_hours != null ? Number(s.default_day_gap_hours) : NaN;
  return {
    delivery_mode: DELIVERY_MODES.find((m) => m === s.default_delivery_mode) ?? "gradual",
    safety: {
      ...resolveSafety({ preset }),
      pause_on_bounce: flag(s.default_pause_on_bounce, !!BUILTIN_SAFETY.pause_on_bounce) ? 1 : 0,
      pause_on_complaint: flag(s.default_pause_on_complaint, !!BUILTIN_SAFETY.pause_on_complaint) ? 1 : 0,
    },
    warmup_schedule: storedSchedule(s.default_warmup_schedule) ?? [...DEFAULT_WARMUP_SCHEDULE],
    day_gap_hours: Number.isInteger(gap) && gap >= 0 && gap <= MAX_DAY_GAP_HOURS ? gap : DEFAULT_DAY_GAP_HOURS,
  };
}

/** Whether a missing postal address blocks launch (Settings > Require postal address). Default: warn only. */
export const postalRequired = (s: SettingsMap) => flag(s.require_postal_address, false);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM (24h)");
const tz = z.string().refine((v) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v });
    return true;
  } catch {
    return false;
  }
}, "unknown IANA timezone");
const clearable = <T extends z.ZodTypeAny>(s: T) => z.union([s, z.literal(""), z.null()]).optional();

const patchSchema = z
  .object({
    postal_address: clearable(z.string().max(500)),
    require_postal_address: z.union([z.boolean(), z.null()]).optional(),
    onboarded: z.union([z.boolean(), z.null()]).optional(),
    digest_enabled: z.union([z.boolean(), z.null()]).optional(),
    admin_email: clearable(z.string().trim().email("admin_email must be an email address").max(320)),
    sender_name: clearable(z.string().trim().max(100)),
    // Write-only. `api_token` null disconnects; `account_id` picks one when the token sees several; `verify` re-checks.
    cloudflare: z
      .object({
        api_token: z.union([z.string().max(500), z.null()]).optional(),
        account_id: z.string().min(1).max(64).optional(),
        verify: z.boolean().optional(),
      })
      .strict()
      .optional(),
    preference_page: z
      .object({
        title: clearable(z.string().trim().max(100)),
        description: clearable(z.string().trim().max(500)),
        logo_url: clearable(z.string().trim().url().max(2000).refine((u) => u.startsWith("https://"), "logo_url must use https")),
      })
      .strict()
      .optional(),
    defaults: z
      .object({
        safety_preset: clearable(z.enum(PRESETS)),
        window: z
          .union([
            z
              .object({ start: hhmm, end: hhmm, tz })
              .strict()
              .refine((w) => w.end > w.start, "defaults.window.end must be later than defaults.window.start (overnight windows are not supported)"),
            z.null(),
          ])
          .optional(),
        pacing_seconds: z.union([z.number().int().min(1).max(3600), z.null()]).optional(),
        delivery_mode: clearable(z.enum(DELIVERY_MODES)),
        warmup_schedule: z.union([z.string().max(4000), z.array(z.union([z.number(), z.string()])).max(365), z.null()]).optional(),
        day_gap_hours: z.union([z.number().int().min(0).max(MAX_DAY_GAP_HOURS), z.null()]).optional(),
        pause_on_bounce: z.union([z.boolean(), z.null()]).optional(),
        pause_on_complaint: z.union([z.boolean(), z.null()]).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export interface SettingsView {
  object: "settings";
  public_url: string | null;
  public_url_ok: boolean;
  public_url_source: "env" | "learned" | null;
  postal_address: string | null;
  /** true: a missing postal address is a launch-blocking preflight error; false (default): a warning. */
  require_postal_address: boolean;
  admin_email: string | null;
  /** Where alerts actually go: the Settings value, else the ADMIN_EMAIL var. */
  admin_email_effective: string | null;
  admin_email_source: "settings" | "env" | null;
  /** Daily digest email to the admin address. Default off. */
  digest_enabled: boolean;
  sender_name: string | null;
  sender_name_effective: string;
  preference_page: { title: string | null; description: string | null; logo_url: string | null };
  defaults: {
    safety_preset: (typeof PRESETS)[number];
    /** gradual: new broadcasts without a `warmup` field ramp with warmup_schedule; all_at_once: no ramp. */
    delivery_mode: DeliveryMode;
    window: { start: string; end: string; tz: string } | null;
    pacing_seconds: number | null;
    /** Daily volumes a new gradual broadcast starts from (built-in: 50, 100, 150, rest). */
    warmup_schedule: ScheduleItem[];
    /** Minimum hours between ramp days (built-in: 8). */
    day_gap_hours: number;
    pause_on_bounce: boolean;
    pause_on_complaint: boolean;
  };
  unsubscribe_mailto: string | null;
  /** Optional Cloudflare API token connection. The token itself is never returned. */
  cloudflare: CloudflareView;
  /** ISO time the welcome flow was finished or skipped; null until then. */
  onboarded_at: string | null;
}

export async function settingsView(env: Env): Promise<SettingsView> {
  const [s, publicUrl, cloudflare] = await Promise.all([loadSettings(env), getPublicUrl(env), cloudflareSettingsView(env)]);
  const envAdmin = env.ADMIN_EMAIL?.trim() || null;
  const preset = PRESETS.includes(s.default_safety_preset as (typeof PRESETS)[number]) ? (s.default_safety_preset as (typeof PRESETS)[number]) : "balanced";
  const pacing = s.default_pacing_seconds ? Number(s.default_pacing_seconds) : null;
  const bd = broadcastDefaults(s);
  return {
    object: "settings",
    public_url: publicUrl,
    public_url_ok: isPublicUrlOk(publicUrl),
    public_url_source: env.PUBLIC_URL ? "env" : publicUrl ? "learned" : null,
    postal_address: s.postal_address ?? null,
    require_postal_address: postalRequired(s),
    admin_email: s.admin_email ?? null,
    admin_email_effective: s.admin_email ?? envAdmin,
    admin_email_source: s.admin_email ? "settings" : envAdmin ? "env" : null,
    digest_enabled: flag(s.digest_enabled, false),
    sender_name: s.sender_name ?? null,
    sender_name_effective: await resolveSenderName(env, s),
    preference_page: { title: s.pref_title ?? null, description: s.pref_description ?? null, logo_url: s.pref_logo_url ?? null },
    defaults: {
      safety_preset: preset,
      delivery_mode: bd.delivery_mode,
      window: s.default_window_start && s.default_window_end ? { start: s.default_window_start, end: s.default_window_end, tz: s.default_window_tz || "UTC" } : null,
      pacing_seconds: pacing !== null && Number.isFinite(pacing) ? pacing : null,
      warmup_schedule: bd.warmup_schedule,
      day_gap_hours: bd.day_gap_hours,
      pause_on_bounce: !!bd.safety.pause_on_bounce,
      pause_on_complaint: !!bd.safety.pause_on_complaint,
    },
    unsubscribe_mailto: env.UNSUBSCRIBE_MAILTO?.trim() || null,
    cloudflare,
    onboarded_at: s.onboarded_at ?? null,
  };
}

settingsRoute.get("/", async (c) => c.json(await settingsView(c.env)));

// PUT is an alias of PATCH: only the keys present are written (an empty value clears one).
settingsRoute.on(["PATCH", "PUT"], "/", async (c) => {
  const parsed = patchSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const path = issue.path.join(".");
    throw new ApiError(422, "validation_error", path ? `${path}: ${issue.message}` : issue.message);
  }
  const b = parsed.data;
  const writes: [SettingsKey, string | null][] = [];
  const put = (key: SettingsKey, v: string | number | boolean | null | undefined) => {
    if (v === undefined) return;
    writes.push([key, v === null || v === "" ? null : typeof v === "boolean" ? (v ? "1" : "0") : String(v)]);
  };
  put("postal_address", typeof b.postal_address === "string" ? b.postal_address.trim() : b.postal_address);
  // false is the default, so it is stored as "no row".
  put("require_postal_address", b.require_postal_address === true ? true : b.require_postal_address === undefined ? undefined : null);
  if (b.onboarded !== undefined) put("onboarded_at", b.onboarded === true ? new Date().toISOString() : null);
  put("admin_email", b.admin_email);
  // false is the default, so it is stored as "no row".
  put("digest_enabled", b.digest_enabled === true ? true : b.digest_enabled === undefined ? undefined : null);
  put("sender_name", b.sender_name);
  if (b.preference_page) {
    put("pref_title", b.preference_page.title);
    put("pref_description", b.preference_page.description);
    put("pref_logo_url", b.preference_page.logo_url);
  }
  if (b.defaults) {
    put("default_safety_preset", b.defaults.safety_preset);
    if (b.defaults.window !== undefined) {
      put("default_window_start", b.defaults.window?.start ?? null);
      put("default_window_end", b.defaults.window?.end ?? null);
      put("default_window_tz", b.defaults.window?.tz ?? null);
    }
    put("default_pacing_seconds", b.defaults.pacing_seconds);
    const ws = b.defaults.warmup_schedule;
    if (ws !== undefined) {
      if (ws === null || (typeof ws === "string" && !ws.trim())) put("default_warmup_schedule", null);
      else {
        let items: ScheduleItem[];
        try {
          items = parseScheduleSpec(ws);
        } catch (e) {
          const msg = e instanceof Error ? e.message : "invalid schedule";
          throw new ApiError(422, "validation_error", `defaults.warmup_schedule: ${msg.replace(/warmup\.schedule/g, "the plan")}`);
        }
        put("default_warmup_schedule", items.join(", "));
      }
    }
    put("default_delivery_mode", b.defaults.delivery_mode);
    put("default_day_gap_hours", b.defaults.day_gap_hours);
    put("default_pause_on_bounce", b.defaults.pause_on_bounce);
    put("default_pause_on_complaint", b.defaults.pause_on_complaint);
  }
  if (writes.length) {
    const ts = now();
    await c.env.DB.batch(
      writes.map(([key, value]) =>
        value === null
          ? c.env.DB.prepare("DELETE FROM settings WHERE key = ?").bind(key)
          : c.env.DB.prepare(
              "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            ).bind(key, value, ts),
      ),
    );
  }
  const cf = b.cloudflare;
  if (cf) {
    if (cf.api_token === null || cf.api_token === "") await clearDashboardToken(c.env);
    else if (typeof cf.api_token === "string") await saveDashboardToken(c.env, cf.api_token);
    if (cf.account_id) await verifyAndStore(c.env, { accountId: cf.account_id });
    else if (cf.verify) await verifyAndStore(c.env);
  }
  return c.json(await settingsView(c.env));
});

/** Signed preview token + path for the dashboard's preference-page iframe (`/u/preview?token=`). Inert: never changes data. */
settingsRoute.get("/preference-page/preview", async (c) => {
  const token = await signUnsubToken(c.env, { e: PREVIEW_EMAIL, x: 1 });
  const path = `/u/preview?token=${encodeURIComponent(token)}`;
  const base = (await getPublicUrl(c.env)) ?? new URL(c.req.url).origin;
  return c.json({ object: "preference_page_preview", token, path, url: `${base.replace(/\/$/, "")}${path}` });
});

/** "Send test alert": one transactional email to the effective admin address. Body `{from?}`. */
settingsRoute.post("/test-alert", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { from?: unknown };
  const view = await settingsView(c.env);
  const to = view.admin_email_effective;
  if (!to) throw new ApiError(422, "validation_error", "No alert email set. Add one in Settings or set ADMIN_EMAIL in wrangler.jsonc.");
  let from = typeof body.from === "string" ? body.from.trim() : "";
  if (!from) {
    const row = await c.env.DB.prepare("SELECT from_addr FROM emails WHERE sent_at IS NOT NULL ORDER BY created_at DESC LIMIT 1").first<{ from_addr: string }>();
    const domain = row ? /@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(row.from_addr)?.[1] : null;
    if (!domain) throw new ApiError(422, "validation_error", "No sending domain known yet. Pass a From address on your onboarded domain.");
    from = `Orangepost <alerts@${domain}>`;
  }
  const link = view.public_url ? `${view.public_url.replace(/\/$/, "")}/#/settings` : null;
  const html =
    `<!doctype html><html><body style="margin:0;background:#f6f6f7;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#18181b">` +
    `<div style="max-width:480px;margin:40px auto;padding:32px;background:#ffffff;border-radius:12px">` +
    `<h1 style="margin:0 0 12px;font-size:18px">Test alert</h1>` +
    `<p style="margin:0 0 12px;line-height:1.6;color:#52525b">Pause and hard-stop alerts from your Orangepost broadcasts will arrive at this address.</p>` +
    (link ? `<p style="margin:0;line-height:1.6"><a href="${link}" style="color:#18181b">Open Settings</a></p>` : "") +
    `</div></body></html>`;
  const result = await createEmail(
    c.env,
    { from, to, subject: "Orangepost test alert", html, text: `Test alert\n\nPause and hard-stop alerts from your Orangepost broadcasts will arrive at this address.${link ? `\n\n${link}` : ""}`, tags: [{ name: "outbox_alert", value: "test" }] },
    { apiKeyId: c.get("auth")?.apiKeyId ?? null, baseUrl: view.public_url, system: true },
  );
  return c.json({ ...result, to });
});
