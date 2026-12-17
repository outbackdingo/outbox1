import { useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { ArrowUpRight, CaretDown, CaretLeft, CaretRight, CaretUp } from "@phosphor-icons/react";
import { href as toHref, navigate } from "./router";
import { Checkbox } from "./components/Form";
import { Empty, ErrorState, Skeleton } from "./components/Feedback";
import { BulkBar, SortMenu, type BulkAction, type SortState } from "./components/Toolbar";
import { Button } from "./components/Button";

export { Checkbox };

/* ---------- breakpoints ---------- */

const QUERIES = { md: "(min-width: 768px)", lg: "(min-width: 1024px)", xl: "(min-width: 1280px)" } as const;
type Bp = keyof typeof QUERIES;
function snapshot() {
  if (typeof window === "undefined" || !window.matchMedia) return "md lg xl";
  return (Object.keys(QUERIES) as Bp[]).filter((k) => window.matchMedia(QUERIES[k]).matches).join(" ");
}
function subscribe(cb: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mqs = Object.values(QUERIES).map((q) => window.matchMedia(q));
  mqs.forEach((m) => m.addEventListener("change", cb));
  return () => mqs.forEach((m) => m.removeEventListener("change", cb));
}
/** Which breakpoints currently match: `bp.has("lg")`. */
export function useBreakpoints(): Set<Bp> {
  const s = useSyncExternalStore(subscribe, snapshot, () => "md lg xl");
  return useMemo(() => new Set(s.split(" ").filter(Boolean) as Bp[]), [s]);
}

/* ---------- columns ---------- */

export interface Col<T> {
  /** column id (`key` is accepted as an alias) */
  id?: string;
  key?: string;
  /** header content (`header` alias) */
  head?: ReactNode;
  header?: ReactNode;
  /** cell renderer (`render` alias) */
  cell?: (row: T, i: number) => ReactNode;
  render?: (row: T, i: number) => ReactNode;
  /** CSS grid track, e.g. "128px" or "minmax(220px,1.3fr)" (`width` alias). Default minmax(0,1fr). */
  w?: string;
  width?: string;
  right?: boolean;
  align?: "left" | "right";
  /** mono cell text (numbers, ids, times) */
  mono?: boolean;
  /** hide below a breakpoint; fold what matters into the first column */
  hideBelow?: "md" | "lg" | "xl";
  /** legacy: hidden below lg */
  desktop?: boolean;
  /** legacy: hidden below xl */
  wide?: boolean;
  /** client-side sort accessor; also lists the column in the Sort menu */
  sort?: (row: T) => string | number;
  /** server-side sortable (with `sort` + `onSortChange` on the table) */
  sortable?: boolean;
  sortLabel?: string;
  /** skeleton bar width ("60%", 40) */
  skeleton?: string | number;
}

interface NCol<T> { id: string; head: ReactNode; cell: (row: T, i: number) => ReactNode; track: string; right: boolean; mono: boolean; hide?: Bp; sort?: (row: T) => string | number; sortable: boolean; sortLabel: string; skeleton?: string | number }

function normalize<T>(c: Col<T>, i: number): NCol<T> {
  const id = c.id ?? c.key ?? String(i);
  return {
    id,
    head: c.head ?? c.header ?? "",
    cell: c.cell ?? c.render ?? (() => null),
    track: c.w ?? c.width ?? "minmax(0, 1fr)",
    right: c.right ?? c.align === "right",
    mono: !!c.mono,
    hide: c.hideBelow ?? (c.wide ? "xl" : c.desktop ? "lg" : undefined),
    sort: c.sort,
    sortable: !!c.sort || !!c.sortable,
    sortLabel: c.sortLabel ?? (typeof (c.head ?? c.header) === "string" ? String(c.head ?? c.header) : id),
    skeleton: c.skeleton,
  };
}

/** Bare % widths from older pages become fr tracks so the grid never overflows. */
function track(t: string) {
  const m = /^(\d+(?:\.\d+)?)%$/.exec(t.trim());
  return m ? `minmax(0, ${Number(m[1]) / 25}fr)` : t;
}

/* ---------- table ---------- */

export interface Pagination {
  /** 1-based index of the first row on this page */
  from?: number;
  to?: number;
  total?: number;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  pageSize?: number;
  onPageSize?: (n: number) => void;
}

export interface DataTableProps<T> {
  rows?: T[];
  rowKey: (r: T) => string;
  cols?: Col<T>[];
  columns?: Col<T>[];
  /** first load: skeleton rows (only when `rows` is undefined) */
  loading?: boolean;
  skeletonRows?: number;
  /** load error: shown under the head bar when there are no rows */
  error?: unknown;
  errorTitle?: ReactNode;
  onRetry?: () => void;
  /** designed empty state (no data at all) */
  empty?: ReactNode;
  /** true when filters/search are active (switches empty → filtered-empty) */
  filtered?: boolean;
  filteredEmpty?: ReactNode;
  onClearFilters?: () => void;
  /** sparse footer (rows < 5): text + contextual link. `false` disables it. */
  sparse?: { text?: ReactNode; link?: ReactNode } | false;
  rowHref?: (r: T) => string | undefined;
  onRowClick?: (r: T) => void;
  rowLabel?: (r: T) => string;
  offset?: number;
  /** dim rows while a new page loads */
  dim?: boolean;
  compact?: boolean;
  noun?: string;
  /** checkbox column (on automatically when bulkActions is given) */
  selectable?: boolean;
  selected?: Set<string>;
  onSelectedChange?: (s: Set<string>) => void;
  bulkActions?: (ids: string[], rows: T[]) => BulkAction[];
  /** controlled (server-side) sort; omit for client-side */
  sort?: SortState | null;
  onSortChange?: (s: SortState | null) => void;
  /** toolbar row above the head bar (prefer a separate <Toolbar/> under the tabs) */
  toolbar?: ReactNode;
  /** legacy: filter controls in a row with the Sort menu */
  filter?: ReactNode;
  /** show the Sort menu in the toolbar row (default: when a toolbar/filter is given) */
  sortMenu?: boolean;
  pagination?: Pagination;
  hideHead?: boolean;
  className?: string;
  style?: CSSProperties;
}

/**
 * Head = filled --raised bar (radius 8, 32px). Rows 44px (36 compact), hairline bottom, no vertical
 * dividers, no zebra. A clickable row is a stretched <a> so the whole row is the target and inner
 * buttons keep working. Sortable headers, checkbox column, bulk bar, skeleton / empty / filtered-empty /
 * error / sparse states and a pagination footer.
 */
export function DataTable<T>(props: DataTableProps<T>) {
  const {
    rows, rowKey, loading, skeletonRows = 8, error, errorTitle, onRetry, empty, filtered, filteredEmpty, onClearFilters,
    sparse, rowHref, onRowClick, rowLabel, offset = 0, dim, compact, noun = "row", selected, onSelectedChange, bulkActions,
    sort: sortProp, onSortChange, toolbar, filter, sortMenu, pagination, hideHead, className = "", style,
  } = props;
  const bp = useBreakpoints();
  const all = useMemo(() => (props.columns ?? props.cols ?? []).map(normalize), [props.columns, props.cols]);
  const cols = all.filter((c) => !c.hide || bp.has(c.hide));
  const selectable = props.selectable ?? !!bulkActions;

  const [innerSort, setInnerSort] = useState<SortState | null>(null);
  const controlledSort = onSortChange !== undefined;
  const sort = controlledSort ? sortProp ?? null : innerSort;
  const setSort = (s: SortState | null) => (controlledSort ? onSortChange!(s) : setInnerSort(s));

  const [innerSel, setInnerSel] = useState<Set<string>>(new Set());
  const sel = selected ?? innerSel;
  const setSel = (s: Set<string>) => (onSelectedChange ? onSelectedChange(s) : setInnerSel(s));

  const list = useMemo(() => {
    const r = [...(rows ?? [])];
    if (controlledSort || !sort) return r;
    const col = all.find((c) => c.id === sort.id);
    if (!col?.sort) return r;
    const val = col.sort;
    const dir = sort.dir === "asc" ? 1 : -1;
    return r.sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * dir; });
  }, [rows, sort, all, controlledSort]);

  const ids = list.map(rowKey);
  const picked = ids.filter((id) => sel.has(id));
  const allOn = ids.length > 0 && picked.length === ids.length;

  useEffect(() => {
    if (!picked.length) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !(e.target as HTMLElement)?.closest?.("[role=dialog]")) setSel(new Set()); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const template = [selectable ? "28px" : null, ...cols.map((c) => track(c.track))].filter(Boolean).join(" ");
  const grid: CSSProperties = { gridTemplateColumns: template };
  const busy = !!loading && rows === undefined;
  const failed = !busy && error != null && error !== "" && list.length === 0;
  const isEmpty = !busy && !failed && list.length === 0;
  const sortables = all.filter((c) => c.sortable);
  const toggleSort = (id: string) => setSort(sort?.id === id ? (sort.dir === "desc" ? { id, dir: "asc" } : null) : { id, dir: "desc" });
  const showToolbar = toolbar != null || filter != null;
  const showSparse = sparse !== false && !busy && list.length > 0 && list.length < 5 && !pagination?.hasNext && !pagination?.hasPrev;

  return (
    <div className={`pad ${className}`} style={style}>
      {showToolbar && (
        <div className="flex flex-wrap items-center gap-2 pb-2">
          {(sortMenu ?? true) && sortables.length > 0 && (
            <SortMenu options={sortables.map((c) => ({ id: c.id, label: c.sortLabel }))} value={sort} onChange={setSort} />
          )}
          {filter}
          {toolbar}
        </div>
      )}

      <div className="dt" data-compact={compact || undefined} role="table" aria-busy={busy || undefined} aria-label={`${noun}s`}>
        {!hideHead && (
          <div className="dt-head" role="row" style={grid} data-link={rowHref || onRowClick ? "" : undefined}>
            {selectable && (
              <div className="dt-cell chk" role="columnheader">
                <Checkbox checked={allOn} indeterminate={picked.length > 0 && !allOn} onChange={(v) => setSel(v ? new Set(ids) : new Set())} label={`Select all ${noun}s`} disabled={!ids.length} />
              </div>
            )}
            {cols.map((c) => {
              const on = sort?.id === c.id;
              return (
                <div key={c.id} className={`dt-cell ${c.right ? "r" : ""}`} role="columnheader" aria-sort={on ? (sort!.dir === "asc" ? "ascending" : "descending") : undefined}>
                  {c.sortable ? (
                    <button type="button" className="dt-sort" data-on={on || undefined} onClick={() => toggleSort(c.id)}>
                      {c.head}
                      {on ? (sort!.dir === "asc" ? <CaretUp size={10} weight="bold" /> : <CaretDown size={10} weight="bold" />) : null}
                    </button>
                  ) : c.head}
                </div>
              );
            })}
          </div>
        )}

        {busy && Array.from({ length: skeletonRows }).map((_, r) => (
          <div key={r} className="dt-row" style={grid} aria-hidden>
            {selectable && <div className="dt-cell chk"><Skeleton w={16} h={16} i={r} /></div>}
            {cols.map((c, ci) => (
              <div key={c.id} className={`dt-cell ${c.right ? "r" : ""}`}>
                <Skeleton i={r} w={c.skeleton ?? (ci === 0 ? `${60 + ((r * 7) % 20)}%` : c.right ? 40 : "55%")} style={c.right ? { marginLeft: "auto" } : undefined} />
              </div>
            ))}
          </div>
        ))}

        {failed && <div className="pt-1"><ErrorState title={errorTitle ?? `Couldn't load ${noun}s`} error={error} onRetry={onRetry} /></div>}

        {isEmpty && (
          <div className="pt-1">
            {filtered ? (filteredEmpty ?? (
              <Empty
                title={`No ${noun}s match`}
                description="Try a different search or clear the filters."
                action={onClearFilters ? <Button size="sm" onClick={onClearFilters}>Clear filters</Button> : undefined}
              />
            )) : (empty ?? <Empty title={`No ${noun}s yet`} />)}
          </div>
        )}

        {!busy && list.map((r, i) => {
          const id = rowKey(r);
          const href = rowHref?.(r);
          const on = sel.has(id);
          return (
            <div
              key={id} role="row" className="dt-row row-in" data-sel={on || undefined} data-link={href || onRowClick ? "" : undefined}
              style={{ ...grid, ["--i" as string]: i, opacity: dim ? 0.55 : 1 }}
              onClick={!href && onRowClick ? () => onRowClick(r) : undefined}
            >
              {href && (
                <a
                  className="dt-stretch" href={toHref(href)} aria-label={rowLabel?.(r) ?? `Open ${noun}`}
                  onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); navigate(href); }}
                />
              )}
              {selectable && (
                <div className="dt-cell chk" role="cell">
                  <Checkbox checked={on} onChange={(v) => { const n = new Set(sel); if (v) n.add(id); else n.delete(id); setSel(n); }} label={`Select ${noun} ${offset + i + 1}`} />
                </div>
              )}
              {cols.map((c) => (
                <div key={c.id} role="cell" className={`dt-cell ${c.right ? "r" : ""} ${c.mono ? "mono text-[12.5px] text-fg-2" : ""}`}>
                  {c.cell(r, offset + i)}
                </div>
              ))}
              {(href || onRowClick) && <ArrowUpRight size={12} className="dt-arrow absolute right-[8px] top-1/2 -translate-y-1/2 z-[1] pointer-events-none" aria-hidden />}
            </div>
          );
        })}

        {/* Sparse lists end with a plain footer line. No ghost rows here: they read as a stuck loading state. */}
        {showSparse && (
          <div className="dt-foot">
            <span>{sparse && sparse.text ? sparse.text : <>That's all <span className="mono">{list.length}</span> {list.length === 1 ? noun : `${noun}s`}.</>}</span>
            {sparse && sparse.link && <span className="text-fg-2">{sparse.link}</span>}
          </div>
        )}
      </div>

      {pagination && (pagination.hasPrev || pagination.hasNext) && (
        <div className="dt-pager">
          {pagination.from != null && (
            <span className="mono text-muted">
              {pagination.from.toLocaleString("en-US")}–{(pagination.to ?? pagination.from + list.length - 1).toLocaleString("en-US")}
              {pagination.total != null && <> of {pagination.total.toLocaleString("en-US")}</>}
            </span>
          )}
          {pagination.onPageSize && (
            <select className="input !h-[28px] !w-auto mono !text-[12px]" aria-label="Rows per page" value={pagination.pageSize} onChange={(e) => pagination.onPageSize!(Number(e.target.value))}>
              {[20, 40, 100].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          )}
          <button type="button" className="icon-btn" aria-label="Previous page" disabled={!pagination.hasPrev} onClick={pagination.onPrev} style={{ opacity: pagination.hasPrev ? 1 : 0.35 }}><CaretLeft size={13} /></button>
          <button type="button" className="icon-btn" aria-label="Next page" disabled={!pagination.hasNext} onClick={pagination.onNext} style={{ opacity: pagination.hasNext ? 1 : 0.35 }}><CaretRight size={13} /></button>
        </div>
      )}

      {bulkActions && <BulkBar count={picked.length} onClear={() => setSel(new Set())} actions={bulkActions(picked, list.filter((r) => sel.has(rowKey(r))))} />}
    </div>
  );
}

/* ---------- cursor pagination helper ---------- */

/**
 * Resend-style cursor paging over `after`/`before` ids. Keeps a stack of cursors so Prev works.
 * `const pg = useCursor(40); useApi(emailsApi.listPath({ limit: pg.limit, after: pg.after }))`.
 */
export function useCursor(initialLimit = 40) {
  const [limit, setLimit] = useState(initialLimit);
  const [stack, setStack] = useState<string[]>([]);
  const after = stack[stack.length - 1];
  return {
    limit,
    after,
    page: stack.length,
    from: stack.length * limit + 1,
    next: (lastId: string | undefined) => { if (lastId) setStack((s) => [...s, lastId]); },
    prev: () => setStack((s) => s.slice(0, -1)),
    reset: () => setStack([]),
    setLimit: (n: number) => { setLimit(n); setStack([]); },
  };
}
