import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Copy,
  Lightning,
  PaperPlaneTilt,
  Plus,
  Pulse,
  Sparkle,
  Trash,
  X,
} from "@phosphor-icons/react";
import {
  automationsApi,
  eventsApi,
  useApi,
  type AutomationListItem,
  type CustomEvent,
  type EventLog,
  type EventsListResponse,
  type List,
} from "../api";
import { navigate } from "../router";
import {
  Button,
  DataTable,
  Drawer,
  Empty,
  Modal,
  Num,
  PageHeader,
  SearchInput,
  Tabs,
  Time,
  Toolbar,
  toast,
  useQueryParam,
  type Col,
} from "../ui";
import { ApiButton } from "../components/ApiDrawer";
import { openChatGptDock } from "../components/ChatGptDock";
import { STARTER_RECIPES, STEP_CATALOG, type StarterRecipe } from "../components/automation/catalog";

export default function Automations() {
  // Available width changes when the assistant opens, independently of the viewport.
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);
  const [tab, setTab] = useQueryParam("tab");
  const activeTab = tab === "events" || tab === "logs" ? tab : "workflows";
  const [q, setQ] = useQueryParam("q");

  const autos = useApi<List<AutomationListItem>>(automationsApi.listPath(), 15000);
  const eventsRes = useApi<EventsListResponse>(eventsApi.listPath(), 30000);
  const logsRes = useApi<List<EventLog>>(activeTab === "logs" ? eventsApi.logsPath() : null, 10000);

  const [newModal, setNewModal] = useState(false);
  const [creating, setCreating] = useState<string | null>(null);

  // Create custom event modal
  const [eventModal, setEventModal] = useState(false);
  const [evName, setEvName] = useState("");
  const [evDesc, setEvDesc] = useState("");
  const [evFields, setEvFields] = useState<{ key: string; type: "string" | "number" | "boolean" | "date" }[]>([
    { key: "plan", type: "string" },
  ]);
  const [savingEv, setSavingEv] = useState(false);

  // Send live event drawer
  const [fireDrawer, setFireDrawer] = useState(false);
  const [fireEvent, setFireEvent] = useState("user.created");
  const [fireEmail, setFireEmail] = useState("alex@example.com");
  const [firePayload, setFirePayload] = useState('{\n  "plan": "pro"\n}');
  const [firing, setFiring] = useState(false);

  const createFromRecipe = async (recipe: StarterRecipe) => {
    setCreating(recipe.id);
    try {
      const created = await automationsApi.create({
        name: recipe.id === "blank" ? "Untitled automation" : recipe.name,
        description: recipe.id === "blank" ? null : recipe.description,
        status: "disabled",
        steps: recipe.steps,
        connections: recipe.connections,
      });
      setNewModal(false);
      navigate(`/automations/${created.id}/edit`);
    } catch (e: any) {
      toast.error("Couldn't create automation", { body: e?.message ?? String(e) });
    } finally {
      setCreating(null);
    }
  };

  const toggleStatus = async (row: AutomationListItem) => {
    const next = row.status === "enabled" ? "disabled" : "enabled";
    try {
      await automationsApi.update(row.id, { status: next });
      toast.success(next === "enabled" ? `Enabled "${row.name}"` : `Paused "${row.name}"`);
      autos.reload();
    } catch (e: any) {
      toast.error("Couldn't update status", { body: e?.message ?? String(e) });
    }
  };

  const filteredAutos = useMemo(() => {
    if (!autos.data) return undefined;
    const n = q.trim().toLowerCase();
    if (!n) return autos.data.data;
    return autos.data.data.filter((a) => `${a.name} ${a.trigger_event} ${a.description ?? ""}`.toLowerCase().includes(n));
  }, [autos.data, q]);

  const autoCols: Col<AutomationListItem>[] = [
    {
      id: "name",
      head: "Workflow",
      w: "minmax(0, 2fr)",
      cell: (a) => (
        <div className="min-w-0 py-2 overflow-hidden">
          <div className="dt-primary truncate">{a.name}</div>
          <div className="flex items-center gap-1.5 mt-0.5 min-w-0 overflow-hidden">
            <span className="chip mono text-[10.5px] max-w-[160px] truncate">
              <Lightning size={10} weight="fill" className="flex-none" style={{ color: "var(--accent)" }} />
              <span className="truncate">{a.trigger_event}</span>
            </span>
            <span className="text-[11.5px] text-faint whitespace-nowrap flex-none">
              {a.step_count} {a.step_count === 1 ? "step" : "steps"}
            </span>
          </div>
        </div>
      ),
    },
    {
      id: "steps",
      head: "Nodes",
      w: "148px",
      hideBelow: "xl",
      cell: (a) => (
        <div className="flex items-center gap-1">
          {a.step_types.slice(0, 5).map((t) => {
            const m = STEP_CATALOG[t];
            if (!m) return null;
            const I = m.Icon;
            return (
              <span
                key={t}
                title={m.label}
                className="w-6 h-6 rounded-md grid place-items-center bg-active text-muted"
              >
                <I size={13} />
              </span>
            );
          })}
        </div>
      ),
    },
    {
      id: "status",
      head: "Status",
      w: "120px",
      cell: (a) => (
        <div className="flex items-center gap-2" data-interactive="true" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            role="switch"
            aria-checked={a.status === "enabled"}
            aria-label={`Toggle ${a.name}`}
            className="toggle"
            onClick={() => void toggleStatus(a)}
          />
          <span className="text-[12px] text-muted">{a.status === "enabled" ? "Active" : "Paused"}</span>
        </div>
      ),
    },
    {
      id: "runs",
      head: "Runs",
      w: "96px",
      right: true,
      mono: true,
      hideBelow: "md",
      cell: (a) => (a.stats.total ? <Num>{a.stats.total}</Num> : <span className="text-faint font-sans">—</span>),
    },
    {
      id: "completed",
      head: "Completed",
      w: "96px",
      right: true,
      mono: true,
      hideBelow: "md",
      cell: (a) =>
        a.stats.total ? (
          <span style={{ color: a.stats.failed > 0 ? "var(--warn)" : "var(--ok)" }}>
            {Math.round((a.stats.completed / a.stats.total) * 100)}%
          </span>
        ) : (
          <span className="text-faint font-sans">—</span>
        ),
    },
    {
      id: "updated",
      head: "Updated",
      w: "92px",
      right: true,
      cell: (a) => <Time value={a.updated_at} className="text-[12px] text-faint" />,
    },
    {
      id: "actions",
      head: "",
      w: "68px",
      right: true,
      cell: (a) => (
        <div className="flex items-center gap-0.5 justify-end" data-interactive="true" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="icon-btn"
            title="Duplicate"
            onClick={async () => {
              await automationsApi.duplicate(a.id);
              toast.success("Duplicated automation");
              autos.reload();
            }}
          >
            <Copy size={13} />
          </button>
          <button
            type="button"
            className="icon-btn hover:text-[var(--danger)]"
            title="Delete"
            onClick={async () => {
              await automationsApi.remove(a.id);
              toast.success(`Deleted "${a.name}"`);
              autos.reload();
            }}
          >
            <Trash size={13} />
          </button>
        </div>
      ),
    },
  ];

  const handleCreateEvent = async () => {
    const cleanName = evName.trim();
    if (!cleanName) return;
    setSavingEv(true);
    try {
      const schema: Record<string, "string" | "number" | "boolean" | "date"> = {};
      for (const f of evFields) {
        if (f.key.trim()) schema[f.key.trim()] = f.type;
      }
      await eventsApi.create({
        name: cleanName,
        description: evDesc.trim() || null,
        schema: Object.keys(schema).length ? schema : null,
      });
      toast.success(`Created event "${cleanName}"`);
      setEventModal(false);
      setEvName("");
      setEvDesc("");
      eventsRes.reload();
    } catch (e: any) {
      toast.error("Couldn't create event", { body: e?.message ?? String(e) });
    } finally {
      setSavingEv(false);
    }
  };

  const handleFireEvent = async () => {
    let payload: Record<string, unknown> = {};
    try {
      payload = firePayload.trim() ? JSON.parse(firePayload) : {};
    } catch {
      toast.error("Payload must be valid JSON");
      return;
    }
    setFiring(true);
    try {
      const res = await eventsApi.send({
        event: fireEvent.trim(),
        email: fireEmail.trim(),
        payload,
      });
      toast.success(`Fired "${res.event}"`, {
        body: `${res.runs_triggered.length} started · ${res.runs_resumed.length} resumed`,
      });
      setFireDrawer(false);
      autos.reload();
      eventsRes.reload();
      if (activeTab === "logs") logsRes.reload();
    } catch (e: any) {
      toast.error("Couldn't send event", { body: e?.message ?? String(e) });
    } finally {
      setFiring(false);
    }
  };

  const eventCols: Col<CustomEvent>[] = [
    {
      id: "name",
      head: "Event name",
      w: "minmax(0, 1.5fr)",
      cell: (e) => (
        <div className="py-2 min-w-0">
          <div className="dt-primary mono truncate">{e.name}</div>
          {e.description && <div className="dt-sub truncate">{e.description}</div>}
        </div>
      ),
    },
    {
      id: "schema",
      head: "Typed schema",
      w: "minmax(0, 1.5fr)",
      hideBelow: "md",
      cell: (e) =>
        e.schema && Object.keys(e.schema).length ? (
          <div className="flex flex-wrap gap-1 py-1">
            {Object.entries(e.schema).map(([k, t]) => (
              <span key={k} className="chip mono text-[11px]">
                {k}: <span className="text-faint">{t}</span>
              </span>
            ))}
          </div>
        ) : (
          <span className="text-[12px] text-faint">Any JSON payload</span>
        ),
    },
    {
      id: "flows",
      head: "Workflows",
      w: "90px",
      right: true,
      mono: true,
      cell: (e) => e.automations_count ?? 0,
    },
    {
      id: "fires",
      head: "Fired",
      w: "80px",
      right: true,
      mono: true,
      cell: (e) => e.fires_30d ?? 0,
    },
    {
      id: "actions",
      head: "",
      w: "74px",
      right: true,
      cell: (e) => (
        <div className="flex items-center justify-end gap-0.5" data-interactive="true">
          <button
            type="button"
            className="icon-btn"
            title="Send live event"
            onClick={() => {
              setFireEvent(e.name);
              setFireDrawer(true);
            }}
          >
            <PaperPlaneTilt size={13} />
          </button>
          <button
            type="button"
            className="icon-btn hover:text-[var(--danger)]"
            title="Delete event"
            onClick={async () => {
              await eventsApi.remove(e.name);
              toast.success(`Deleted "${e.name}"`);
              eventsRes.reload();
            }}
          >
            <Trash size={13} />
          </button>
        </div>
      ),
    },
  ];

  const logCols: Col<EventLog>[] = [
    {
      id: "event",
      head: "Event",
      w: "minmax(0, 1.2fr)",
      cell: (l) => (
        <div className="py-2 flex items-center gap-2 min-w-0">
          <span className="chip mono text-[11px]">{l.event}</span>
          <span className="text-[11px] text-faint">{l.source}</span>
        </div>
      ),
    },
    {
      id: "contact",
      head: "Contact",
      w: "minmax(0, 1.2fr)",
      cell: (l) => <span className="mono text-[12.5px] text-fg-2 truncate block">{l.contact_email ?? "—"}</span>,
    },
    {
      id: "impact",
      head: "Impact",
      w: "150px",
      hideBelow: "md",
      cell: (l) => (
        <span className="text-[12px] text-muted mono">
          {l.runs_triggered} started{l.runs_resumed ? ` · ${l.runs_resumed} resumed` : ""}
        </span>
      ),
    },
    {
      id: "at",
      head: "Time",
      w: "96px",
      right: true,
      cell: (l) => <Time value={l.created_at} className="text-[12px] text-faint" />,
    },
  ];

  return (
    <div ref={container}>
      <PageHeader
        title="Automations"
        sub="Start a workflow when a contact, email or app event changes."
        actions={
          <>
            <ApiButton
              title="Automations & Events API"
              requests={[
                {
                  method: "POST",
                  path: "/events/send",
                  label: "Send an event",
                  body: { event: "user.created", email: "alex@acme.com", payload: { plan: "pro" } },
                },
                {
                  method: "POST",
                  path: "/automations",
                  label: "Create an automation",
                  body: {
                    name: "Welcome series",
                    status: "enabled",
                    steps: [
                      { key: "start", type: "trigger", config: { eventName: "user.created" } },
                      {
                        key: "welcome",
                        type: "send_email",
                        config: { from: "hi@example.com", subject: "Welcome!", html: "<p>Hello!</p>" },
                      },
                    ],
                    connections: [{ from: "start", to: "welcome", type: "default" }],
                  },
                },
                { method: "GET", path: "/automations", label: "List automations" },
              ]}
            />
            {activeTab === "events" ? (
              <>
                <Button variant="secondary" icon={<PaperPlaneTilt size={14} />} onClick={() => setFireDrawer(true)}>
                  Send event
                </Button>
                <Button variant="primary" icon={<Plus size={14} weight="bold" />} onClick={() => setEventModal(true)}>
                  New event
                </Button>
              </>
            ) : (
              <>
                <Button variant="secondary" icon={<Sparkle size={14} />} onClick={() => openChatGptDock("workflow-architect")}>
                  Build with ChatGPT
                </Button>
                <Button variant="primary" icon={<Plus size={14} weight="bold" />} onClick={() => setNewModal(true)}>
                  New automation
                </Button>
              </>
            )}
          </>
        }
        tabs={
          <Tabs
            label="Automations sections"
            value={activeTab}
            onChange={(v) => setTab(v === "workflows" ? null : v)}
            items={[
              { id: "workflows", label: "Workflows", count: autos.data?.data.length ?? null },
              {
                id: "events",
                label: "Events",
                count: eventsRes.data ? eventsRes.data.data.length + eventsRes.data.system_events.length : null,
              },
              { id: "logs", label: "Event log" },
            ]}
          />
        }
      />

      {/* WORKFLOWS TAB */}
      {activeTab === "workflows" && (
        <>
          <Toolbar refreshing={autos.refreshing} failed={!!autos.err && !!autos.data}>
            <SearchInput value={q} onChange={(v) => setQ(v || null)} placeholder="Search workflows or trigger events…" />
            <Button variant="secondary" size="sm" icon={<PaperPlaneTilt size={13} />} onClick={() => setFireDrawer(true)}>
              Send live event
            </Button>
          </Toolbar>

          {autos.data && autos.data.data.length === 0 ? (
            <div className="pad pt-4 space-y-6">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <h2 className="t-h2">Start from a recipe</h2>
                  <p className="caption mt-0.5">Pick a pre-wired workflow, generate one with ChatGPT, or build from scratch.</p>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {STARTER_RECIPES.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    disabled={creating !== null}
                    onClick={() => void createFromRecipe(r)}
                    className="panel panel-pad text-left hover:border-line-strong transition-colors flex flex-col gap-2 group"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[14px] font-semibold text-fg group-hover:text-accent transition-colors">
                        {r.name}
                      </span>
                      <span className="chip text-[11px]">{r.tag}</span>
                    </div>
                    <p className="text-[12.5px] text-muted">{r.description}</p>
                    <div className="flex items-center gap-1.5 mt-auto pt-2 text-[11.5px] text-faint">
                      <span className="mono">{r.steps.length} {r.steps.length === 1 ? "node" : "nodes"}</span>
                      <ArrowRight size={12} className="ml-auto group-hover:translate-x-0.5 transition-transform" />
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <DataTable<AutomationListItem>
              noun="automation"
              rows={filteredAutos}
              rowKey={(a) => a.id}
              cols={autoCols.filter(col => width >= ({
                steps: 910, updated: 700, completed: 580, runs: 480, actions: 410,
              }[col.id ?? ""] ?? 0))}
              loading={autos.loading}
              error={autos.err}
              errorTitle="Couldn't load automations"
              onRetry={autos.reload}
              rowHref={(a) => `/automations/${a.id}/edit`}
              empty={
                <Empty
                  title="No matching automations"
                  description="Try a different search or create a new workflow."
                  action={<Button variant="primary" onClick={() => setNewModal(true)}>New automation</Button>}
                />
              }
            />
          )}
        </>
      )}

      {/* EVENTS TAB */}
      {activeTab === "events" && (
        <div className="space-y-8 pt-2">
          <section>
            <div className="pad mb-3 flex items-center justify-between">
              <div>
                <h2 className="t-h2">Custom events</h2>
                <p className="caption">Fire these from your app via <span className="mono">POST /events/send</span> with optional typed schemas.</p>
              </div>
            </div>
            <DataTable<CustomEvent>
              noun="custom event"
              rows={eventsRes.data?.data}
              rowKey={(e) => e.id}
              cols={eventCols}
              loading={eventsRes.loading}
              error={eventsRes.err}
              onRetry={eventsRes.reload}
              empty={
                <Empty
                  title="No custom event schemas yet"
                  description="Define schemas like user.created or order.completed to validate incoming payloads, or send ad-hoc events directly."
                  action={<Button variant="primary" onClick={() => setEventModal(true)}>Create custom event</Button>}
                />
              }
            />
          </section>

          <section className="pad">
            <h2 className="t-h2 mb-1">Built-in Orangepost triggers</h2>
            <p className="caption mb-4">These fire automatically from Orangepost — zero extra integration required.</p>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {(eventsRes.data?.system_events ?? []).map((s) => (
                <div key={s.name} className="panel panel-pad flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="chip mono text-[11.5px]">
                      <Lightning size={11} weight="fill" style={{ color: "var(--accent)" }} />
                      {s.name}
                    </span>
                    <span className="text-[11px] text-faint mono">{s.automations_count ?? 0} flows</span>
                  </div>
                  <div className="text-[13px] font-medium text-fg">{s.label}</div>
                  <p className="text-[12px] text-muted">{s.description}</p>
                  <div className="flex flex-wrap gap-1 pt-1 mt-auto">
                    {s.fields.map((f) => (
                      <span key={f.key} className="text-[10.5px] mono text-faint bg-sunk px-1.5 py-0.5 rounded">
                        event.{f.key}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* EVENT LOG TAB */}
      {activeTab === "logs" && (
        <div className="pt-2">
          <DataTable<EventLog>
            noun="event"
            rows={logsRes.data?.data}
            rowKey={(l) => l.id}
            cols={logCols}
            loading={logsRes.loading}
            error={logsRes.err}
            onRetry={logsRes.reload}
            empty={
              <Empty
                title="No events logged yet"
                description="Send an event or call POST /events/send from your app to see live events stream in here."
                action={<Button variant="primary" icon={<Pulse size={14} />} onClick={() => setFireDrawer(true)}>Send live event</Button>}
              />
            }
          />
        </div>
      )}

      {/* NEW AUTOMATION RECIPE MODAL */}
      <Modal
        open={newModal}
        onClose={() => setNewModal(false)}
        title="New automation"
        sub="Choose a starting point and customize each step."
        width={600}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {STARTER_RECIPES.map((r) => (
            <button
              key={r.id}
              type="button"
              disabled={creating !== null}
              onClick={() => void createFromRecipe(r)}
              className="p-3.5 rounded-[10px] border border-line bg-sunk hover:border-[var(--accent-line)] text-left transition-colors flex flex-col gap-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13.5px] font-semibold text-fg">{r.name}</span>
                <span className="chip text-[10.5px]">{r.tag}</span>
              </div>
              <p className="text-[12px] text-muted">{r.description}</p>
            </button>
          ))}
        </div>
      </Modal>

      {/* CREATE CUSTOM EVENT MODAL */}
      <Modal
        open={eventModal}
        onClose={() => setEventModal(false)}
        title="New custom event"
        sub="Define a named event with optional typed payload validation."
        footer={
          <>
            <Button variant="secondary" onClick={() => setEventModal(false)}>Cancel</Button>
            <Button variant="primary" busy={savingEv} disabled={!evName.trim()} onClick={() => void handleCreateEvent()}>
              Create event
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="label">Event name</label>
            <input
              className="input mono"
              placeholder="user.created"
              value={evName}
              onChange={(e) => setEvName(e.target.value)}
            />
          </div>
          <div>
            <label className="label">Description (optional)</label>
            <input
              className="input"
              placeholder="Fired when a user signs up"
              value={evDesc}
              onChange={(e) => setEvDesc(e.target.value)}
            />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="label !mb-0">Payload schema (optional)</label>
              <button
                type="button"
                className="text-[11.5px] text-accent hover:underline"
                onClick={() => setEvFields((f) => [...f, { key: "", type: "string" }])}
              >
                + Add field
              </button>
            </div>
            <div className="space-y-2">
              {evFields.map((f, idx) => (
                <div key={idx} className="flex gap-2">
                  <input
                    className="input mono flex-1"
                    placeholder="field_name"
                    value={f.key}
                    onChange={(e) => setEvFields((arr) => arr.map((x, i) => (i === idx ? { ...x, key: e.target.value } : x)))}
                  />
                  <select
                    className="input w-[120px]"
                    value={f.type}
                    onChange={(e) => setEvFields((arr) => arr.map((x, i) => (i === idx ? { ...x, type: e.target.value as any } : x)))}
                  >
                    <option value="string">string</option>
                    <option value="number">number</option>
                    <option value="boolean">boolean</option>
                    <option value="date">date</option>
                  </select>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setEvFields((arr) => arr.filter((_, i) => i !== idx))}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </Modal>

      {/* SEND EVENT DRAWER */}
      <Drawer
        open={fireDrawer}
        onClose={() => setFireDrawer(false)}
        title="Send event"
        sub="This runs matching automations and can send real emails or change contacts."
        footer={
          <>
            <Button variant="secondary" onClick={() => setFireDrawer(false)}>Cancel</Button>
            <Button variant="primary" busy={firing} icon={<PaperPlaneTilt size={14} />} onClick={() => void handleFireEvent()}>
              Send event
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="label">Event name</label>
            <input className="input mono" value={fireEvent} onChange={(e) => setFireEvent(e.target.value)} />
          </div>
          <div>
            <label className="label">Contact email</label>
            <input className="input mono" value={fireEmail} onChange={(e) => setFireEmail(e.target.value)} />
          </div>
          <div>
            <label className="label">Payload (JSON)</label>
            <textarea
              className="input mono text-[12px]"
              rows={6}
              value={firePayload}
              onChange={(e) => setFirePayload(e.target.value)}
            />
          </div>
        </div>
      </Drawer>
    </div>
  );
}
