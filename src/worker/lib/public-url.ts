import type { Env } from "../env";
import { now } from "./util";

let learned = false;

/** Public URL of this deployment: PUBLIC_URL if configured, else the origin learned from real traffic. */
export async function getPublicUrl(env: Env): Promise<string | null> {
  if (env.PUBLIC_URL) return env.PUBLIC_URL;
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'public_url'").first<{ value: string }>();
    return row?.value || null;
  } catch {
    return null; // settings table not migrated yet
  }
}

/**
 * Remember the origin the Worker is served from (at most once per isolate). Only a public https origin is learned,
 * and an https value already stored is never overwritten: a later hit on a preview/version hostname or another
 * route must not move every unsubscribe link. Set PUBLIC_URL to pin it explicitly.
 */
export function learnPublicUrl(env: Env, ctx: { waitUntil(p: Promise<unknown>): void }, reqUrl: string): void {
  if (learned || env.PUBLIC_URL) return;
  const u = new URL(reqUrl);
  if (/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(u.hostname) || u.hostname.endsWith(".local") || u.hostname.endsWith(".localhost")) return;
  if (u.protocol !== "https:") return;
  learned = true;
  ctx.waitUntil(
    env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('public_url', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE settings.value NOT LIKE 'https://%'`,
    )
      .bind(u.origin, now())
      .run()
      .then(() => undefined, () => { learned = false; }),
  );
}
