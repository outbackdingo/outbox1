/* Selection toolbar: turn into · B I U S code · link · colour · align. Dark chrome, pill-fill active states. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import { AllSelection, TextSelection } from "@tiptap/pm/state";
import { BubbleMenu } from "@tiptap/react/menus";
import { useEditorState } from "@tiptap/react";
import {
  CaretDown, Check, Code, LinkBreak, LinkSimple, TextAlignCenter, TextAlignLeft, TextAlignRight, TextB, TextItalic, TextStrikethrough, TextUnderline,
} from "@phosphor-icons/react";
import { useStore, type Store, type UiState } from "./store";
import { safeHref } from "./doc";
import { PALETTE, UNDERLINE, normHex } from "./styles";

const NO_MARKS = new Set(["codeBlock", "button", "unsubscribe"]);

const BLOCK_TYPES = [
  { id: "p", label: "Text", run: (e: Editor) => e.chain().focus().setParagraph().run(), active: (e: Editor) => e.isActive("paragraph") && !e.isActive("bulletList") && !e.isActive("orderedList") && !e.isActive("blockquote") },
  { id: "h1", label: "Heading 1", run: (e: Editor) => e.chain().focus().setHeading({ level: 1 }).run(), active: (e: Editor) => e.isActive("heading", { level: 1 }) },
  { id: "h2", label: "Heading 2", run: (e: Editor) => e.chain().focus().setHeading({ level: 2 }).run(), active: (e: Editor) => e.isActive("heading", { level: 2 }) },
  { id: "h3", label: "Heading 3", run: (e: Editor) => e.chain().focus().setHeading({ level: 3 }).run(), active: (e: Editor) => e.isActive("heading", { level: 3 }) },
  { id: "ul", label: "Bullet list", run: (e: Editor) => e.chain().focus().toggleBulletList().run(), active: (e: Editor) => e.isActive("bulletList") },
  { id: "ol", label: "Numbered list", run: (e: Editor) => e.chain().focus().toggleOrderedList().run(), active: (e: Editor) => e.isActive("orderedList") },
  { id: "q", label: "Quote", run: (e: Editor) => e.chain().focus().toggleBlockquote().run(), active: (e: Editor) => e.isActive("blockquote") },
];

function Btn({ on, label, kbd, onClick, children, disabled }: { on?: boolean; label: string; kbd?: string; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" className="ox-bb" aria-pressed={on} aria-label={label} title={kbd ? `${label}  ${kbd}` : label} disabled={disabled}
      onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {children}
    </button>
  );
}

export function BubbleToolbar({ editor, ui }: { editor: Editor; ui: Store<UiState> }) {
  const linkEdit = useStore(ui, (s) => s.linkEdit);
  const [panel, setPanel] = useState<null | "color" | "type">(null);
  const st = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      ul: e.isActive(UNDERLINE),
      all: e.state.selection instanceof AllSelection,
      strike: e.isActive("strike"),
      code: e.isActive("code"),
      link: (e.getAttributes("link").href as string | undefined) ?? null,
      color: (e.getAttributes("textStyle").color as string | undefined) ?? null,
      align: e.isActive({ textAlign: "center" }) ? "center" : e.isActive({ textAlign: "right" }) ? "right" : "left",
      alignable: e.isActive("paragraph") || e.isActive("heading"),
      type: BLOCK_TYPES.find((b) => b.active(e))?.label ?? "Text",
    }),
  });

  return (
    <BubbleMenu
      editor={editor}
      className="ox-bubble"
      updateDelay={60}
      shouldShow={({ editor: e, state }) => {
        if (!e.isEditable) return false;
        const sel = state.selection;
        // ⌘A: marks, colour, link and alignment apply across every block
        if (sel instanceof AllSelection) return state.doc.textContent.length > 0;
        if (!(sel instanceof TextSelection) || sel.empty) return ui.get().linkEdit && !sel.empty;
        return !NO_MARKS.has(sel.$from.parent.type.name);
      }}
      options={{ placement: "top", offset: 8, flip: true, shift: { padding: 8 }, onHide: () => { setPanel(null); if (ui.get().linkEdit) ui.set({ linkEdit: false }); } }}
    >
      {linkEdit ? (
        <LinkInput editor={editor} initial={st?.link ?? ""} onDone={() => ui.set({ linkEdit: false })} />
      ) : (
        <div className="ox-bubble-row" role="toolbar" aria-label="Formatting">
          {!st?.all && (
            <>
              <button type="button" className="ox-bb ox-bb-type" aria-expanded={panel === "type"} onMouseDown={(e) => e.preventDefault()} onClick={() => setPanel(panel === "type" ? null : "type")}>
                {st?.type ?? "Text"} <CaretDown size={10} weight="bold" />
              </button>
              <span className="ox-bb-sep" />
            </>
          )}
          <Btn label="Bold" kbd="⌘B" on={st?.bold} onClick={() => editor.chain().focus().toggleBold().run()}><TextB size={15} weight="bold" /></Btn>
          <Btn label="Italic" kbd="⌘I" on={st?.italic} onClick={() => editor.chain().focus().toggleItalic().run()}><TextItalic size={15} /></Btn>
          <Btn label="Underline" kbd="⌘U" on={st?.ul} onClick={() => editor.chain().focus().toggleUnderline().run()}><TextUnderline size={15} /></Btn>
          <Btn label="Strikethrough" kbd="⌘⇧S" on={st?.strike} onClick={() => editor.chain().focus().toggleStrike().run()}><TextStrikethrough size={15} /></Btn>
          <Btn label="Inline code" kbd="⌘E" on={st?.code} onClick={() => editor.chain().focus().toggleCode().run()}><Code size={15} /></Btn>
          <span className="ox-bb-sep" />
          <Btn label={st?.link ? "Edit link" : "Link"} kbd="⌘K" on={!!st?.link} onClick={() => { if (st?.link) editor.chain().focus().extendMarkRange("link").run(); ui.set({ linkEdit: true }); }}>
            <LinkSimple size={15} />
          </Btn>
          <button type="button" className="ox-bb" aria-label="Text colour" title="Text colour" aria-expanded={panel === "color"} onMouseDown={(e) => e.preventDefault()} onClick={() => setPanel(panel === "color" ? null : "color")}>
            <span className="ox-bb-color">A<span className="ox-bb-dot" style={{ background: st?.color ?? "var(--fg-2)" }} /></span>
          </button>
          {(st?.alignable || st?.all) && (
            <>
              <span className="ox-bb-sep" />
              <Btn label="Align left" on={st.align === "left"} onClick={() => editor.chain().focus().setTextAlign("left").run()}><TextAlignLeft size={15} /></Btn>
              <Btn label="Align center" on={st.align === "center"} onClick={() => editor.chain().focus().setTextAlign("center").run()}><TextAlignCenter size={15} /></Btn>
              <Btn label="Align right" on={st.align === "right"} onClick={() => editor.chain().focus().setTextAlign("right").run()}><TextAlignRight size={15} /></Btn>
            </>
          )}
        </div>
      )}
      {!linkEdit && panel === "type" && (
        <div className="ox-bubble-panel ox-bubble-types" role="menu">
          {BLOCK_TYPES.map((b) => (
            <button key={b.id} type="button" role="menuitem" className="ox-menu-item" aria-selected={st?.type === b.label}
              onMouseDown={(e) => e.preventDefault()} onClick={() => { b.run(editor); setPanel(null); }}>
              <span className="ox-menu-title">{b.label}</span>
              {st?.type === b.label && <Check size={13} className="ox-menu-check" />}
            </button>
          ))}
        </div>
      )}
      {!linkEdit && panel === "color" && <ColorPanel editor={editor} current={st?.color ?? null} onPick={() => setPanel(null)} />}
    </BubbleMenu>
  );
}

function ColorPanel({ editor, current, onPick }: { editor: Editor; current: string | null; onPick: () => void }) {
  const [hex, setHex] = useState(current ?? "");
  const apply = (c: string | null) => {
    if (c) editor.chain().focus().setColor(c).run();
    else editor.chain().focus().unsetColor().run();
    onPick();
  };
  return (
    <div className="ox-bubble-panel ox-bubble-colors">
      <div className="ox-swatch-row">
        <button type="button" className="ox-sw ox-sw-none" data-on={!current || undefined} aria-label="Default colour" title="Default" onMouseDown={(e) => e.preventDefault()} onClick={() => apply(null)} />
        {PALETTE.map((c) => (
          <button key={c} type="button" className="ox-sw" data-on={current === c || undefined} aria-label={c} title={c} style={{ background: c }}
            onMouseDown={(e) => e.preventDefault()} onClick={() => apply(c)} />
        ))}
      </div>
      <input
        className="input mono ox-hex" value={hex} placeholder="#1c1c1f" spellCheck={false} aria-label="Custom hex colour"
        onChange={(e) => setHex(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const c = normHex(hex); if (c) apply(c); } }}
      />
    </div>
  );
}

function LinkInput({ editor, initial, onDone }: { editor: Editor; initial: string; onDone: () => void }) {
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const bad = v.trim() !== "" && safeHref(v) === "#" && v.trim() !== "#";
  useEffect(() => {
    // the bubble may still be hidden (it shows after a short delay), so retry until the input takes focus
    let tries = 0;
    let timer = 0;
    const tick = () => {
      ref.current?.focus();
      if (document.activeElement !== ref.current && tries++ < 12) timer = window.setTimeout(tick, 30);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, []);
  const apply = () => {
    if (bad) return;
    const href = v.trim() ? safeHref(v) : "";
    if (href) editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    else editor.chain().focus().extendMarkRange("link").unsetLink().run();
    onDone();
  };
  return (
    <div className="ox-bubble-row ox-link-row">
      <LinkSimple size={14} className="ox-link-icon" />
      <input
        ref={ref} className="ox-link-input mono" value={v} placeholder="https://, mailto: or {{{merge_tag}}}" spellCheck={false} aria-invalid={bad || undefined}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); apply(); }
          if (e.key === "Escape") { e.preventDefault(); onDone(); editor.commands.focus(); }
        }}
      />
      {initial && (
        <button type="button" className="ox-bb" aria-label="Remove link" title="Remove link" onMouseDown={(e) => e.preventDefault()}
          onClick={() => { editor.chain().focus().extendMarkRange("link").unsetLink().run(); onDone(); }}>
          <LinkBreak size={15} />
        </button>
      )}
      <button type="button" className="ox-bb ox-bb-apply" aria-label="Apply link" disabled={bad} onMouseDown={(e) => e.preventDefault()} onClick={apply}>
        <Check size={14} weight="bold" />
      </button>
    </div>
  );
}
