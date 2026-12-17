import type { Env } from "../env";
import { derivedSecretKey } from "./unsubscribe";
import { base64Url, hmac, safeEqual } from "./util";

/** Where tracking-link keys come from. A plain string is an admin token (legacy callers, tests). */
export type TrackingKeySource = string | Pick<Env, "DB" | "ADMIN_TOKEN" | "UNSUB_SECRET">;

/** Pre-independent-secret key: derived from ADMIN_TOKEN. Verify-only once an independent secret exists. */
const legacyTrackingKey = (adminToken: string) => hmac(adminToken, "outbox-tracking-v1");

const mac = async (key: Uint8Array, emailId: string, url: string) => base64Url(await hmac(key, `${emailId}\n${url}`)).slice(0, 22);

/**
 * Signing key independent of ADMIN_TOKEN (same stored secret as unsubscribe links, own domain-separation label),
 * so rotating the admin token never breaks tracked links. Without any stored secret it falls back to the legacy key.
 */
async function trackingKeys(src: TrackingKeySource): Promise<{ sign: Uint8Array; verify: Uint8Array[] }> {
  const legacy = typeof src === "string" ? await legacyTrackingKey(src) : src.ADMIN_TOKEN ? await legacyTrackingKey(src.ADMIN_TOKEN) : null;
  const independent = typeof src === "string" ? null : await derivedSecretKey(src, "outbox-tracking-v2").catch(() => null);
  const sign = independent ?? legacy;
  if (!sign) throw new Error("No tracking signing key: set ADMIN_TOKEN or UNSUB_SECRET");
  return { sign, verify: [sign, ...(legacy && independent ? [legacy] : [])] };
}

export async function signLink(src: TrackingKeySource, emailId: string, url: string): Promise<string> {
  return mac((await trackingKeys(src)).sign, emailId, url);
}

/** Accepts the current signature and, for already-sent links, the old ADMIN_TOKEN-derived one. */
export async function verifyLink(src: TrackingKeySource, emailId: string, url: string, sig: string): Promise<boolean> {
  let keys: { verify: Uint8Array[] };
  try {
    keys = await trackingKeys(src);
  } catch {
    return false;
  }
  let ok = false;
  for (const k of keys.verify) if (safeEqual(sig, await mac(k, emailId, url))) ok = true;
  return ok;
}

/** Rewrite http(s) links for click tracking and append an open-tracking pixel. */
export async function injectTracking(
  html: string,
  opts: { emailId: string; baseUrl: string; keySource: TrackingKeySource; opens: boolean; clicks: boolean },
): Promise<string> {
  let out = html;
  const base = opts.baseUrl.replace(/\/$/, "");

  if (opts.clicks) {
    const matches = [...out.matchAll(/href\s*=\s*(["'])(https?:\/\/[^"']+)\1/gi)];
    const replacements = new Map<string, string>();
    for (const m of matches) {
      const raw = m[2]!;
      if (replacements.has(raw)) continue;
      const url = raw.replace(/&amp;/g, "&");
      const sig = await signLink(opts.keySource, opts.emailId, url);
      replacements.set(raw, `${base}/t/c/${opts.emailId}?u=${encodeURIComponent(url)}&amp;s=${sig}`);
    }
    out = out.replace(/href\s*=\s*(["'])(https?:\/\/[^"']+)\1/gi, (full, q: string, raw: string) =>
      replacements.has(raw) ? `href=${q}${replacements.get(raw)}${q}` : full,
    );
  }

  if (opts.opens) {
    const pixel = `<img src="${base}/t/o/${opts.emailId}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0" />`;
    out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, `${pixel}</body>`) : out + pixel;
  }
  return out;
}
