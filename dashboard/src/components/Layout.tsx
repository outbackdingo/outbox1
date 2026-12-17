import type { CSSProperties, ReactNode } from "react";
import { ArrowLeft, Info, Warning, WarningOctagon } from "@phosphor-icons/react";
import { href } from "../router";
import { abs, rel } from "../format";
import { Skeleton } from "./Feedback";
import { CopyButton } from "./CodeBlock";

/* ---------- PageHeader ---------- */

/**
 * pt-6 pb-4. Title 20/600, sub 13 muted. Actions top-right. No divider underneath:
 * tabs or the toolbar follow directly. Detail variant: pass `tile` (a 40px StatusTile) and `back`.
 */
export function PageHeader({ title, sub, eyebrow, actions, tabs, back, chip, tile, mono, meta, className = "" }: {
  title: ReactNode; sub?: ReactNode; eyebrow?: ReactNode; actions?: ReactNode; tabs?: ReactNode;
  back?: { to: string; label: string }; chip?: ReactNode; tile?: ReactNode; mono?: boolean; meta?: ReactNode; className?: string;
}) {
  return (
    <header className={`pad pt-6 pb-4 reveal ${className}`}>
      {back && (
        <a href={href(back.to)} className="link-muted inline-flex items-center gap-1 text-[12px] mb-3">
          <ArrowLeft size={12} /> {back.label}
        </a>
      )}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex items-start gap-3 min-w-0">
          {tile}
          <div className="min-w-0">
            {eyebrow && <div className="eyebrow mb-[2px]">{eyebrow}</div>}
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <h1 className={`t-h1 break-words min-w-0 ${mono ? "mono !text-[18px]" : ""}`}>{title}</h1>
              {chip}
            </div>
            {sub && <p className="text-[13px] text-muted mt-1 max-w-[72ch] leading-[1.5]">{sub}</p>}
          </div>
        </div>
        {(actions || meta) && (
          <div className="flex items-center gap-2 flex-wrap">
            {meta && <span className="text-[12px] text-faint mr-1">{meta}</span>}
            {actions}
          </div>
        )}
      </div>
      {tabs && <div className="mt-4">{tabs}</div>}
    </header>
  );
}

PageHeader.Skeleton = function PageHeaderSkeleton({ back, tile }: { back?: boolean; tile?: boolean }) {
  return (
    <header className="pad pt-6 pb-4" aria-busy="true" aria-label="Loading">
      {back && <Skeleton w={64} h={12} className="mb-3" />}
      <div className="flex items-start gap-3">
        {tile && <Skeleton w={40} h={40} style={{ borderRadius: 10 }} />}
        <div>
          <Skeleton w={160} h={20} />
          <Skeleton w={280} h={12} className="mt-2" />
        </div>
      </div>
    </header>
  );
};

/** "← Emails" link above detail titles. */
export function BackLink({ to, label }: { to: string; label: string }) {
  return (
    <a href={href(to)} className="link-muted inline-flex items-center gap-1 text-[12px]">
      <ArrowLeft size={12} /> {label}
    </a>
  );
}

/* ---------- Section ---------- */

/** Page section: H2 (14/600) + optional right actions, then content. 32px rhythm, padded to the gutter. */
export function Section({ title, sub, actions, children, className = "", pad = true, id }: {
  title?: ReactNode; sub?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string; pad?: boolean; id?: string;
}) {
  return (
    <section id={id} className={`${pad ? "pad" : ""} mt-8 ${className}`}>
      {(title || actions) && (
        <div className="flex items-end justify-between gap-4 mb-3">
          <div className="min-w-0">
            {title && <h2 className="t-h2">{title}</h2>}
            {sub && <p className="text-[12px] text-muted mt-[2px]">{sub}</p>}
          </div>
          {actions && <div className="flex items-center gap-2 flex-none">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** Settings-style row: title + description left, control right, used inside a divide-y list. */
export function SettingRow({ title, description, children, className = "" }: { title: ReactNode; description?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={`grid gap-3 py-4 md:grid-cols-[5fr_7fr] md:gap-8 items-start ${className}`}>
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-fg">{title}</div>
        {description && <div className="text-[12px] text-muted mt-[2px] max-w-[52ch] leading-[1.5]">{description}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/* ---------- MetaGrid ---------- */

export interface MetaItem { label: ReactNode; value: ReactNode; mono?: boolean; copy?: string; span?: boolean; key?: string }

/**
 * Label-over-value pairs on the page background, no boxes. Explicit tracks per breakpoint:
 * ≥1024 1.4fr 1fr 1fr 1fr; 640-1023 1.2fr 1fr; <640 one column. `drawer` = always 1.2fr 1fr.
 */
export function MetaGrid({ items, drawer, className = "" }: { items: MetaItem[]; drawer?: boolean; className?: string }) {
  const cols = drawer ? "grid-cols-[1.2fr_1fr]" : "grid-cols-1 sm:grid-cols-[1.2fr_1fr] lg:grid-cols-[1.4fr_1fr_1fr_1fr]";
  return (
    <dl className={`grid ${cols} gap-x-8 gap-y-5 ${className}`}>
      {items.map((it, i) => (
        <div key={it.key ?? (typeof it.label === "string" ? it.label : i)} className={`min-w-0 ${it.span ? (drawer ? "col-span-2" : "sm:col-span-2") : ""}`}>
          <dt className="eyebrow">{it.label}</dt>
          <dd className={`mt-1 text-[13px] text-fg min-w-0 flex items-center gap-1 ${it.mono ? "mono" : ""}`}>
            <span className="min-w-0 break-words">{it.value ?? <span className="text-faint">—</span>}</span>
            {it.copy && <CopyButton text={it.copy} className="!h-[22px] !w-[22px] flex-none" />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/* ---------- Callout ---------- */

export type CalloutTone = "warn" | "danger" | "neutral" | "accent";

/** Full-width band, no box: 2px left rule, soft fill at 60% (dropped when `flat`, required inside drawers/modals). */
export function Callout({ tone = "neutral", title, children, actions, flat, icon, className = "" }: {
  tone?: CalloutTone; title?: ReactNode; children?: ReactNode; actions?: ReactNode; flat?: boolean; icon?: ReactNode | false; className?: string;
}) {
  const color = tone === "warn" ? "var(--warn)" : tone === "danger" ? "var(--danger)" : tone === "accent" ? "var(--accent)" : "var(--muted)";
  const I = tone === "danger" ? WarningOctagon : tone === "warn" ? Warning : Info;
  return (
    <div className={`callout ${className}`} data-tone={tone} data-flat={flat || undefined} role={tone === "danger" ? "alert" : undefined}>
      {icon !== false && <span className="mt-[2px] flex-none" style={{ color }}>{icon ?? <I size={14} weight="bold" />}</span>}
      <div className="min-w-0 flex-1">
        {title && <div className="text-[13px] font-semibold text-fg">{title}</div>}
        {children && <div className={`text-[13px] text-fg-2 leading-[1.5] ${title ? "mt-[2px]" : ""}`}>{children}</div>}
      </div>
      {actions && <div className="flex items-center gap-2 flex-none self-center">{actions}</div>}
    </div>
  );
}

/* ---------- Progress ---------- */

/** 4px track. `live` adds the leading-edge sweep for a running broadcast. */
export function Progress({ value, max = 100, tone = "accent", live, className = "", style, label }: {
  value: number; max?: number; tone?: "accent" | "warn" | "danger" | "neutral"; live?: boolean; className?: string; style?: CSSProperties; label?: string;
}) {
  const p = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  const bg = tone === "warn" ? "var(--warn)" : tone === "danger" ? "var(--danger)" : tone === "neutral" ? "var(--fg-2)" : "var(--accent)";
  return (
    <div className={`progress ${className}`} data-live={live || undefined} style={style} role="progressbar" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <i style={{ width: `${p}%`, background: bg }} />
    </div>
  );
}

/** Segmented progress (Setup checks): n segments, `done` filled in accent. */
export function SegmentedProgress({ total, done, className = "" }: { total: number; done: number; className?: string }) {
  return (
    <div className={`flex items-center gap-[3px] ${className}`} role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={total}>
      {Array.from({ length: total }).map((_, i) => (
        <span key={i} className="h-[2px] w-[14px] rounded-full" style={{ background: i < done ? "var(--accent)" : "var(--line-strong)" }} />
      ))}
    </div>
  );
}

/** Toolbar bottom edge: 1px accent sweep while refreshing, 1px danger line after a failed refresh. */
export function RefreshEdge({ loading, error, className = "" }: { loading?: boolean; error?: boolean; className?: string }) {
  return <div className={`refresh-edge ${className}`} data-state={error ? "error" : loading ? "loading" : undefined} aria-hidden />;
}

/* ---------- Time ---------- */

/** Relative time in mono with the absolute time as a tooltip. */
export function Time({ value, className = "", absolute }: { value?: string | null; className?: string; absolute?: boolean }) {
  if (!value) return <span className={`mono text-faint ${className}`}>never</span>;
  return (
    <time className={`mono ${className}`} title={abs(value)} dateTime={value}>
      {absolute ? abs(value) : rel(value)}
    </time>
  );
}
