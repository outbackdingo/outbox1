import { useSyncExternalStore } from "react";

/** Dashboard colour theme. Stored per browser; "dark" is the default look. */
export type ThemePref = "system" | "light" | "dark";
export const THEME_KEY = "outbox.theme";
const listeners = new Set<() => void>();
const media = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;

export function readTheme(): ThemePref {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "system" || v === "dark" ? v : "dark";
  } catch { return "dark"; }
}

export function resolveTheme(p: ThemePref): "light" | "dark" {
  return p === "system" ? (media?.matches ? "light" : "dark") : p;
}

export function applyTheme(p: ThemePref = readTheme()) {
  const t = resolveTheme(p);
  const root = document.documentElement;
  if (t === "light") root.dataset.theme = "light"; else delete root.dataset.theme;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", t);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t === "light" ? "#e9e9ec" : "#09090a");
}

export function setTheme(p: ThemePref) {
  try { localStorage.setItem(THEME_KEY, p); } catch { /* storage unavailable: applies for this tab only */ }
  current = p;
  applyTheme(p);
  listeners.forEach((l) => l());
}

let current: ThemePref = typeof window !== "undefined" ? readTheme() : "dark";
media?.addEventListener("change", () => { if (current === "system") { applyTheme(current); listeners.forEach((l) => l()); } });
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => { if (e.key === THEME_KEY) { current = readTheme(); applyTheme(current); listeners.forEach((l) => l()); } });
}

function subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; }

/** [preference, resolved theme, setter] */
export function useTheme(): [ThemePref, "light" | "dark", (p: ThemePref) => void] {
  const pref = useSyncExternalStore(subscribe, () => current, () => "dark" as ThemePref);
  const resolved = useSyncExternalStore(subscribe, () => resolveTheme(current), () => "dark" as const);
  return [pref, resolved, setTheme];
}
