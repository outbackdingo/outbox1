import { useEffect, useMemo, useState } from "react";
import { PencilSimple, Plus, Trash, Warning } from "@phosphor-icons/react";
import { apiKeysApi, domainsApi, useApi, type ApiKey, type Domain, type List } from "../api";
import { parseTime } from "../format";
import {
  Button, Callout, Chip, CodeBlock, Combobox, CopyButton, DataTable, Empty, Field, IconButton, Input, Modal, Num, PageHeader, SearchInput,
  Segmented, Time, Toolbar, useAction, useQueryParam, type Col,
} from "../ui";
import { ApiButton } from "../components/ApiDrawer";

const DAY = 86400e3;
const origin = () => (typeof location === "undefined" ? "https://orangepost.example.com" : location.origin);

function sdkTabs(token: string) {
  return [
    {
      id: "node", label: "Node", lang: "js",
      code: `// npm i resend\n// RESEND_BASE_URL=${origin()}\nimport { Resend } from "resend";\n\nconst resend = new Resend("${token}");\n\nawait resend.emails.send({\n  from: "Lumen <hello@mail.example.com>",\n  to: ["ines@example.com"],\n  subject: "Your receipt",\n  html: "<p>Thanks for your order.</p>",\n});`,
    },
    {
      id: "curl", label: "cURL", lang: "bash",
      code: `curl -X POST ${origin()}/emails \\\n  -H "Authorization: Bearer ${token}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"from":"Lumen <hello@mail.example.com>","to":["ines@example.com"],"subject":"Your receipt","html":"<p>Thanks for your order.</p>"}'`,
    },
  ];
}

/* ---------- create ---------- */

function CreateKeyModal({ open, onClose, onCreated, domains }: { open: boolean; onClose: () => void; onCreated: () => void; domains: Domain[] }) {
  const [name, setName] = useState("");
  const [perm, setPerm] = useState<ApiKey["permission"]>("sending_access");
  const [domain, setDomain] = useState<string>("");
  const [token, setToken] = useState<string | null>(null);
  const create = useAction(
    () => apiKeysApi.create({ name: name.trim(), permission: perm, ...(perm === "sending_access" && domain ? { domain_id: domain } : {}) }),
    { onSuccess: (r) => { setToken(r.token); onCreated(); } },
  );
  const close = () => { onClose(); window.setTimeout(() => { setName(""); setPerm("sending_access"); setDomain(""); setToken(null); create.reset(); }, 200); };
  const valid = name.trim().length > 0 && name.trim().length <= 50;

  if (token) {
    return (
      <Modal open={open} onClose={close} title="Key created" sub={<>Copy <span className="text-fg">{name.trim()}</span> now.</>} width={560}
        footer={<Button variant="primary" onClick={close}>Done</Button>}
      >
        <Field label="API key">
          <div className="flex items-center gap-2">
            <Input mono readOnly value={token} onFocus={(e) => e.currentTarget.select()} aria-label="New API key" />
            <CopyButton text={token} label="Copy" size="md" />
          </div>
        </Field>
        <Callout flat tone="warn" className="mt-4" title="You won't see this again.">Orangepost stores only a hash. If you lose it, delete the key and create another.</Callout>
        <div className="mt-5"><CodeBlock flat tabs={sdkTabs(token)} /></div>
      </Modal>
    );
  }

  return (
    <Modal
      open={open} onClose={close} title="Create API key" sub="One key per app, so you can revoke one without touching the others."
      footer={<><Button variant="ghost" kbd="Esc" onClick={close}>Cancel</Button><Button variant="primary" kbd="⌘↵" disabled={!valid} busy={create.busy} onClick={() => create.run()}>Create key</Button></>}
    >
      <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); if (valid) void create.run(); }}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (valid && !create.busy) void create.run(); } }}>
        <Field label="Name" hint="For example production, ci or billing-worker." error={create.field === "name" ? create.error : undefined}>
          <Input autoFocus maxLength={50} placeholder="production" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Permission" hint={perm === "full_access" ? "Can call every endpoint, including keys, webhooks and the dashboard sign-in." : "Can only send email. Safe to ship inside an app server."}>
          <Segmented label="Permission" value={perm} onChange={setPerm} options={[{ id: "full_access", label: "Full access" }, { id: "sending_access", label: "Sending only" }]} />
        </Field>
        {perm === "sending_access" && (
          <Field label="Domain" optional hint="Restrict this key to one sending domain. Other From domains get a 403.">
            <Combobox
              label="Domain" value={domain || "__all"} onChange={(v) => setDomain(v === "__all" ? "" : v)} width={300}
              options={[{ value: "__all", label: "All domains" }, ...domains.map((d) => ({ value: d.id ?? d.name, label: d.name }))]}
              searchPlaceholder="Search domains" empty="No domains yet."
            />
          </Field>
        )}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/* ---------- rename / delete ---------- */

function RenameModal({ k, onClose, onDone }: { k: ApiKey | null; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [seen, setSeen] = useState<string | null>(null);
  if (k && seen !== k.id) { setSeen(k.id); setName(k.name); }
  const save = useAction(() => apiKeysApi.update(k!.id, { name: name.trim() }), { success: "Key renamed", onSuccess: () => { onDone(); onClose(); } });
  const valid = !!name.trim() && name.trim() !== k?.name;
  return (
    <Modal open={!!k} onClose={onClose} title="Rename key"
      footer={<><Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!valid} busy={save.busy} onClick={() => save.run()}>Save</Button></>}
    >
      <Field label="Name" error={save.field === "name" ? save.error : undefined}>
        <Input autoFocus maxLength={50} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && valid) save.run(); }} />
      </Field>
    </Modal>
  );
}

function DeleteModal({ k, onClose, onDone }: { k: ApiKey | null; onClose: () => void; onDone: () => void }) {
  const del = useAction(() => apiKeysApi.remove(k!.id), { success: "Key deleted", onSuccess: () => { onDone(); onClose(); } });
  return (
    <Modal open={!!k} onClose={onClose} title="Delete this key?"
      sub={k ? <>Requests signed with <span className="mono text-fg-2">{k.prefix}…</span> start failing with <span className="mono">403 invalid_api_key</span> right away.</> : undefined}
      footer={<><Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button><Button variant="danger-solid" busy={del.busy} onClick={() => del.run()}>Delete {k?.name}</Button></>}
    />
  );
}

/* ---------- page ---------- */

function LastUsed({ v }: { v?: string | null }) {
  const t = parseTime(v)?.getTime();
  if (!t) return <span className="text-[12.5px] text-faint">Never</span>;
  const days = Math.floor((Date.now() - t) / DAY);
  return (
    <span className="inline-flex items-center gap-[6px]">
      {days > 30 && <span title={`Unused for ${days} days`} aria-label={`Unused for ${days} days`} className="inline-flex"><Warning size={12} weight="bold" className="text-warn" /></span>}
      <Time value={v} className="text-[12.5px] text-muted" />
    </span>
  );
}

const permLabel = (p: ApiKey["permission"]) => (p === "full_access" ? "Full access" : "Sending");

export function ApiKeys() {
  const res = useApi<{ data: ApiKey[] }>(apiKeysApi.listPath(), 60000);
  const doms = useApi<List<Domain>>(domainsApi.listPath());
  const [q, setQ] = useQueryParam("q");
  const [creating, setCreating] = useState(false);
  // ⌘K "Create API key" lands here with ?new=1.
  const [newParam, setNewParam] = useQueryParam("new");
  useEffect(() => { if (newParam === "1") { setCreating(true); setNewParam(null); } }, [newParam, setNewParam]);
  const [renaming, setRenaming] = useState<ApiKey | null>(null);
  const [deleting, setDeleting] = useState<ApiKey | null>(null);
  const all = res.data?.data;
  const domainName = (id?: string | null) => (id ? doms.data?.data.find((d) => d.id === id || d.name === id)?.name ?? id : null);
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n ? all?.filter((k) => `${k.name} ${k.prefix}`.toLowerCase().includes(n)) : all;
  }, [all, q]);

  const cols: Col<ApiKey>[] = [
    {
      id: "name", head: "Name", w: "minmax(0, 1.2fr)", sort: (k) => k.name.toLowerCase(),
      cell: (k) => (
        <span className="min-w-0 block">
          <span className="block truncate text-[13px] font-medium text-fg">{k.name}</span>
          <span className="md:hidden flex items-center gap-2 mt-[2px]">
            <span className="mono text-[11px] text-faint">{k.prefix}…</span>
            <span className="text-[12px] text-faint">· {permLabel(k.permission)}</span>
          </span>
        </span>
      ),
    },
    { id: "token", head: "Token", w: "132px", hideBelow: "md", cell: (k) => <Chip mono className="!rounded-[4px] !text-[11px]">{k.prefix}…</Chip> },
    { id: "perm", head: "Permission", w: "112px", hideBelow: "lg", sort: (k) => k.permission, cell: (k) => <span className={`text-[12.5px] ${k.permission === "full_access" ? "text-fg-2" : "text-muted"}`}>{permLabel(k.permission)}</span> },
    { id: "domain", head: "Domain", w: "minmax(0, 0.8fr)", hideBelow: "xl", cell: (k) => (k.domain_id ? <span className="truncate text-[12.5px] text-fg-2">{domainName(k.domain_id)}</span> : <span className="text-[12.5px] text-faint">All domains</span>) },
    { id: "used", head: "Last used", w: "112px", right: true, hideBelow: "md", sort: (k) => parseTime(k.last_used_at)?.getTime() ?? 0, cell: (k) => <LastUsed v={k.last_used_at} /> },
    { id: "created", head: "Created", w: "96px", right: true, hideBelow: "lg", sort: (k) => parseTime(k.created_at)?.getTime() ?? 0, cell: (k) => <Time value={k.created_at} className="text-[12.5px] text-muted" /> },
    {
      id: "act", head: <span className="sr-only">Actions</span>, w: "76px", right: true,
      cell: (k) => (
        <span className="inline-flex items-center justify-end gap-1">
          <IconButton size="sm" label={`Rename ${k.name}`} icon={<PencilSimple size={14} />} onClick={() => setRenaming(k)} />
          <IconButton size="sm" label={`Delete ${k.name}`} icon={<Trash size={14} />} onClick={() => setDeleting(k)} className="hover:!text-danger" />
        </span>
      ),
    },
  ];

  const createBtn = <Button variant="primary" icon={<Plus size={14} weight="bold" />} onClick={() => setCreating(true)}>Create key</Button>;

  return (
    <div>
      <PageHeader
        title="API keys"
        sub={<>Keys start with <span className="mono text-fg-2">ob_</span>. The SDK sends them as a Bearer token.</>}
        actions={<><ApiButton title="Create an API key" requests={{ method: "POST", path: "/api-keys", body: { name: "production", permission: "sending_access" } }} />{createBtn}</>}
      />
      {(all?.length ?? 0) > 0 && (
        <Toolbar refreshing={res.refreshing} failed={!!res.err && !!all}>
          <SearchInput value={q} onChange={(v) => setQ(v || null)} placeholder="Search keys by name or prefix" />
        </Toolbar>
      )}
      <DataTable
        rows={rows} rowKey={(k) => k.id} cols={cols} loading={res.loading} skeletonRows={4} noun="key"
        error={res.err} onRetry={res.reload} errorTitle="Couldn't load API keys"
        filtered={!!q.trim()} onClearFilters={() => setQ(null)}
        sparse={{ link: <button type="button" className="link" onClick={() => setCreating(true)}>Create another →</button> }}
        empty={
          <Empty
            title="No API keys"
            description="The dashboard uses the admin token. Create a key for each app that sends mail."
            action={createBtn}
            secondary={<Button variant="ghost" to="/setup">Setup guide →</Button>}
          />
        }
      />
      {(all?.length ?? 0) > 0 && (
        <p className="pad mt-6 text-[12px] text-faint max-w-[80ch]">
          Keys unused for more than <Num>30</Num> days are marked <Warning size={11} weight="bold" className="inline text-warn align-[-1px]" />. Delete keys you no longer recognise.
        </p>
      )}
      <CreateKeyModal open={creating} onClose={() => setCreating(false)} onCreated={res.reload} domains={doms.data?.data ?? []} />
      <RenameModal k={renaming} onClose={() => setRenaming(null)} onDone={res.reload} />
      <DeleteModal k={deleting} onClose={() => setDeleting(null)} onDone={res.reload} />
    </div>
  );
}

export default ApiKeys;
