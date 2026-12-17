import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowLeft, Copy, Warning, WifiSlash } from "@phosphor-icons/react";
import { Button } from "./Button";
import { useCopy } from "./CodeBlock";
import { href } from "../router";

/* ---------- Skeleton ---------- */

/** Shimmer bar. Size it exactly like the loaded content. Never a spinner. */
export function Skeleton({ className = "", style, w, h, i }: { className?: string; style?: CSSProperties; w?: number | string; h?: number | string; i?: number }) {
  return (
    <div
      className={`skeleton ${className}`}
      style={{ width: w, height: h ?? (className.includes("h-") ? undefined : 12), ...(i != null ? { ["--i" as string]: i } : null), ...style }}
      aria-hidden
    />
  );
}

/** Legacy flex-row skeleton list. Prefer DataTable's own skeleton rows. */
export function RowsSkeleton({ rows = 6, cols = [2, 3, 1, 1] }: { rows?: number; cols?: number[] }) {
  return (
    <div aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="flex items-center gap-6 h-[44px] border-b border-line">
          {cols.map((c, i) => <Skeleton key={i} i={r} style={{ flex: c, opacity: 1 - r * 0.08 }} />)}
        </div>
      ))}
    </div>
  );
}

/* ---------- ghost rows (the illustration for empty + error states) ---------- */

export function GhostRows({ rows = 3, widths = [160, 80, 40] }: { rows?: number; widths?: number[] }) {
  return (
    <div aria-hidden className="mb-5">
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="flex items-center gap-4 h-[44px] border-b border-line px-4" style={{ opacity: 1 - r * 0.25 }}>
          <span className="block h-[10px] w-[10px] rounded-full" style={{ background: "var(--ghost)", opacity: 0.4 }} />
          <span className="ghost-bar" style={{ width: widths[0] }} />
          <span className="flex-1" />
          {widths.slice(1).map((w, i) => <span key={i} className="ghost-bar" style={{ width: w }} />)}
        </div>
      ))}
    </div>
  );
}

/* ---------- Empty ---------- */

/**
 * Real empty state: ghost rows matching the table, a title, one sentence, actions, optional code.
 * Left-aligned. No illustrations, no emoji.
 */
export function Empty({ title, children, description, action, secondary, code, ghost = true, ghostWidths, className = "" }: {
  title: ReactNode; children?: ReactNode; description?: ReactNode; action?: ReactNode; secondary?: ReactNode;
  code?: ReactNode; ghost?: boolean; ghostWidths?: number[]; className?: string;
}) {
  return (
    <div className={`reveal ${className}`}>
      {ghost && <GhostRows widths={ghostWidths} />}
      <div className="max-w-[560px] px-4">
        <h2 className="t-h2">{title}</h2>
        {(description ?? children) && <div className="text-[13px] text-muted mt-1 max-w-[56ch] leading-[1.55]">{description ?? children}</div>}
        {(action || secondary) && <div className="mt-4 flex flex-wrap items-center gap-2">{action}{secondary}</div>}
        {code && <div className="mt-5">{code}</div>}
      </div>
    </div>
  );
}

/* ---------- errors ---------- */

export interface ErrorLike { message: string; statusCode?: number; status?: number; name?: string }

function toErr(e: unknown): ErrorLike | null {
  if (!e) return null;
  if (typeof e === "string") return { message: e };
  if (typeof e === "object" && "message" in (e as object)) return e as ErrorLike;
  return { message: String(e) };
}

/** List / detail load failure: ghost rows + danger callout with the API message, Retry and Copy error. */
export function ErrorState({ title = "Couldn't load this", error, onRetry, ghost = true, className = "" }: {
  title?: ReactNode; error: unknown; onRetry?: () => void; ghost?: boolean; className?: string;
}) {
  const err = toErr(error);
  const { done, copy } = useCopy();
  const code = err?.statusCode ?? err?.status;
  const text = err ? `${code ? `${code} ` : ""}${err.name ? `${err.name}: ` : ""}${err.message}` : "";
  return (
    <div className={`reveal ${className}`} role="alert">
      {ghost && <GhostRows />}
      <div className="callout" data-tone="danger">
        <Warning size={14} weight="bold" className="text-danger mt-[3px] flex-none" />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold">{title}</div>
          {err && (
            <div className="mono text-[12px] text-fg-2 mt-1 break-words">
              {err.message}{code ? <span className="text-faint"> · {code}</span> : null}
            </div>
          )}
        </div>
        <div className="flex items-center gap-1 flex-none">
          {onRetry && <Button size="sm" onClick={onRetry}>Retry</Button>}
          <Button size="sm" variant="ghost" icon={<Copy size={13} />} onClick={() => copy(text)}>{done ? "Copied" : "Copy error"}</Button>
        </div>
      </div>
    </div>
  );
}

/** Detail 404: back link, title, sub with the id, and a way back to the list. */
export function NotFound({ noun, id, back }: { noun: string; id?: string; back: { to: string; label: string } }) {
  const { done, copy } = useCopy();
  return (
    <div className="pad pt-6 pb-10 reveal">
      <a href={href(back.to)} className="link-muted inline-flex items-center gap-1 text-[12px]"><ArrowLeft size={12} /> {back.label}</a>
      <h1 className="t-h1 mt-4">{noun} not found</h1>
      <p className="text-[13px] text-muted mt-1 max-w-[72ch]">
        It may have been deleted, or the ID is wrong.
        {id && (
          <> <button type="button" onClick={() => copy(id)} className="mono text-fg-2 hover:text-fg transition-colors" title="Copy ID">{id}</button>{done && <span className="text-faint"> copied</span>}</>
        )}
      </p>
      <div className="mt-4"><Button to={back.to}>Back to {back.label}</Button></div>
    </div>
  );
}

/** Small inline error line (forms, legacy pages). */
export function ErrorLine({ message, onRetry }: { message?: string | null; onRetry?: () => void }) {
  if (!message) return null;
  return (
    <div role="alert" className="flex items-start gap-2 text-danger text-[12.5px] py-2 pop-in">
      <Warning size={14} weight="bold" className="mt-[2px] flex-none" />
      <span className="min-w-0 break-words">{message}</span>
      {onRetry && <button type="button" className="text-fg hover:text-accent transition-colors ml-1" onClick={onRetry}>Retry</button>}
    </div>
  );
}

/* ---------- offline ---------- */

export function useOnline() {
  const [on, setOn] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  useEffect(() => {
    const up = () => setOn(true), down = () => setOn(false);
    window.addEventListener("online", up); window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  return on;
}

export function OfflineBand() {
  const online = useOnline();
  if (online) return null;
  return (
    <div className="offline-band" role="status">
      <WifiSlash size={13} weight="bold" /> Offline. Changes will not save.
    </div>
  );
}
