/* Keyboard extras: Cmd+K link, Alt+Shift+Up/Down to move the current block, Cmd+D to duplicate it, Enter on a
   selected variable chip to edit it, Alt+Enter on a block with settings to jump to its fields. */
import { Extension } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { currentBlockPos, duplicateBlock, moveBlock, selectedBlockFrom } from "../commands";
import type { Store, UiState } from "../store";

/** The first field of the selected block's settings: the host's left-column strip, else the inline popover. */
export function blockSettingsField(): HTMLElement | null {
  const sel = ":is(input, select, textarea, button):not([disabled])";
  return document.querySelector<HTMLElement>(`.ox-block-strip .oxf-control ${sel}`)
    ?? document.querySelector<HTMLElement>(`.ox-inline-attrs .oxf-control ${sel}`);
}

export function createEmailKeymap(ui: Store<UiState>) {
  return Extension.create({
    name: "emailKeymap",
    // Ahead of the core Enter handling, so Enter on a selected chip edits it instead of deleting it.
    priority: 200,
    addKeyboardShortcuts() {
      return {
        "Mod-k": () => {
          const { selection } = this.editor.state;
          if (!(selection instanceof TextSelection)) return false;
          if (selection.empty && !this.editor.isActive("link")) return false;
          if (this.editor.isActive("link")) this.editor.chain().extendMarkRange("link").run();
          ui.set({ linkEdit: true });
          return true;
        },
        Enter: () => {
          const sel = this.editor.state.selection;
          if (!(sel instanceof NodeSelection) || sel.node.type.name !== "variable" || !this.editor.isEditable) return false;
          const dom = this.editor.view.nodeDOM(sel.from);
          if (!(dom instanceof HTMLElement)) return false;
          const chip = dom.querySelector<HTMLElement>(".ox-var") ?? dom;
          ui.set({ variableEdit: { pos: sel.from, key: String(sel.node.attrs.key ?? ""), fallback: String(sel.node.attrs.fallback ?? ""), rect: chip.getBoundingClientRect() } });
          return true;
        },
        "Alt-Enter": () => {
          if (!selectedBlockFrom(this.editor.state)) return false;
          const field = blockSettingsField();
          if (!field) return false;
          field.focus();
          if (field instanceof HTMLInputElement) field.select();
          return true;
        },
        "Alt-Shift-ArrowUp": () => {
          const pos = currentBlockPos(this.editor.state);
          return pos !== null && moveBlock(this.editor, pos, -1);
        },
        "Alt-Shift-ArrowDown": () => {
          const pos = currentBlockPos(this.editor.state);
          return pos !== null && moveBlock(this.editor, pos, 1);
        },
        "Mod-d": () => {
          const pos = currentBlockPos(this.editor.state);
          return pos !== null && duplicateBlock(this.editor, pos);
        },
      };
    },
  });
}
