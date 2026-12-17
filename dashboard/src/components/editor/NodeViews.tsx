/* React node views for the custom blocks. They render inside the white paper, so they use the paper CSS
   variables (--ox-*) set by EmailEditor, never the dark app tokens. */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { ArrowsVertical, ImageSquare, LinkSimple, WarningCircle } from "@phosphor-icons/react";
import { RESERVED_VARIABLES, safeHref, safeSrc } from "./doc";
import { PublicUrlNote, UploadBar, UploadButton, useImageUpload } from "./ImageUpload";
import { imageAttrsFor, imageFilesFrom, isInboxReachable } from "./upload";
import { caretAfter } from "./commands";
import { useEditorEnv } from "./store";
import { clamp } from "./styles";

/* ---------- button ---------- */

export function ButtonView({ node, editor }: NodeViewProps) {
  const { align, bg, color, fullWidth, href } = node.attrs as { align: string; bg: string | null; color: string | null; fullWidth: boolean; href: string };
  const empty = node.content.size === 0;
  return (
    <NodeViewWrapper className="ox-block ox-btn-block" data-align={align}>
      <span className="ox-btn" data-full={fullWidth || undefined} style={{ background: bg ?? "var(--ox-btn-bg)", color: color ?? "var(--ox-btn-fg)" }}>
        <NodeViewContent<"span"> as="span" className="ox-btn-label" />
        {empty && <span className="ox-btn-ph" contentEditable={false}>Button label</span>}
      </span>
      {(!href || (safeHref(href) === "#" && href.trim() !== "#")) && editor.isEditable && (
        <span className="ox-flag" contentEditable={false} title={href ? "This link isn't allowed (use https://, mailto:, tel: or a merge tag), so it sends as #" : "This button has no link yet"}>
          <LinkSimple size={11} weight="bold" /> No link
        </span>
      )}
    </NodeViewWrapper>
  );
}

/* ---------- image ---------- */

export function ImageView({ node, updateAttributes, editor, selected, getPos }: NodeViewProps) {
  const { src: rawSrc, alt, width, widthUnit, align, href } = node.attrs as { src: string; alt: string; width: number; widthUnit: "%" | "px"; align: string; href: string };
  const { styles } = useEditorEnv();
  // Only what the serializer will send is drawn: a data:/relative/cid: source shows the URL field instead.
  const src = safeSrc(rawSrc);
  const unsupported = !!rawSrc && !src;
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setBroken(false), [src]);
  useEffect(() => {
    if (!src && selected && editor.isEditable && editor.isFocused) input.current?.focus();
  }, [src, selected, editor]);

  const commit = (attrs: Record<string, unknown>) => {
    setError(null);
    updateAttributes(attrs);
    // The URL field unmounts with this view: hand the keyboard back to the editor, caret right below the image.
    const pos = typeof getPos === "function" ? getPos() : undefined;
    requestAnimationFrame(() => {
      if (editor.isDestroyed) return;
      if (typeof pos === "number") caretAfter(editor, pos);
      else editor.commands.focus();
    });
  };
  const up = useImageUpload((asset) => commit(imageAttrsFor(asset, styles.width - styles.padding * 2)));

  if (!src) {
    const apply = () => {
      const clean = safeSrc(draft);
      if (!clean) { setError("Use an https:// image URL."); return; }
      commit({ src: clean });
    };
    const takeFiles = (files: File[]) => { const f = files[0]; if (f) void up.run(f); };
    const uploading = up.pct !== null;
    return (
      <NodeViewWrapper className="ox-block ox-img-block" data-align={align}>
        <div
          className="ox-img-empty" data-error={error || up.error ? "" : undefined} data-over={over || undefined}
          onDragOver={(e) => { if (editor.isEditable && Array.from(e.dataTransfer.types).includes("Files")) { e.preventDefault(); e.stopPropagation(); setOver(true); } }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            setOver(false);
            const files = imageFilesFrom(e.dataTransfer);
            if (!editor.isEditable || !files.length) return;
            e.preventDefault(); e.stopPropagation();
            takeFiles(files);
          }}
        >
          <ImageSquare size={22} weight="light" />
          {editor.isEditable ? (
            uploading ? (
              <>
                <span className="ox-img-empty-title ox-truncate mono">{up.name}</span>
                <UploadBar pct={up.pct!} />
                <span className="ox-img-hint mono">{Math.round(up.pct! * 100)}%</span>
              </>
            ) : (
              <>
                <span className="ox-img-empty-title">{alt ? alt : "Image"}</span>
                <span className="ox-img-row">
                  <input
                    ref={input} className="ox-img-input" placeholder="Paste an image URL" value={draft} spellCheck={false}
                    onChange={(e) => { setDraft(e.target.value); setError(null); up.clearError(); }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") { e.preventDefault(); apply(); }
                      if (e.key === "Escape") { e.preventDefault(); editor.commands.focus(); }
                    }}
                    onPaste={(e) => {
                      const files = imageFilesFrom(e.clipboardData, { requireNoText: true });
                      if (files.length) { e.preventDefault(); e.stopPropagation(); takeFiles(files); return; }
                      const text = e.clipboardData.getData("text").trim();
                      if (safeSrc(text)) { e.preventDefault(); setDraft(text); commit({ src: safeSrc(text) }); }
                    }}
                  />
                  <button type="button" className="ox-img-add" onClick={apply} disabled={!draft.trim()}>Add</button>
                </span>
                <span className="ox-img-or">
                  <UploadButton onFiles={takeFiles}>Upload image</UploadButton>
                  <span className="ox-img-hint">or drop or paste one</span>
                </span>
                <span className="ox-img-hint">
                  {up.error ?? error ?? (unsupported ? "That source can't be sent (data:, relative or cid: links). Use a public https:// URL." : "PNG, JPG, GIF or WebP. Large images are resized to 1200 px wide.")}
                </span>
              </>
            )
          ) : (
            <span className="ox-img-empty-title">{unsupported ? "Image source can't be sent" : "Image without a URL"}</span>
          )}
        </div>
      </NodeViewWrapper>
    );
  }

  const w = widthUnit === "px" ? `${Math.max(16, Number(width) || 100)}px` : `${clamp(Number(width) || 100, 10, 100)}%`;
  const local = editor.isEditable && !isInboxReachable(src);
  return (
    <NodeViewWrapper className="ox-block ox-img-block" data-align={align}>
      {broken ? (
        <div className="ox-img-empty" data-error="">
          <WarningCircle size={20} />
          <span className="ox-img-empty-title">This image didn't load</span>
          <span className="ox-img-hint ox-truncate">{src}</span>
        </div>
      ) : (
        <img className="ox-img" src={src} alt={alt} style={{ width: w }} draggable={false} onError={() => setBroken(true)} />
      )}
      {href && <span className="ox-flag ox-flag-img" contentEditable={false} title={href}><LinkSimple size={11} weight="bold" /> Linked</span>}
      {local && !broken && <span contentEditable={false}><PublicUrlNote /></span>}
    </NodeViewWrapper>
  );
}

/* ---------- spacer ---------- */

export function SpacerView({ node, updateAttributes, editor }: NodeViewProps) {
  const h = clamp(Number(node.attrs.height) || 24, 8, 64);
  const drag = useRef<{ y: number; h: number } | null>(null);
  const onDown = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (!editor.isEditable) return;
    e.preventDefault();
    e.stopPropagation();
    drag.current = { y: e.clientY, h };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (!drag.current) return;
    const next = clamp(Math.round((drag.current.h + e.clientY - drag.current.y) / 4) * 4, 8, 64);
    if (next !== node.attrs.height) updateAttributes({ height: next });
  };
  return (
    <NodeViewWrapper className="ox-block ox-spacer" style={{ height: h }}>
      <span className="ox-spacer-label mono" contentEditable={false}><ArrowsVertical size={10} weight="bold" />{h}px</span>
      {editor.isEditable && (
        <span
          className="ox-spacer-grip" contentEditable={false} role="slider" aria-label="Spacer height" aria-valuemin={8} aria-valuemax={64} aria-valuenow={h}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => { drag.current = null; }}
        />
      )}
    </NodeViewWrapper>
  );
}

/* ---------- unsubscribe footer ---------- */

export function UnsubscribeView({ node }: NodeViewProps) {
  const empty = node.content.size === 0;
  return (
    <NodeViewWrapper as="p" className="ox-block ox-unsub">
      <NodeViewContent<"span"> as="span" className="ox-unsub-text" />
      <span contentEditable={false} className="ox-unsub-fixed" title="Links to the one-click unsubscribe page. Orangepost fills it in per recipient.">
        {empty ? "" : " "}<span className="ox-unsub-link">{String(node.attrs.linkText || "Unsubscribe")}</span>
      </span>
    </NodeViewWrapper>
  );
}

/* ---------- HTML block ---------- */

export function HtmlBlockView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const html = String(node.attrs.html ?? "");
  const [editing, setEditing] = useState(!html);
  const area = useRef<HTMLTextAreaElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(48);
  const editable = editor.isEditable;
  useEffect(() => {
    const t = area.current;
    if (!t) return;
    t.style.height = "0px";
    t.style.height = `${Math.max(72, t.scrollHeight)}px`;
  }, [html, editing]);
  useEffect(() => {
    if (editing && selected && editable) area.current?.focus();
  }, [editing, selected, editable]);
  const measure = () => {
    const d = frame.current?.contentDocument;
    if (d?.body) setHeight(Math.max(24, Math.min(1200, d.body.scrollHeight)));
  };
  const srcDoc = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;font:16px/1.6 -apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#1c1c1f;background:transparent}a{pointer-events:none}</style></head><body>${html}</body></html>`;
  return (
    <NodeViewWrapper className="ox-block ox-html" data-editing={editing || undefined}>
      <span className="ox-html-bar" contentEditable={false}>
        <span className="mono">HTML</span>
        <span className="ox-html-note">Sent exactly as written</span>
        {editable && html && (
          <button type="button" className="ox-html-toggle" onClick={() => { setEditing((v) => !v); if (editing) editor.commands.focus(); }}>
            {editing ? "Done" : "Edit"}
          </button>
        )}
      </span>
      {editing && editable ? (
        <textarea
          ref={area} className="ox-html-code mono" value={html} spellCheck={false} placeholder={'<table role="presentation">…</table>'}
          onChange={(e) => updateAttributes({ html: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key === "Enter")) { e.preventDefault(); if (html) setEditing(false); editor.commands.focus(); }
            // Every keystroke is an editor transaction, so the textarea's own undo stack is empty: use the editor's.
            const mod = e.metaKey || e.ctrlKey;
            if (mod && !e.altKey && (e.key.toLowerCase() === "z" || e.key.toLowerCase() === "y")) {
              e.preventDefault();
              const t = e.currentTarget;
              const redo = e.key.toLowerCase() === "y" || e.shiftKey;
              if (redo) editor.commands.redo(); else editor.commands.undo();
              requestAnimationFrame(() => { if (document.activeElement !== t && t.isConnected) t.focus(); });
            }
            if (e.key === "Tab") {
              e.preventDefault();
              const t = e.currentTarget;
              const { selectionStart: s, selectionEnd: en } = t;
              updateAttributes({ html: `${html.slice(0, s)}  ${html.slice(en)}` });
              requestAnimationFrame(() => { t.selectionStart = t.selectionEnd = s + 2; });
            }
          }}
        />
      ) : html ? (
        <iframe ref={frame} title="HTML block" sandbox="allow-same-origin" srcDoc={srcDoc} onLoad={measure} className="ox-html-frame" style={{ height }} />
      ) : (
        <span className="ox-html-empty" contentEditable={false}>Empty HTML block</span>
      )}
    </NodeViewWrapper>
  );
}

/* ---------- variable chip ---------- */

export function VariableView({ node, getPos, editor, selected }: NodeViewProps) {
  const env = useEditorEnv();
  const key = String(node.attrs.key ?? "");
  const fallback = String(node.attrs.fallback ?? "");
  const known = !key || (RESERVED_VARIABLES as readonly string[]).includes(key) || env.propertyKeys.includes(key);
  const sample = key ? env.previewVars[key] : undefined;
  const title = !key
    ? "Pick a contact property"
    : !known
      ? `"${key}" is not a contact property. It renders as ${fallback ? `"${fallback}"` : "is"}.`
      : sample
        ? `${key}: ${sample}${fallback ? ` (falls back to "${fallback}")` : ""}`
        : fallback
          ? `Falls back to "${fallback}" when empty`
          : `${key}, no fallback`;
  const open = (el: HTMLElement) => {
    if (!editor.isEditable) return;
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof pos !== "number") return;
    env.ui.set({ variableEdit: { pos, key, fallback, rect: el.getBoundingClientRect() } });
  };
  return (
    <NodeViewWrapper as="span" className="ox-var" data-unknown={!known || undefined} data-selected={selected || undefined} title={title}
      onMouseDown={(e: React.MouseEvent<HTMLSpanElement>) => { if (editor.isEditable) e.preventDefault(); }}
      onClick={(e: React.MouseEvent<HTMLSpanElement>) => open(e.currentTarget)}
    >
      <span className="ox-var-key">{key || "variable"}</span>
      {fallback && <span className="ox-var-fb">{fallback}</span>}
    </NodeViewWrapper>
  );
}
