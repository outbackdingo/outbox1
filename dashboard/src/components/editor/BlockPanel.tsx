/* Eager (no Tiptap) controls the composer renders in its left column:
   - EmailStylesFields: global styles as a label-left row list (like the Envelope section).
   - BlockAttributes: the attribute strip for the selected button / image / spacer / columns / divider / HTML / footer.
   EmailEditor also renders BlockAttributes in a small popover when no host strip is used. */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  ArrowsVertical, Columns as ColumnsIcon, CursorClick, EnvelopeSimple, FileHtml, Image as ImageIcon, Minus, TextAlignCenter, TextAlignLeft, TextAlignRight, Trash,
} from "@phosphor-icons/react";
import { Segmented } from "../Tabs";
import { Toggle } from "../Form";
import { DEFAULT_STYLES, LIMITS, PALETTE, clamp, lightness, normHex } from "./styles";
import { safeHref, safeSrc } from "./doc";
import { UploadBar, UploadButton, useImageUpload } from "./ImageUpload";
import { imageAttrsFor } from "./upload";
import type { Align, ButtonAttrs, ColumnRatio, EmailFont, EmailStyles, ImageAttrs, SelectedBlock } from "./types";
import "./fields.css";

/* ---------- primitives ---------- */

function Row({ label, children, htmlFor, align = "center" }: { label: ReactNode; children: ReactNode; htmlFor?: string; align?: "center" | "start" }) {
  return (
    <div className="oxf-row" data-align={align}>
      <label className="oxf-label" htmlFor={htmlFor}>{label}</label>
      <div className="oxf-control">{children}</div>
    </div>
  );
}

/** Text input that commits on blur / Enter, so the editor gets one transaction per edit, not per keystroke. */
function CommitInput({ value, onCommit, placeholder, mono, id, normalize, invalid }: {
  value: string; onCommit: (v: string) => void; placeholder?: string; mono?: boolean; id?: string; normalize?: (v: string) => string; invalid?: (v: string) => string | null;
}) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  // Escape reverts: the blur it triggers must not commit the stale draft from this render's closure.
  const skip = useRef(false);
  useEffect(() => { if (!focused.current) setDraft(value); }, [value]);
  const err = invalid && draft.trim() ? invalid(draft) : null;
  const commit = () => {
    // A rejected value is never stored: the field keeps it with its error until it's fixed or reverted.
    if (invalid && draft.trim() && invalid(draft)) return;
    const v = normalize ? normalize(draft) : draft;
    if (v !== value) onCommit(v);
    setDraft(v);
  };
  return (
    <span className="oxf-input-wrap">
      <input
        id={id} className={`input oxf-input ${mono ? "mono" : ""}`} value={draft} placeholder={placeholder} spellCheck={false} aria-invalid={err ? true : undefined}
        onFocus={() => { focused.current = true; }}
        onBlur={() => { focused.current = false; if (skip.current) { skip.current = false; return; } commit(); }}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); commit(); }
          if (e.key === "Escape") { skip.current = true; setDraft(value); (e.target as HTMLInputElement).blur(); }
        }}
      />
      {err && <span className="oxf-err">{err}</span>}
    </span>
  );
}

/** Swatch + hex input. `value: null` means "inherit" (shown as Default). */
export function ColorField({ value, onChange, inherit, label, allowNull }: {
  value: string | null; onChange: (v: string | null) => void; inherit?: string; label: string; allowNull?: boolean;
}) {
  const id = useId();
  const shown = value ?? inherit ?? "#000000";
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <span className="oxf-color" ref={ref}>
      <button type="button" className="oxf-swatch" aria-label={`${label} colour`} aria-expanded={open} onClick={() => setOpen((v) => !v)} style={{ background: shown }}
        data-dark={lightness(shown) < 0.16 || undefined} />
      <CommitInput id={id} mono value={value ?? ""} placeholder={value === null && inherit ? inherit : "#000000"} normalize={(v) => normHex(v) ?? (v.trim() ? (value ?? "") : "")}
        onCommit={(v) => onChange(v ? v : allowNull ? null : shown)} />
      {allowNull && value !== null && <button type="button" className="oxf-reset" onClick={() => onChange(null)}>Default</button>}
      {open && (
        <span className="oxf-pop pop-in" role="dialog" aria-label={`${label} colour`}>
          <span className="oxf-swatches">
            {PALETTE.map((c) => (
              <button key={c} type="button" className="oxf-chip" data-on={shown === c || undefined} aria-label={c} style={{ background: c }} onClick={() => { onChange(c); setOpen(false); }} />
            ))}
            <label className="oxf-chip oxf-chip-custom" title="Custom colour">
              <input type="color" value={shown} onChange={(e) => onChange(e.target.value)} aria-label="Custom colour" />
            </label>
          </span>
        </span>
      )}
    </span>
  );
}

function Range({ value, min, max, step = 1, onChange, unit = "px", label }: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void; unit?: string; label: string }) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <span className="oxf-range-row">
      <input type="range" className="oxf-range" min={min} max={max} step={step} value={value} aria-label={label} style={{ ["--p" as string]: `${pct}%` }}
        onChange={(e) => onChange(Number(e.target.value))} />
      <span className="mono oxf-val">{value}{unit}</span>
    </span>
  );
}

const ALIGN_OPTIONS = [
  { id: "left" as Align, label: <TextAlignLeft size={14} />, title: "Left" },
  { id: "center" as Align, label: <TextAlignCenter size={14} />, title: "Center" },
  { id: "right" as Align, label: <TextAlignRight size={14} />, title: "Right" },
];

const hrefError = (v: string) => (safeHref(v) === "#" && v.trim() !== "#" ? "Use https://, mailto:, tel: or a merge tag." : null);
const normalizeHref = (v: string) => {
  const t = v.trim();
  if (!t) return "";
  const s = safeHref(t);
  return s === "#" && t !== "#" ? t : s;
};

/* ---------- styles ---------- */

/** Global email styles as a row list. Call emailHtmlFromDoc again after applying the new styles. */
export function EmailStylesFields({ value, onChange, disabled }: { value: EmailStyles; onChange: (v: EmailStyles) => void; disabled?: boolean }) {
  const set = <K extends keyof EmailStyles>(k: K, v: EmailStyles[K]) => onChange({ ...value, [k]: v });
  const changed = (Object.keys(DEFAULT_STYLES) as (keyof EmailStyles)[]).some((k) => DEFAULT_STYLES[k] !== value[k]);
  return (
    <div className="oxf" aria-disabled={disabled || undefined}>
      <Row label="Background"><ColorField label="Background" value={value.background} onChange={(v) => set("background", v ?? DEFAULT_STYLES.background)} /></Row>
      <Row label="Paper"><ColorField label="Paper" value={value.paper} onChange={(v) => set("paper", v ?? DEFAULT_STYLES.paper)} /></Row>
      <Row label="Text"><ColorField label="Text" value={value.text} onChange={(v) => set("text", v ?? DEFAULT_STYLES.text)} /></Row>
      <Row label="Links"><ColorField label="Link" value={value.link} onChange={(v) => set("link", v ?? DEFAULT_STYLES.link)} /></Row>
      <Row label="Button fill"><ColorField label="Button fill" value={value.buttonBg} onChange={(v) => set("buttonBg", v ?? DEFAULT_STYLES.buttonBg)} /></Row>
      <Row label="Button text"><ColorField label="Button text" value={value.buttonText} onChange={(v) => set("buttonText", v ?? DEFAULT_STYLES.buttonText)} /></Row>
      <Row label="Corners"><Range label="Button corner radius" value={value.radius} min={LIMITS.radius[0]} max={LIMITS.radius[1]} onChange={(v) => set("radius", v)} /></Row>
      <Row label="Font">
        <Segmented<EmailFont> label="Font" value={value.font} onChange={(v) => set("font", v)}
          options={[{ id: "sans", label: "Sans" }, { id: "serif", label: "Serif" }, { id: "mono", label: "Mono" }]} />
      </Row>
      <Row label="Width"><Range label="Paper width" value={value.width} min={LIMITS.width[0]} max={LIMITS.width[1]} step={10} onChange={(v) => set("width", v)} /></Row>
      <Row label="Padding"><Range label="Paper padding" value={value.padding} min={LIMITS.padding[0]} max={LIMITS.padding[1]} step={4} onChange={(v) => set("padding", v)} /></Row>
      {changed && (
        <div className="oxf-foot">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange({ ...DEFAULT_STYLES })}>Reset to defaults</button>
        </div>
      )}
    </div>
  );
}

/* ---------- block attributes ---------- */

const BLOCK_META: Record<SelectedBlock["type"], { title: string; icon: ReactNode }> = {
  button: { title: "Button", icon: <CursorClick size={14} /> },
  image: { title: "Image", icon: <ImageIcon size={14} /> },
  spacer: { title: "Spacer", icon: <ArrowsVertical size={14} /> },
  columns: { title: "Columns", icon: <ColumnsIcon size={14} /> },
  horizontalRule: { title: "Divider", icon: <Minus size={14} /> },
  htmlBlock: { title: "HTML block", icon: <FileHtml size={14} /> },
  unsubscribe: { title: "Unsubscribe footer", icon: <EnvelopeSimple size={14} /> },
};

export interface BlockAttributesProps {
  block: SelectedBlock | null;
  /** Doc styles, for showing inherited button colours. */
  styles: EmailStyles;
  onChange: (attrs: Record<string, unknown>) => void;
  onRemove?: () => void;
  readOnly?: boolean;
  /** Hide the title row. */
  bare?: boolean;
  /** Extra buttons at the end of the title row (the inline popover adds a close button). */
  actions?: ReactNode;
}

/** Attribute strip for the selected block. Renders nothing for text blocks (null). */
export function BlockAttributes({ block, styles, onChange, onRemove, readOnly, bare, actions }: BlockAttributesProps) {
  if (!block) return null;
  const meta = BLOCK_META[block.type];
  return (
    <div className="oxf oxf-block" aria-disabled={readOnly || undefined} data-type={block.type}>
      {!bare && (
        <div className="oxf-head">
          <span className="oxf-head-title">{meta.icon}{meta.title}</span>
          <span className="oxf-head-actions">
            {onRemove && !readOnly && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={onRemove}><Trash size={13} /> Remove</button>
            )}
            {actions}
          </span>
        </div>
      )}
      <BlockFields key={`${block.type}:${block.pos}`} block={block} styles={styles} onChange={onChange} />
    </div>
  );
}

/** Replace the selected image with an uploaded one (file picker; drag and drop and paste work on the image block itself). */
function ReplaceImage({ onPick, contentWidth }: { onPick: (attrs: Record<string, unknown>) => void; contentWidth: number }) {
  const up = useImageUpload((asset) => onPick(imageAttrsFor(asset, contentWidth)));
  return (
    <span className="oxf-upload">
      {up.pct !== null ? (
        <span className="oxf-upload-busy"><span className="mono">{Math.round(up.pct * 100)}%</span><UploadBar pct={up.pct} /></span>
      ) : (
        <UploadButton className="btn btn-sm" onFiles={(f) => void up.run(f[0]!)}>Upload image</UploadButton>
      )}
      {up.error && <span className="oxf-upload-err" role="alert">{up.error}</span>}
    </span>
  );
}

function BlockFields({ block, styles, onChange }: { block: SelectedBlock; styles: EmailStyles; onChange: (a: Record<string, unknown>) => void }) {
  switch (block.type) {
    case "button": {
      const a: ButtonAttrs = block.attrs;
      return (
        <>
          <Row label="Link"><CommitInput mono value={a.href ?? ""} placeholder="https://" normalize={normalizeHref} invalid={hrefError} onCommit={(href) => onChange({ href })} /></Row>
          <Row label="Align"><Segmented<Align> label="Button alignment" value={a.align ?? "left"} onChange={(align) => onChange({ align })} options={ALIGN_OPTIONS} /></Row>
          <Row label="Full width"><Toggle label="Full width" checked={!!a.fullWidth} onChange={(fullWidth) => onChange({ fullWidth })} /></Row>
          <Row label="Fill"><ColorField label="Button fill" value={a.bg ?? null} inherit={styles.buttonBg} allowNull onChange={(bg) => onChange({ bg })} /></Row>
          <Row label="Text"><ColorField label="Button text" value={a.color ?? null} inherit={styles.buttonText} allowNull onChange={(color) => onChange({ color })} /></Row>
        </>
      );
    }
    case "image": {
      const a: ImageAttrs = block.attrs;
      const max = styles.width - styles.padding * 2;
      return (
        <>
          <Row label="Upload"><ReplaceImage onPick={(attrs) => onChange(attrs)} contentWidth={max} /></Row>
          <Row label="Image URL">
            <CommitInput mono value={a.src ?? ""} placeholder="https://…/image.png" invalid={(v) => (safeSrc(v) ? null : "Use an https:// image URL.")}
              normalize={(v) => safeSrc(v) || v.trim()} onCommit={(src) => { if (!src || safeSrc(src)) onChange({ src }); }} />
          </Row>
          <Row label="Alt text"><CommitInput value={a.alt ?? ""} placeholder="Describe the image" onCommit={(alt) => onChange({ alt })} /></Row>
          <Row label="Width">
            <span className="oxf-pair">
              {a.widthUnit === "px" ? (
                <Range label="Image width" value={clamp(Number(a.width) || max, 16, max)} min={16} max={max} step={4} onChange={(width) => onChange({ width })} />
              ) : (
                <Range label="Image width" value={clamp(Number(a.width) || 100, 10, 100)} min={10} max={100} step={5} unit="%" onChange={(width) => onChange({ width })} />
              )}
              <Segmented<"%" | "px"> label="Width unit" value={a.widthUnit ?? "%"} options={[{ id: "%", label: "%" }, { id: "px", label: "px" }]}
                onChange={(u) => onChange(u === "px" ? { widthUnit: "px", width: Math.round((max * clamp(Number(a.width) || 100, 10, 100)) / 100) } : { widthUnit: "%", width: clamp(Math.round(((Number(a.width) || max) / max) * 100), 10, 100) })} />
            </span>
          </Row>
          <Row label="Align"><Segmented<Align> label="Image alignment" value={a.align ?? "center"} onChange={(align) => onChange({ align })} options={ALIGN_OPTIONS} /></Row>
          <Row label="Link"><CommitInput mono value={a.href ?? ""} placeholder="Optional https://" normalize={normalizeHref} invalid={hrefError} onCommit={(href) => onChange({ href })} /></Row>
        </>
      );
    }
    case "spacer":
      return <Row label="Height"><Range label="Spacer height" value={clamp(Number(block.attrs.height) || 24, 8, 64)} min={8} max={64} step={4} onChange={(height) => onChange({ height })} /></Row>;
    case "columns":
      return (
        <Row label="Layout">
          <Segmented<ColumnRatio> label="Column ratio" value={block.attrs.ratio ?? "50/50"} onChange={(ratio) => onChange({ ratio })}
            options={[{ id: "50/50", label: "1 : 1" }, { id: "33/67", label: "1 : 2" }, { id: "67/33", label: "2 : 1" }]} />
          <span className="oxf-note">Stacks into one column on phones.</span>
        </Row>
      );
    case "unsubscribe":
      return (
        <>
          <Row label="Link text"><CommitInput value={block.attrs.linkText ?? "Unsubscribe"} onCommit={(linkText) => onChange({ linkText: linkText.trim() || "Unsubscribe" })} /></Row>
          <p className="oxf-note oxf-note-row">The link goes to your one-click unsubscribe page. Edit the sentence in the canvas.</p>
        </>
      );
    case "htmlBlock":
      return <p className="oxf-note oxf-note-row">Sent exactly as written, with no escaping. Edit it in the canvas.</p>;
    case "horizontalRule":
      return <p className="oxf-note oxf-note-row">A 1px rule in a tone of your text colour.</p>;
  }
}
