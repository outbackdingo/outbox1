import { useSyncExternalStore, type ReactNode } from "react";
import { CheckCircle, Info, Warning, XCircle, X } from "@phosphor-icons/react";

/* Bottom-right, 4s (danger toasts stay until dismissed). No progress bar. */

export type ToastTone = "success" | "danger" | "warn" | "neutral";
export interface ToastItem { id: number; tone: ToastTone; title: ReactNode; body?: ReactNode; action?: { label: string; onClick: () => void }; duration: number }

let items: ToastItem[] = [];
let seq = 1;
const subs = new Set<() => void>();
const emit = () => subs.forEach((s) => s());

export function dismissToast(id: number) {
  items = items.filter((t) => t.id !== id);
  emit();
}

export interface ToastOptions { tone?: ToastTone; body?: ReactNode; action?: { label: string; onClick: () => void }; duration?: number }

/** `toast("Saved")`, `toast.error("Couldn't pause", { action: { label: "Retry", onClick } })`. */
export function toast(title: ReactNode, opts: ToastOptions = {}): number {
  const tone = opts.tone ?? "success";
  const id = seq++;
  const duration = opts.duration ?? (tone === "danger" ? 0 : 4000);
  items = [...items.slice(-3), { id, tone, title, body: opts.body, action: opts.action, duration }];
  emit();
  if (duration > 0) window.setTimeout(() => dismissToast(id), duration);
  return id;
}
toast.success = (title: ReactNode, opts: Omit<ToastOptions, "tone"> = {}) => toast(title, { ...opts, tone: "success" });
toast.error = (title: ReactNode, opts: Omit<ToastOptions, "tone"> = {}) => toast(title, { ...opts, tone: "danger" });
toast.warn = (title: ReactNode, opts: Omit<ToastOptions, "tone"> = {}) => toast(title, { ...opts, tone: "warn" });
toast.info = (title: ReactNode, opts: Omit<ToastOptions, "tone"> = {}) => toast(title, { ...opts, tone: "neutral" });

function useToasts() {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => items);
}

const GLYPH = {
  success: <CheckCircle size={14} weight="bold" style={{ color: "var(--ok)" }} />,
  danger: <XCircle size={14} weight="bold" style={{ color: "var(--danger)" }} />,
  warn: <Warning size={14} weight="bold" style={{ color: "var(--warn)" }} />,
  neutral: <Info size={14} weight="bold" style={{ color: "var(--muted)" }} />,
};

/** Mount once (the shell does). */
export function Toaster() {
  const list = useToasts();
  return (
    <div className="toasts" aria-live="polite" role="status">
      {list.map((t) => (
        <div key={t.id} className="toast" role={t.tone === "danger" ? "alert" : undefined}>
          <span className="flex-none">{GLYPH[t.tone]}</span>
          <div className="min-w-0 flex-1">
            <div className="truncate">{t.title}</div>
            {t.body && <div className="text-[12px] text-muted mt-[2px] break-words">{t.body}</div>}
          </div>
          {t.action && (
            <button type="button" className="btn btn-ghost btn-sm !text-fg" onClick={() => { t.action!.onClick(); dismissToast(t.id); }}>{t.action.label}</button>
          )}
          <button type="button" className="icon-btn !w-[24px] !h-[24px]" aria-label="Dismiss" onClick={() => dismissToast(t.id)}><X size={12} /></button>
        </div>
      ))}
    </div>
  );
}
