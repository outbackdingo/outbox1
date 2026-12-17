import { useCallback } from "react";
import { useRoute } from "../router";

/* Filter state lives in the hash query (#/emails?status=bounced&from=…) so views are linkable. */

function currentHash() {
  const raw = window.location.hash.replace(/^#/, "") || "/";
  const [path = "/", qs = ""] = raw.split("?");
  return { path, params: new URLSearchParams(qs) };
}

function fire() {
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

/** Replace the current route without a history entry (useRoute still updates). */
export function replaceRoute(path: string) {
  const next = "#" + path;
  if (window.location.hash === next) return;
  history.replaceState(history.state, "", next);
  fire();
}

/**
 * Merge `patch` into the hash query. `null`, `undefined` and "" remove a key.
 * Replaces the history entry by default so typing in search doesn't flood Back.
 */
export function setQuery(patch: Record<string, string | number | null | undefined>, opts: { push?: boolean } = {}) {
  const { path, params } = currentHash();
  for (const [k, v] of Object.entries(patch)) {
    if (v == null || v === "") params.delete(k);
    else params.set(k, String(v));
  }
  const qs = params.toString();
  const next = path + (qs ? `?${qs}` : "");
  if (opts.push) window.location.hash = next;
  else replaceRoute(next);
}

/** Read and write one hash-query key: `const [status, setStatus] = useQueryParam("status")`. */
export function useQueryParam(key: string, fallback = ""): [string, (v: string | null) => void] {
  const { query } = useRoute();
  const value = query.get(key) ?? fallback;
  const set = useCallback((v: string | null) => setQuery({ [key]: v }), [key]);
  return [value, set];
}

/** Build a query string from an object, skipping empty values: qs({limit: 20, q: ""}) → "?limit=20". */
export function qs(params: Record<string, string | number | boolean | null | undefined | (string | number)[]>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === "" || v === false) continue;
    p.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}
