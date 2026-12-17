/* Hover handle on the left of each top-level block: "+" opens the block menu below it, the grip drags to
   reorder (native ProseMirror drag) or, on click, opens Move up / Move down / Duplicate / Delete. */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { ArrowDown, ArrowUp, Copy, DotsSixVertical, Plus, Trash } from "@phosphor-icons/react";
import { duplicateBlock, moveBlock, removeBlock } from "./commands";
import { useAnchored } from "./SlashMenu";
import type { SlashStorage } from "./extensions/suggest";

interface Hover { pos: number; top: number; left: number; dom: HTMLElement }

export function BlockHandle({ editor, canvas }: { editor: Editor; canvas: RefObject<HTMLDivElement | null> }) {
  const [hover, setHover] = useState<Hover | null>(null);
  const [menu, setMenu] = useState<{ pos: number; rect: DOMRect } | null>(null);
  const [dragging, setDragging] = useState(false);
  const menuOpen = useRef(false);
  menuOpen.current = !!menu;
  const lastY = useRef<number | null>(null);

  const compute = useCallback((y: number) => {
    const root = canvas.current;
    if (!root || !editor.isEditable || editor.isDestroyed) { setHover(null); return; }
    const view = editor.view;
    let best: { pos: number; dom: HTMLElement; r: DOMRect; d: number } | null = null;
    editor.state.doc.forEach((_node, offset) => {
      const dom = view.nodeDOM(offset);
      if (!(dom instanceof HTMLElement)) return;
      const r = dom.getBoundingClientRect();
      const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      if (d <= 14 && (!best || d < best.d)) best = { pos: offset, dom, r, d };
    });
    if (!best) { setHover(null); return; }
    const { pos, dom, r } = best as { pos: number; dom: HTMLElement; r: DOMRect };
    const c = root.getBoundingClientRect();
    const paper = root.querySelector<HTMLElement>(".ox-paper")?.getBoundingClientRect() ?? c;
    const cs = getComputedStyle(dom);
    const lh = parseFloat(cs.lineHeight);
    const textual = /^(P|H1|H2|H3|UL|OL|BLOCKQUOTE|PRE)$/.test(dom.tagName);
    const first = textual ? (Number.isFinite(lh) ? lh : 24) / 2 - 12 + (dom.tagName === "BLOCKQUOTE" || dom.tagName === "PRE" ? parseFloat(cs.paddingTop) || 0 : 0) : 2;
    setHover({ pos, dom, top: r.top - c.top + Math.max(0, first), left: Math.max(4, paper.left - c.left - 50) });
  }, [editor, canvas]);

  useEffect(() => {
    const root = canvas.current;
    if (!root) return;
    let raf = 0;
    const onMove = (e: MouseEvent) => {
      lastY.current = e.clientY;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => compute(e.clientY));
    };
    const onLeave = () => { if (!menuOpen.current) setHover(null); };
    root.addEventListener("mousemove", onMove);
    root.addEventListener("mouseleave", onLeave);
    // hide while typing; reappear on the next mouse move
    const onTx = ({ transaction }: { transaction: { docChanged: boolean } }) => { if (transaction.docChanged && !menuOpen.current) setHover(null); };
    editor.on("transaction", onTx);
    return () => {
      cancelAnimationFrame(raf);
      root.removeEventListener("mousemove", onMove);
      root.removeEventListener("mouseleave", onLeave);
      editor.off("transaction", onTx);
    };
  }, [canvas, compute, editor]);

  const add = (e: React.MouseEvent) => {
    if (!hover) return;
    const { state } = editor;
    const node = state.doc.nodeAt(hover.pos);
    if (!node) return;
    const slash = (editor.storage as unknown as { slashCommand?: SlashStorage }).slashCommand;
    if (node.type.name === "paragraph" && node.content.size === 0) {
      editor.chain().focus().setTextSelection(hover.pos + 1).insertContent("/").run();
      if (slash) slash.fromHandle = { pos: hover.pos + 1, created: false };
      return;
    }
    const at = e.altKey ? hover.pos : hover.pos + node.nodeSize;
    const tr = state.tr.insert(at, state.schema.nodes.paragraph!.create(null, state.schema.text("/")));
    tr.setSelection(TextSelection.create(tr.doc, at + 2)).scrollIntoView();
    editor.view.dispatch(tr);
    editor.view.focus();
    if (slash) slash.fromHandle = { pos: at + 1, created: true };
  };

  const onDragStart = (e: React.DragEvent<HTMLButtonElement>) => {
    if (!hover) return;
    const { view, state } = editor;
    const node = state.doc.nodeAt(hover.pos);
    if (!node) return;
    const sel = NodeSelection.create(state.doc, hover.pos);
    view.dispatch(state.tr.setSelection(sel));
    view.dragging = { slice: sel.content(), move: true };
    e.dataTransfer.effectAllowed = "copyMove";
    e.dataTransfer.setData("text/plain", node.textContent || " ");
    e.dataTransfer.setDragImage(hover.dom, 0, 0);
    setDragging(true);
  };

  const openMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (!hover) return;
    const { state, view } = editor;
    view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, hover.pos)));
    view.focus();
    setMenu({ pos: hover.pos, rect: e.currentTarget.getBoundingClientRect() });
  };

  if (!editor.isEditable) return null;
  return (
    <>
      {hover && (
        <div className="ox-handle" style={{ transform: `translate(${hover.left}px, ${hover.top}px)` }} data-dragging={dragging || undefined}>
          <button type="button" className="ox-handle-btn" aria-label="Add a block below (Alt: above)" title="Add below · Alt-click adds above" onMouseDown={(e) => e.preventDefault()} onClick={add}>
            <Plus size={14} weight="bold" />
          </button>
          <button
            type="button" className="ox-handle-btn ox-handle-grip" draggable aria-label="Drag to move, click for options" title="Drag to move · click for options"
            onMouseDown={(e) => e.stopPropagation()} onDragStart={onDragStart} onDragEnd={() => { setDragging(false); setHover(null); }} onClick={openMenu}
          >
            <DotsSixVertical size={14} weight="bold" />
          </button>
        </div>
      )}
      {menu && <BlockMenu editor={editor} pos={menu.pos} rect={menu.rect} onClose={() => { setMenu(null); setHover(null); }} />}
    </>
  );
}

function BlockMenu({ editor, pos, rect, onClose }: { editor: Editor; pos: number; rect: DOMRect; onClose: () => void }) {
  const { ref, style } = useAnchored(rect, true, 4);
  const $pos = editor.state.doc.resolve(pos);
  const index = $pos.index();
  const count = $pos.parent.childCount;
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key, true); };
  }, [onClose, ref]);
  const items = [
    { label: "Move up", kbd: "⌥⇧↑", icon: <ArrowUp size={14} />, disabled: index === 0, run: () => moveBlock(editor, pos, -1) },
    { label: "Move down", kbd: "⌥⇧↓", icon: <ArrowDown size={14} />, disabled: index >= count - 1, run: () => moveBlock(editor, pos, 1) },
    { label: "Duplicate", kbd: "⌘D", icon: <Copy size={14} />, disabled: false, run: () => duplicateBlock(editor, pos) },
    { label: "Delete", kbd: "⌫", icon: <Trash size={14} />, disabled: false, danger: true, run: () => removeBlock(editor, pos) },
  ];
  return (
    <div ref={ref} className="ox-menu ox-blockmenu pop-in" style={style} role="menu" aria-label="Block options">
      {items.map((it) => (
        <button key={it.label} type="button" role="menuitem" className="ox-menu-item" data-danger={it.danger || undefined} disabled={it.disabled}
          onMouseDown={(e) => e.preventDefault()} onClick={() => { it.run(); onClose(); }}>
          <span className="ox-menu-icon">{it.icon}</span>
          <span className="ox-menu-title">{it.label}</span>
          <kbd className="ox-menu-hint mono">{it.kbd}</kbd>
        </button>
      ))}
    </div>
  );
}
