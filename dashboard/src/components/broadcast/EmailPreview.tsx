import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Segmented, Toggle } from "../../ui";
import { renderPreview, themeHtml, type MergeVars } from "./content";
import { paperHeight } from "../paper";

/* Email preview (DESIGN_SPEC §5.5.2). No canvas surface: the white paper sits directly on the page
   background. Desktop: width 100% (max 680), radius 8, no border. Mobile: 375×720, radius 24, a 1px
   --line-strong outline (the device frame is the only outline). Links disabled; the unsubscribe URL
   renders as #unsubscribe-preview; the hidden preheader and the auto footer are included. */

export type Device = "desktop" | "mobile";
export type Theme = "light" | "dark";

export interface PreviewInput {
  html: string;
  subject: string;
  previewText: string | null;
  text?: string | null;
  vars: Partial<MergeVars>;
  postalAddress?: string | null;
}

export function usePreview(input: PreviewInput) {
  return useMemo(
    () => renderPreview(input.html, input.vars, { subject: input.subject, previewText: input.previewText, text: input.text, postalAddress: input.postalAddress }),
    [input.html, input.subject, input.previewText, input.text, input.vars, input.postalAddress],
  );
}

/** The paper itself. `html` is already merge-rendered (renderPreview output). */
export function PreviewFrame({ html, device = "desktop", theme = "light", invert = false, title = "Email preview" }: {
  html: string; device?: Device; theme?: Theme; invert?: boolean; title?: string;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [h, setH] = useState(240);
  const doc = useMemo(() => themeHtml(html, theme, invert), [html, theme, invert]);

  const ro = useRef<ResizeObserver | null>(null);
  useEffect(() => () => ro.current?.disconnect(), []);
  const onLoad = () => {
    const el = ref.current;
    if (!el || device !== "desktop") return;
    const measure = () => {
      const d = el.contentDocument;
      if (!d?.body) return;
      setH(paperHeight(d));
    };
    measure();
    try {
      ro.current?.disconnect();
      ro.current = new ResizeObserver(measure);
      if (el.contentDocument?.body) ro.current.observe(el.contentDocument.body);
    } catch { /* not same-origin */ }
  };

  if (device === "mobile") {
    return (
      <div className="flex justify-center">
        <div style={{ width: 375, maxWidth: "100%", height: 720, borderRadius: 24, boxShadow: "0 0 0 1px var(--line-strong)", overflow: "hidden", background: theme === "dark" ? "#121212" : "#ffffff" }}>
          <iframe title={title} sandbox="allow-same-origin" srcDoc={doc} className="block w-full h-full border-0" />
        </div>
      </div>
    );
  }
  return (
    <div className="w-full" style={{ maxWidth: 680 }}>
      <iframe
        ref={ref} title={title} sandbox="allow-same-origin" srcDoc={doc} onLoad={onLoad}
        className="block w-full border-0"
        style={{ height: h, borderRadius: 8, background: theme === "dark" ? "#121212" : "#ffffff" }}
      />
    </div>
  );
}

/** Desktop/Mobile + Light/Dark switches (+ forced inversion when dark). */
export function PreviewControls({ device, setDevice, theme, setTheme, invert, setInvert, children }: {
  device: Device; setDevice: (d: Device) => void; theme: Theme; setTheme: (t: Theme) => void; invert: boolean; setInvert: (v: boolean) => void; children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Segmented label="Device" value={device} onChange={setDevice} options={[{ id: "desktop", label: "Desktop" }, { id: "mobile", label: "Mobile" }]} />
      <Segmented label="Theme" value={theme} onChange={setTheme} options={[{ id: "light", label: "Light" }, { id: "dark", label: "Dark" }]} />
      {theme === "dark" && (
        <label className="inline-flex items-center gap-2 text-[12px] text-muted ml-1">
          <Toggle checked={invert} onChange={setInvert} label="Simulate forced inversion (Gmail app)" />
          Forced inversion
        </label>
      )}
      {children}
    </div>
  );
}

/** Inbox-row mimic above the paper: subject 13/600 + preview text muted. */
export function InboxLine({ subject, previewText, from }: { subject: string; previewText?: string | null; from?: string }) {
  return (
    <div className="min-w-0">
      {from && <div className="text-[12px] text-faint truncate">{from}</div>}
      <div className="text-[13px] font-semibold text-fg truncate">{subject || <span className="text-faint font-normal">No subject</span>}</div>
      {previewText ? <div className="text-[12.5px] text-muted truncate">{previewText}</div> : null}
    </div>
  );
}

/** The 3 ghost rows + one sentence: nothing to preview yet. */
export function PreviewEmpty() {
  return (
    <div className="pt-2" aria-label="Nothing to preview">
      {[0, 1, 2].map((r) => (
        <div key={r} className="flex items-center gap-4 h-[44px] border-b border-line" style={{ opacity: 1 - r * 0.25 }}>
          <span className="ghost-bar" style={{ width: 180 - r * 30 }} />
          <span className="flex-1" />
          <span className="ghost-bar" style={{ width: 64 }} />
        </div>
      ))}
      <p className="text-[13px] text-muted mt-4">Nothing to preview yet. Paste HTML or pick a template.</p>
    </div>
  );
}
