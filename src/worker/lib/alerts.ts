import type { Env } from "../env";
import { getPublicUrl } from "./public-url";
import type { PauseKind } from "./safety";
import { createEmail } from "./send";

/** FEATURE_PLAN §4.1 "Pause alert": one transactional email to the admin per automatic pause. */

export interface PauseInfo {
  kind: PauseKind;
  reason: string;
  meta?: { metric?: string; value?: number; threshold?: number; sample?: number } | null;
  /** paused_at of this pause: makes the alert idempotent (at most one per broadcast per pause). */
  pausedAt?: string | null;
  /** Send even for kind manual (a system-initiated stop such as a send error). pauseBroadcast decides. */
  force?: boolean;
}

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

async function setting(env: Env, key: string): Promise<string | null> {
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
    return row?.value?.trim() || null;
  } catch {
    return null;
  }
}

/** settings['admin_email'] when set, else env.ADMIN_EMAIL, else null. */
export async function resolveAdminEmail(env: Env): Promise<string | null> {
  const candidate = (await setting(env, "admin_email")) || env.ADMIN_EMAIL?.trim() || null;
  return candidate && EMAIL_RE.test(candidate) ? candidate.toLowerCase() : null;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function formatMetric(meta: PauseInfo["meta"]): string | null {
  if (!meta?.metric) return null;
  const pct = (v: number) => `${(v * 100).toFixed(v < 0.01 ? 2 : 1)}%`;
  if (meta.metric === "first_complaint") return "First spam complaint on day 1 (Pause on first complaint is on)";
  if (meta.metric === "first_bounce")
    return "Pause on first bounce is on. Resuming acknowledges it: later bounces pause only on the bounce-rate limit or the hard stop.";
  if ((meta.metric === "bounce" || meta.metric === "complaint") && typeof meta.value === "number" && typeof meta.threshold === "number")
    return `${meta.metric === "bounce" ? "Bounce" : "Complaint"} rate ${pct(meta.value)} vs limit ${pct(meta.threshold)}${meta.sample ? ` (sample ${meta.sample})` : ""}`;
  return null;
}

/**
 * One transactional email to the admin per pause of kind auto | hard_stop | health | no_events (never
 * manual), via createEmail: subject "Paused: <name>", body = reason + metric/value/threshold + a link to
 * `#/broadcasts/:id` on the public URL. Returns `{sent: false}` when no admin email is configured.
 * Never throws: an alert failure must not undo or block the pause.
 */
export async function sendPauseAlert(
  env: Env,
  broadcast: { id: string; name: string; from_addr?: string | null },
  pause: PauseInfo,
): Promise<{ sent: boolean; id?: string }> {
  if (pause.kind === "manual" && !pause.force) return { sent: false };
  try {
    const to = await resolveAdminEmail(env);
    if (!to) return { sent: false };
    const from = broadcast.from_addr;
    if (!from) return { sent: false };

    const base = ((await getPublicUrl(env)) || "").replace(/\/$/, "");
    const link = base ? `${base}/#/broadcasts/${broadcast.id}` : null;
    const metric = formatMetric(pause.meta);
    const kindLabel: Record<PauseKind, string> = {
      auto: "Auto-paused by a safety threshold",
      hard_stop: "Hard stop (resume requires typing RESUME and a lower daily cap)",
      health: "Paused by account health",
      no_events: "Paused: no delivery events are arriving",
      manual: pause.meta?.metric === "send_error" ? "Stopped automatically: Cloudflare refused the send" : "Paused manually",
    };
    const lines = [
      `"${broadcast.name}" was paused.`,
      "",
      kindLabel[pause.kind],
      `Reason: ${pause.reason}`,
      ...(metric ? [metric] : []),
      "",
      "Orangepost never resumes on its own. Review it and resume or cancel from the dashboard.",
      ...(link ? [link] : []),
    ];
    const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,sans-serif;font-size:14px;line-height:1.5;color:#111">
<p><strong>${escapeHtml(broadcast.name)}</strong> was paused.</p>
<p>${escapeHtml(kindLabel[pause.kind])}<br>Reason: ${escapeHtml(pause.reason)}${metric ? `<br><span style="font-family:ui-monospace,monospace">${escapeHtml(metric)}</span>` : ""}</p>
<p>Orangepost never resumes on its own. Review it and resume or cancel from the dashboard.</p>
${link ? `<p><a href="${escapeHtml(link)}">Open the broadcast</a></p>` : ""}
</body></html>`;

    const res = await createEmail(
      env,
      {
        from,
        to,
        subject: `Paused: ${broadcast.name}`.slice(0, 200),
        html,
        text: lines.join("\n"),
        tags: [{ name: "outbox_alert", value: "pause" }],
      },
      { apiKeyId: null, baseUrl: null, system: true, idempotencyKey: `alert:pause:${broadcast.id}:${pause.pausedAt ?? "na"}` },
    );
    return { sent: true, id: res.id };
  } catch (e) {
    console.error("pause alert failed", broadcast.id, e instanceof Error ? e.message : e);
    return { sent: false };
  }
}
