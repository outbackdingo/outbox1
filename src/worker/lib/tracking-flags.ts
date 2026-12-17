import type { Env } from "../env";
import { domainOf } from "./address";

/**
 * Effective open/click tracking for a sender: the domain's own setting (domains.open_tracking /
 * click_tracking, set from the dashboard) when it is non-null, otherwise the global TRACK_OPENS /
 * TRACK_CLICKS default. Mirrors what GET /domains/:id reports.
 */
export async function effectiveTracking(env: Env, from: string | null | undefined): Promise<{ opens: boolean; clicks: boolean }> {
  const global = { opens: env.TRACK_OPENS === "true", clicks: env.TRACK_CLICKS === "true" };
  const name = from ? domainOf(from) : "";
  if (!name) return global;
  try {
    const d = await env.DB.prepare("SELECT open_tracking, click_tracking FROM domains WHERE name = ?").bind(name).first<{ open_tracking: number | null; click_tracking: number | null }>();
    return {
      opens: d?.open_tracking == null ? global.opens : d.open_tracking === 1,
      clicks: d?.click_tracking == null ? global.clicks : d.click_tracking === 1,
    };
  } catch {
    return global;
  }
}
