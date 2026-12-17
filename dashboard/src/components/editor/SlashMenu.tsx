/* The "/" block menu and the "{{" variable menu: dark popovers anchored to the caret. */
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { BracketsCurly, Plus } from "@phosphor-icons/react";
import type { SlashItem } from "./items";
import { useStore, type Store, type SuggestState } from "./store";
import type { VariableItem } from "./extensions/suggest";

/** Fixed position under (or above) an anchor rect, kept inside the viewport. */
export function useAnchored(rect: DOMRect | null, open: boolean, gap = 6, align: "start" | "center" = "start") {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ position: "fixed", top: -9999, left: -9999 });
  useLayoutEffect(() => {
    if (!open || !rect || !ref.current) return;
    const el = ref.current;
    const w = el.offsetWidth, h = el.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    const below = rect.bottom + gap + h <= vh - 8 || rect.top - gap - h < 8;
    const top = below ? rect.bottom + gap : rect.top - gap - h;
    const x = align === "center" ? rect.left + rect.width / 2 - w / 2 : rect.left;
    const left = Math.max(8, Math.min(x, vw - w - 8));
    setStyle({ position: "fixed", top, left });
  }, [rect, open, gap, align]);
  return { ref, style };
}

function useKeepActiveVisible(index: number, open: boolean) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index, open]);
  return list;
}

export function SlashMenu({ store }: { store: Store<SuggestState<SlashItem>> }) {
  const s = useStore(store, (x) => x);
  const { ref, style } = useAnchored(s.rect, s.open);
  const list = useKeepActiveVisible(s.index, s.open);
  if (!s.open) return null;
  const grouped = !s.query;
  let lastGroup = "";
  return (
    <div ref={ref} className="ox-menu ox-slash pop-in" style={style} role="listbox" aria-label="Insert block" onMouseDown={(e) => e.preventDefault()}>
      <div ref={list} className="ox-menu-list">
        {s.items.length === 0 && <div className="ox-menu-empty">No blocks match <span className="mono">/{s.query}</span></div>}
        {s.items.map((item, i) => {
          const header = grouped && item.group !== lastGroup ? item.group : null;
          lastGroup = item.group;
          const Icon = item.icon;
          return (
            <Fragment key={item.id}>
              {header && <div className="ox-menu-group">{header}</div>}
              <button
                type="button" role="option" data-index={i} aria-selected={i === s.index} className="ox-menu-item"
                onMouseMove={() => { if (store.get().index !== i) store.set({ index: i }); }}
                onClick={() => s.pick?.(item)}
              >
                <Icon size={16} className="ox-menu-icon" />
                <span className="ox-menu-title">{item.title}</span>
                <span className="ox-menu-desc">{item.description}</span>
                {item.hint && <kbd className="ox-menu-hint mono">{item.hint}</kbd>}
              </button>
            </Fragment>
          );
        })}
      </div>
      <MenuFoot>
        <span><kbd className="kbd">↑</kbd><kbd className="kbd">↓</kbd> choose</span>
        <span><kbd className="kbd">↵</kbd> insert</span>
        <span><kbd className="kbd">esc</kbd> close</span>
      </MenuFoot>
    </div>
  );
}

function MenuFoot({ children }: { children: ReactNode }) {
  return <div className="ox-menu-foot">{children}</div>;
}

export function VariableMenu({ store, previewVars }: { store: Store<SuggestState<VariableItem>>; previewVars: Record<string, string> }) {
  const s = useStore(store, (x) => x);
  const { ref, style } = useAnchored(s.rect, s.open);
  const list = useKeepActiveVisible(s.index, s.open);
  if (!s.open) return null;
  return (
    <div ref={ref} className="ox-menu ox-varmenu pop-in" style={style} role="listbox" aria-label="Insert variable" onMouseDown={(e) => e.preventDefault()}>
      <div className="ox-menu-group ox-menu-group-top"><BracketsCurly size={12} /> Contact properties</div>
      <div ref={list} className="ox-menu-list">
        {s.items.map((item, i) => (
          <button
            key={`${item.key}:${item.custom ? "c" : ""}`} type="button" role="option" data-index={i} aria-selected={i === s.index} className="ox-menu-item"
            onMouseMove={() => { if (store.get().index !== i) store.set({ index: i }); }}
            onClick={() => s.pick?.(item)}
          >
            {item.custom ? <Plus size={14} className="ox-menu-icon" /> : <span className="ox-menu-dot" />}
            <span className={`ox-menu-title ${item.custom && !item.key ? "" : "mono"}`}>{item.custom && item.key ? `Use "${item.label}"` : item.label}</span>
            <span className="ox-menu-desc">
              {item.custom ? (item.key ? "Not a property yet" : "Type any key") : previewVars[item.key] ? previewVars[item.key] : item.key === "first_name" ? "falls back to there" : ""}
            </span>
          </button>
        ))}
      </div>
      <MenuFoot>
        <span><kbd className="kbd">↵</kbd> insert</span>
        <span>Click a chip to set its fallback</span>
      </MenuFoot>
    </div>
  );
}
