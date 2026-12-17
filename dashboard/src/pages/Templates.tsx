import { useEffect } from "react";
import { ArrowRight, Plus } from "@phosphor-icons/react";
import {
  Button, CodeBlock, DataTable, Empty, Num, PageHeader, SearchInput, StatusBadge, Tabs, Time, Toolbar, setQuery, useAction, useCursor, useQueryParam, type Col,
} from "../ui";
import { qs, templatesApi, useApi, type List, type Template } from "../api";
import { href, navigate } from "../router";
import { TemplateThumb, VariableCount } from "../components/audience/TemplatePreview";
import { ApiButton } from "../components/audience/shared";

/* #/templates. DESIGN_SPEC §5.9. A table with thumbnails, never a card grid. */

/** New templates start in the visual editor. The editor code loads on demand so the list page stays light. */
async function createStarter() {
  const [{ emailHtmlFromDoc, emptyDoc }, { appendUnsubscribe }] = await Promise.all([import("../components/editor"), import("../components/broadcast/VisualContent")]);
  const text = (t: string) => ({ type: "text", text: t });
  const doc = appendUnsubscribe({
    ...emptyDoc(),
    content: { type: "doc", content: [
      { type: "paragraph", content: [text("Hi "), { type: "variable", attrs: { key: "first_name", fallback: "there" } }, text(",")] },
      { type: "paragraph", content: [text("Your order has shipped.")] },
    ] },
  });
  return templatesApi.create({
    name: "Untitled template", html: emailHtmlFromDoc(doc), editor_json: doc, subject: "Your order {{{ORDER_ID}}} has shipped",
    variables: [{ key: "ORDER_ID", type: "string", fallback_value: "#0000" }],
  });
}

export function useCreateTemplate() {
  return useAction(createStarter, { onSuccess: (r) => navigate(`/templates/${r.id}/edit`), error: "Couldn't create a template" });
}

export default function Templates() {
  const [status, setStatus] = useQueryParam("status");
  const [q, setQ] = useQueryParam("q");
  const pg = useCursor(20);
  const key = `${status}|${q}`;
  useEffect(() => { pg.reset(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [key]);
  const list = useApi<List<Template>>(`/templates${qs({ limit: pg.limit, after: pg.after, status: status || undefined, q: q.trim() || undefined })}`, 30000);
  const create = useCreateTemplate();

  const cols: Col<Template>[] = [
    { id: "thumb", head: "", w: "88px", skeleton: 64, hideBelow: "md", cell: (r) => <TemplateThumb id={r.id} updatedAt={r.updated_at} /> },
    {
      id: "name", head: "Name", w: "minmax(0, 2fr)", sort: (r) => r.name.toLowerCase(),
      cell: (r) => (
        <span className="block min-w-0">
          <span className="block truncate text-[13px] font-medium text-fg">{r.name}</span>
          <span className="block truncate mono text-[12px] text-faint">{r.alias ?? r.subject ?? r.id.slice(0, 8)}</span>
        </span>
      ),
    },
    {
      id: "status", head: "Status", w: "minmax(120px, 1fr)",
      cell: (r) => r.status === "published" && r.has_unpublished_versions
        ? <StatusBadge status="delivery_delayed" label="Edits pending" title="Published. The draft has changes that aren't live yet" />
        : <StatusBadge status={r.status} kind="generic" />,
    },
    { id: "vars", head: "Variables", w: "88px", right: true, hideBelow: "md", cell: (r) => <VariableCount id={r.id} updatedAt={r.updated_at} /> },
    { id: "updated", head: "Updated", w: "96px", right: true, hideBelow: "md", sort: (r) => r.updated_at, cell: (r) => <Time value={r.updated_at} className="text-[12px] text-muted" /> },
  ];

  return (
    <>
      <PageHeader
        title="Templates"
        sub={<>Reusable HTML with variables. Send with <span className="mono text-fg-2">{"template: { id, variables }"}</span>.</>}
        actions={
          <>
            <ApiButton title="Templates API" calls={[
              { method: "GET", path: "/templates", node: `const { data } = await resend.templates.list();` },
              { method: "POST", path: "/emails", body: { from: "Orders <orders@example.com>", to: "ines@harbourline.co", template: { id: "order-shipped", variables: { ORDER_ID: "#4821" } } } },
            ]} />
            <Button variant="primary" icon={<Plus size={14} weight="bold" />} busy={create.busy} onClick={() => void create.run()}>New template</Button>
          </>
        }
        tabs={
          <Tabs label="Template status" value={status} onChange={(v) => setStatus(v || null)} items={[{ id: "", label: "All" }, { id: "published", label: "Published" }, { id: "draft", label: "Drafts" }]} />
        }
      />
      <Toolbar refreshing={list.refreshing} failed={!!list.err && !!list.data}>
        <SearchInput value={q} onChange={(v) => setQ(v || null)} placeholder="Search by name or alias" />
      </Toolbar>
      <DataTable<Template>
        className="[&_.dt-row]:min-h-[60px]"
        rows={list.data?.data} rowKey={(r) => r.id} columns={cols} loading={list.loading} skeletonRows={6}
        error={list.err} onRetry={list.reload} errorTitle="Couldn't load templates" noun="template"
        rowHref={(r) => `/templates/${r.id}/edit`} rowLabel={(r) => `Edit ${r.name}`}
        filtered={!!(status || q)} onClearFilters={() => setQuery({ status: null, q: null })}
        filteredEmpty={
          <Empty
            title={q ? "No templates match that search." : status === "published" ? "Nothing published yet." : "No drafts."}
            description={q ? "Try the alias, or clear the search." : status === "published" ? "Open a draft and publish it to send with it." : "Every template has been published."}
            action={<Button size="sm" variant="ghost" onClick={() => setQuery({ status: null, q: null })}>Show all</Button>}
          />
        }
        empty={
          <Empty
            title="No templates"
            description={<>Templates keep transactional HTML out of your codebase. Variables use <span className="mono text-fg-2">{"{{{NAME|fallback}}}"}</span>.</>}
            action={<Button variant="primary" busy={create.busy} onClick={() => void create.run()} icon={<Plus size={14} weight="bold" />}>New template</Button>}
            code={<CodeBlock lang="bash" code={`curl -X POST ${window.location.origin}/emails \\\n  -H "Authorization: Bearer $ORANGEPOST_API_KEY" \\\n  -H 'Content-Type: application/json' \\\n  -d '{"from":"orders@example.com","to":"ines@harbourline.co","template":{"id":"order-shipped","variables":{"ORDER_ID":"#4821"}}}'`} />}
          />
        }
        sparse={{ text: <>That's all <Num>{list.data?.data.length ?? 0}</Num> {(list.data?.data.length ?? 0) === 1 ? "template" : "templates"}.</>, link: <a className="link" href={href("/broadcasts")}>Use one in a broadcast <ArrowRight size={12} /></a> }}
        pagination={{ from: pg.from, hasPrev: pg.page > 0, hasNext: !!list.data?.has_more, onPrev: pg.prev, onNext: () => pg.next(list.data?.data[list.data.data.length - 1]?.id) }}
      />
    </>
  );
}
