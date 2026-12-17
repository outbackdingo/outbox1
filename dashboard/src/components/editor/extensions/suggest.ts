/* "/" block menu and "{{" variable menu. Both are Tiptap Suggestion plugins that publish their state to an
   external store; SlashMenu.tsx / VariableMenu render it. */
import { Extension, type Editor, type Range } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from "@tiptap/suggestion";
import { COLUMN_SAFE, inColumn, insertBlock } from "../commands";
import { RESERVED_VARIABLES, sanitizeKey } from "../doc";
import { SLASH_ITEMS, filterSlash, type SlashItem } from "../items";
import { closedSuggest, type Store, type SuggestState, type UiState } from "../store";

const BLOCKED_PARENTS = new Set(["codeBlock", "button", "unsubscribe"]);

function bindStore<I>(store: Store<SuggestState<I>>, onEscape?: (p: SuggestionProps<I, I>) => void) {
  return () => {
    let latest: SuggestionProps<I, I> | null = null;
    const publish = (p: SuggestionProps<I, I>, reset: boolean) => {
      latest = p;
      store.set((s) => ({
        open: true,
        items: p.items,
        query: p.query,
        index: reset ? 0 : Math.min(s.index, Math.max(0, p.items.length - 1)),
        rect: p.clientRect?.() ?? null,
        pick: (item: I) => p.command(item),
      }));
    };
    return {
      onStart: (p: SuggestionProps<I, I>) => publish(p, true),
      onUpdate: (p: SuggestionProps<I, I>) => publish(p, p.query !== store.get().query),
      onExit: () => { latest = null; store.set(closedSuggest<I>()); },
      onKeyDown: ({ event }: SuggestionKeyDownProps) => {
        const s = store.get();
        if (!s.open || !latest) return false;
        const n = s.items.length;
        if (event.key === "ArrowDown") { if (n) store.set({ index: (s.index + 1) % n }); return true; }
        if (event.key === "ArrowUp") { if (n) store.set({ index: (s.index - 1 + n) % n }); return true; }
        if (event.key === "Enter" || event.key === "Tab") {
          const item = s.items[s.index];
          if (!item) return false;
          latest.command(item);
          return true;
        }
        if (event.key === "Escape") { const p = latest; store.set(closedSuggest<I>()); if (onEscape) onEscape(p); return true; }
        return false;
      },
    };
  };
}

/** Where the block handle's "+" opened the menu: Escape removes the "/" it typed (and the paragraph it added). */
export interface SlashStorage { fromHandle: { pos: number; created: boolean } | null }

const slashItemsAt = (editor: Editor) => (inColumn(editor.state) ? SLASH_ITEMS.filter((i) => COLUMN_SAFE.has(i.id)) : SLASH_ITEMS);

export function createSlashCommand(store: Store<SuggestState<SlashItem>>) {
  return Extension.create<Record<string, never>, SlashStorage>({
    name: "slashCommand",
    addStorage() { return { fromHandle: null }; },
    onTransaction({ transaction }) {
      // forget the "+" origin once the "/" it typed is gone or moved on
      const fh = this.storage.fromHandle;
      if (fh && transaction.docChanged) {
        const pos = transaction.mapping.map(fh.pos, -1);
        fh.pos = pos;
        if (transaction.doc.textBetween(Math.max(0, pos), Math.min(transaction.doc.content.size, pos + 1)) !== "/") this.storage.fromHandle = null;
      }
    },
    addProseMirrorPlugins() {
      const editor = this.editor;
      const storage = this.storage;
      return [
        Suggestion<SlashItem, SlashItem>({
          editor: this.editor,
          pluginKey: new PluginKey("oxSlash"),
          char: "/",
          // "/two columns", "/heading 2": titles have spaces. The menu closes once a space follows a query with no
          // matches, on a leading space ("a / b"), or past 24 characters.
          allowSpaces: true,
          allow: ({ state, range }) => {
            const $from = state.doc.resolve(range.from);
            return !BLOCKED_PARENTS.has($from.parent.type.name);
          },
          shouldShow: ({ query }) => {
            if (query.length > 24 || /^\s/.test(query) || /\s\s/.test(query)) return false;
            if (/\s$/.test(query) && filterSlash(slashItemsAt(editor), query).length === 0) return false;
            return true;
          },
          items: ({ query, editor: e }) => filterSlash(slashItemsAt(e), query),
          command: ({ editor: e, range, props }) => {
            storage.fromHandle = null;
            e.chain().focus().deleteRange(range).run();
            insertBlock(e, props.id);
          },
          render: bindStore(store, (p) => {
            const fh = storage.fromHandle;
            storage.fromHandle = null;
            if (!fh || !p || p.query !== "" || p.range.from !== fh.pos) return;
            const { state, view } = editor;
            const $pos = state.doc.resolve(p.range.from);
            const para = $pos.parent;
            const tr = state.tr;
            if (fh.created && para.type.name === "paragraph" && para.textContent === "/" && $pos.depth > 0 && $pos.node($pos.depth - 1).childCount > 1) {
              tr.delete($pos.before(), $pos.after());
            } else tr.delete(p.range.from, p.range.to);
            view.dispatch(tr);
          }),
        }),
      ];
    },
  });
}

export interface VariableItem { key: string; label: string; custom?: boolean }

export const DEFAULT_FALLBACKS: Record<string, string> = { first_name: "there" };

export function variableItems(propertyKeys: string[], query: string): VariableItem[] {
  const q = query.trim().toLowerCase().replace(/^contact\./, "");
  const keys = [...RESERVED_VARIABLES, ...propertyKeys.filter((k) => !(RESERVED_VARIABLES as readonly string[]).includes(k))];
  const hits: VariableItem[] = keys.filter((k) => !q || k.toLowerCase().includes(q)).map((k) => ({ key: k, label: k }));
  const clean = sanitizeKey(query);
  if (clean && !keys.includes(clean)) hits.push({ key: clean, label: clean, custom: true });
  else if (!clean) hits.push({ key: "", label: "Custom…", custom: true });
  return hits;
}

export function createVariableSuggest(store: Store<SuggestState<VariableItem>>, keysRef: { current: string[] }, ui: Store<UiState>) {
  return Extension.create({
    name: "variableSuggest",
    addProseMirrorPlugins() {
      return [
        Suggestion<VariableItem, VariableItem>({
          editor: this.editor,
          pluginKey: new PluginKey("oxVariable"),
          char: "{{",
          allowedPrefixes: null,
          allowSpaces: false,
          allow: ({ state, range }) => {
            const $from = state.doc.resolve(range.from);
            return $from.parent.type.name !== "codeBlock";
          },
          items: ({ query }) => variableItems(keysRef.current, query),
          command: ({ editor, range, props }) => insertVariable(editor, range, props, ui),
          render: bindStore(store),
        }),
      ];
    },
  });
}

function insertVariable(editor: Editor, range: Range, item: VariableItem, ui: Store<UiState>) {
  const fallback = DEFAULT_FALLBACKS[item.key] ?? "";
  editor.chain().focus().deleteRange(range).insertContent({ type: "variable", attrs: { key: item.key, fallback } }).run();
  if (item.custom || !item.key) {
    // open the edit popover on the chip we just inserted (it sits right before the cursor)
    requestAnimationFrame(() => {
      const pos = editor.state.selection.from - 1;
      const dom = editor.view.nodeDOM(pos) as HTMLElement | null;
      if (!dom) return;
      ui.set({ variableEdit: { pos, key: item.key, fallback, rect: dom.getBoundingClientRect(), fresh: true } });
    });
  }
}
