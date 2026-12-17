import { useEffect, useRef, useState, type ReactNode } from "react";
import { templatesApi, type Template } from "../../api";
import { GhostRows } from "../../ui";
import { previewDoc } from "./merge";
import { paperHeight } from "../paper";

/* Template thumbnails (lazy, cached) and the editor's email preview. */

const cache = new Map<string, Promise<Template>>();

/** Fetch a template's detail once per session (thumbnails + variable counts share it). */
export function loadTemplate(id: string, version = ""): Promise<Template> {
  const key = `${id}:${version}`;
  if (!cache.has(key)) {
    const p = templatesApi.get(id);
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return cache.get(key)!;
}

/** Mounts when scrolled into view. */
export function useVisible<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [vis, setVis] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || vis) return;
    if (typeof IntersectionObserver === "undefined") { setVis(true); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setVis(true); io.disconnect(); } }, { rootMargin: "120px" });
    io.observe(el);
    return () => io.disconnect();
  }, [vis]);
  return [ref, vis];
}

export function useTemplateDetail(id: string, enabled: boolean, version?: string) {
  const [t, setT] = useState<Template | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    loadTemplate(id, version).then((d) => { if (alive) setT(d); }).catch(() => {});
    return () => { alive = false; };
  }, [id, enabled, version]);
  return t;
}

/** 64×44 white thumbnail: a 600px render scaled down. A --ghost block while loading. */
export function TemplateThumb({ id, updatedAt }: { id: string; updatedAt?: string }) {
  const [ref, vis] = useVisible<HTMLSpanElement>();
  const t = useTemplateDetail(id, vis, updatedAt);
  const W = 64, H = 44, RW = 600;
  const k = W / RW;
  return (
    <span ref={ref} className="relative block overflow-hidden rounded-[4px] flex-none" style={{ width: W, height: H, background: t ? "#fff" : "var(--ghost)", opacity: t ? 1 : 0.4 }} aria-hidden>
      {t && (
        <iframe
          title="" tabIndex={-1} sandbox="" srcDoc={previewDoc(t.html ?? "", "light")}
          style={{ width: RW, height: H / k, transform: `scale(${k})`, transformOrigin: "0 0", border: 0, pointerEvents: "none", background: "#fff" }}
        />
      )}
    </span>
  );
}

/** Variables count cell (from the same cached detail). */
export function VariableCount({ id, updatedAt }: { id: string; updatedAt?: string }) {
  const [ref, vis] = useVisible<HTMLSpanElement>();
  const t = useTemplateDetail(id, vis, updatedAt);
  return <span ref={ref} className="mono text-[12.5px] text-fg-2">{t ? (t.variables?.length ?? 0) : <span className="text-faint">·</span>}</span>;
}

/**
 * The email as it will render. No canvas behind it (rule 7): the white paper sits on the page.
 * Desktop: 100% (max 680), radius 8. Mobile: 375×720, radius 24, 1px --line-strong outline.
 */
export function EmailPreview({ html, device, mode, invert, empty }: { html: string; device: "desktop" | "mobile"; mode: "light" | "dark"; invert?: boolean; empty?: ReactNode }) {
  const [h, setH] = useState(240);
  const ref = useRef<HTMLIFrameElement>(null);
  const doc = previewDoc(html, mode, invert);
  const fit = () => {
    try {
      const d = ref.current?.contentDocument;
      if (d?.body) setH(paperHeight(d, 160, 2400));
    } catch { /* cross-origin: keep default */ }
  };
  if (!html.trim()) {
    return (
      <div className="pt-6">
        <GhostRows />
        <p className="text-[13px] text-muted px-4">{empty ?? "Nothing to preview yet. Paste HTML on the left."}</p>
      </div>
    );
  }
  if (device === "mobile") {
    return (
      <div className="pt-6 flex justify-center">
        <iframe
          ref={ref} title="Mobile preview" sandbox="allow-same-origin" srcDoc={doc} onLoad={fit}
          className="block"
          style={{ width: 375, maxWidth: "100%", height: 720, borderRadius: 24, border: "1px solid var(--line-strong)", background: mode === "dark" ? "#121212" : "#fff" }}
        />
      </div>
    );
  }
  return (
    <div className="pt-6">
      <iframe
        ref={ref} title="Desktop preview" sandbox="allow-same-origin" srcDoc={doc} onLoad={fit}
        className="block w-full"
        style={{ maxWidth: 680, height: h, borderRadius: 8, border: 0, background: mode === "dark" ? "#121212" : "#fff" }}
      />
    </div>
  );
}
