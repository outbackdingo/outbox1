import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowBendUpLeft, CheckCircle, Clock, CursorClick, Eye, Flag, Hourglass, Pause, PaperPlaneTilt, Prohibit, X, XCircle,
  type Icon as PhIcon,
} from "@phosphor-icons/react";

/* Hue budget: tone "accent" means success and renders in --ok green (the brand orange is for actions); danger, warn. Everything else is a neutral grey; states are told apart by glyph. */

export type Tone = "accent" | "danger" | "warn" | "neutral" | "muted" | "faint";

export const TONE_COLOR: Record<Tone, string> = {
  accent: "var(--ok)",
  danger: "var(--danger)",
  warn: "var(--warn)",
  neutral: "var(--fg-2)",
  muted: "var(--muted)",
  faint: "var(--faint)",
};
export const TONE_SOFT: Record<Tone, string> = {
  accent: "var(--ok-soft)",
  danger: "var(--danger-soft)",
  warn: "var(--warn-soft)",
  neutral: "var(--active)",
  muted: "var(--active)",
  faint: "var(--active)",
};
export const toneColor = (t: Tone) => TONE_COLOR[t];

type Mark = "dot" | "ring" | "struck" | PhIcon;
export interface StatusDef { label: string; tone: Tone; mark: Mark; breathe?: boolean; text: "fg2" | "muted" | "faint" | "tone"; icon: PhIcon; tip?: string }

const d = (label: string, tone: Tone, mark: Mark, text: StatusDef["text"], icon: PhIcon, extra: Partial<StatusDef> = {}): StatusDef => ({ label, tone, mark, text, icon, ...extra });

export const EMAIL_STATUS: Record<string, StatusDef> = {
  delivered: d("Delivered", "accent", "dot", "fg2", CheckCircle),
  opened: d("Opened", "accent", Eye, "fg2", Eye),
  clicked: d("Clicked", "accent", CursorClick, "fg2", CursorClick),
  sent: d("Sent", "neutral", "dot", "fg2", PaperPlaneTilt),
  queued: d("Queued", "muted", "dot", "muted", Hourglass, { breathe: true }),
  scheduled: d("Scheduled", "muted", "ring", "muted", Clock),
  delivery_delayed: d("Delayed", "warn", Hourglass, "tone", Hourglass),
  bounced: d("Bounced", "danger", ArrowBendUpLeft, "tone", ArrowBendUpLeft),
  complained: d("Complained", "danger", Flag, "tone", Flag),
  failed: d("Failed", "danger", XCircle, "tone", XCircle),
  suppressed: d("Suppressed", "faint", Prohibit, "faint", Prohibit),
  canceled: d("Canceled", "faint", "struck", "faint", X),
  unsubscribed: d("Unsubscribed", "faint", "ring", "faint", Prohibit),
  skipped: d("Skipped", "faint", "struck", "faint", X),
  pending: d("Pending", "muted", "ring", "muted", Clock),
};

/** Broadcasts: keyed on the native `outbox.state`, never Resend's folded `status`. */
export const BROADCAST_STATE: Record<string, StatusDef> = {
  draft: d("Draft", "muted", "ring", "muted", Clock),
  scheduled: d("Scheduled", "muted", "ring", "muted", Clock),
  running: d("Sending", "accent", "dot", "fg2", PaperPlaneTilt, { breathe: true }),
  paused: d("Paused", "warn", Pause, "tone", Pause),
  completed: d("Sent", "accent", "dot", "fg2", CheckCircle),
  canceled: d("Canceled", "faint", "struck", "faint", X),
  aborted: d("Expired", "faint", "struck", "faint", X, { tip: "Paused for 14 days and canceled automatically" }),
};

export const CONTACT_STATUS: Record<string, StatusDef> = {
  subscribed: d("Subscribed", "accent", "dot", "fg2", CheckCircle),
  unsubscribed: d("Unsubscribed", "faint", "ring", "faint", Prohibit),
  bounced: d("Bounced", "danger", ArrowBendUpLeft, "tone", ArrowBendUpLeft),
  complained: d("Complained", "danger", Flag, "tone", Flag),
};

export const DOMAIN_STATUS: Record<string, StatusDef> = {
  verified: d("Verified", "accent", "dot", "fg2", CheckCircle),
  seen: d("Seen", "muted", "dot", "muted", PaperPlaneTilt, { tip: "Mail has gone out, DNS not checked yet" }),
  pending: d("Pending", "muted", "ring", "muted", Clock),
  not_started: d("Not checked", "faint", "ring", "faint", Clock),
  dns_issue: d("DNS issue", "warn", "dot", "tone", Hourglass),
  failed: d("Failing", "danger", XCircle, "tone", XCircle),
  failing: d("Failing", "danger", XCircle, "tone", XCircle),
  healthy: d("Healthy", "accent", "dot", "fg2", CheckCircle),
  warning: d("Warning", "warn", "dot", "tone", Hourglass),
  flagged: d("Flagged", "warn", Flag, "tone", Flag),
  critical: d("Critical", "danger", XCircle, "tone", XCircle),
  suspended: d("Suspended", "danger", Prohibit, "tone", Prohibit),
  quiet: d("Quiet", "faint", "ring", "faint", Clock),
  insufficient: d("Low volume", "muted", "ring", "muted", Clock),
};

export const GENERIC_STATUS: Record<string, StatusDef> = {
  // webhook deliveries / events
  succeeded: d("Succeeded", "accent", "dot", "fg2", CheckCircle),
  success: d("Succeeded", "accent", "dot", "fg2", CheckCircle),
  attempting: d("Retrying", "warn", Hourglass, "tone", Hourglass),
  enabled: d("Enabled", "accent", "dot", "fg2", CheckCircle),
  disabled: d("Disabled", "faint", "ring", "faint", Pause),
  // imports
  in_progress: d("Importing", "accent", "dot", "fg2", Hourglass, { breathe: true }),
  completed: d("Completed", "accent", "dot", "fg2", CheckCircle),
  // templates
  draft: d("Draft", "muted", "ring", "muted", Clock),
  published: d("Published", "accent", "dot", "fg2", CheckCircle),
  // keys
  active: d("Active", "accent", "dot", "fg2", CheckCircle),
  full_access: d("Full access", "neutral", "dot", "fg2", CheckCircle),
  sending_access: d("Sending only", "muted", "ring", "muted", PaperPlaneTilt),
};

export type StatusKind = "email" | "broadcast" | "contact" | "domain" | "generic";
const TABLES: Record<StatusKind, Record<string, StatusDef>> = {
  email: EMAIL_STATUS, broadcast: BROADCAST_STATE, contact: CONTACT_STATUS, domain: DOMAIN_STATUS, generic: GENERIC_STATUS,
};

export function statusDef(status: string, kind: StatusKind = "email"): StatusDef {
  const s = String(status ?? "").toLowerCase();
  return TABLES[kind][s] ?? EMAIL_STATUS[s] ?? GENERIC_STATUS[s] ?? d(s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) || "Unknown", "muted", "dot", "muted", Clock);
}

function MarkGlyph({ def }: { def: StatusDef }) {
  const color = TONE_COLOR[def.tone];
  if (def.mark === "dot") return <span className={`badge-dot ${def.breathe ? "breathe" : ""}`} style={{ color }} aria-hidden />;
  if (def.mark === "ring") return <span className="badge-ring" style={{ color }} aria-hidden />;
  if (def.mark === "struck") return <span className="badge-struck" style={{ color }} aria-hidden />;
  const I = def.mark;
  return <I size={12} weight="bold" style={{ color }} className={def.breathe ? "breathe" : ""} aria-hidden />;
}

/** Dot (or glyph) + label. No pill fill. */
export function StatusBadge({ status, kind = "email", label, title, className = "" }: { status: string; kind?: StatusKind; label?: ReactNode; title?: string; className?: string }) {
  const def = statusDef(status, kind);
  const textColor = def.text === "tone" ? TONE_COLOR[def.tone] : def.text === "muted" ? "var(--muted)" : def.text === "faint" ? "var(--faint)" : "var(--fg-2)";
  return (
    <span className={`badge ${className}`} style={{ color: textColor }} title={title ?? def.tip}>
      <span className="badge-mark"><MarkGlyph def={def} /></span>
      {label ?? def.label}
    </span>
  );
}

/** Re-renders every `ms` while mounted. */
export function useNowTick(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

/** "14h 32m", "32m 10s", "45s", "2d 3h". */
export function fmtLeft(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
}

/** Live countdown to an ISO time, in mono. Renders null once it has passed. */
export function Countdown({ at, prefix = "in ", suffix = "" }: { at: string | null | undefined; prefix?: string; suffix?: string }) {
  const now = useNowTick();
  const t = at ? new Date(at).getTime() : NaN;
  if (Number.isNaN(t) || t <= now) return null;
  return <span className="whitespace-nowrap">{prefix}<span className="mono tabular-nums">{fmtLeft(t - now)}</span>{suffix}</span>;
}

/** Running but parked until a later batch (send window, ramp day gap): a clock and a live countdown. */
function WaitingBadge({ at, started, title }: { at: number; started: boolean; title?: string }) {
  const now = useNowTick();
  if (at - now <= 0) return <StatusBadge status="running" kind="broadcast" title={title} />;
  const when = new Date(at).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <span className="badge" style={{ color: "var(--fg-2)" }} title={title ?? `Waiting for the send window or the next ramp day. Next batch ${when}.`}>
      <span className="badge-mark"><Clock size={12} weight="bold" style={{ color: "var(--muted)" }} aria-hidden /></span>
      {started ? "Next batch in" : "Starts in"} <span className="mono tabular-nums">{fmtLeft(at - now)}</span>
    </span>
  );
}

/** Broadcast badge: paused with an auto/hard_stop/health/no_events pause gets a danger label.
 *  Running with a next batch more than a minute away shows a countdown instead of "Sending". */
export function BroadcastBadge({ state, pauseKind, title, nextAt, started = false }: { state: string; pauseKind?: string | null; title?: string; nextAt?: string | null; started?: boolean }) {
  const next = nextAt ? new Date(nextAt).getTime() : NaN;
  if (state === "running" && !Number.isNaN(next) && next - Date.now() > 60_000) return <WaitingBadge at={next} started={started} title={title} />;
  if (state === "paused" && pauseKind && pauseKind !== "manual") {
    return (
      <span className="badge" style={{ color: "var(--danger)" }} title={title}>
        <Pause size={12} weight="bold" style={{ color: "var(--warn)" }} aria-hidden />
        {pauseKind === "hard_stop" ? "Stopped" : "Auto-paused"}
      </span>
    );
  }
  return <StatusBadge status={state} kind="broadcast" title={title} />;
}

/** Solid tinted chip, used once per page next to a detail title. */
export function StatusChip({ tone = "neutral", children, icon, className = "" }: { tone?: Tone; children: ReactNode; icon?: ReactNode; className?: string }) {
  return (
    <span className={`status-chip ${className}`} style={{ background: TONE_SOFT[tone], color: tone === "neutral" ? "var(--fg-2)" : TONE_COLOR[tone] }}>
      {icon}
      {children}
    </span>
  );
}

/** Status chip derived from a status key. */
export function StatusChipFor({ status, kind = "email" }: { status: string; kind?: StatusKind }) {
  const def = statusDef(status, kind);
  const I = def.icon;
  return <StatusChip tone={def.tone} icon={<I size={12} weight="bold" />}>{def.label}</StatusChip>;
}

/** Glossy tile, de-glowed. Detail headers only (40), drawer headers (28), trace nodes (32). */
export function StatusTile({ tone = "neutral", icon, status, kind = "email", size = 40, title }: {
  tone?: Tone; icon?: ReactNode; status?: string; kind?: StatusKind; size?: 28 | 32 | 40; title?: string;
}) {
  const def = status ? statusDef(status, kind) : null;
  const t = def?.tone ?? tone;
  const I = def?.icon;
  return (
    <span
      className="status-tile"
      title={title ?? def?.label}
      style={{ width: size, height: size, borderRadius: size >= 40 ? 10 : 8, ["--tone" as string]: TONE_COLOR[t] }}
    >
      {icon ?? (I ? <I size={size >= 40 ? 18 : 15} weight="regular" /> : null)}
    </span>
  );
}

/** Small control-like chip (filters, tokens, tags). Not a surface. */
export function Chip({ children, tone, outline, onRemove, title, className = "", mono }: {
  children: ReactNode; tone?: "accent" | "danger" | "warn"; outline?: boolean; onRemove?: () => void; title?: string; className?: string; mono?: boolean;
}) {
  return (
    <span className={`chip ${tone ? `chip-${tone}` : ""} ${outline ? "chip-outline" : ""} ${mono ? "mono" : ""} ${className}`} title={title}>
      {children}
      {onRemove && (
        <button type="button" className="chip-x" aria-label="Remove" onClick={(e) => { e.stopPropagation(); onRemove(); }}>
          <X size={10} weight="bold" />
        </button>
      )}
    </span>
  );
}

/** Plain dot (sidebar, legends). `square` for the domain health squares. */
export function Dot({ tone = "neutral", color, size = 6, square, breathe, title, ring }: { tone?: Tone; color?: string; size?: number; square?: boolean; breathe?: boolean; title?: string; ring?: boolean }) {
  const c = color ?? TONE_COLOR[tone];
  return (
    <span
      title={title}
      aria-hidden={!title}
      className={`inline-block flex-none ${breathe ? "breathe" : ""}`}
      style={ring
        ? { width: size, height: size, borderRadius: 999, background: "transparent", boxShadow: `inset 0 0 0 1.5px ${c}` }
        : { width: size, height: size, borderRadius: square ? 3 : 999, background: c }}
    />
  );
}

/** Domain health → dot colour (sidebar + domain lists). */
export function healthColor(health?: string | null): string {
  switch (health) {
    case "healthy": return "var(--ok)";
    case "warning": case "flagged": return "var(--warn)";
    case "critical": case "suspended": return "var(--danger)";
    case "insufficient": return "var(--muted)";
    default: return "var(--ghost)";
  }
}
