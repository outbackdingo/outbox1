/* Editor commands shared by the slash menu, the block handle, keyboard shortcuts and the imperative handle. */
import type { Editor } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { DEFAULT_UNSUBSCRIBE_TEXT, safeSrc } from "./doc";
import type { InsertableBlock, SelectedBlock } from "./types";

const ATTRIBUTE_BLOCKS = new Set(["button", "image", "spacer", "columns", "horizontalRule", "htmlBlock", "unsubscribe"]);

/** The innermost block with settings around the selection (button label cursor → button; cursor in a column → columns). */
export function selectedBlockFrom(state: EditorState): SelectedBlock | null {
  const sel = state.selection;
  if (sel instanceof NodeSelection && ATTRIBUTE_BLOCKS.has(sel.node.type.name)) {
    return { type: sel.node.type.name, pos: sel.from, attrs: { ...sel.node.attrs } } as SelectedBlock;
  }
  const $from = sel.$from;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (ATTRIBUTE_BLOCKS.has(n.type.name)) return { type: n.type.name, pos: $from.before(d), attrs: { ...n.attrs } } as SelectedBlock;
  }
  return null;
}

/** Position of the movable block around the selection: a direct child of the doc or of a column. */
export function currentBlockPos(state: EditorState): number | null {
  const sel = state.selection;
  if (sel instanceof NodeSelection) return sel.from;
  const $from = sel.$from;
  for (let d = $from.depth; d > 0; d--) {
    const parent = $from.node(d - 1).type.name;
    if (parent === "doc" || parent === "column") return $from.before(d);
  }
  return null;
}

export function moveBlock(editor: Editor, pos: number, dir: -1 | 1): boolean {
  const { state, view } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node) return false;
  const $pos = state.doc.resolve(pos);
  const index = $pos.index();
  const parent = $pos.parent;
  if ((dir < 0 && index === 0) || (dir > 0 && index >= parent.childCount - 1)) return false;
  const tr = state.tr.delete(pos, pos + node.nodeSize);
  const target = dir < 0 ? pos - parent.child(index - 1).nodeSize : pos + parent.child(index + 1).nodeSize;
  tr.insert(target, node);
  tr.setSelection(node.isTextblock ? TextSelection.near(tr.doc.resolve(target + 1)) : NodeSelection.create(tr.doc, target)).scrollIntoView();
  view.dispatch(tr);
  view.focus();
  return true;
}

export function duplicateBlock(editor: Editor, pos: number): boolean {
  const { state, view } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node) return false;
  const tr = state.tr.insert(pos + node.nodeSize, node.copy(node.content));
  view.dispatch(tr.scrollIntoView());
  return true;
}

export function removeBlock(editor: Editor, pos: number): boolean {
  const { state, view } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node) return false;
  const tr = state.tr.delete(pos, pos + node.nodeSize);
  if (tr.doc.childCount === 0) tr.insert(0, state.schema.nodes.paragraph!.create());
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size)), -1));
  view.dispatch(tr.scrollIntoView());
  view.focus();
  return true;
}

export function selectBlock(editor: Editor, pos: number) {
  const { state, view } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node) return;
  const sel = NodeSelection.isSelectable(node) ? NodeSelection.create(state.doc, pos) : TextSelection.near(state.doc.resolve(pos + 1));
  view.dispatch(state.tr.setSelection(sel));
  view.focus();
}

export function updateBlockAttributes(editor: Editor, pos: number, attrs: Record<string, unknown>) {
  const { state, view } = editor;
  if (!editor.isEditable) return;
  const node = state.doc.nodeAt(pos);
  if (!node) return;
  const next = { ...node.attrs, ...attrs };
  if (node.type.name === "image" && "src" in attrs) next.src = safeSrc(attrs.src);
  const tr = state.tr.setNodeMarkup(pos, undefined, next);
  // keep a node selection on the block so the attribute strip stays put
  if (state.selection instanceof NodeSelection && state.selection.from === pos) tr.setSelection(NodeSelection.create(tr.doc, pos));
  view.dispatch(tr);
}

export function findUnsubscribe(doc: PMNode): number | null {
  let found: number | null = null;
  doc.descendants((n, p) => {
    if (found !== null) return false;
    if (n.type.name === "unsubscribe") { found = p; return false; }
    return true;
  });
  return found;
}

/**
 * Put the caret in the text block right after the block at `pos`, adding an empty paragraph when the next
 * sibling isn't a text block (or there is none). Used after inserting or filling an atom block (spacer, image),
 * so the next keystroke types below it instead of replacing it.
 */
export function caretAfter(editor: Editor, pos: number) {
  const { state, view } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node) return;
  const after = pos + node.nodeSize;
  const $after = state.doc.resolve(after);
  const next = $after.nodeAfter;
  const tr = state.tr;
  if (next && next.isTextblock && next.type.name !== "button" && next.type.name !== "unsubscribe") {
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
  } else {
    const para = state.schema.nodes.paragraph!.create();
    if (!$after.parent.canReplaceWith($after.index(), $after.index(), para.type)) return;
    tr.insert(after, para).setSelection(TextSelection.create(tr.doc, after + 1));
  }
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

/** Append the unsubscribe footer at the end of the doc (or select the existing one). */
export function insertUnsubscribe(editor: Editor) {
  const existing = findUnsubscribe(editor.state.doc);
  if (existing !== null) {
    editor.chain().focus().setTextSelection(existing + 1).scrollIntoView().run();
    return;
  }
  const { state, view } = editor;
  const doc = state.doc;
  let end = doc.content.size;
  const last = doc.lastChild;
  if (last && last.type.name === "paragraph" && last.content.size === 0 && doc.childCount > 1) end -= last.nodeSize;
  const node = state.schema.nodes.unsubscribe!.create({ linkText: "Unsubscribe" }, state.schema.text(DEFAULT_UNSUBSCRIBE_TEXT));
  const tr = state.tr.insert(end, node);
  tr.setSelection(TextSelection.create(tr.doc, end + 1 + DEFAULT_UNSUBSCRIBE_TEXT.length)).scrollIntoView();
  view.dispatch(tr);
  view.focus();
}

const columns = (ratio: string) => ({
  type: "columns",
  attrs: { ratio },
  content: [
    { type: "column", content: [{ type: "paragraph" }] },
    { type: "column", content: [{ type: "paragraph" }] },
  ],
});

/** Inside a column only some blocks fit. */
export const COLUMN_SAFE = new Set<InsertableBlock>(["paragraph", "heading1", "heading2", "heading3", "bulletList", "orderedList", "image", "button", "divider", "spacer", "variable"]);

export function inColumn(state: EditorState): boolean {
  const $from = state.selection.$from;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === "column") return true;
  return false;
}

/** Insert or convert the block at the cursor. */
export function insertBlock(editor: Editor, type: InsertableBlock) {
  const c = editor.chain().focus();
  switch (type) {
    case "paragraph": c.setParagraph().run(); return;
    case "heading1": c.setHeading({ level: 1 }).run(); return;
    case "heading2": c.setHeading({ level: 2 }).run(); return;
    case "heading3": c.setHeading({ level: 3 }).run(); return;
    case "bulletList": c.toggleBulletList().run(); return;
    case "orderedList": c.toggleOrderedList().run(); return;
    case "blockquote": c.toggleBlockquote().run(); return;
    case "codeBlock": c.toggleCodeBlock().run(); return;
    case "divider": c.setHorizontalRule().run(); return;
    case "spacer": {
      c.insertContent({ type: "spacer", attrs: { height: 24 } }).run();
      // insertContent leaves the atom node-selected; type below it instead (like the divider does).
      const sel = editor.state.selection;
      if (sel instanceof NodeSelection && sel.node.type.name === "spacer") caretAfter(editor, sel.from);
      return;
    }
    case "image": {
      c.insertContent({ type: "image", attrs: { src: "", alt: "", width: 100, widthUnit: "%", align: "center", href: "" } }).run();
      return;
    }
    case "button": {
      const from = editor.state.selection.from;
      c.insertContent({ type: "button", attrs: { href: "", align: "left", bg: null, color: null, fullWidth: false }, content: [{ type: "text", text: "Button" }] }).run();
      // select the label so typing replaces it
      const pos = findNear(editor.state.doc, from, "button");
      if (pos !== null) editor.chain().setTextSelection({ from: pos + 1, to: pos + 7 }).run();
      return;
    }
    case "columns":
    case "columnsSidebar": {
      const from = editor.state.selection.from;
      c.insertContent(columns(type === "columns" ? "50/50" : "33/67")).run();
      const pos = findNear(editor.state.doc, from, "columns");
      if (pos !== null) editor.chain().setTextSelection(pos + 3).run();
      return;
    }
    case "variable": c.insertContent("{{").run(); return;
    case "unsubscribe": insertUnsubscribe(editor); return;
    case "htmlBlock": c.insertContent({ type: "htmlBlock", attrs: { html: "" } }).run(); return;
  }
}

function findNear(doc: PMNode, from: number, type: string): number | null {
  let best: number | null = null;
  doc.descendants((n, p) => {
    if (n.type.name === type && p >= from - 2 && (best === null || Math.abs(p - from) < Math.abs(best - from))) best = p;
    return true;
  });
  return best;
}
