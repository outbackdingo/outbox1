import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import { recordEvent, type EmailRow } from "../lib/events";
import { verifyLink } from "../lib/tracking";
import { now } from "../lib/util";

export const tracking = new Hono<AppEnv>();

const GIF = Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"), (ch) => ch.charCodeAt(0));

const getEmail = (env: Env, id: string) => env.DB.prepare("SELECT * FROM emails WHERE id = ?").bind(id).first<EmailRow>();

/** Image proxies and security scanners that fetch the pixel without a human (FEATURE_PLAN §4.6). */
const MACHINE_UA =
  /GoogleImageProxy|ggpht\.com|YahooMailProxy|Yahoo!? ?Slurp|Outlook-iOS-Android|Microsoft Office Protocol Discovery|BingPreview|Barracuda|Mimecast|Proofpoint|Symantec|MessageLabs|Forcepoint|Cisco ?IronPort|ZScaler|Trend ?Micro|bot\b|crawler|spider|HeadlessChrome|python-requests|curl\//i;
/** Apple Mail Privacy Protection prefetches with a bare "Mozilla/5.0" user agent. */
const APPLE_MPP = /^Mozilla\/5\.0$/;
const MACHINE_WINDOW_MS = 10_000;

export function isMachineOpen(ua: string | null | undefined, email: Pick<EmailRow, "sent_at" | "created_at">, at = Date.now()): boolean {
  const agent = (ua ?? "").trim();
  if (!agent || MACHINE_UA.test(agent) || APPLE_MPP.test(agent)) return true;
  const sent = Date.parse(email.sent_at ?? email.created_at);
  return Number.isFinite(sent) && at - sent < MACHINE_WINDOW_MS;
}

const OPEN_DEDUPE_MS = 10 * 60_000;
const CLICK_DEDUPE_MS = 60_000;

/** True when an event of this type already exists for the email inside the window (replays, refresh storms). */
async function seenRecently(env: Env, emailId: string, type: string, windowMs: number, extra = "", bind: unknown[] = []): Promise<boolean> {
  const since = new Date(Date.now() - windowMs).toISOString();
  const row = await env.DB.prepare(`SELECT 1 AS hit FROM email_events WHERE email_id = ? AND type = ? AND created_at > ?${extra} LIMIT 1`)
    .bind(emailId, type, since, ...bind)
    .first<{ hit: number }>();
  return !!row;
}

tracking.get("/o/:id", async (c) => {
  const id = c.req.param("id");
  const ua = c.req.header("user-agent") ?? null;
  c.executionCtx.waitUntil(
    (async () => {
      const email = await getEmail(c.env, id);
      if (!email) return;
      const machine = isMachineOpen(ua, email);
      // One open event per email per 10 minutes. Machine and human opens are deduped separately, so a proxy
      // prefetch at delivery doesn't swallow the person's real open a minute later.
      if (await seenRecently(c.env, id, "email.opened", OPEN_DEDUPE_MS, " AND COALESCE(json_extract(data, '$.open.machine'), 0) = ?", [machine ? 1 : 0])) return;
      // First human open per email counts toward broadcasts.opened_count (unique human opens).
      if (!machine && email.broadcast_id) {
        const first = await c.env.DB.prepare("UPDATE emails SET opened_at = ? WHERE id = ? AND opened_at IS NULL").bind(now(), id).run();
        if (first.meta.changes)
          await c.env.DB.prepare("UPDATE broadcasts SET opened_count = opened_count + 1 WHERE id = ?").bind(email.broadcast_id).run();
      }
      await recordEvent(c.env, email, "email.opened", { data: { open: { userAgent: ua, machine } } });
    })().catch((e) => console.error("open tracking failed", e)),
  );
  return new Response(GIF, { headers: { "content-type": "image/gif", "cache-control": "no-store, max-age=0" } });
});

tracking.get("/c/:id", async (c) => {
  const id = c.req.param("id");
  const url = c.req.query("u") ?? "";
  const sig = c.req.query("s") ?? "";
  if (!/^https?:\/\//.test(url) || !(await verifyLink(c.env, id, url, sig))) return c.text("Invalid link", 400);
  const ua = c.req.header("user-agent") ?? null;
  const ip = c.req.header("cf-connecting-ip") ?? null;
  c.executionCtx.waitUntil(
    (async () => {
      const email = await getEmail(c.env, id);
      if (!email) return;
      // One click event per email + url per minute.
      if (await seenRecently(c.env, id, "email.clicked", CLICK_DEDUPE_MS, " AND json_extract(data, '$.click.link') = ?", [url])) return;
      if (email.broadcast_id) {
        const first = await c.env.DB.prepare("UPDATE emails SET clicked_at = ? WHERE id = ? AND clicked_at IS NULL").bind(now(), id).run();
        if (first.meta.changes)
          await c.env.DB.prepare("UPDATE broadcasts SET clicked_count = clicked_count + 1 WHERE id = ?").bind(email.broadcast_id).run();
        const seen = await c.env.DB.prepare(
          "SELECT 1 AS hit FROM email_events WHERE email_id = ? AND type = 'email.clicked' AND json_extract(data, '$.click.link') = ? LIMIT 1",
        )
          .bind(id, url)
          .first<{ hit: number }>();
        try {
          await c.env.DB.prepare(
            `INSERT INTO link_clicks (broadcast_id, url, clicks, unique_clicks) VALUES (?, ?, 1, 1)
             ON CONFLICT(broadcast_id, url) DO UPDATE SET clicks = clicks + 1, unique_clicks = unique_clicks + ?`,
          )
            .bind(email.broadcast_id, url, seen ? 0 : 1)
            .run();
        } catch {
          // link_clicks not migrated (0006)
        }
      }
      await recordEvent(c.env, email, "email.clicked", {
        data: { click: { ipAddress: ip, link: url, userAgent: ua, timestamp: new Date().toISOString() } },
      });
    })().catch((e) => console.error("click tracking failed", e)),
  );
  return c.redirect(url, 302);
});
