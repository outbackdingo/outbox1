import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Warning, X } from "@phosphor-icons/react";
import { Button } from "./Button";
import { CopyButton } from "./CodeBlock";

/* ---------- shared overlay plumbing ---------- */

const stack: string[] = [];

/** Escape closes only the topmost overlay; focus moves in on open and back on close. */
function useOverlay(open: boolean, onClose: () => void, panel: React.RefObject<HTMLElement | null>) {
  const id = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    stack.push(id);
    const prev = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => {
      const el = panel.current;
      if (!el) return;
      const target = el.querySelector<HTMLElement>("[autofocus], input:not([type=hidden]), textarea, select, button:not([data-close])") ?? el;
      target.focus({ preventScroll: true });
    }, 20);
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || stack[stack.length - 1] !== id) return;
      e.preventDefault();
      closeRef.current();
    };
    document.addEventListener("keydown", key);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("keydown", key);
      const i = stack.lastIndexOf(id);
      if (i >= 0) stack.splice(i, 1);
      prev?.focus?.({ preventScroll: true });
    };
  }, [open, id, panel]);
}

function Portal({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
}

/** True while any drawer/modal is open (the shell uses it to suspend single-key shortcuts). */
export const overlayOpen = () => stack.length > 0;

/* ---------- Drawer ---------- */

/**
 * Right drawer (520; pass width 640 for HTML/JSON). Header 56px: optional 28px tile, title, actions, ×.
 * The body scrolls; the footer is sticky. Inside, use CodeBlock `flat` and Callout `flat` (rule 7).
 */
export function Drawer({ open, onClose, title, sub, tile, actions, footer, width, children, label }: {
  open: boolean; onClose: () => void; title?: ReactNode; sub?: ReactNode; tile?: ReactNode; actions?: ReactNode;
  footer?: ReactNode; width?: number; children?: ReactNode; label?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useOverlay(open, onClose, panel);
  if (!open) return null;
  return (
    <Portal>
      <div className="overlay-fixed" role="presentation">
        <div className="scrim" onClick={onClose} />
        <div
          ref={panel} className="drawer" role="dialog" aria-modal="true" aria-label={label ?? (typeof title === "string" ? title : "Details")}
          tabIndex={-1} style={width ? { width: `min(${width}px, 100%)` } : undefined}
        >
          <div className="drawer-head">
            {tile}
            <div className="min-w-0 flex-1">
              <div className="text-[14px] font-semibold truncate">{title}</div>
              {sub && <div className="text-[12px] text-muted truncate">{sub}</div>}
            </div>
            {actions}
            <button type="button" data-close className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={onClose}><X size={15} /></button>
          </div>
          <div className="drawer-body">{children}</div>
          {footer && <div className="drawer-foot">{footer}</div>}
        </div>
      </div>
    </Portal>
  );
}

/* ---------- Modal ---------- */

/** 480px (640 for import mapping). Header title 16/600 + sub; body padding 20; footer bottom-right, primary last. */
export function Modal({ open, onClose, title, sub, footer, width, children, label }: {
  open: boolean; onClose: () => void; title?: ReactNode; sub?: ReactNode; footer?: ReactNode; width?: number; children?: ReactNode; label?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useOverlay(open, onClose, panel);
  if (!open) return null;
  return (
    <Portal>
      <div className="overlay-fixed" role="presentation">
        <div className="scrim" onClick={onClose} />
        <div className="modal-wrap" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
          <div
            ref={panel} className="modal" role="dialog" aria-modal="true" tabIndex={-1}
            aria-label={label ?? (typeof title === "string" ? title : "Dialog")} style={width ? { width: `min(${width}px, 100%)` } : undefined}
          >
            <button type="button" data-close className="icon-btn absolute right-3 top-3" aria-label="Close" title="Close (Esc)" onClick={onClose}><X size={15} /></button>
            {(title || sub) && (
              <div className={`modal-head pr-12${children ? "" : " pb-[18px]"}`}>
                {title && <h2 className="text-[16px] font-semibold leading-[22px]">{title}</h2>}
                {sub && <p className="text-[13px] text-muted mt-1">{sub}</p>}
              </div>
            )}
            {children && <div className="modal-body">{children}</div>}
            {footer && <div className="modal-foot">{footer}</div>}
          </div>
        </div>
      </div>
    </Portal>
  );
}

/* ---------- typed confirmation ---------- */

/**
 * Destructive bulk actions: "Type DELETE 120 CONTACTS to confirm". The confirm button stays
 * disabled until the input matches (case-sensitive).
 */
export function TypedConfirm({ open, onClose, onConfirm, phrase, title, body, confirmLabel = "Delete", busy, error }: {
  open: boolean; onClose: () => void; onConfirm: () => void; phrase: string; title: ReactNode; body?: ReactNode;
  confirmLabel?: ReactNode; busy?: boolean; error?: ReactNode;
}) {
  const [v, setV] = useState("");
  useEffect(() => { if (open) setV(""); }, [open]);
  const ok = v.trim() === phrase;
  return (
    <Modal
      open={open} onClose={onClose} title={title}
      footer={
        <>
          <Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button>
          <Button variant="danger-solid" disabled={!ok} busy={busy} onClick={onConfirm}>{confirmLabel}</Button>
        </>
      }
    >
      {body && <div className="text-[13px] text-fg-2 leading-[1.55] mb-4">{body}</div>}
      <label className="label" htmlFor="typed-confirm">
        Type <span className="mono inline-flex items-center gap-1 px-[6px] h-[20px] rounded-[4px] bg-active text-fg align-middle">{phrase}</span> to confirm
      </label>
      <div className="flex items-center gap-2">
        <input
          id="typed-confirm" className="input mono" autoComplete="off" spellCheck={false} value={v} onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && ok && !busy) onConfirm(); }} aria-invalid={v.length > 0 && !phrase.startsWith(v.trim()) ? true : undefined}
        />
        <CopyButton text={phrase} />
      </div>
      {error && <p className="field-error mt-2">{error}</p>}
    </Modal>
  );
}

/* ---------- inline two-step confirm (legacy, still useful for single-row deletes) ---------- */

export function ConfirmButton({ label, onConfirm, busy, size = "sm" }: { label: string; onConfirm: () => void; busy?: boolean; size?: "sm" | "md" }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return <Button variant="danger" size={size} onClick={(e) => { e.stopPropagation(); setAsking(true); }}>{label}</Button>;
  }
  return (
    <span className="inline-flex items-center gap-1 pop-in" onClick={(e) => e.stopPropagation()}>
      <span className="text-[12px] text-muted mr-1">Sure?</span>
      <Button variant="danger-solid" size={size} busy={busy} onClick={onConfirm}>Yes, {label.toLowerCase()}</Button>
      <Button variant="ghost" size={size} onClick={() => setAsking(false)}>Cancel</Button>
    </span>
  );
}

/* ---------- one-time secret ---------- */

/** One-time secret reveal: a warn callout band (no box) with the value as a mono line + copy. */
export function SecretOnce({ title, secret, onDismiss }: { title: string; secret: string; onDismiss: () => void }) {
  return (
    <section className="callout pop-in mb-6" data-tone="warn">
      <Warning size={14} weight="bold" className="text-warn mt-[3px] flex-none" />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-semibold">{title}</div>
        <p className="text-[12px] text-muted mt-[2px]">This is the only time it is shown. Store it somewhere safe before you leave this page.</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <code className="mono text-[12.5px] break-all select-all text-fg flex-1 min-w-[220px] cmd-line !pr-2">{secret}</code>
          <CopyButton text={secret} label="Copy" />
          <Button size="sm" onClick={onDismiss}>I have saved it</Button>
        </div>
      </div>
    </section>
  );
}
