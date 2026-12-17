import {
  forwardRef, useEffect, useId, useMemo, useRef, useState,
  type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes,
} from "react";
import { CaretDown, Check, MagnifyingGlass, WarningCircle, X } from "@phosphor-icons/react";
import { Popover } from "./Menu";

/* ---------- Field ---------- */

/** Label above (12/500), control, then helper (12 muted) or error (12 danger). Gap 6. */
export function Field({ label, hint, error, children, htmlFor, optional, className = "", aside }: {
  label?: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; htmlFor?: string; optional?: boolean; className?: string; aside?: ReactNode;
}) {
  return (
    <div className={className}>
      {(label || aside) && (
        <div className="flex items-baseline justify-between gap-2">
          {label && <label className="label" htmlFor={htmlFor}>{label}{optional && <span className="text-faint font-normal"> optional</span>}</label>}
          {aside && <span className="text-[12px] text-faint mb-[6px]">{aside}</span>}
        </div>
      )}
      {children}
      {error ? (
        <p className="field-error" role="alert"><WarningCircle size={12} weight="bold" className="flex-none" />{error}</p>
      ) : hint ? (
        <p className="field-hint">{hint}</p>
      ) : null}
    </div>
  );
}

/* ---------- Input / Textarea / Select ---------- */

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> { invalid?: boolean; mono?: boolean }
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ invalid, mono, className = "", ...rest }, ref) {
  return <input ref={ref} className={`input ${mono ? "mono" : ""} ${className}`} aria-invalid={invalid || undefined} {...rest} />;
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> { invalid?: boolean; mono?: boolean }
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea({ invalid, mono, className = "", ...rest }, ref) {
  return <textarea ref={ref} className={`input ${mono ? "mono" : ""} ${className}`} aria-invalid={invalid || undefined} {...rest} />;
});

export interface SelectOption { value: string; label: string; disabled?: boolean }
export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange"> {
  options?: SelectOption[]; invalid?: boolean; onChange?: (value: string, e: React.ChangeEvent<HTMLSelectElement>) => void; placeholder?: string;
}
/** Native select, styled. `onChange` receives the value first. */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select({ options, invalid, onChange, placeholder, className = "", children, ...rest }, ref) {
  return (
    <select ref={ref} className={`input ${className}`} aria-invalid={invalid || undefined} onChange={(e) => onChange?.(e.target.value, e)} {...rest}>
      {placeholder && <option value="" disabled>{placeholder}</option>}
      {options?.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      {children}
    </select>
  );
});

/* ---------- Toggle / Checkbox ---------- */

/** 28×16 switch. Off: --active; on: accent with an --accent-ink knob. */
export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} aria-label={label} title={label} disabled={disabled} className="toggle"
      onClick={(e) => { e.stopPropagation(); onChange(!checked); }}
    />
  );
}

export function Checkbox({ checked, indeterminate, onChange, label, disabled }: { checked: boolean; indeterminate?: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = !!indeterminate && !checked; }, [indeterminate, checked]);
  return (
    <input
      ref={ref} type="checkbox" className="cb" aria-label={label} checked={checked} disabled={disabled}
      onChange={(e) => onChange(e.target.checked)} onClick={(e) => e.stopPropagation()}
    />
  );
}

/* ---------- ChipInput ---------- */

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
export const isEmail = (s: string) => EMAIL_RE.test(s.trim());

/** Tokens (22px, radius 6). Enter, comma or paste commits. `validate` marks invalid tokens in danger. */
export function ChipInput({ value, onChange, placeholder, validate = isEmail, max, label, mono, onDraftChange }: {
  value: string[]; onChange: (v: string[]) => void; placeholder?: string; validate?: (s: string) => boolean; max?: number; label: string; mono?: boolean;
  /** the uncommitted text, so a form can count a typed-but-not-entered value */
  onDraftChange?: (draft: string) => void;
}) {
  const [draft, setDraftState] = useState("");
  const setDraft = (d: string) => { setDraftState(d); onDraftChange?.(d); };
  const commit = (raw: string) => {
    const parts = raw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return;
    const next = [...value];
    for (const p of parts) if (!next.includes(p) && (max == null || next.length < max)) next.push(p);
    onChange(next);
    setDraft("");
  };
  return (
    <div className="chip-input" onClick={(e) => (e.currentTarget.querySelector("input") as HTMLInputElement | null)?.focus()}>
      {value.map((v) => {
        const ok = validate(v);
        return (
          <span key={v} className="chip" style={{ height: 22, color: ok ? undefined : "var(--danger)" }} title={ok ? undefined : "Invalid"}>
            <span className={mono ? "mono" : ""}>{v}</span>
            <button type="button" className="chip-x" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))}><X size={10} weight="bold" /></button>
          </span>
        );
      })}
      <input
        aria-label={label}
        value={draft}
        placeholder={value.length ? "" : placeholder}
        onChange={(e) => { const t = e.target.value; if (/[,;\n]/.test(t)) commit(t); else setDraft(t); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Tab") { if (draft.trim()) { e.preventDefault(); commit(draft); } }
          else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={() => commit(draft)}
        onPaste={(e) => { const t = e.clipboardData.getData("text"); if (/[\s,;]/.test(t.trim())) { e.preventDefault(); commit(t); } }}
      />
    </div>
  );
}

/* ---------- Combobox ---------- */

export interface ComboOption { value: string; label: string; meta?: ReactNode; description?: string }

/** Select button that opens a searchable popover (segment, template, contact pickers). */
export function Combobox({ value, onChange, options, placeholder = "Select…", label, searchPlaceholder = "Search…", empty = "Nothing matches.", width = 320, invalid, disabled, footer }: {
  value: string | null; onChange: (v: string) => void; options: ComboOption[]; placeholder?: string; label: string;
  searchPlaceholder?: string; empty?: ReactNode; width?: number; invalid?: boolean; disabled?: boolean; footer?: ReactNode;
}) {
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const id = useId();
  const current = options.find((o) => o.value === value);
  const list = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n ? options.filter((o) => `${o.label} ${o.description ?? ""}`.toLowerCase().includes(n)) : options;
  }, [q, options]);
  useEffect(() => setIdx(0), [q]);
  const btn = useRef<HTMLButtonElement>(null);
  // Closing unmounts the focused option; hand focus back to the trigger so form-level keys (⌘↵) keep working.
  const pick = (v: string, close: () => void) => { onChange(v); close(); setQ(""); btn.current?.focus({ preventScroll: true }); };
  return (
    <Popover
      width={width}
      trigger={({ open, toggle }) => (
        <button
          ref={btn} type="button" className="input flex items-center gap-2 text-left" aria-haspopup="listbox" aria-expanded={open} aria-label={label}
          aria-invalid={invalid || undefined} disabled={disabled} onClick={toggle} style={{ minWidth: 180 }}
        >
          <span className={`flex-1 truncate ${current ? "text-fg" : "text-faint"}`}>{current?.label ?? placeholder}</span>
          {current?.meta && <span className="mono text-[12px] text-faint">{current.meta}</span>}
          <CaretDown size={12} className="text-muted flex-none" />
        </button>
      )}
    >
      {(close) => (
        <div
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(list.length - 1, i + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
            else if (e.key === "Enter") { e.preventDefault(); const o = list[idx]; if (o) pick(o.value, close); }
          }}
        >
          <div className="flex items-center gap-2 h-[40px] px-3 border-b border-line">
            <MagnifyingGlass size={14} className="text-muted flex-none" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={searchPlaceholder} className="flex-1 bg-transparent outline-none text-[13px] placeholder:text-faint" aria-controls={id} />
          </div>
          <div id={id} role="listbox" className="p-1 max-h-[280px] overflow-y-auto thin-scroll">
            {list.length === 0 && <p className="px-3 py-6 text-[13px] text-muted">{empty}</p>}
            {list.map((o, i) => (
              <button
                key={o.value} type="button" role="option" aria-selected={o.value === value} className="menu-item !h-[36px]" data-active={i === idx || undefined}
                onMouseEnter={() => setIdx(i)} onClick={() => pick(o.value, close)}
              >
                <span className="w-4 flex-none grid place-items-center">{o.value === value && <Check size={13} weight="bold" />}</span>
                <span className="flex-1 min-w-0">
                  <span className="block truncate">{o.label}</span>
                  {o.description && <span className="block truncate text-[12px] text-faint">{o.description}</span>}
                </span>
                {o.meta != null && <span className="mono text-[12px] text-faint">{o.meta}</span>}
              </button>
            ))}
          </div>
          {footer && <div className="border-t border-line p-1">{footer}</div>}
        </div>
      )}
    </Popover>
  );
}

/** Multi-select variant: options toggle and the popover stays open. The trigger lists the picked labels. */
export function MultiCombobox({ values, onChange, options, placeholder = "Select…", label, searchPlaceholder = "Search…", empty = "Nothing matches.", width = 320, invalid, disabled, meta }: {
  values: string[]; onChange: (v: string[]) => void; options: ComboOption[]; placeholder?: string; label: string;
  searchPlaceholder?: string; empty?: ReactNode; width?: number; invalid?: boolean; disabled?: boolean; meta?: ReactNode;
}) {
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const id = useId();
  const picked = values.map((v) => options.find((o) => o.value === v)).filter((o): o is ComboOption => !!o);
  const list = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n ? options.filter((o) => `${o.label} ${o.description ?? ""}`.toLowerCase().includes(n)) : options;
  }, [q, options]);
  useEffect(() => setIdx(0), [q]);
  const toggle = (v: string) => onChange(values.includes(v) ? values.filter((x) => x !== v) : [...values, v]);
  const shown = meta ?? (picked.length === 1 ? picked[0]!.meta : null);
  return (
    <Popover
      width={width}
      trigger={({ open, toggle: t }) => (
        <button
          type="button" className="input flex items-center gap-2 text-left" aria-haspopup="listbox" aria-expanded={open} aria-label={label}
          aria-invalid={invalid || undefined} disabled={disabled} onClick={t} style={{ minWidth: 180 }}
        >
          <span className={`flex-1 truncate ${picked.length ? "text-fg" : "text-faint"}`}>{picked.length ? picked.map((o) => o.label).join(", ") : placeholder}</span>
          {shown != null && <span className="mono text-[12px] text-faint">{shown}</span>}
          <CaretDown size={12} className="text-muted flex-none" />
        </button>
      )}
    >
      {() => (
        <div
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(list.length - 1, i + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
            else if (e.key === "Enter") { e.preventDefault(); const o = list[idx]; if (o) toggle(o.value); }
          }}
        >
          <div className="flex items-center gap-2 h-[40px] px-3 border-b border-line">
            <MagnifyingGlass size={14} className="text-muted flex-none" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={searchPlaceholder} className="flex-1 bg-transparent outline-none text-[13px] placeholder:text-faint" aria-controls={id} />
          </div>
          <div id={id} role="listbox" aria-multiselectable="true" className="p-1 max-h-[280px] overflow-y-auto thin-scroll">
            {list.length === 0 && <p className="px-3 py-6 text-[13px] text-muted">{empty}</p>}
            {list.map((o, i) => {
              const on = values.includes(o.value);
              return (
                <button
                  key={o.value} type="button" role="option" aria-selected={on} className="menu-item !h-[36px]" data-active={i === idx || undefined}
                  onMouseEnter={() => setIdx(i)} onClick={() => toggle(o.value)}
                >
                  <span className={`w-4 h-4 flex-none grid place-items-center rounded-[4px] border ${on ? "bg-accent border-accent text-accent-ink" : "border-line-strong"}`}>{on && <Check size={11} weight="bold" />}</span>
                  <span className="flex-1 min-w-0"><span className="block truncate">{o.label}</span></span>
                  {o.meta != null && <span className="mono text-[12px] text-faint">{o.meta}</span>}
                </button>
              );
            })}
          </div>
          {values.length > 1 && <p className="border-t border-line px-3 py-2 text-[12px] text-muted">Someone in more than one segment gets it once.</p>}
        </div>
      )}
    </Popover>
  );
}
