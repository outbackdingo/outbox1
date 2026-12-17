import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  CheckCircle,
  FloppyDisk,
  Flask,
  Hourglass,
  Play,
  Sparkle,
  StopCircle,
  X,
  XCircle,
} from "@phosphor-icons/react";
import {
  automationsApi,
  chatgptApi,
  domainsApi,
  eventsApi,
  propertiesApi,
  segmentsApi,
  templatesApi,
  useApi,
  type Automation,
  type AutomationConnection,
  type AutomationRun,
  type AutomationRunDetail,
  type AutomationStep,
  type ChatGptStatus,
  type ConnectionType,
  type ContactProperty,
  type Domain,
  type EventsListResponse,
  type List,
  type Segment,
  type SimulationResult,
  type StepType,
  type Template,
} from "../api";
import { href, navigate } from "../router";
import { Button, ErrorState, Skeleton, Time, toast } from "../ui";
import { ApiButton } from "../components/ApiDrawer";
import { openChatGptDock } from "../components/ChatGptDock";
import { FlowCanvas, type TraceOverlay } from "../components/automation/FlowCanvas";
import { StepInspector } from "../components/automation/StepInspector";
import { makeStepKey, STEP_CATALOG } from "../components/automation/catalog";

export default function AutomationBuilder({ id }: { id: string }) {
  const auto = useApi<Automation>(automationsApi.getPath(id));
  const eventsRes = useApi<EventsListResponse>(eventsApi.listPath());
  const templatesRes = useApi<List<Template>>(templatesApi.listPath());
  const segmentsRes = useApi<List<Segment>>(segmentsApi.listPath());
  const domainsRes = useApi<List<Domain>>(domainsApi.listPath());
  const propsRes = useApi<List<ContactProperty>>(propertiesApi.listPath());
  const chatgpt = useApi<ChatGptStatus>(chatgptApi.statusPath());

  const [mode, setMode] = useState<"build" | "runs">("build");
  const [name, setName] = useState("");
  const [status, setStatus] = useState<"enabled" | "disabled">("disabled");
  const [steps, setSteps] = useState<AutomationStep[]>([]);
  const [connections, setConnections] = useState<AutomationConnection[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  // Right-side tool drawers: Test Simulator or ChatGPT Architect
  const [panel, setPanel] = useState<"inspector" | "test" | "ai">("inspector");
  const [testEmail, setTestEmail] = useState("alex@example.com");
  const [testPayload, setTestPayload] = useState('{\n  "plan": "pro",\n  "link": "https://example.com/pricing"\n}');
  const [fastForward, setFastForward] = useState(true);
  const [waitOutcome, setWaitOutcome] = useState<"event_received" | "timeout">("event_received");
  const [simRunning, setSimRunning] = useState(false);
  const [simResult, setSimResult] = useState<SimulationResult | null>(null);

  // ChatGPT inline workflow architect
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState(false);

  // Runs mode state
  const runsRes = useApi<List<AutomationRun>>(mode === "runs" ? automationsApi.runsPath(id) : null, 10000);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runDetail, setRunDetail] = useState<AutomationRunDetail | null>(null);

  useEffect(() => {
    if (!auto.data) return;
    setName(auto.data.name);
    setStatus(auto.data.status);
    setSteps(auto.data.steps ?? []);
    setConnections(auto.data.connections ?? []);
    setDirty(false);
    setSelectedKey((prev) => prev ?? auto.data!.steps?.[0]?.key ?? null);
  }, [auto.data]);

  useEffect(() => {
    if (mode !== "runs") return;
    const first = runsRes.data?.data?.[0]?.id ?? null;
    if (!selectedRunId && first) setSelectedRunId(first);
  }, [mode, runsRes.data, selectedRunId]);

  useEffect(() => {
    if (mode !== "runs" || !selectedRunId) {
      setRunDetail(null);
      return;
    }
    let alive = true;
    automationsApi.run(id, selectedRunId).then((r) => alive && setRunDetail(r)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [mode, id, selectedRunId]);

  const lookups = useMemo(
    () => ({
      templates: new Map((templatesRes.data?.data ?? []).map((t) => [t.id, t.name])),
      segments: new Map((segmentsRes.data?.data ?? []).map((s) => [s.id, s.name])),
    }),
    [templatesRes.data, segmentsRes.data],
  );

  // Build trace overlay from either Runs detail or Simulation result
  const trace = useMemo<TraceOverlay | null>(() => {
    if (mode === "runs" && runDetail) {
      const statusByStep = new Map<string, { status: string; branch?: ConnectionType | null; error?: string }>();
      const activeEdges = new Set<string>();
      for (const s of runDetail.steps) {
        statusByStep.set(s.step_key, { status: s.status, branch: s.branch_taken, error: s.error ?? undefined });
        if (s.branch_taken) activeEdges.add(`${s.step_key}::${s.branch_taken}`);
      }
      return { statusByStep, activeEdges };
    }
    if (mode === "build" && panel === "test" && simResult?.steps?.length) {
      const statusByStep = new Map<string, { status: string; branch?: ConnectionType | null; summary?: string; error?: string }>();
      const activeEdges = new Set<string>();
      for (const s of simResult.steps) {
        statusByStep.set(s.step_key, { status: s.status, branch: s.branch_taken, summary: s.summary, error: s.error });
        if (s.branch_taken) activeEdges.add(`${s.step_key}::${s.branch_taken}`);
      }
      return { statusByStep, activeEdges };
    }
    return null;
  }, [mode, runDetail, panel, simResult]);

  const addStep = (fromKey: string, branch: ConnectionType, type: StepType, insertBeforeKey?: string) => {
    const key = makeStepKey(type, steps);
    const meta = STEP_CATALOG[type];
    const newStep: AutomationStep = { key, type, label: meta.shortLabel, config: meta.defaultConfig() };

    let nextConns = [...connections];
    if (insertBeforeKey) {
      // Splice: replace (fromKey -> insertBeforeKey) with (fromKey -> key) and (key -> insertBeforeKey)
      nextConns = nextConns.filter((c) => !(c.from === fromKey && c.type === branch && c.to === insertBeforeKey));
      nextConns.push({ from: fromKey, to: key, type: branch });
      const childBranch: ConnectionType =
        type === "condition" ? "condition_met" : type === "wait_for_event" ? "event_received" : "default";
      nextConns.push({ from: key, to: insertBeforeKey, type: childBranch });
    } else {
      nextConns.push({ from: fromKey, to: key, type: branch });
    }

    setSteps((prev) => [...prev, newStep]);
    setConnections(nextConns);
    setSelectedKey(key);
    setPanel("inspector");
    setDirty(true);
  };

  const deleteStep = (key: string) => {
    const target = steps.find((s) => s.key === key);
    if (!target || target.type === "trigger") return;

    const incoming = connections.filter((c) => c.to === key);
    const outgoing = connections.filter((c) => c.from === key);
    let nextConns = connections.filter((c) => c.from !== key && c.to !== key);

    // If linear (1 in, 1 out), cleanly bridge parent -> child!
    if (incoming.length === 1 && outgoing.length === 1) {
      nextConns.push({ from: incoming[0]!.from, to: outgoing[0]!.to, type: incoming[0]!.type });
    }

    setSteps((prev) => prev.filter((s) => s.key !== key));
    setConnections(nextConns);
    if (selectedKey === key) setSelectedKey(null);
    setDirty(true);
  };

  const updateStep = (next: AutomationStep) => {
    setSteps((prev) => prev.map((s) => (s.key === next.key ? next : s)));
    setDirty(true);
  };

  const save = async (overrideStatus?: "enabled" | "disabled") => {
    setSaving(true);
    try {
      const updated = await automationsApi.update(id, {
        name: name.trim() || "Untitled automation",
        status: overrideStatus ?? status,
        steps,
        connections,
      });
      setStatus(updated.status);
      setDirty(false);
      toast.success(overrideStatus ? (overrideStatus === "enabled" ? "Automation enabled" : "Automation paused") : "Saved");
    } catch (e: any) {
      toast.error("Couldn't save automation", { body: e?.message ?? String(e) });
    } finally {
      setSaving(false);
    }
  };

  const runSimulation = async (dryRun: boolean) => {
    let parsedPayload: Record<string, unknown> = {};
    try {
      parsedPayload = testPayload.trim() ? JSON.parse(testPayload) : {};
    } catch {
      toast.error("Invalid JSON payload");
      return;
    }
    setSimRunning(true);
    try {
      const res = await automationsApi.test(id, {
        email: testEmail.trim(),
        payload: parsedPayload,
        dry_run: dryRun,
        ...(dryRun ? { fast_forward: fastForward, wait_outcome: waitOutcome, steps, connections } : {}),
      });
      setSimResult(res);
      if (!dryRun) {
        toast.success("Live test triggered", {
          body: `${res.runs_triggered?.length ?? 0} run started`,
        });
        runsRes.reload();
      }
    } catch (e: any) {
      toast.error("Test failed", { body: e?.message ?? String(e) });
    } finally {
      setSimRunning(false);
    }
  };

  const runAiArchitect = async () => {
    if (!aiPrompt.trim()) return;
    setAiBusy(true);
    try {
      const res = await chatgptApi.runApp("workflow-architect", {
        prompt: aiPrompt.trim(),
        extra_context: {
          current_workflow: {
            name, connections,
            steps: steps.map(step => step.type === "webhook" ? { ...step, config: { method: step.config.method } } : step),
          },
        },
      });
      if (res.automation?.steps?.length) {
        setName(res.automation.name || name);
        setSteps(res.automation.steps);
        setConnections(res.automation.connections ?? []);
        setSelectedKey(res.automation.steps[0]?.key ?? null);
        setDirty(true);
        toast.success("Workflow generated on canvas", { body: res.message || "Review steps and click Save." });
      } else {
        toast.error("ChatGPT didn't return a valid workflow", { body: res.validation_error || res.message });
      }
    } catch (e: any) {
      toast.error("ChatGPT unavailable", { body: e?.message ?? String(e) });
    } finally {
      setAiBusy(false);
    }
  };

  const selectedStep = useMemo(() => steps.find((s) => s.key === selectedKey) ?? null, [steps, selectedKey]);
  const triggerEvent = steps.find((s) => s.type === "trigger")?.config?.eventName ?? "user.created";

  if (auto.loading && !auto.data) {
    return (
      <div className="h-screen flex flex-col bg-stage">
        <div className="h-[52px] border-b border-line bg-raised px-4 flex items-center gap-3">
          <Skeleton w={120} h={16} />
          <Skeleton w={180} h={20} />
        </div>
        <div className="flex-1 grid place-items-center">
          <Skeleton w={260} h={74} />
        </div>
      </div>
    );
  }

  if (auto.err && !auto.data) {
    return (
      <div className="pad pt-8">
        <ErrorState title="Couldn't load automation" error={auto.err} onRetry={auto.reload} />
      </div>
    );
  }

  return (
    <div className="h-[100dvh] lg:h-full flex flex-col bg-bg overflow-hidden">
      {/* Top Focus Header */}
      <header className="h-[52px] flex-none border-b border-line bg-raised px-3 sm:px-4 flex items-center gap-2 sm:gap-3">
        <a href={href("/automations")} className="btn btn-ghost btn-sm !px-2" aria-label="Back to Automations">
          <ArrowLeft size={15} />
          <span className="hidden sm:inline">Automations</span>
        </a>
        <div className="w-px h-4 bg-line" />

        <input
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setDirty(true);
          }}
          aria-label="Automation name"
          className="bg-transparent border-0 text-[14px] font-semibold text-fg min-w-[120px] max-w-[260px] truncate px-1.5 py-1 rounded-md hover:bg-hover focus:bg-sunk focus:outline-none"
        />

        {/* Build / Runs switcher */}
        <div className="seg ml-1 hidden md:inline-flex">
          <button type="button" className="seg-item" aria-selected={mode === "build"} onClick={() => setMode("build")}>
            Build
          </button>
          <button
            type="button"
            className="seg-item"
            aria-selected={mode === "runs"}
            onClick={() => {
              setMode("runs");
              runsRes.reload();
            }}
          >
            Runs
            {auto.data?.stats?.total ? <span className="mono text-[11px] text-faint">{auto.data.stats.total}</span> : null}
          </button>
        </div>

        <div className="flex-1" />

        {mode === "build" && (
          <>
            <button
              type="button"
              className={`btn btn-sm ${panel === "ai" ? "btn-accent" : "btn-secondary"}`}
              onClick={() => setPanel((p) => (p === "ai" ? "inspector" : "ai"))}
              title="Generate or refine this flow with ChatGPT"
            >
              <Sparkle size={14} weight={panel === "ai" ? "fill" : "regular"} />
              <span className="hidden lg:inline">ChatGPT</span>
            </button>
            <button
              type="button"
              className={`btn btn-sm ${panel === "test" ? "btn-accent" : "btn-secondary"}`}
              onClick={() => setPanel((p) => (p === "test" ? "inspector" : "test"))}
            >
              <Flask size={14} />
              <span className="hidden sm:inline">Test</span>
            </button>
          </>
        )}

        <ApiButton
          title="Automations API"
          requests={[
            {
              method: "POST",
              path: "/events/send",
              label: "Trigger this automation",
              body: { event: triggerEvent, email: "alex@example.com", payload: { plan: "pro" } },
            },
            {
              method: "GET",
              path: `/automations/${id}`,
              label: "Get automation",
            },
            {
              method: "GET",
              path: `/automations/${id}/runs`,
              label: "List runs",
            },
          ]}
        />

        {/* Enable / Pause toggle */}
        <button
          type="button"
          className="btn btn-sm btn-secondary"
          disabled={saving}
          onClick={() => void save(status === "enabled" ? "disabled" : "enabled")}
          title={status === "enabled" ? "Pause automation" : "Enable automation"}
        >
          <span
            className={`w-[7px] h-[7px] rounded-full ${status === "enabled" ? "breathe" : ""}`}
            style={{ background: status === "enabled" ? "var(--ok)" : "var(--faint)" }}
          />
          {status === "enabled" ? "Active" : "Paused"}
        </button>

        <Button
          variant="primary"
          size="sm"
          busy={saving}
          icon={<FloppyDisk size={14} />}
          onClick={() => void save()}
        >
          Save{dirty ? " •" : ""}
        </Button>
      </header>

      {/* Main Split Workspace */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Runs sidebar in Runs mode */}
        {mode === "runs" && (
          <aside className="w-[300px] flex-none border-r border-line bg-raised flex flex-col min-h-0">
            <div className="px-3.5 py-2.5 border-b border-line flex items-center justify-between">
              <span className="text-[12.5px] font-semibold text-fg">Recent runs</span>
              <button type="button" className="text-[11.5px] text-muted hover:text-fg" onClick={runsRes.reload}>
                Refresh
              </button>
            </div>
            <div className="flex-1 overflow-y-auto thin-scroll">
              {runsRes.loading && !runsRes.data && (
                <div className="p-3 space-y-2">
                  {[0, 1, 2, 3].map((i) => (
                    <Skeleton key={i} h={48} i={i} />
                  ))}
                </div>
              )}
              {runsRes.data?.data.length === 0 && (
                <div className="p-5 text-[12.5px] text-muted">
                  No runs yet. Enable this workflow and fire <span className="mono text-fg-2">{triggerEvent}</span> to see runs here.
                </div>
              )}
              {(runsRes.data?.data ?? []).map((r) => {
                const active = selectedRunId === r.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelectedRunId(r.id)}
                    className={`w-full text-left px-3.5 py-2.5 border-b border-line transition-colors ${active ? "bg-active" : "hover:bg-hover"}`}
                  >
                    <div className="flex items-center gap-2">
                      <RunStatusDot status={r.status} />
                      <span className="text-[12.5px] font-medium text-fg truncate flex-1">{r.contact_email}</span>
                      <Time value={r.started_at} className="text-[11px] text-faint" />
                    </div>
                    <div className="flex items-center gap-2 mt-1 text-[11px] text-muted mono">
                      <span>{r.status}</span>
                      {r.waiting_event && <span className="truncate">· waiting {r.waiting_event}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>
        )}

        {/* Interactive Visual Canvas */}
        <FlowCanvas
          steps={steps}
          connections={connections}
          selectedKey={selectedKey}
          onSelect={(k) => {
            setSelectedKey(k);
            if (k && mode === "build" && panel !== "test") setPanel("inspector");
          }}
          onAddStep={addStep}
          onDeleteStep={deleteStep}
          readOnly={mode === "runs"}
          trace={trace}
          lookups={lookups}
        />

        {/* Right Panel: Step Inspector (Build mode) */}
        {mode === "build" && panel === "inspector" && selectedStep && (
          <StepInspector
            step={selectedStep}
            onChange={updateStep}
            onDelete={() => deleteStep(selectedStep.key)}
            onClose={() => setSelectedKey(null)}
            customEvents={eventsRes.data?.data ?? []}
            systemEvents={eventsRes.data?.system_events ?? []}
            templates={templatesRes.data?.data ?? []}
            segments={segmentsRes.data?.data ?? []}
            domains={domainsRes.data?.data ?? []}
            propertyKeys={(propsRes.data?.data ?? []).map((p) => p.key)}
            onQuickCreateEvent={async (evName) => {
              await eventsApi.create({ name: evName });
              eventsRes.reload();
              toast.success(`Created event "${evName}"`);
            }}
          />
        )}

        {/* Right Panel: Interactive Dry-Run Simulator */}
        {mode === "build" && panel === "test" && (
          <aside className="w-full sm:w-[372px] flex-none border-l border-line bg-raised flex flex-col min-h-0">
            <div className="h-[52px] px-4 border-b border-line flex items-center gap-2.5 flex-none">
              <Flask size={16} style={{ color: "var(--accent)" }} />
              <div className="text-[13px] font-semibold text-fg flex-1">Test & simulate flow</div>
              <button type="button" className="icon-btn" onClick={() => { setSimResult(null); setPanel("inspector"); }}>
                <X size={14} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto thin-scroll p-4 space-y-4">
              <div>
                <label className="label">Contact email</label>
                <input className="input mono" value={testEmail} onChange={(e) => setTestEmail(e.target.value)} />
                <p className="field-hint">Uses real contact properties & segments if this email exists in Audience.</p>
              </div>
              <div>
                <label className="label">Event payload (JSON)</label>
                <textarea
                  className="input mono text-[12px]"
                  rows={5}
                  value={testPayload}
                  onChange={(e) => setTestPayload(e.target.value)}
                />
              </div>
              <div className="p-3 rounded-lg bg-sunk border border-line space-y-2.5">
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="text-[12.5px] text-fg-2">Fast-forward delays & waits</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={fastForward}
                    className="toggle"
                    onClick={() => setFastForward((v) => !v)}
                  />
                </label>
                {fastForward && (
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-[12px] text-muted">Wait-for-event outcome</span>
                    <div className="seg">
                      <button
                        type="button"
                        className="seg-item"
                        aria-selected={waitOutcome === "event_received"}
                        onClick={() => setWaitOutcome("event_received")}
                      >
                        Received
                      </button>
                      <button
                        type="button"
                        className="seg-item"
                        aria-selected={waitOutcome === "timeout"}
                        onClick={() => setWaitOutcome("timeout")}
                      >
                        Timeout
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex gap-2">
                <Button
                  variant="primary"
                  className="flex-1"
                  busy={simRunning}
                  icon={<Play size={14} weight="fill" />}
                  onClick={() => void runSimulation(true)}
                >
                  Dry run
                </Button>
                <Button
                  variant="secondary"
                  busy={simRunning}
                  disabled={dirty || status !== "enabled"}
                  onClick={() => {
                    if (window.confirm("Run the saved automation for " + testEmail.trim() + "? This can send real email and change contacts.")) void runSimulation(false);
                  }}
                  title={dirty || status !== "enabled" ? "Save and enable this automation before a live run" : "Run this automation with real actions"}
                >
                  Run live
                </Button>
              </div>

              {/* Trace list */}
              {simResult?.steps && (
                <div className="pt-3 border-t border-line space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="eyebrow">Simulated path</span>
                    <button type="button" className="text-[11px] text-muted hover:text-fg" onClick={() => setSimResult(null)}>
                      Clear highlight
                    </button>
                  </div>
                  {simResult.steps.map((s, i) => (
                    <button
                      key={`${s.step_key}-${i}`}
                      type="button"
                      onClick={() => setSelectedKey(s.step_key)}
                      className="w-full text-left p-2.5 rounded-lg border border-line bg-sunk hover:border-line-strong transition-colors"
                    >
                      <div className="flex items-center gap-2">
                        <RunStatusDot status={s.status} />
                        <span className="text-[12.5px] font-medium text-fg mono">{s.step_key}</span>
                        {s.branch_taken && s.branch_taken !== "default" && (
                          <span className="chip ml-auto text-[10.5px]">{s.branch_taken}</span>
                        )}
                      </div>
                      <div className="text-[12px] text-muted mt-1">{s.summary}</div>
                      {s.error && <div className="text-[11.5px] text-danger mt-1">{s.error}</div>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}

        {/* Right Panel: ChatGPT Workflow Architect */}
        {mode === "build" && panel === "ai" && (
          <aside className="w-full sm:w-[372px] flex-none border-l border-line bg-raised flex flex-col min-h-0">
            <div className="h-[52px] px-4 border-b border-line flex items-center gap-2.5 flex-none">
              <Sparkle size={16} weight="fill" style={{ color: "var(--accent)" }} />
              <div className="text-[13px] font-semibold text-fg flex-1">ChatGPT Workflow Architect</div>
              <button type="button" className="icon-btn" onClick={() => setPanel("inspector")}>
                <X size={14} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto thin-scroll p-4 space-y-4">
              {!chatgpt.data?.connected ? (
                <div className="callout" data-tone="accent">
                  <div className="space-y-2 text-[12.5px]">
                    <div className="font-medium text-fg">Connect ChatGPT to generate flows</div>
                    <p className="text-muted">
                      Add an OpenAI API key or connect an approved ChatGPT client from the side panel.
                    </p>
                    <Button size="sm" variant="primary" onClick={() => openChatGptDock("workflow-architect")}>
                      Connect ChatGPT
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-[12.5px] text-muted">
                    OpenAI receives your prompt and current workflow, excluding webhook settings. Review the draft and restore webhook details before saving.
                  </p>
                  <textarea
                    className="input"
                    rows={5}
                    placeholder="e.g. When user.created fires, send a welcome email, wait 2 days for project.created, and if timed out send a founder check-in…"
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                  />
                  <Button
                    variant="primary"
                    className="w-full"
                    busy={aiBusy}
                    disabled={!aiPrompt.trim()}
                    icon={<Sparkle size={14} weight="fill" />}
                    onClick={() => void runAiArchitect()}
                  >
                    Generate onto canvas
                  </Button>
                </>
              )}
            </div>
          </aside>
        )}

        {/* Right Panel: Run Trace Inspector (Runs mode) */}
        {mode === "runs" && runDetail && (
          <aside className="w-full sm:w-[360px] flex-none border-l border-line bg-raised flex flex-col min-h-0">
            <div className="h-[52px] px-4 border-b border-line flex items-center gap-2 flex-none">
              <RunStatusDot status={runDetail.status} />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold text-fg truncate">{runDetail.contact_email}</div>
                <div className="text-[11px] text-faint mono">{runDetail.status}</div>
              </div>
              {(runDetail.status === "running" || runDetail.status === "waiting") && (
                <Button
                  size="sm"
                  variant="danger"
                  icon={<StopCircle size={13} />}
                  onClick={async () => {
                    await automationsApi.cancelRun(id, runDetail.id);
                    toast.success("Run canceled");
                    runsRes.reload();
                    const fresh = await automationsApi.run(id, runDetail.id);
                    setRunDetail(fresh);
                  }}
                >
                  Cancel
                </Button>
              )}
            </div>
            <div className="flex-1 overflow-y-auto thin-scroll p-4 space-y-3">
              {runDetail.error && (
                <div className="callout" data-tone="danger">
                  <div className="text-[12px] text-danger mono">{runDetail.error}</div>
                </div>
              )}
              <div className="eyebrow">Step trace</div>
              {runDetail.steps.map((st) => (
                <div
                  key={st.id}
                  onClick={() => setSelectedKey(st.step_key)}
                  className="p-2.5 rounded-lg border border-line bg-sunk cursor-pointer hover:border-line-strong"
                >
                  <div className="flex items-center gap-2">
                    <RunStatusDot status={st.status} />
                    <span className="text-[12.5px] font-medium text-fg mono">{st.step_key}</span>
                    {st.branch_taken && st.branch_taken !== "default" && (
                      <span className="chip ml-auto text-[10.5px]">{st.branch_taken}</span>
                    )}
                  </div>
                  {st.error && <div className="text-[11.5px] text-danger mt-1">{st.error}</div>}
                  {st.output && (
                    <pre className="mt-1.5 text-[11px] mono text-muted overflow-x-auto">
                      {JSON.stringify(st.output, null, 2)}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

function RunStatusDot({ status }: { status: string }) {
  if (status === "completed") return <CheckCircle size={14} weight="fill" style={{ color: "var(--ok)" }} />;
  if (status === "waiting" || status === "running") return <Hourglass size={14} weight="fill" style={{ color: "var(--warn)" }} />;
  if (status === "failed") return <XCircle size={14} weight="fill" style={{ color: "var(--danger)" }} />;
  return <span className="w-2 h-2 rounded-full bg-faint inline-block" />;
}
