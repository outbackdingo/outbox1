/** Pure digest text (no D1), kept apart so it can be unit tested. */

export interface DigestStats {
  day: string;
  sent: number;
  delivered: number;
  bounced: number;
  complained: number;
  failed: number;
  running: number;
  paused: number;
  failedWebhooks: number;
  health: string | null;
}

export function buildDigest(s: DigestStats, link?: string | null): { subject: string; text: string } {
  const lines = [
    `Orangepost digest for ${s.day} (UTC)`,
    "",
    `Sent ${s.sent}`,
    `Delivered ${s.delivered}`,
    `Bounced ${s.bounced}`,
    `Complained ${s.complained}`,
    "",
    `Broadcasts: ${s.running} sending, ${s.paused} paused`,
    `Health: ${s.health ?? "no data yet"}`,
  ];
  const problems: string[] = [];
  if (s.failed) problems.push(`${s.failed} ${s.failed === 1 ? "email" : "emails"} failed to send`);
  if (s.failedWebhooks) problems.push(`${s.failedWebhooks} webhook ${s.failedWebhooks === 1 ? "delivery" : "deliveries"} failed`);
  lines.push("", problems.length ? `Failures: ${problems.join("; ")}` : "No failures.");
  if (link) lines.push("", link);
  lines.push("", "Turn this digest off in Settings.");
  const flag = s.complained || s.failed || s.paused ? " (needs a look)" : "";
  return { subject: `Orangepost digest: ${s.sent} sent on ${s.day}${flag}`, text: lines.join("\n") };
}
