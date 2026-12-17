import { useMemo, useSyncExternalStore } from "react";

function subscribe(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}
const snap = () => window.location.hash;

export interface Route { segs: string[]; query: URLSearchParams }

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, snap);
  return useMemo(() => {
    const raw = hash.replace(/^#/, "") || "/";
    const [path = "/", qs = ""] = raw.split("?");
    return { segs: path.split("/").filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(qs) };
  }, [hash]);
}
export function href(path: string) { return "#" + path; }
export function navigate(path: string) { window.location.hash = path; }
