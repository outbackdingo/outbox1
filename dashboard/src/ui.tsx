/* Single import point for dashboard primitives. Pages import from "../ui".
   Implementation lives in ./components/*; this file re-exports it and keeps legacy names working. */
import { useCallback, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ApiError } from "./api";
import { toast } from "./components/Toast";

export * from "./components/Button";
export * from "./components/Num";
export * from "./components/Status";
export * from "./components/Layout";
export * from "./components/Feedback";
export * from "./components/Form";
export * from "./components/Tabs";
export * from "./components/Menu";
export * from "./components/Toolbar";
export * from "./components/Overlay";
export * from "./components/Toast";
export * from "./components/CodeBlock";
export * from "./components/MiniBars";
export * from "./components/StatStrip";
export * from "./components/Brand";
export * from "./components/MergeText";
export { useQueryParam, setQuery, replaceRoute } from "./components/query";
export { DataTable, useCursor, useBreakpoints, type Col, type DataTableProps, type Pagination } from "./Table";
export { VolumeChart, AreaChart, TrendChart, RampChart, HealthLadder, Funnel, Legend, ChartTooltip, lastDays, dayLabel, rampHeadline } from "./Chart";

/** Stagger index for `.reveal` / `.row-in` (15ms steps, capped at 10). */
export const stagger = (i: number): CSSProperties => ({ ["--i" as string]: i });

/**
 * Mutation helper: `const save = useAction(() => api.update(...), { success: "Saved" })`.
 * `save.run()` → resolves to the result or undefined. Failures show a danger toast with Retry
 * (and set `save.error` / `save.field` for 422s that name a field).
 */
export function useAction<A extends unknown[], R>(
  fn: (...args: A) => Promise<R>,
  opts: { success?: ReactNode | ((r: R) => ReactNode); error?: ReactNode; toastOnError?: boolean; onSuccess?: (r: R) => void } = {},
) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const ref = useRef({ fn, opts });
  ref.current = { fn, opts };
  const run = useCallback(async (...args: A): Promise<R | undefined> => {
    setBusy(true);
    setErr(null);
    try {
      const r = await ref.current.fn(...args);
      const s = ref.current.opts.success;
      if (s) toast.success(typeof s === "function" ? (s as (r: R) => ReactNode)(r) : s);
      ref.current.opts.onSuccess?.(r);
      return r;
    } catch (e) {
      const ae = e instanceof ApiError ? e : new ApiError((e as Error).message, 0);
      setErr(ae);
      if (ref.current.opts.toastOnError !== false && !(ae.status === 422 && ae.field)) {
        toast.error(ref.current.opts.error ?? "Something went wrong", { body: ae.message, action: { label: "Retry", onClick: () => { void run(...args); } } });
      }
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { run, busy, error: err?.message ?? null, err, field: err?.field ?? null, reset: () => setErr(null) };
}

/** Section spacer used between page blocks (32px). */
export function Gap({ size = 32 }: { size?: number }) {
  return <div style={{ height: size }} aria-hidden />;
}
