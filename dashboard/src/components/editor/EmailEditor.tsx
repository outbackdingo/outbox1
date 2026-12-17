/* The visual email editor (lazy chunk: everything Tiptap lives behind this file). See index.ts for the API. */
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { Extension, type Editor } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import { Fragment, Slice, type Node as PMNode, type Schema } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import { Placeholder } from "@tiptap/extensions";
import { TextStyle, Color } from "@tiptap/extension-text-style";
import TextAlign from "@tiptap/extension-text-align";
import { WarningCircle, X } from "@phosphor-icons/react";
import { EMAIL_NODES } from "./extensions/nodes";
import { createSlashCommand, createVariableSuggest } from "./extensions/suggest";
import type { VariableItem } from "./extensions/suggest";
import { createEmailKeymap } from "./extensions/keymap";
import {
  currentBlockPos, findUnsubscribe, insertBlock, insertUnsubscribe, removeBlock, selectBlock, selectedBlockFrom, updateBlockAttributes,
} from "./commands";
import { emailHtmlFromDoc } from "./serialize";
import { isDocEmpty, sanitizeFallback, sanitizeKey } from "./doc";
import { FONT_STACKS, UNDERLINE, lightness, mix, normalizeStyles, tones } from "./styles";
import { STARTERS } from "./starters";
import { closedSuggest, createStore, EditorEnvContext, type EditorEnv, type UiState } from "./store";
import type { SlashItem } from "./items";
import { SlashMenu, VariableMenu } from "./SlashMenu";
import { BubbleToolbar } from "./BubbleToolbar";
import { BlockHandle } from "./BlockHandle";
import { VariablePopover } from "./VariablePopover";
import { BlockAttributes } from "./BlockPanel";
import { UploadBar } from "./ImageUpload";
import { imageAttrsFor, imageFilesFrom, uploadImage } from "./upload";
import type { EmailEditorHandle, EmailEditorProps } from "./api";
import type { EmailDoc, SelectedBlock } from "./types";
import "./editor.css";

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Outlines the block whose settings are showing (button, image, columns…). */
const ActiveBlock = Extension.create({
  name: "oxActiveBlock",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("oxActiveBlock"),
        props: {
          decorations: (state) => {
            const b = selectedBlockFrom(state);
            if (!b) return null;
            const node = state.doc.nodeAt(b.pos);
            if (!node) return null;
            return DecorationSet.create(state.doc, [Decoration.node(b.pos, b.pos + node.nodeSize, { class: "ox-active" })]);
          },
        },
      }),
    ];
  },
});

/**
 * Caret at the start of the first paragraph or heading, without scrolling. Used when a doc is loaded or a starter
 * is applied: a fresh doc must never open with an atom (image, footer) selected and its settings showing.
 */
function caretAtStart(e: Editor, force = false) {
  const { state, view } = e;
  if (!force && !(state.selection instanceof NodeSelection)) return;
  let at: number | null = null;
  state.doc.descendants((n, pos) => {
    if (at !== null) return false;
    if (n.type.name === "paragraph" || n.type.name === "heading") { at = pos + 1; return false; }
    return n.type.name === "columns" || n.type.name === "column" || n.type.name === "blockquote";
  });
  const sel = at !== null ? TextSelection.create(state.doc, at) : Selection.findFrom(state.doc.resolve(0), 1, true);
  if (!sel) return;
  view.dispatch(state.tr.setSelection(sel).setMeta("addToHistory", false));
}

/* ---------- paste fitting ---------- */

const COLUMN_BLOCKS = new Set(["paragraph", "heading", "bulletList", "orderedList", "image", "button", "spacer", "horizontalRule"]);

/** Blocks a column can't hold (quotes, code, nested columns, HTML blocks) become paragraphs so the paste stays inside
 *  the column instead of splitting the columns block in two. */
function flattenForColumn(frag: Fragment, schema: Schema): PMNode[] {
  const out: PMNode[] = [];
  const para = schema.nodes.paragraph!;
  frag.forEach((n) => {
    if (COLUMN_BLOCKS.has(n.type.name)) out.push(n);
    else if (n.type.name === "codeBlock") {
      for (const line of n.textContent.split("\n")) out.push(para.create(null, line ? schema.text(line) : null));
    } else if (n.isTextblock) out.push(para.create(null, n.content));
    else if (n.isBlock && n.childCount) out.push(...flattenForColumn(n.content, schema));
  });
  return out;
}

function fitSliceToColumn(slice: Slice, schema: Schema): Slice {
  let bad = false;
  slice.content.forEach((n) => { if (n.isBlock && !COLUMN_BLOCKS.has(n.type.name)) bad = true; });
  if (!bad) return slice;
  const nodes = flattenForColumn(slice.content, schema);
  if (!nodes.length) return Slice.empty;
  const keptFirst = nodes[0] === slice.content.firstChild;
  const keptLast = nodes[nodes.length - 1] === slice.content.lastChild;
  const openStart = keptFirst ? slice.openStart : nodes[0]!.isTextblock && slice.openStart > 0 ? 1 : 0;
  const openEnd = keptLast ? slice.openEnd : nodes[nodes.length - 1]!.isTextblock && slice.openEnd > 0 ? 1 : 0;
  return new Slice(Fragment.fromArray(nodes), openStart, openEnd);
}

/** Pasted tables (web pages, other emails): each row becomes a paragraph with its cells separated by " · ",
 *  instead of every cell's text running together. Innermost tables first, so layout tables unwrap cleanly. */
function flattenTables(html: string): string {
  if (!/<table/i.test(html) || typeof DOMParser === "undefined") return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const tables = Array.from(doc.querySelectorAll("table")).reverse();
  for (const table of tables) {
    const frag = doc.createDocumentFragment();
    for (const row of Array.from(table.rows)) {
      const cells = Array.from(row.cells).filter((c) => c.textContent?.trim() || c.querySelector("img"));
      if (!cells.length) continue;
      const block = cells.some((c) => c.querySelector("p,div,h1,h2,h3,h4,h5,h6,ul,ol,blockquote,pre"));
      if (cells.length === 1 || block) {
        for (const c of cells) { const d = doc.createElement("div"); d.innerHTML = c.innerHTML; frag.appendChild(d); }
      } else {
        const p = doc.createElement("p");
        p.innerHTML = cells.map((c) => c.innerHTML.trim()).join(" · ");
        frag.appendChild(p);
      }
    }
    table.replaceWith(frag);
  }
  return doc.body.innerHTML;
}

const isModK = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k";

export default function EmailEditor(props: EmailEditorProps) {
  const { value, onChange, propertyKeys, readOnly = false, previewVars, className = "", ref, onSelectedBlockChange, autoFocus } = props;
  const attributesMode = props.attributes ?? (onSelectedBlockChange ? "external" : "inline");
  const styles = useMemo(() => normalizeStyles(value.styles), [value.styles]);
  const stores = useMemo(() => ({
    slash: createStore(closedSuggest<SlashItem>()),
    vars: createStore(closedSuggest<VariableItem>()),
    ui: createStore<UiState>({ variableEdit: null, linkEdit: false }),
  }), []);
  const keysRef = useRef(propertyKeys);
  keysRef.current = propertyKeys;
  const latest = useRef({ value, onChange, onSelectedBlockChange });
  latest.current = { value, onChange, onSelectedBlockChange };
  const lastJson = useRef(JSON.stringify(value.content));
  const [selected, setSelected] = useState<SelectedBlock | null>(null);
  const selectedRef = useRef<SelectedBlock | null>(null);
  const [empty, setEmpty] = useState(() => isDocEmpty(value));
  // The stored doc doesn't fit the schema (an API client wrote it): open read-only so a keystroke can't replace
  // the saved HTML with the half-empty doc Tiptap fell back to.
  const [contentError, setContentError] = useState(false);
  const locked = readOnly || contentError;
  const canvas = useRef<HTMLDivElement>(null);
  // Images pasted or dropped into the text: uploaded here, then inserted as an image block where they landed.
  const [uploads, setUploads] = useState<{ id: number; name: string; pct: number }[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  useEffect(() => {
    if (!uploadError) return;
    const t = setTimeout(() => setUploadError(null), 8000);
    return () => clearTimeout(t);
  }, [uploadError]);
  const insertImages = useRef<(files: File[], pos: number | null) => void>(() => {});

  const extensions = useMemo(() => [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      trailingNode: false,
      link: { openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: "https", HTMLAttributes: { rel: null, target: null, class: null } },
      dropcursor: { color: "#ff8f3f", width: 2 },
    }),
    TextStyle,
    Color,
    TextAlign.configure({ types: ["heading", "paragraph"], alignments: ["left", "center", "right"] }),
    Placeholder.configure({
      includeChildren: true,
      showOnlyCurrent: true,
      // Context-specific wording (first line, list item, quote, column) lives in editor.css: the placeholder
      // callback runs mid-dispatch, before editor.state points at the new doc.
      placeholder: ({ node }) => (node.type.name === "heading" ? `Heading ${node.attrs.level}` : node.type.name === "paragraph" ? "Type / for blocks" : ""),
    }),
    ...EMAIL_NODES,
    createSlashCommand(stores.slash),
    createVariableSuggest(stores.vars, keysRef, stores.ui),
    createEmailKeymap(stores.ui),
    ActiveBlock,
  ], [stores]);

  const emit = (e: Editor) => {
    const json = e.getJSON();
    lastJson.current = JSON.stringify(json);
    setEmpty(isDocEmpty(json));
    const doc: EmailDoc = { version: 1, styles: latest.current.value.styles, content: json };
    latest.current.onChange(doc, emailHtmlFromDoc(doc));
  };

  const report = (e: Editor) => {
    const b = selectedBlockFrom(e.state);
    if (sameJson(b, selectedRef.current)) return;
    selectedRef.current = b;
    setSelected(b);
    latest.current.onSelectedBlockChange?.(b);
  };

  const editor = useEditor({
    extensions,
    content: value.content,
    editable: !readOnly,
    autofocus: autoFocus ? "end" : false,
    shouldRerenderOnTransaction: false,
    enableContentCheck: true,
    onContentError: ({ editor: e }) => { e.setEditable(false, false); queueMicrotask(() => setContentError(true)); },
    editorProps: {
      attributes: { class: "ox-prose", "aria-label": "Email body", "aria-multiline": "true", role: "textbox" },
      handleKeyDown: (view, event) => {
        // ⌘K on a text selection edits the link: keep it from also reaching the app's command palette.
        if (isModK(event)) {
          const { selection, storedMarks, schema } = view.state;
          const onLink = !!schema.marks.link?.isInSet(storedMarks ?? selection.$from.marks());
          if ((selection instanceof TextSelection && !selection.empty) || onLink) event.stopPropagation();
        }
        return false;
      },
      // A selected block (spacer, image, HTML, button, columns…) is never replaced by typing: the text starts a
      // new paragraph right below it. Delete/Backspace still remove the block.
      handleTextInput: (view, _from, _to, text) => {
        const sel = view.state.selection;
        if (!(sel instanceof NodeSelection) || !sel.node.isBlock) return false;
        const $after = view.state.doc.resolve(sel.to);
        const para = view.state.schema.nodes.paragraph!;
        if (!$after.parent.canReplaceWith($after.index(), $after.index(), para)) return false;
        const tr = view.state.tr.insert(sel.to, para.create(null, view.state.schema.text(text)));
        tr.setSelection(TextSelection.create(tr.doc, sel.to + 1 + text.length)).scrollIntoView();
        view.dispatch(tr);
        return true;
      },
      // An image on the clipboard (a screenshot, "Copy image") or dropped from the desktop is uploaded and inserted.
      handlePaste: (view, event) => {
        const files = imageFilesFrom(event.clipboardData, { requireNoText: true });
        if (!files.length || !view.editable) return false;
        event.preventDefault();
        insertImages.current(files, view.state.selection.to);
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        const files = moved ? [] : imageFilesFrom(event.dataTransfer);
        if (!files.length || !view.editable) return false;
        event.preventDefault();
        insertImages.current(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null);
        return true;
      },
      transformPastedHTML: (html) => flattenTables(html),
      transformPasted: (slice, view) => {
        const $from = view.state.selection.$from;
        for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === "column") return fitSliceToColumn(slice, view.state.schema);
        return slice;
      },
    },
    onCreate: ({ editor: e }) => caretAtStart(e),
    onUpdate: ({ editor: e }) => emit(e),
    onTransaction: ({ editor: e }) => report(e),
  }, []);

  insertImages.current = (files, at) => {
    if (!editor || editor.isDestroyed) return;
    setUploadError(null);
    // Several files go in the order given, each after the one before it.
    void (async () => {
      let pos = at;
      for (const file of files) {
        const id = Date.now() + Math.random();
        setUploads((u) => [...u, { id, name: file.name || "image", pct: 0 }]);
        try {
          const asset = await uploadImage(file, (f) => setUploads((u) => u.map((x) => (x.id === id ? { ...x, pct: Math.min(0.98, f) } : x))));
          if (editor.isDestroyed) return;
          const type = editor.state.schema.nodes.image!;
          const $p = editor.state.doc.resolve(Math.min(pos ?? editor.state.selection.to, editor.state.doc.content.size));
          let target = editor.state.doc.content.size;
          for (let d = $p.depth; d >= 1; d--) {
            const idx = $p.indexAfter(d - 1);
            if ($p.node(d - 1).canReplaceWith(idx, idx, type)) { target = $p.after(d); break; }
          }
          const attrs = { alt: "", align: "center", href: "", ...imageAttrsFor(asset, styles.width - styles.padding * 2) };
          editor.chain().insertContentAt(target, { type: "image", attrs }).run();
          pos = target + 1;
        } catch (e) {
          setUploadError(e instanceof Error ? e.message : "Upload failed.");
        } finally {
          setUploads((u) => u.filter((x) => x.id !== id));
        }
      }
    })();
  };

  // External value changes (template picked, import, server copy) without clobbering the cursor on echoes.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const next = JSON.stringify(value.content);
    if (next === lastJson.current) return;
    if (next === JSON.stringify(editor.getJSON())) { lastJson.current = next; return; }
    lastJson.current = next;
    try {
      editor.commands.setContent(value.content, { emitUpdate: false });
    } catch {
      editor.setEditable(false, false);
      setContentError(true);
      return;
    }
    caretAtStart(editor);
    setEmpty(isDocEmpty(value));
    report(editor);
  }, [value.content, editor]);

  useEffect(() => {
    if (editor && !editor.isDestroyed && editor.isEditable === locked) editor.setEditable(!locked, false);
  }, [editor, locked]);

  // Mutating handle methods are no-ops on a read-only editor (the host's buttons may live outside its fieldset).
  const writable = () => (editor && !editor.isDestroyed && editor.isEditable ? editor : null);
  useImperativeHandle(ref, (): EmailEditorHandle => ({
    focus: () => editor?.commands.focus(),
    insertBlock: (t) => { const e = writable(); if (e) insertBlock(e, t); },
    insertVariable: (key, fallback = "") => {
      const k = sanitizeKey(key);
      const e = writable();
      if (!e || !k) return;
      e.chain().focus().insertContent({ type: "variable", attrs: { key: k, fallback: sanitizeFallback(fallback) } }).run();
    },
    insertUnsubscribeFooter: () => { const e = writable(); if (e) insertUnsubscribe(e); },
    hasUnsubscribeFooter: () => !!editor && findUnsubscribe(editor.state.doc) !== null,
    updateBlockAttributes: (attrs, pos) => {
      const p = pos ?? selectedRef.current?.pos;
      const e = writable();
      if (e && typeof p === "number") updateBlockAttributes(e, p, attrs);
    },
    removeBlock: (pos) => {
      const e = writable();
      const p = pos ?? selectedRef.current?.pos ?? (e ? currentBlockPos(e.state) : null);
      if (e && typeof p === "number") removeBlock(e, p);
    },
    selectBlock: (pos) => { if (editor) selectBlock(editor, pos); },
    getSelectedBlock: () => selectedRef.current,
    undo: () => writable()?.chain().focus().undo().run(),
    redo: () => writable()?.chain().focus().redo().run(),
    getDoc: () => ({ version: 1, styles: latest.current.value.styles, content: editor ? editor.getJSON() : latest.current.value.content }),
    getHtml: () => emailHtmlFromDoc({ version: 1, styles: latest.current.value.styles, content: editor ? editor.getJSON() : latest.current.value.content }),
  }), [editor]);

  const env: EditorEnv = useMemo(() => ({
    editor, styles, propertyKeys, previewVars: previewVars ?? {}, readOnly: locked, ui: stores.ui,
  }), [editor, styles, propertyKeys, previewVars, locked, stores.ui]);

  const t = tones(styles);
  const lightBg = lightness(styles.background) > 0.55;
  const paperVars = {
    "--ox-text": styles.text,
    "--ox-link": styles.link,
    "--ox-btn-bg": styles.buttonBg,
    "--ox-btn-fg": styles.buttonText,
    "--ox-radius": `${styles.radius}px`,
    "--ox-muted": t.muted,
    "--ox-rule": t.rule,
    "--ox-quote": t.quoteRule,
    "--ox-code-bg": t.codeBg,
    "--ox-ph": t.placeholder,
    "--ox-paper": styles.paper,
    "--ox-select": mix(styles.paper, "#ff8f3f", 0.32),
    "--ox-deco": UNDERLINE,
    width: styles.width,
    padding: styles.padding,
    background: styles.paper,
    color: styles.text,
    fontFamily: FONT_STACKS[styles.font],
  } as CSSProperties;
  const canvasVars = {
    background: styles.background,
    "--ox-handle": lightBg ? "rgba(17,17,19,0.42)" : "rgba(255,255,255,0.5)",
    "--ox-handle-hover": lightBg ? "rgba(17,17,19,0.07)" : "rgba(255,255,255,0.1)",
    "--ox-handle-strong": lightBg ? "rgba(17,17,19,0.8)" : "rgba(255,255,255,0.9)",
  } as CSSProperties;

  const startWith = (id: string) => {
    if (!editor) return;
    const s = STARTERS.find((x) => x.id === id);
    if (!s) return;
    if (id === "blank") { editor.commands.focus(); return; }
    editor.commands.setContent(s.build().content, { emitUpdate: true });
    // Caret in the headline, nothing selected, no scroll: the first impression is the email, not a settings form.
    caretAtStart(editor, true);
    editor.view.focus();
  };

  // Click under the last block → put the caret in a trailing paragraph (adding one if needed).
  const onCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!editor || locked) return;
    const prose = editor.view.dom;
    if (prose.contains(e.target as Node) || (e.target as HTMLElement).closest("button,input,textarea,select,.ox-menu,.ox-inline-attrs")) return;
    const last = prose.lastElementChild?.getBoundingClientRect();
    if (!last || e.clientY < last.bottom) return;
    e.preventDefault();
    const doc = editor.state.doc;
    const lastNode = doc.lastChild;
    if (lastNode && lastNode.type.name === "paragraph" && lastNode.content.size === 0) editor.chain().focus("end").run();
    else editor.chain().insertContentAt(doc.content.size, { type: "paragraph" }).focus("end").run();
  };

  return (
    <EditorEnvContext.Provider value={env}>
      <div className={`ox-editor ${className}`} data-readonly={locked || undefined}>
        {contentError && (
          <p className="ox-content-error" role="status">
            <WarningCircle size={14} weight="bold" />
            <span>Some blocks in this email don't fit the visual editor, so it opened read-only and the saved HTML stays as it is. To change it, use the HTML tab and edit the HTML by hand.</span>
          </p>
        )}
        {(uploads.length > 0 || uploadError) && (
          <div className="ox-uploads" role="status">
            {uploads.map((u) => (
              <span key={u.id} className="ox-uploads-row"><span className="mono truncate">{u.name}</span><UploadBar pct={u.pct} label={`Uploading ${u.name}`} /></span>
            ))}
            {uploadError && <span className="ox-uploads-err" role="alert">{uploadError}</span>}
          </div>
        )}
        <div ref={canvas} className="ox-canvas" style={canvasVars} onMouseDown={onCanvasMouseDown}>
          <div className="ox-paper" style={paperVars} data-font={styles.font}>
            {empty && !locked && editor && (
              <div className="ox-start" contentEditable={false}>
                <span className="ox-start-label">Start with</span>
                {STARTERS.map((s) => (
                  <button key={s.id} type="button" className="ox-start-chip" title={s.hint} onMouseDown={(e) => e.preventDefault()} onClick={() => startWith(s.id)}>{s.label}</button>
                ))}
              </div>
            )}
            {editor ? <EditorContent editor={editor} /> : <PaperSkeleton />}
          </div>
          {editor && <BlockHandle editor={editor} canvas={canvas} />}
          {editor && attributesMode === "inline" && !locked && (
            <InlineAttributes editor={editor} block={selected} styles={styles} canvas={canvas} />
          )}
        </div>
        {editor && !locked && (
          <>
            <BubbleToolbar editor={editor} ui={stores.ui} />
            <SlashMenu store={stores.slash} />
            <VariableMenu store={stores.vars} previewVars={previewVars ?? {}} />
            <VariablePopover editor={editor} ui={stores.ui} propertyKeys={propertyKeys} />
          </>
        )}
      </div>
    </EditorEnvContext.Provider>
  );
}

function PaperSkeleton() {
  return (
    <div className="ox-skel" aria-label="Loading editor">
      <span style={{ width: "46%", height: 22 }} />
      <span style={{ width: "92%" }} />
      <span style={{ width: "84%" }} />
      <span style={{ width: "61%" }} />
    </div>
  );
}

const INLINE_TYPES = new Set(["button", "image", "spacer", "columns"]);

/** Small attribute popover under the selected block, used when the host doesn't render BlockAttributes itself. */
function InlineAttributes({ editor, block, styles, canvas }: { editor: Editor; block: SelectedBlock | null; styles: EmailDoc["styles"]; canvas: React.RefObject<HTMLDivElement | null> }) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const show = !!block && INLINE_TYPES.has(block.type) && !(block.type === "image" && !block.attrs.src) && dismissed !== block.pos;
  useLayoutEffect(() => {
    if (!show || !block) { setPos(null); return; }
    const place = () => {
      const dom = editor.view.nodeDOM(block.pos);
      const root = canvas.current;
      if (!(dom instanceof HTMLElement) || !root) return;
      const r = dom.getBoundingClientRect();
      const c = root.getBoundingClientRect();
      const paper = root.querySelector<HTMLElement>(".ox-paper")!.getBoundingClientRect();
      setPos({ top: r.bottom - c.top + 8, left: Math.max(8, Math.min(paper.left - c.left + 12, c.width - 348)) });
    };
    place();
    const ro = new ResizeObserver(place);
    if (canvas.current) ro.observe(canvas.current);
    return () => ro.disconnect();
  }, [show, block, editor, canvas]);
  useEffect(() => { if (block && dismissed !== null && block.pos !== dismissed) setDismissed(null); }, [block, dismissed]);
  if (!show || !block || !pos) return null;
  return (
    <div className="ox-inline-attrs ox-menu pop-in" style={{ top: pos.top, left: pos.left }} onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => { if (e.key === "Escape") { setDismissed(block.pos); editor.commands.focus(); } }}>
      <BlockAttributes
        block={block} styles={styles} onChange={(a) => updateBlockAttributes(editor, block.pos, a)} onRemove={() => removeBlock(editor, block.pos)}
        actions={<button type="button" className="ox-inline-close" aria-label="Close settings" title="Close  Esc" onClick={() => { setDismissed(block.pos); editor.commands.focus(); }}><X size={13} /></button>}
      />
    </div>
  );
}
