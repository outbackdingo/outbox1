/* Click a variable chip → edit its property key and fallback. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { BracketsCurly, Trash } from "@phosphor-icons/react";
import { RESERVED_VARIABLES, mergeTag, sanitizeFallback, sanitizeKey } from "./doc";
import { useAnchored } from "./SlashMenu";
import { useStore, type Store, type UiState } from "./store";

const CUSTOM = "__custom__";

export function VariablePopover({ editor, ui, propertyKeys }: { editor: Editor; ui: Store<UiState>; propertyKeys: string[] }) {
  const edit = useStore(ui, (s) => s.variableEdit);
  if (!edit) return null;
  return <Panel key={`${edit.pos}:${edit.key}`} editor={editor} ui={ui} propertyKeys={propertyKeys} />;
}

function Panel({ editor, ui, propertyKeys }: { editor: Editor; ui: Store<UiState>; propertyKeys: string[] }) {
  const edit = ui.get().variableEdit!;
  const keys = useMemo(() => [...RESERVED_VARIABLES, ...propertyKeys.filter((k) => !(RESERVED_VARIABLES as readonly string[]).includes(k))], [propertyKeys]);
  const [key, setKey] = useState(edit.key);
  const [mode, setMode] = useState(edit.key && keys.includes(edit.key) ? edit.key : edit.key || !keys.length ? CUSTOM : keys[0]!);
  const [fallback, setFallback] = useState(edit.fallback);
  const { ref, style } = useAnchored(edit.rect, true, 6);
  const keyInput = useRef<HTMLInputElement>(null);
  const fbInput = useRef<HTMLInputElement>(null);
  const finalKey = sanitizeKey(mode === CUSTOM ? key : mode);

  useEffect(() => {
    requestAnimationFrame(() => (mode === CUSTOM ? keyInput.current : fbInput.current)?.focus());
  }, []);

  const nodeOk = () => editor.state.doc.nodeAt(edit.pos)?.type.name === "variable";
  const close = (refocus = true) => {
    ui.set({ variableEdit: null });
    if (refocus && !editor.isDestroyed) {
      const after = Math.min(edit.pos + 1, editor.state.doc.content.size);
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(after))));
      editor.view.focus();
    }
  };
  const save = () => {
    if (!nodeOk()) return close();
    if (!finalKey) { remove(); return; }
    editor.view.dispatch(editor.state.tr.setNodeMarkup(edit.pos, undefined, { key: finalKey, fallback: sanitizeFallback(fallback) }));
    close();
  };
  const remove = () => {
    if (nodeOk()) editor.view.dispatch(editor.state.tr.delete(edit.pos, edit.pos + 1));
    close();
  };
  const cancel = () => {
    if (edit.fresh && !edit.key) { remove(); return; }
    close();
  };

  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) save(); };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  });
  useEffect(() => {
    // keep a node selection on the chip while editing so it shows as selected
    if (nodeOk()) editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, edit.pos)));
  }, []);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") { e.preventDefault(); save(); }
    if (e.key === "Escape") { e.preventDefault(); cancel(); }
  };

  return (
    <div ref={ref} className="ox-menu ox-varpop pop-in" style={style} role="dialog" aria-label="Edit variable" onKeyDown={onKey}>
      <div className="ox-varpop-head"><BracketsCurly size={13} /> Variable</div>
      <label className="ox-varpop-field">
        <span>Property</span>
        <select className="input ox-varpop-input" value={mode} onChange={(e) => setMode(e.target.value)}>
          {keys.map((k) => <option key={k} value={k}>{k}</option>)}
          <option value={CUSTOM}>Custom key…</option>
        </select>
      </label>
      {mode === CUSTOM && (
        <label className="ox-varpop-field">
          <span>Key</span>
          <input ref={keyInput} className="input mono ox-varpop-input" value={key} placeholder="company" spellCheck={false} onChange={(e) => setKey(e.target.value)} />
        </label>
      )}
      <label className="ox-varpop-field">
        <span>Fallback</span>
        <input ref={fbInput} className="input ox-varpop-input" value={fallback} placeholder="Shown when the contact has no value" onChange={(e) => setFallback(e.target.value)} />
      </label>
      <div className="ox-varpop-tag mono" title="What gets sent">{finalKey ? mergeTag(finalKey, fallback) : "Pick a key"}</div>
      <div className="ox-varpop-foot">
        <button type="button" className="btn btn-ghost btn-sm ox-varpop-remove" onClick={remove}><Trash size={13} /> Remove</button>
        <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={!finalKey}>Done <kbd className="kbd">↵</kbd></button>
      </div>
    </div>
  );
}
