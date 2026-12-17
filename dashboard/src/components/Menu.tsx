import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Check } from "@phosphor-icons/react";

/**
 * Closes on outside pointer-down and Escape. Escape is caught in the capture phase on window and stopped there,
 * so a modal or drawer underneath (bubble listener on document) never sees it and stays open.
 */
export function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLElement | null>) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) closeRef.current(); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      const host = ref.current;
      const hadFocus = !!host && host.contains(document.activeElement);
      closeRef.current();
      // Keep focus inside the overlay: return it to the trigger rather than letting it fall to <body>.
      if (hadFocus) host?.querySelector<HTMLElement>("button, [tabindex]")?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", down); window.removeEventListener("keydown", key, true); };
  }, [open, ref]);
}

/**
 * Keeps an anchored panel inside the viewport (16px gutter): flips to the trigger's right edge when it would
 * overflow, then clamps. Returns a style patch for the panel (offsets relative to the trigger wrapper).
 */
export function useCollision(open: boolean, host: React.RefObject<HTMLElement | null>, panel: React.RefObject<HTMLElement | null>, align: "left" | "right") {
  const [patch, setPatch] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!open) { setPatch(null); return; }
    const place = () => {
      const h = host.current, el = panel.current;
      if (!h || !el) return;
      const gut = 16;
      const vw = document.documentElement.clientWidth;
      const hr = h.getBoundingClientRect();
      const w = Math.min(el.offsetWidth, vw - gut * 2);
      let left = align === "right" ? hr.right - w : hr.left;
      if (left + w > vw - gut) left = hr.right - w;
      if (left + w > vw - gut) left = vw - gut - w;
      if (left < gut) left = gut;
      setPatch({ left: Math.round(left - hr.left), right: "auto", maxWidth: vw - gut * 2 });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, align, host, panel]);
  return patch;
}

/**
 * Anchored popover. `trigger` receives `{open, toggle}`; content renders below it.
 * Use for DateRange, Combobox, Send-test popovers.
 */
export function Popover({ trigger, children, align = "left", width, className = "", open: controlled, onOpenChange, style }: {
  trigger: (s: { open: boolean; toggle: () => void }) => ReactNode;
  children: ReactNode | ((close: () => void) => ReactNode);
  align?: "left" | "right"; width?: number | string; className?: string;
  open?: boolean; onOpenChange?: (o: boolean) => void; style?: CSSProperties;
}) {
  const [inner, setInner] = useState(false);
  const open = controlled ?? inner;
  const set = (o: boolean) => { setInner(o); onOpenChange?.(o); };
  const ref = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => set(false);
  useDismiss(open, close, ref);
  const fit = useCollision(open, ref, panel, align);
  return (
    <span ref={ref} className="relative inline-block" onClick={(e) => e.stopPropagation()}>
      {trigger({ open, toggle: () => set(!open) })}
      {open && (
        <div ref={panel} className={`popover ${className}`} style={{ top: "calc(100% + 6px)", ...(align === "right" ? { right: 0 } : { left: 0 }), width, ...style, ...fit }}>
          {typeof children === "function" ? children(close) : children}
        </div>
      )}
    </span>
  );
}

export interface MenuItem {
  label: ReactNode;
  onSelect?: () => void;
  checked?: boolean;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  kbd?: ReactNode;
  hint?: ReactNode;
  /** render a separator before this item */
  separator?: boolean;
  /** render a group label before this item */
  group?: string;
  key?: string;
}

/** Dropdown menu with arrow-key navigation. Closes on outside click, Escape or selection. */
export function Menu({ trigger, items, align = "left", className = "", triggerClass = "tbtn", label, width, header }: {
  trigger: ReactNode; items: MenuItem[]; align?: "left" | "right"; className?: string; triggerClass?: string; label: string; width?: number; header?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const ref = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => { setOpen(false); setActive(-1); };
  useDismiss(open, close, ref);
  const fit = useCollision(open, ref, panel, align);
  const enabled = items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0);

  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive(enabled[0] ?? -1); }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const pos = enabled.indexOf(active);
      const next = e.key === "ArrowDown" ? enabled[(pos + 1) % enabled.length] : enabled[(pos - 1 + enabled.length) % enabled.length];
      setActive(next ?? -1);
    } else if (e.key === "Enter" && active >= 0) {
      e.preventDefault();
      const it = items[active];
      close();
      it?.onSelect?.();
    } else if (e.key === "Tab") close();
  };

  return (
    <span ref={ref} className={`relative inline-block ${className}`} onClick={(e) => e.stopPropagation()} onKeyDown={onKey}>
      <button type="button" className={triggerClass} aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => (open ? close() : setOpen(true))}>
        {trigger}
      </button>
      {open && (
        <div ref={panel} role="menu" aria-label={label} className="menu" style={{ ...(align === "right" ? { right: 0 } : { left: 0 }), minWidth: width, ...fit }}>
          {header}
          {items.map((it, i) => (
            <div key={it.key ?? (typeof it.label === "string" ? it.label : i)}>
              {it.separator && <div className="menu-sep" />}
              {it.group && <div className="menu-label">{it.group}</div>}
              <button
                type="button"
                role={it.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                aria-checked={it.checked}
                className="menu-item"
                data-active={i === active || undefined}
                data-danger={it.danger || undefined}
                disabled={it.disabled}
                onMouseEnter={() => setActive(i)}
                onClick={() => { close(); it.onSelect?.(); }}
              >
                <span className="w-4 flex-none grid place-items-center text-muted">{it.checked ? <Check size={13} weight="bold" className="text-fg" /> : it.icon}</span>
                <span className="flex-1 truncate">{it.label}</span>
                {it.hint && <span className="text-[12px] text-faint">{it.hint}</span>}
                {it.kbd && <kbd className="kbd">{it.kbd}</kbd>}
              </button>
            </div>
          ))}
        </div>
      )}
    </span>
  );
}
