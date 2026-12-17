import type { ReactNode } from "react";
import { ApiButton as SharedApiButton } from "../ApiDrawer";
import { Chip, Num, Skeleton, StatusBadge } from "../../ui";
import type { Contact, ContactListItem } from "../../api";

/* Shared bits for the Audience, Import, Suppressions and Templates pages. */

/* ---------- contact helpers ---------- */

type AnyContact = (ContactListItem | Contact) & { suppressed?: unknown; segments?: { id: string; name: string }[]; priority?: number | null };

/** The suppression origin, whether the API sent a string (list/detail today) or an object (DESIGN_SPEC §8). */
export function suppressedOrigin(c: AnyContact): string | null {
  const s = c.suppressed as unknown;
  if (!s) return null;
  if (typeof s === "string") return s;
  if (typeof s === "object" && s && "origin" in s) return String((s as { origin: unknown }).origin ?? "manual");
  return "manual";
}

/** Subscribed / Unsubscribed / Bounced / Complained (derived from the suppression list) or Suppressed. */
export function contactStatus(c: AnyContact): { status: string; kind: "contact" | "email" } {
  const o = suppressedOrigin(c);
  if (o === "bounce") return { status: "bounced", kind: "contact" };
  if (o === "complaint") return { status: "complained", kind: "contact" };
  if (o) return { status: "suppressed", kind: "email" };
  return { status: c.unsubscribed ? "unsubscribed" : "subscribed", kind: "contact" };
}

export function ContactStatus({ contact }: { contact: AnyContact }) {
  const s = contactStatus(contact);
  return <StatusBadge status={s.status} kind={s.kind} />;
}

export function fullName(c: { first_name: string | null; last_name: string | null }) {
  return [c.first_name, c.last_name].filter(Boolean).join(" ");
}

/** 20px monogram circle (--active fill, first letter 11/600 fg-2). `size` 28/40 for drawer and page tiles. */
export function Monogram({ email, size = 20 }: { email: string; size?: number }) {
  const letter = (email.trim()[0] ?? "?").toUpperCase();
  return (
    <span
      aria-hidden
      className="inline-grid place-items-center flex-none rounded-full bg-active text-fg-2 font-semibold"
      style={{ width: size, height: size, fontSize: size >= 28 ? Math.round(size * 0.4) : 11, boxShadow: size >= 28 ? "inset 0 1px 0 rgba(255,255,255,.08)" : undefined }}
    >
      {letter}
    </span>
  );
}

/** Up to `max` segment chips, then "+3" in mono faint. */
export function SegmentChips({ segments, max = 2 }: { segments?: { id: string; name: string }[]; max?: number }) {
  if (!segments?.length) return <span className="text-faint">—</span>;
  const shown = segments.slice(0, max);
  const rest = segments.length - shown.length;
  return (
    <span className="inline-flex items-center gap-1 min-w-0 max-w-full overflow-hidden">
      {shown.map((s) => <Chip key={s.id} className="!h-[20px] !text-[12px] truncate max-w-[140px]" title={s.name}>{s.name}</Chip>)}
      {rest > 0 && <Num className="text-[12px] text-faint">+{rest}</Num>}
    </span>
  );
}

/* ---------- email lists ---------- */

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]{2,}$/;
export const looksLikeEmail = (s: string) => EMAIL_RE.test(s.trim());

/** Split a pasted blob (newline, comma, semicolon, space) into unique valid + invalid tokens. */
export function parseEmailList(text: string): { valid: string[]; invalid: string[] } {
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const t = raw.trim().replace(/^<|>$/g, "");
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    (looksLikeEmail(k) ? valid : invalid).push(k);
  }
  return { valid, invalid };
}

/** True when a search box holds more than one address (pasted list). */
export function isEmailList(q: string) {
  return /[\s,;]/.test(q.trim()) && parseEmailList(q).valid.length > 1;
}

/** Run async work over items with a small concurrency limit. */
export async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = { status: "fulfilled", value: await fn(items[i]!, i) }; }
      catch (e) { out[i] = { status: "rejected", reason: e }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

/* ---------- API button (the shared drawer in components/ApiDrawer) ---------- */

export interface ApiCall { method: "GET" | "POST" | "PATCH" | "DELETE"; path: string; body?: unknown; node?: string; label?: string }

/** `</> API  A` secondary button: the shared API drawer (cURL / Node / Python) for this screen's calls. */
export function ApiButton({ calls, title = "API" }: { calls: ApiCall[]; title?: string }) {
  return <SharedApiButton requests={calls} title={title} />;
}

/* ---------- small layout helpers ---------- */

/** Field skeleton: label 60×10, control full width × 32. */
export function FieldSkeleton({ i = 0, h = 32 }: { i?: number; h?: number }) {
  return (
    <div>
      <Skeleton w={60} h={10} i={i} />
      <Skeleton h={h} className="mt-2 w-full" i={i} />
    </div>
  );
}

/** Key/value line used in drawers and report blocks (no box): label left, value right, hairline below. */
export function KV({ k, v, mono }: { k: ReactNode; v: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 min-h-[36px] border-b border-line py-1">
      <span className="text-[12.5px] text-muted min-w-0 truncate">{k}</span>
      <span className={`text-[13px] text-fg min-w-0 text-right ${mono ? "mono" : ""}`}>{v}</span>
    </div>
  );
}
