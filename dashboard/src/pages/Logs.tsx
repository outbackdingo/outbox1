import { useEffect } from "react";
import { logsApi, useApi, type RequestLog, type RequestLogDetail, type List } from "../api";
import { abs, rel } from "../format";
import {
  Button, CodeBlock, Drawer, Empty, ErrorState, FilterSelect, MetaGrid, PageHeader, SearchInput, Skeleton, StatusChip, Toolbar,
  DataTable, setQuery, useCursor, useQueryParam, type Col, type Tone,
} from "../ui";
import { ApiButton } from "../components/ApiDrawer";

/* Request logs: every authenticated API call (dashboard reads excluded), newest first, kept 30 days. */

const STATUS_OPTS = [{ value: "2xx", label: "2xx success" }, { value: "4xx", label: "4xx client error" }, { value: "5xx", label: "5xx server error" }];
const METHOD_OPTS = ["GET", "POST", "PATCH", "PUT", "DELETE"].map((m) => ({ value: m, label: m }));

const tone = (s: number): Tone => (s >= 500 ? "danger" : s >= 400 ? "warn" : s >= 300 ? "neutral" : "accent");
const StatusCode = ({ status }: { status: number }) => <StatusChip tone={tone(status)}><span className="mono">{status}</span></StatusChip>;

const COLS: Col<RequestLog>[] = [
  {
    id: "time", head: "Time", w: "96px", skeleton: 56,
    cell: (l) => <time className="mono text-[12px] text-muted whitespace-nowrap" title={abs(l.created_at)} dateTime={l.created_at}>{rel(l.created_at)}</time>,
  },
  { id: "method", head: "Method", w: "72px", mono: true, skeleton: 36, cell: (l) => <span className="text-[12px] text-fg-2">{l.method}</span> },
  {
    id: "path", head: "Path", w: "minmax(0,2fr)", skeleton: "70%",
    cell: (l) => (
      <div className="min-w-0 py-[6px]">
        <span className="mono text-[12.5px] block truncate">{l.endpoint}</span>
        <span className="md:hidden dt-sub truncate block mt-[2px]">{l.api_key_name ?? "Admin token"}</span>
      </div>
    ),
  },
  { id: "status", head: "Status", w: "76px", skeleton: 44, cell: (l) => <StatusCode status={l.response_status} /> },
  { id: "duration", head: "Duration", w: "84px", right: true, hideBelow: "md", mono: true, skeleton: 36, cell: (l) => <span className="text-[12px] text-muted">{l.duration_ms} ms</span> },
  { id: "key", head: "API key", w: "minmax(0,1fr)", hideBelow: "md", skeleton: "60%", cell: (l) => <span className="block truncate text-[13px] text-muted">{l.api_key_name ?? <span className="text-faint">Admin token</span>}</span> },
];

export function Logs() {
  const [status, setStatus] = useQueryParam("status");
  const [method, setMethod] = useQueryParam("method");
  const [q, setQ] = useQueryParam("q");
  const [open, setOpen] = useQueryParam("log");
  const pg = useCursor(40);
  const filterKey = [status, method, q].join("|");
  useEffect(() => { pg.reset(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [filterKey]);

  const params = { limit: pg.limit, after: pg.after, status: status || undefined, method: method || undefined, q: q || undefined };
  const list = useApi<List<RequestLog>>(logsApi.listPath(params), pg.page === 0 ? 10000 : 0);
  const rows = list.data?.data ?? [];
  const filtered = !!(status || method || q);
  const clearAll = () => setQuery({ status: null, method: null, q: null });

  return (
    <div>
      <PageHeader
        title="Logs"
        sub="Authenticated API requests, newest first. Bodies are shortened, secrets and attachment content are removed, and rows are kept for 30 days."
        actions={<ApiButton title="Logs API" requests={[{ method: "GET", path: logsApi.listPath({ limit: 20 }), label: "List logs" }, { method: "GET", path: "/logs/{id}", label: "Retrieve a log" }]} />}
      />
      <Toolbar refreshing={list.refreshing} failed={!!list.err && !!list.data}>
        <SearchInput value={q} onChange={(v) => setQ(v.trim() || null)} placeholder="Search paths…" />
        <FilterSelect label="Status" allLabel="All statuses" value={status} onChange={(v) => setStatus(v || null)} options={STATUS_OPTS} width={200} />
        <FilterSelect label="Method" allLabel="All methods" value={method} onChange={(v) => setMethod(v || null)} options={METHOD_OPTS} width={160} />
      </Toolbar>

      <DataTable<RequestLog>
        className="mt-2"
        rows={list.data ? rows : undefined}
        rowKey={(l) => l.id}
        cols={COLS}
        noun="request"
        loading={list.loading}
        skeletonRows={12}
        error={list.err ?? list.error}
        errorTitle="Couldn't load logs"
        onRetry={list.reload}
        filtered={filtered}
        onClearFilters={clearAll}
        onRowClick={(l) => setOpen(l.id)}
        rowLabel={(l) => `Open ${l.method} ${l.endpoint}`}
        dim={list.refreshing && pg.page > 0}
        filteredEmpty={
          <Empty title="No requests match these filters." description="Clear the filters to see every request." ghostWidths={[72, 220, 48]}
            action={<Button variant="ghost" size="sm" onClick={clearAll}>Clear filters</Button>} />
        }
        empty={
          <Empty
            title="No requests logged yet"
            description="Calls made with an API key show up here within a second. Reads from this dashboard are not logged."
            ghostWidths={[72, 220, 48]}
            action={<Button variant="primary" size="sm" to="/api-keys">Create an API key</Button>}
          />
        }
        sparse={false}
        offset={(pg.from ?? 1) - 1}
        pagination={{
          from: pg.from, to: pg.from + rows.length - 1, hasPrev: pg.page > 0, hasNext: !!list.data?.has_more,
          onPrev: pg.prev, onNext: () => pg.next(list.data?.data[list.data.data.length - 1]?.id), pageSize: pg.limit, onPageSize: pg.setLimit,
        }}
      />
      <LogDrawer id={open || null} onClose={() => setOpen(null)} />
    </div>
  );
}
export default Logs;

const pretty = (v: unknown) => (v == null ? null : typeof v === "string" ? v : JSON.stringify(v, null, 2));

function LogDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const log = useApi<RequestLogDetail>(id ? logsApi.getPath(id) : null);
  const l = log.data;
  return (
    <Drawer open={!!id} onClose={onClose} width={640} label="Request log" title={l ? <span className="mono text-[13px]">{l.method} {l.endpoint}</span> : "Request"} sub={l ? abs(l.created_at) : undefined}>
      {log.err && !l ? <ErrorState title="Couldn't load this request" error={log.err} onRetry={log.reload} /> : !l ? (
        <div className="grid gap-3 p-1" aria-busy="true"><Skeleton h={14} w="40%" /><Skeleton h={14} w="60%" /><Skeleton h={120} /></div>
      ) : (
        <div className="grid gap-6">
          <MetaGrid drawer items={[
            { label: "Status", value: <StatusCode status={l.response_status} /> },
            { label: "Duration", value: <span className="mono">{l.duration_ms} ms</span> },
            { label: "API key", value: l.api_key_name ?? (l.api_key_id ? l.api_key_id : "Admin token") },
            { label: "IP", value: l.ip, mono: true },
            { label: "User agent", value: l.user_agent, span: true },
            { label: "Request ID", value: <span className="mono text-[12px]">{l.id}</span>, copy: l.id, span: true },
          ]} />
          <div>
            <div className="eyebrow mb-2">Request body</div>
            {pretty(l.request_body) ? <CodeBlock flat lang="json" code={pretty(l.request_body)!} maxHeight={280} /> : <p className="text-[13px] text-faint">No body.</p>}
          </div>
          <div>
            <div className="eyebrow mb-2">Response body</div>
            {pretty(l.response_body) ? <CodeBlock flat lang="json" code={pretty(l.response_body)!} maxHeight={320} /> : <p className="text-[13px] text-faint">No body.</p>}
          </div>
        </div>
      )}
    </Drawer>
  );
}
