import { Hono } from "hono";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import { adminTokenProblem, isLocalRequest, NEW_TOKEN_COMMAND } from "../lib/admin-token";
import { getPublicUrl } from "../lib/public-url";
import { createEmail } from "../lib/send";
import { isPublicUrlOk, loadSettings, postalRequired } from "./settings";

export const setup = new Hono<AppEnv>();

interface Check {
  id: string;
  title: string;
  ok: boolean;
  detail: string;
  action?: { label: string; href?: string; command?: string };
  optional?: boolean;
  /** Optional for transactional mail, but broadcasts can't launch until it passes. */
  blocks_broadcasts?: boolean;
}

const CF_EVENT_TYPES = ["email.delivered", "email.delivery_delayed", "email.bounced", "email.complained", "email.suppressed"];
const CF_SUBSCRIPTION_EVENTS = "message.delivered,message.deferred,message.bounced,message.failed,message.rejected,message.complained";

const domainOf = (addr: string): string | null => {
  const m = addr.match(/@([A-Za-z0-9.-]+\.[A-Za-z]{2,})>?\s*$/);
  return m ? m[1]!.toLowerCase() : null;
};

async function sendingDomains(env: AppEnv["Bindings"]): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT from_addr, MAX(created_at) AS t FROM emails GROUP BY from_addr ORDER BY t DESC LIMIT 200").all<{ from_addr: string }>();
  const seen: string[] = [];
  for (const r of results) {
    const d = domainOf(r.from_addr);
    if (d && !seen.includes(d)) seen.push(d);
  }
  return seen;
}

/**
 * Domain for the test email's From: the most recent one seen in sent mail, else the first verified domain in the
 * domains table (e.g. just onboarded from the dashboard), else the oldest registered one.
 */
async function testDomain(env: AppEnv["Bindings"]): Promise<string | null> {
  const seen = (await sendingDomains(env))[0];
  if (seen) return seen;
  try {
    const row = await env.DB.prepare("SELECT name FROM domains ORDER BY (status = 'verified') DESC, created_at ASC LIMIT 1").first<{ name: string }>();
    return row?.name ?? null;
  } catch {
    return null;
  }
}

/** `Sender <hello@domain>`: the sender name from Settings (else "Orangepost") on the test domain. Null when no domain is known. */
async function defaultTestFrom(env: AppEnv["Bindings"], settings?: Awaited<ReturnType<typeof loadSettings>>): Promise<string | null> {
  const d = await testDomain(env);
  if (!d) return null;
  const name = ((settings ?? (await loadSettings(env))).sender_name ?? "").replace(/["<>\r\n]/g, "").trim() || "Orangepost";
  return `${name} <hello@${d}>`;
}

const count = async (env: AppEnv["Bindings"], sql: string, ...bind: unknown[]) =>
  (await env.DB.prepare(sql).bind(...bind).first<{ n: number }>())?.n ?? 0;

setup.get("/", async (c) => {
  const env = c.env;
  const cfTypes = CF_EVENT_TYPES.map(() => "?").join(",");
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const [domains, sentCount, eventCount, keyCount, hookCount, firstSent, publicUrl, lastEvent, sent7d, events7d, settings] = await Promise.all([
    sendingDomains(env),
    count(env, "SELECT COUNT(*) AS n FROM emails WHERE status NOT IN ('scheduled', 'queued', 'failed')"),
    count(env, `SELECT COUNT(*) AS n FROM email_events WHERE type IN (${CF_EVENT_TYPES.map(() => "?").join(",")})`, ...CF_EVENT_TYPES),
    count(env, "SELECT COUNT(*) AS n FROM api_keys"),
    count(env, "SELECT COUNT(*) AS n FROM webhooks"),
    env.DB.prepare("SELECT MIN(sent_at) AS t FROM emails WHERE sent_at IS NOT NULL").first<{ t: string | null }>(),
    getPublicUrl(env),
    env.DB.prepare(`SELECT MAX(created_at) AS t FROM email_events WHERE type IN (${cfTypes})`).bind(...CF_EVENT_TYPES).first<{ t: string | null }>(),
    count(env, "SELECT COUNT(*) AS n FROM emails WHERE sent_at IS NOT NULL AND sent_at >= ?", weekAgo),
    count(env, `SELECT COUNT(*) AS n FROM email_events WHERE type IN (${cfTypes}) AND created_at >= ?`, ...CF_EVENT_TYPES, weekAgo),
    loadSettings(env),
  ]);
  const lastEventAt = lastEvent?.t ?? null;
  // Same rule as preflight `events_flowing`: mail sent in the last 7 days must have produced at least one
  // Cloudflare delivery event in that window; with nothing sent recently, any event ever counts.
  const eventsFlowing = sent7d > 0 ? events7d > 0 : eventCount > 0;
  const publicUrlOk = isPublicUrlOk(publicUrl);
  const checks: Check[] = [];

  const tokenProblem = adminTokenProblem(env.ADMIN_TOKEN);
  checks.push({
    id: "admin_token",
    title: "Admin token is set",
    ok: !tokenProblem,
    detail: tokenProblem
      ? `${tokenProblem}${isLocalRequest(c.req.url) ? " Fine for local development, but it is refused on a public host." : ""}`
      : "Set and long enough.",
    ...(tokenProblem ? { action: { label: "Set a new token", command: NEW_TOKEN_COMMAND } } : {}),
  });

  checks.push({
    id: "domain",
    title: "Sending domain in use",
    ok: domains.length > 0,
    detail: domains.length ? `Seen: ${domains.join(", ")}` : "No sending domain seen yet. Send a test email below.",
  });

  checks.push({
    id: "sent",
    title: "First email sent",
    ok: sentCount > 0,
    detail: sentCount ? `${sentCount} handed to Cloudflare Email Service.` : "Nothing has been sent yet. Use the test email panel above.",
  });

  const oldSend = !!firstSent?.t && Date.now() - Date.parse(firstSent.t) > 10 * 60_000;
  const domain = domains[0] ?? "<your-domain>";
  const subCmd = `npx wrangler queues subscription create outbox-events --source email.sending --zone-id <zone-id> --domain ${domain} --events ${CF_SUBSCRIPTION_EVENTS}`;
  checks.push({
    id: "events",
    title: "Delivery events arriving",
    ok: eventsFlowing,
    detail: eventsFlowing
      ? `${eventCount} delivery events received from Cloudflare. Last one ${lastEventAt ?? "unknown"}.`
      : eventCount && sent7d
        ? `Emails went out in the last 7 days but no delivery event came back since ${lastEventAt ?? "then"}. Check the outbox-events queue subscription. Broadcasts in Gradual mode will not launch until events flow.`
      : sentCount && oldSend
        ? "Emails were sent over 10 minutes ago but no delivery events came back. The outbox-events queue subscription is probably missing. Add it, or re-run npm run setup."
        : sentCount
          ? "Waiting for the first delivery event. This usually takes a few seconds to a minute."
          : "Appears after your first email is sent.",
    ...(!eventsFlowing && sentCount && (oldSend || eventCount) ? { action: { label: "Subscribe the queue", command: subCmd } } : {}),
  });

  checks.push({
    id: "api_key",
    title: "API key created",
    ok: keyCount > 0,
    detail: keyCount ? `${keyCount} key${keyCount === 1 ? "" : "s"}.` : "Create a sending-access key for your app.",
    ...(keyCount ? {} : { action: { label: "API keys", href: "#/api-keys" } }),
  });

  checks.push({
    id: "public_url",
    title: "Public URL known",
    ok: publicUrlOk,
    detail: !publicUrl
      ? "Not set yet. It is learned from the first request to a non-local host, or set PUBLIC_URL."
      : publicUrlOk
        ? `${publicUrl}${env.PUBLIC_URL ? "" : " (learned from your first request)"}`
        : `${publicUrl} is not a public https URL. Unsubscribe links and the one-click header would break, so broadcasts cannot launch. Set PUBLIC_URL in wrangler.jsonc.`,
  });

  checks.push({
    id: "webhook",
    title: "Webhook added",
    optional: true,
    ok: hookCount > 0,
    detail: hookCount ? `${hookCount} endpoint${hookCount === 1 ? "" : "s"}.` : "Optional. Forward events to your own app.",
    ...(hookCount ? {} : { action: { label: "Webhooks", href: "#/webhooks" } }),
  });

  const postalReq = postalRequired(settings);
  checks.push({
    id: "postal_address",
    title: "Postal address for broadcasts",
    optional: true,
    blocks_broadcasts: postalReq,
    ok: !!settings.postal_address,
    detail: settings.postal_address
      ? "Set. It is added to the automatic unsubscribe footer."
      : postalReq
        ? "Required: broadcasts can't launch without one, because Require before launch is on in Settings. CAN-SPAM requires it in marketing email."
        : "Recommended: CAN-SPAM requires a postal address in marketing email. Broadcasts warn without one but still launch.",
    ...(settings.postal_address ? {} : { action: { label: "Settings", href: "#/settings" } }),
  });

  const alertTo = settings.admin_email || env.ADMIN_EMAIL?.trim() || "";
  checks.push({
    id: "alert_email",
    title: "Alert email for paused broadcasts",
    optional: true,
    ok: !!alertTo,
    detail: alertTo
      ? `Pause and hard-stop alerts go to ${alertTo}.`
      : "Optional, recommended before a broadcast: Orangepost emails you when a send pauses itself.",
    ...(alertTo ? {} : { action: { label: "Settings", href: "#/settings" } }),
  });

  return c.json({
    checks,
    test_from: await defaultTestFrom(env, settings),
    public_url: publicUrl,
    public_url_ok: publicUrlOk,
    events_flowing: { ok: eventsFlowing, last_event_at: lastEventAt, sent_7d: sent7d, events_7d: events7d },
    import_limits: env.MEDIA
      ? { max_bytes: 20 * 1024 * 1024, max_rows: 50_000, r2: true }
      : { max_bytes: Math.floor(1.5 * 1024 * 1024), max_rows: 50_000, r2: false },
  });
});

setup.post("/test-email", async (c) => {
  let body: { to?: unknown; from?: unknown };
  try {
    body = await c.req.json();
  } catch {
    throw new ApiError(422, "validation_error", "Request body must be valid JSON");
  }
  const to = typeof body.to === "string" ? body.to.trim() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new ApiError(422, "validation_error", "to: enter a valid email address");
  let from = typeof body.from === "string" ? body.from.trim() : "";
  if (!from) {
    const def = await defaultTestFrom(c.env);
    if (!def) throw new ApiError(422, "validation_error", "No sending domain known yet. Enter a From address on your onboarded domain, for example Orangepost <hello@yourdomain.com>.");
    from = def;
  }
  const html = `<!doctype html><html><body style="margin:0;background:#f6f6f7;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#18181b"><div style="max-width:480px;margin:40px auto;padding:32px;background:#ffffff;border-radius:16px"><h1 style="margin:0 0 12px;font-size:22px">Orangepost is working</h1><p style="margin:0 0 12px;line-height:1.6;color:#52525b">This test email was sent through your own Orangepost deployment on Cloudflare Email Service.</p><p style="margin:0;line-height:1.6;color:#52525b">Next, create an API key and point your app or the Resend SDK at this deployment.</p></div></body></html>`;
  const result = await createEmail(
    c.env,
    { from, to, subject: "Orangepost is working", html, text: "Orangepost is working. This test email was sent through your own Orangepost deployment." },
    { apiKeyId: c.get("auth").apiKeyId, baseUrl: await getPublicUrl(c.env) },
  );
  return c.json(result);
});
