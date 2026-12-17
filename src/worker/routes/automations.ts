import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import {
  cancelAutomationRun,
  dispatchEvent,
  simulateAutomation,
  type AutomationRow,
  type AutomationRunRow,
  type AutomationRunStepRow,
} from "../lib/automations";
import {
  validateAutomationGraph,
  type AutomationConnection,
  type AutomationStep,
} from "../lib/automations-graph";
import { parseListParams } from "../lib/paginate";
import { json, now } from "../lib/util";

// Automations API + dry-run simulator. Mounted at /automations.
export const automationsRoute = new Hono<AppEnv>();

const createSchema = z.object({
  name: z.string().trim().min(1, "name is required").max(160),
  description: z.string().trim().max(500).nullable().optional(),
  status: z.enum(["enabled", "disabled"]).optional().default("disabled"),
  steps: z.array(z.unknown()),
  connections: z.array(z.unknown()).optional().default([]),
});

const patchSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  status: z.enum(["enabled", "disabled"]).optional(),
  steps: z.array(z.unknown()).optional(),
  connections: z.array(z.unknown()).optional(),
});

const testSchema = z.object({
  email: z.string().trim().email(),
  payload: z.record(z.string(), z.unknown()).optional(),
  dry_run: z.boolean().optional().default(true),
  fast_forward: z.boolean().optional().default(true),
  wait_outcome: z.enum(["event_received", "timeout"]).optional().default("event_received"),
  /** Optional unsaved graph override so users can dry-run canvas edits before saving. */
  steps: z.array(z.unknown()).optional(),
  connections: z.array(z.unknown()).optional(),
});

async function parseBody<T>(c: { req: { json(): Promise<unknown> } }, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError(400, "invalid_request", "Invalid JSON body");
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0]!;
    const path = i.path.join(".");
    throw new ApiError(422, "validation_error", path ? `${path}: ${i.message}` : i.message);
  }
  return r.data;
}

type AutomationWithStats = AutomationRow & {
  runs_total?: number;
  runs_active?: number;
  runs_completed?: number;
  runs_failed?: number;
  last_run_at?: string | null;
};

const STATS_SELECT = `a.*,
  (SELECT COUNT(*) FROM automation_runs r WHERE r.automation_id = a.id) AS runs_total,
  (SELECT COUNT(*) FROM automation_runs r WHERE r.automation_id = a.id AND r.status IN ('running', 'waiting')) AS runs_active,
  (SELECT COUNT(*) FROM automation_runs r WHERE r.automation_id = a.id AND r.status = 'completed') AS runs_completed,
  (SELECT COUNT(*) FROM automation_runs r WHERE r.automation_id = a.id AND r.status = 'failed') AS runs_failed,
  (SELECT MAX(r.started_at) FROM automation_runs r WHERE r.automation_id = a.id) AS last_run_at`;

function serializeAutomation(a: AutomationWithStats, includeGraph = true) {
  const steps = json<AutomationStep[]>(a.steps, []);
  const connections = json<AutomationConnection[]>(a.connections, []);
  return {
    object: "automation" as const,
    id: a.id,
    name: a.name,
    description: a.description,
    status: a.status,
    trigger_event: a.trigger_event,
    step_count: steps.length,
    step_types: [...new Set(steps.map((s) => s.type))],
    ...(includeGraph ? { steps, connections } : {}),
    stats: {
      total: a.runs_total ?? 0,
      active: a.runs_active ?? 0,
      completed: a.runs_completed ?? 0,
      failed: a.runs_failed ?? 0,
      last_run_at: a.last_run_at ?? null,
    },
    created_at: a.created_at,
    updated_at: a.updated_at,
  };
}

function serializeRun(r: AutomationRunRow) {
  return {
    object: "automation_run" as const,
    id: r.id,
    automation_id: r.automation_id,
    contact_id: r.contact_id,
    contact_email: r.contact_email,
    trigger_event: r.trigger_event,
    trigger_payload: r.trigger_payload ? json<Record<string, unknown>>(r.trigger_payload, {}) : {},
    status: r.status,
    current_step_key: r.current_step_key,
    waiting_event: r.waiting_event,
    resume_at: r.resume_at,
    error: r.error,
    started_at: r.started_at,
    completed_at: r.completed_at,
    updated_at: r.updated_at,
  };
}

automationsRoute.get("/", async (c) => {
  const status = c.req.query("status")?.trim();
  const where = status === "enabled" || status === "disabled" ? "WHERE a.status = ?" : "";
  const stmt = where
    ? c.env.DB.prepare(`SELECT ${STATS_SELECT} FROM automations a ${where} ORDER BY a.updated_at DESC`).bind(status)
    : c.env.DB.prepare(`SELECT ${STATS_SELECT} FROM automations a ORDER BY a.updated_at DESC`);
  const { results } = await stmt.all<AutomationWithStats>();

  return c.json({
    object: "list",
    has_more: false,
    data: results.map((a) => serializeAutomation(a, false)),
  });
});

function requireSenders(steps: AutomationStep[]) {
  for (const step of steps) {
    if (step.type !== "send_email" || step.config.template) continue;
    if (typeof step.config.from !== "string" || !step.config.from.trim()) {
      throw new ApiError(422, "validation_error", `Add a sender to “${step.label || step.key}” before enabling this automation.`);
    }
  }
}

automationsRoute.post("/", async (c) => {
  const body = await parseBody(c, createSchema);
  const graph = validateAutomationGraph(body.steps, body.connections);
  if (body.status === "enabled") requireSenders(graph.steps);
  const id = crypto.randomUUID();
  const ts = now();

  await c.env.DB.prepare(
    `INSERT INTO automations (id, name, description, status, trigger_event, steps, connections, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      body.name,
      body.description ?? null,
      body.status,
      graph.triggerEvent,
      JSON.stringify(graph.steps),
      JSON.stringify(graph.connections),
      ts,
      ts,
    )
    .run();

  const created = await c.env.DB.prepare(`SELECT ${STATS_SELECT} FROM automations a WHERE a.id = ?`)
    .bind(id)
    .first<AutomationWithStats>();

  return c.json(serializeAutomation(created!, true), 201);
});

automationsRoute.get("/:id", async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare(`SELECT ${STATS_SELECT} FROM automations a WHERE a.id = ?`)
    .bind(id)
    .first<AutomationWithStats>();
  if (!row) throw new ApiError(404, "not_found", "Automation not found");
  return c.json(serializeAutomation(row, true));
});

automationsRoute.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT * FROM automations WHERE id = ?").bind(id).first<AutomationRow>();
  if (!existing) throw new ApiError(404, "not_found", "Automation not found");

  const body = await parseBody(c, patchSchema);
  const rawSteps = body.steps ?? json<unknown[]>(existing.steps, []);
  const rawConns = body.connections ?? json<unknown[]>(existing.connections, []);
  const graph = validateAutomationGraph(rawSteps, rawConns);

  const nextName = body.name ?? existing.name;
  const nextDesc = body.description !== undefined ? body.description : existing.description;
  const nextStatus = body.status ?? existing.status;
  if (nextStatus === "enabled") requireSenders(graph.steps);
  const ts = now();

  await c.env.DB.prepare(
    `UPDATE automations
        SET name = ?, description = ?, status = ?, trigger_event = ?, steps = ?, connections = ?, updated_at = ?
      WHERE id = ?`,
  )
    .bind(
      nextName,
      nextDesc,
      nextStatus,
      graph.triggerEvent,
      JSON.stringify(graph.steps),
      JSON.stringify(graph.connections),
      ts,
      id,
    )
    .run();

  const updated = await c.env.DB.prepare(`SELECT ${STATS_SELECT} FROM automations a WHERE a.id = ?`)
    .bind(id)
    .first<AutomationWithStats>();
  return c.json(serializeAutomation(updated!, true));
});

automationsRoute.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT id FROM automations WHERE id = ?").bind(id).first<{ id: string }>();
  if (!existing) throw new ApiError(404, "not_found", "Automation not found");

  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM automation_run_steps WHERE run_id IN (SELECT id FROM automation_runs WHERE automation_id = ?)").bind(id),
    c.env.DB.prepare("DELETE FROM automation_runs WHERE automation_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM automations WHERE id = ?").bind(id),
  ]);
  return c.json({ object: "automation", id, deleted: true });
});

automationsRoute.post("/:id/duplicate", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT * FROM automations WHERE id = ?").bind(id).first<AutomationRow>();
  if (!existing) throw new ApiError(404, "not_found", "Automation not found");

  const newId = crypto.randomUUID();
  const ts = now();
  await c.env.DB.prepare(
    `INSERT INTO automations (id, name, description, status, trigger_event, steps, connections, created_at, updated_at)
     VALUES (?, ?, ?, 'disabled', ?, ?, ?, ?, ?)`,
  )
    .bind(newId, `${existing.name} (copy)`, existing.description, existing.trigger_event, existing.steps, existing.connections, ts, ts)
    .run();

  const created = await c.env.DB.prepare(`SELECT ${STATS_SELECT} FROM automations a WHERE a.id = ?`)
    .bind(newId)
    .first<AutomationWithStats>();
  return c.json(serializeAutomation(created!, true), 201);
});

automationsRoute.post("/:id/test", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT * FROM automations WHERE id = ?").bind(id).first<AutomationRow>();
  if (!existing) throw new ApiError(404, "not_found", "Automation not found");

  const body = await parseBody(c, testSchema);
  const rawSteps = body.steps ?? json<unknown[]>(existing.steps, []);
  const rawConns = body.connections ?? json<unknown[]>(existing.connections, []);
  const graph = validateAutomationGraph(rawSteps, rawConns);

  if (body.dry_run) {
    const sim = await simulateAutomation(c.env, graph.steps, graph.connections, {
      email: body.email,
      payload: body.payload ?? {},
      fastForward: body.fast_forward,
      waitOutcome: body.wait_outcome,
    });
    return c.json(sim);
  }

  if (body.steps || body.connections) throw new ApiError(422, "validation_error", "Save edits before a live test");
  if (existing.status !== "enabled") {
    throw new ApiError(422, "validation_error", "Enable the automation before running a live test (or use dry_run: true)");
  }
  const res = await dispatchEvent(c.env, {
    event: graph.triggerEvent,
    email: body.email,
    payload: body.payload ?? {},
    source: "test",
    testAutomationId: id,
  });
  return c.json({ dry_run: false, ...res });
});

automationsRoute.get("/:id/runs", async (c) => {
  const id = c.req.param("id");
  const exists = await c.env.DB.prepare("SELECT id FROM automations WHERE id = ?").bind(id).first<{ id: string }>();
  if (!exists) throw new ApiError(404, "not_found", "Automation not found");

  const params = parseListParams((k) => c.req.query(k));
  const limit = params.limit ?? 30;
  const status = c.req.query("status")?.trim();
  const where: string[] = ["automation_id = ?"];
  const args: unknown[] = [id];
  if (status && ["running", "waiting", "completed", "failed", "canceled"].includes(status)) {
    where.push("status = ?");
    args.push(status);
  }
  if (params.after) {
    where.push("(started_at, id) < (SELECT started_at, id FROM automation_runs WHERE id = ?)");
    args.push(params.after);
  } else if (params.before) {
    where.push("(started_at, id) > (SELECT started_at, id FROM automation_runs WHERE id = ?)");
    args.push(params.before);
  }
  const dir = params.before ? "ASC" : "DESC";
  args.push(limit + 1);
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM automation_runs WHERE ${where.join(" AND ")} ORDER BY started_at ${dir}, id ${dir} LIMIT ?`,
  )
    .bind(...args)
    .all<AutomationRunRow>();

  const has_more = results.length > limit;
  const rows = results.slice(0, limit);
  if (params.before) rows.reverse();
  return c.json({ object: "list", has_more, data: rows.map(serializeRun) });
});

automationsRoute.get("/:id/runs/:runId", async (c) => {
  const id = c.req.param("id");
  const runId = c.req.param("runId");
  const run = await c.env.DB.prepare("SELECT * FROM automation_runs WHERE id = ? AND automation_id = ?")
    .bind(runId, id)
    .first<AutomationRunRow>();
  if (!run) throw new ApiError(404, "not_found", "Automation run not found");

  const { results: stepRows } = await c.env.DB.prepare(
    "SELECT * FROM automation_run_steps WHERE run_id = ? ORDER BY started_at ASC",
  )
    .bind(runId)
    .all<AutomationRunStepRow>();

  return c.json({
    ...serializeRun(run),
    steps: stepRows.map((s) => ({
      id: s.id,
      step_key: s.step_key,
      step_type: s.step_type,
      status: s.status,
      branch_taken: s.branch_taken,
      output: s.output ? json<Record<string, unknown>>(s.output, {}) : null,
      error: s.error,
      started_at: s.started_at,
      completed_at: s.completed_at,
    })),
  });
});

automationsRoute.post("/:id/runs/:runId/cancel", async (c) => {
  const id = c.req.param("id");
  const runId = c.req.param("runId");
  const updated = await cancelAutomationRun(c.env, id, runId);
  return c.json(serializeRun(updated));
});
