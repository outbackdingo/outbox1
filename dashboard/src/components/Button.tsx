import { forwardRef, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { href as toHref } from "../router";

export type ButtonVariant = "primary" | "accent" | "secondary" | "ghost" | "danger" | "danger-solid";
export type ButtonSize = "md" | "sm";

export function Kbd({ children, className = "", title }: { children: ReactNode; className?: string; title?: string }) {
  return <kbd className={`kbd ${className}`} title={title}>{children}</kbd>;
}

export function buttonClass(variant: ButtonVariant = "secondary", size: ButtonSize = "md", icon = false, extra = "") {
  return ["btn", `btn-${variant}`, size === "sm" ? "btn-sm" : "", icon ? "btn-icon" : "", extra].filter(Boolean).join(" ");
}

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** leading icon (14px Phosphor recommended) */
  icon?: ReactNode;
  /** trailing kbd hint, e.g. "⌘↵", "Esc", "A" */
  kbd?: ReactNode;
  /** in flight: label stays, a 2px bar sweeps along the bottom edge (never a spinner) */
  busy?: boolean;
  /** render as a link (hash path like "/emails" or a full URL) */
  to?: string;
  external?: boolean;
  children?: ReactNode;
}

/**
 * Button. Variants: primary (ivory fill), accent (green fill), secondary (outline), ghost, danger (outline),
 * danger-solid (the confirming step). One primary per view.
 * Colour rule: ivory `primary` for page-header and modal primaries (create, add, save, send a test);
 * green `accent` only for commits that put mail in front of real recipients or make content live:
 * Review & send, Hold to send, Send now, Resume, Publish, Import, Reschedule.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", icon, kbd, busy, to, external, className = "", children, type = "button", disabled, ...rest },
  ref,
) {
  const iconOnly = !children && !!icon;
  const cls = buttonClass(variant, size, iconOnly, className);
  const inner = (
    <>
      {icon}
      {children}
      {kbd != null && <Kbd>{kbd}</Kbd>}
    </>
  );
  if (to) {
    const isUrl = /^(https?:|mailto:)/.test(to);
    return (
      <a
        href={isUrl ? to : toHref(to)}
        className={cls}
        aria-disabled={disabled || undefined}
        aria-label={rest["aria-label"]}
        title={rest.title}
        {...(external || isUrl ? { target: "_blank", rel: "noreferrer" } : {})}
      >
        {inner}
      </a>
    );
  }
  return (
    <button ref={ref} type={type} className={cls} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {inner}
    </button>
  );
});

/** Icon-only ghost button. `label` is required for screen readers and the tooltip. */
export function IconButton({ label, icon, onClick, size = "md", className = "", variant = "ghost", disabled, busy }: {
  label: string; icon: ReactNode; onClick?: (e: React.MouseEvent) => void; size?: ButtonSize; className?: string; variant?: ButtonVariant; disabled?: boolean; busy?: boolean;
}) {
  return (
    <button type="button" className={buttonClass(variant, size, true, className)} aria-label={label} title={label} onClick={onClick} disabled={disabled || busy} aria-busy={busy || undefined}>
      {icon}
    </button>
  );
}

/**
 * "Hold to send": fills left to right over `ms` while held (pointer, Space or Enter), then fires.
 * Releasing early resets it.
 */
export function HoldButton({ children, busyLabel = "Sending…", onConfirm, ms = 1200, disabled, busy, className = "", icon }: {
  children: ReactNode; busyLabel?: ReactNode; onConfirm: () => void; ms?: number; disabled?: boolean; busy?: boolean; className?: string; icon?: ReactNode;
}) {
  const [p, setP] = useState(0);
  const raf = useRef<number | undefined>(undefined);
  const start = useRef(0);
  const fired = useRef(false);

  const stop = () => { if (raf.current) cancelAnimationFrame(raf.current); raf.current = undefined; if (!fired.current) setP(0); };
  const begin = () => {
    if (disabled || busy || raf.current) return;
    fired.current = false;
    start.current = performance.now();
    const step = (t: number) => {
      const v = Math.min(1, (t - start.current) / ms);
      setP(v);
      if (v >= 1) { fired.current = true; raf.current = undefined; onConfirm(); return; }
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  };
  useEffect(() => () => { if (raf.current) cancelAnimationFrame(raf.current); }, []);
  useEffect(() => { if (!busy) { fired.current = false; setP(0); } }, [busy]);

  return (
    <button
      type="button"
      className={buttonClass("accent", "md", false, `btn-hold ${className}`)}
      disabled={disabled}
      aria-busy={busy || undefined}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); begin(); }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onPointerLeave={stop}
      onKeyDown={(e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); begin(); } }}
      onKeyUp={(e) => { if (e.key === " " || e.key === "Enter") stop(); }}
    >
      <i className="hold-fill" style={{ transform: `scaleX(${p})` }} aria-hidden />
      <span className="inline-flex items-center gap-[6px]">{icon}{busy ? busyLabel : children}</span>
    </button>
  );
}
