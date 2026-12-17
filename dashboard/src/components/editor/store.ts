/* A 20-line external store so Tiptap plugins (suggestion renderers, node views) can drive React menus
   without re-rendering the editor. */
import { createContext, useContext, useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/core";
import type { EmailStyles } from "./types";

export interface Store<T> { get: () => T; set: (patch: Partial<T> | ((s: T) => Partial<T>)) => void; subscribe: (fn: () => void) => () => void }

export function createStore<T extends object>(initial: T): Store<T> {
  let state = initial;
  const subs = new Set<() => void>();
  return {
    get: () => state,
    set: (patch) => {
      const next = typeof patch === "function" ? patch(state) : patch;
      state = { ...state, ...next };
      subs.forEach((f) => f());
    },
    subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; },
  };
}

export function useStore<T extends object, S>(store: Store<T>, pick: (s: T) => S): S {
  return useSyncExternalStore(store.subscribe, () => pick(store.get()), () => pick(store.get()));
}

/* ---------- menu state shared between plugins and React ---------- */

export interface MenuItemBase { id: string; title: string }

export interface SuggestState<I> {
  open: boolean;
  items: I[];
  index: number;
  query: string;
  rect: DOMRect | null;
  pick: ((item: I) => void) | null;
}

export const closedSuggest = <I,>(): SuggestState<I> => ({ open: false, items: [], index: 0, query: "", rect: null, pick: null });

export interface VariableEdit { pos: number; key: string; fallback: string; rect: DOMRect; fresh?: boolean }

export interface UiState {
  variableEdit: VariableEdit | null;
  linkEdit: boolean;
}

/* ---------- context for node views (rendered through EditorContent's portals) ---------- */

export interface EditorEnv {
  editor: Editor | null;
  styles: EmailStyles;
  propertyKeys: string[];
  previewVars: Record<string, string>;
  readOnly: boolean;
  ui: Store<UiState>;
}

export const EditorEnvContext = createContext<EditorEnv | null>(null);

export function useEditorEnv(): EditorEnv {
  const v = useContext(EditorEnvContext);
  if (!v) throw new Error("EditorEnvContext missing");
  return v;
}
