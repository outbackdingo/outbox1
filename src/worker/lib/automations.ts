import type { Env } from "../env";
import { ApiError } from "../errors";
import {
  evaluateCondition,
  interpolateAutomationText,
  parseDurationMs,
  validateEventName,
  validateEventPayload,
  type AutomationConnection,
  type AutomationStep,
  type ConditionNode,
  type ConnectionType,
  type ContactUpdateConfig,
  type DelayConfig,
  type EvaluationContext,
  type EventSchema,
  type SegmentActionConfig,
  type SendEmailConfig,
  type TriggerConfig,
  type WaitForEventConfig,
  type WebhookStepConfig,
} from "./automations-graph";
import { deleteContact, findContact, normalizeEmail, patchContact, upsertContact, type ContactRow } from "./contacts";
import { getPublicUrl } from "./public-url";
import { createEmailDetailed } from "./send";
import { buildUnsubscribeUrl } from "./unsubscribe";
import { checkWebhookEndpoint } from "./url-safety";
import { json, now } from "./util";

export interface AutomationRow {
  id: string;
  name: string;
  description: string | null;
  status: "enabled" | "disabled";
  trigger_event: string;
  steps: string;
  connections: string;
  created_at: string;
  updated_at: string;
}

export interface AutomationRunRow {
  id: string;
  automation_id: string;
  contact_id: string | null;
  contact_email: string;
  trigger_event: string;
  trigger_payload: string | null;
  status: "running" | "waiting" | "completed" | "failed" | "canceled";
  current_step_key: string | null;
  waiting_event: string | null;
  resume_at: string | null;
  context: string | null;
  error: string | null;
  started_at: string;
  completed_at: string | null;
  updated_at: string;
}

export interface AutomationRunStepRow {
  id: string;
  run_id: string;
  step_key: string;
  step_type: string;
  status: "running" | "waiting" | "completed" | "failed" | "skipped";
  branch_taken: string | null;
  output: string | null;
  error: string | null;
  started_at: string;
  completed_at: string | null;
}

export interface DispatchEventInput {
  event: string;
  email?: string | null;
  contactId?: string | null;
  payload?: Record<string, unknown>;
  testAutomationId?: string;
  resumeOnly?: boolean;
  source?: "api" | "system" | "test";
  /** Internal recursion guard when an automation step emits a system event (e.g. contact.updated). */
  depth?: number;
}

export interface DispatchEventResult {
  event_log_id: string;
  event: string;
  contact_email: string | null;
  contact_id: string | null;
  runs_triggered: string[];
  runs_resumed: string[];
}

// A running workflow keeps the graph it started with, even across a long wait.
// "$" cannot appear in a step key. Keep the graph out of merge tags and run responses.
type RunGraph = { steps: AutomationStep[]; conns: AutomationConnection[] };
function executionState(run: AutomationRunRow, auto: AutomationRow) {
  const { $graph, ...outputs } = json<Record<string, unknown> & { $graph?: RunGraph }>(run.context, {});
  const graph = $graph ?? {
    steps: json<AutomationStep[]>(auto.steps, []),
    conns: json<AutomationConnection[]>(auto.connections, []),
  };
  return { ...graph, outputs };
}

const MAX_RECURSION_DEPTH = 3;
const MAX_EXEC_STEPS_PER_TICK = 60;

/** Load full evaluation context (contact + properties + static segment memberships) for an email/contactId. */
async function loadEvalContext(
  env: Env,
  contactId: string | null,
  contactEmail: string,
  eventPayload: Record<string, unknown>,
  stepsCtx: Record<string, unknown> = {},
): Promise<{ ctx: EvaluationContext; contact: ContactRow | null }> {
  let contact: ContactRow | null = null;
  if (contactId) contact = await findContact(env, contactId);
  if (!contact && contactEmail) contact = await findContact(env, contactEmail);

  let segmentIds: string[] = [];
  if (contact) {
    try {
      const { results } = await env.DB.prepare("SELECT segment_id FROM contact_segments WHERE contact_id = ?")
        .bind(contact.id)
        .all<{ segment_id: string }>();
      segmentIds = results.map((r) => r.segment_id);
    } catch {
      segmentIds = [];
    }
  }

  const props = contact ? json<Record<string, unknown>>(contact.properties, {}) : {};
  const ctx: EvaluationContext = {
    event: eventPayload,
    contact: {
      id: contact?.id ?? contactId ?? null,
      email: contact?.email ?? contactEmail,
      first_name: contact?.first_name ?? null,
      last_name: contact?.last_name ?? null,
      unsubscribed: contact ? Boolean(contact.unsubscribed) : false,
      properties: props,
      segment_ids: segmentIds,
    },
    steps: stepsCtx,
  };
  return { ctx, contact };
}

function nextStepKey(connections: AutomationConnection[], fromKey: string, branch: ConnectionType): string | null {
  const c = connections.find((x) => x.from === fromKey && (x.type ?? "default") === branch);
  return c?.to ?? null;
}

/**
 * Fire an event (from `POST /events/send` or internal system triggers like `contact.created` / `email.clicked`).
 * - Validates payload against `custom_events.schema` if this is a custom event sent via API.
 * - Logs the event in `event_logs`.
 * - Resumes any `waiting` runs paused on `wait_for_event` for this event + contact.
 * - Starts new runs for all `enabled` automations triggered by this event.
 */
export async function dispatchEvent(env: Env, input: DispatchEventInput): Promise<DispatchEventResult> {
  const depth = input.depth ?? 0;
  const source = input.source ?? "api";
  const eventName = input.event.trim();
  const payload = input.payload ?? {};

  // Validate against custom event schema on API sends
  if (source === "api") {
    validateEventName(eventName, { allowCustom: true });
    const def = await env.DB.prepare("SELECT schema FROM custom_events WHERE name = ?")
      .bind(eventName)
      .first<{ schema: string | null }>();
    if (def?.schema) {
      const schema = json<EventSchema>(def.schema, {});
      validateEventPayload(schema, payload);
    }
  }

  // Resolve contact identity
  let contact: ContactRow | null = null;
  if (input.contactId) contact = await findContact(env, input.contactId);
  const normEmail = input.email ? normalizeEmail(input.email) : null;
  if (source === "api" && ((!input.contactId && !normEmail) || (input.email && !normEmail))) {
    throw new ApiError(422, "validation_error", "Provide a valid email or contact ID");
  }
  if (source === "api" && input.contactId && (!contact || contact.id !== input.contactId || (normEmail && contact.email !== normEmail))) {
    throw new ApiError(422, "validation_error", "Contact ID must match an existing contact and the supplied email");
  }
  if (!contact && normEmail) contact = await findContact(env, normEmail);

  const contactId = contact?.id ?? input.contactId ?? null;
  const contactEmail = contact?.email ?? normEmail ?? null;

  const logId = crypto.randomUUID();
  const ts = now();

  if (depth > MAX_RECURSION_DEPTH) {
    return { event_log_id: logId, event: eventName, contact_email: contactEmail, contact_id: contactId, runs_triggered: [], runs_resumed: [] };
  }

  const runsResumed: string[] = [];
  const runsTriggered: string[] = [];

  // 1. Resume waiting `wait_for_event` runs matching this event + contact
  if (source !== "test" && (contactEmail || contactId)) {
    const { results: waitingRuns } = await env.DB.prepare(
      `SELECT * FROM automation_runs
        WHERE status = 'waiting' AND waiting_event = ? AND (resume_at IS NULL OR resume_at > ?)
          AND automation_id IN (SELECT id FROM automations WHERE status = 'enabled')
          AND (contact_email = ? OR (? IS NOT NULL AND contact_id = ?))
        ORDER BY started_at ASC LIMIT 50`,
    )
      .bind(eventName, ts, contactEmail ?? "", contactId, contactId)
      .all<AutomationRunRow>();

    for (const run of waitingRuns) {
      const auto = await env.DB.prepare("SELECT * FROM automations WHERE id = ?").bind(run.automation_id).first<AutomationRow>();
      if (!auto) continue;
      const { steps, conns, outputs } = executionState(run, auto);
      const waitStep = steps.find((s) => s.key === run.current_step_key);
      if (!waitStep || waitStep.type !== "wait_for_event") continue;

      const cfg = waitStep.config as unknown as WaitForEventConfig;
      if (cfg.filter) {
        const { ctx } = await loadEvalContext(env, run.contact_id, run.contact_email, payload);
        if (!evaluateCondition(cfg.filter, ctx)) continue;
      }

      // Close waiting step and advance down event_received branch
      const doneAt = now();
      const stepNext = nextStepKey(conns, waitStep.key, "event_received");
      const mergedCtx = {
        ...outputs,
        ...(stepNext && { $graph: { steps, conns } }),
        [waitStep.key]: { event: eventName, payload },
      };

      const claim = await env.DB.prepare(
        `UPDATE automation_runs
            SET status = ?, current_step_key = ?, waiting_event = NULL, resume_at = NULL,
                context = ?, completed_at = ?, updated_at = ?
          WHERE id = ? AND status = 'waiting' AND current_step_key = ? AND waiting_event = ?
            AND (resume_at IS NULL OR resume_at > ?)
            AND automation_id IN (SELECT id FROM automations WHERE status = 'enabled')`,
      )
        .bind(stepNext ? "running" : "completed", stepNext, JSON.stringify(mergedCtx), stepNext ? null : doneAt, doneAt, run.id, waitStep.key, eventName, ts)
        .run();

      if (!claim.meta.changes) continue;
      await env.DB.prepare(
        `UPDATE automation_run_steps
            SET status = 'completed', branch_taken = 'event_received',
                output = ?, completed_at = ?
          WHERE run_id = ? AND step_key = ? AND status = 'waiting'`,
      )
        .bind(JSON.stringify({ event: eventName, payload }), doneAt, run.id, waitStep.key)
        .run();

      runsResumed.push(run.id);
      if (stepNext) {
        await advanceRun(env, run.id, depth + 1);
      }
    }
  }

  // 2. Trigger enabled automations subscribed to this event
  if (contactEmail && !input.resumeOnly) {
    const { results: matchingAutos } = await env.DB.prepare(
      "SELECT * FROM automations WHERE status = 'enabled' AND trigger_event = ? ORDER BY created_at ASC",
    )
      .bind(eventName)
      .all<AutomationRow>();

    for (const auto of matchingAutos) {
      if (source === "test" && auto.id !== input.testAutomationId) continue;
      const steps = json<AutomationStep[]>(auto.steps, []);
      const conns = json<AutomationConnection[]>(auto.connections, []);
      const triggerStep = steps.find((s) => s.type === "trigger");
      if (!triggerStep) continue;

      const tcfg = triggerStep.config as unknown as TriggerConfig;
      if (tcfg.filter) {
        const { ctx } = await loadEvalContext(env, contactId, contactEmail, payload);
        if (!evaluateCondition(tcfg.filter, ctx)) continue;
      }

      const runId = crypto.randomUUID();
      const firstNext = nextStepKey(conns, triggerStep.key, "default");
      const startTs = now();

      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO automation_runs
            (id, automation_id, contact_id, contact_email, trigger_event, trigger_payload, status, current_step_key, context, started_at, completed_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          runId,
          auto.id,
          contactId,
          contactEmail,
          eventName,
          JSON.stringify(payload),
          firstNext ? "running" : "completed",
          firstNext,
          firstNext ? JSON.stringify({ $graph: { steps, conns } }) : "{}",
          startTs,
          firstNext ? null : startTs,
          startTs,
        ),
        env.DB.prepare(
          `INSERT INTO automation_run_steps
            (id, run_id, step_key, step_type, status, branch_taken, output, started_at, completed_at)
           VALUES (?, ?, ?, 'trigger', 'completed', 'default', ?, ?, ?)`,
        ).bind(crypto.randomUUID(), runId, triggerStep.key, JSON.stringify({ event: eventName, payload }), startTs, startTs),
      ]);

      runsTriggered.push(runId);
      if (firstNext) {
        await advanceRun(env, runId, depth + 1);
      }
    }
  }

  // 3. Log event (skip logging noisy system events if zero automations exist and zero runs touched? Actually logging recent events is super useful for debugging; cap via daily prune).
  try {
    await env.DB.prepare(
      `INSERT INTO event_logs (id, event_name, source, contact_id, contact_email, payload, runs_triggered, runs_resumed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(logId, eventName, source, contactId, contactEmail, JSON.stringify(payload), runsTriggered.length, runsResumed.length, ts)
      .run();
  } catch (e) {
    console.error("event_logs insert failed", e);
  }

  return {
    event_log_id: logId,
    event: eventName,
    contact_email: contactEmail,
    contact_id: contactId,
    runs_triggered: runsTriggered,
    runs_resumed: runsResumed,
  };
}

/**
 * Safe wrapper for internal Orangepost system events (contact.created, email.opened, email.clicked, ...).
 * Never throws so callers (send, tracking, contacts, inbound) are never affected.
 */
export async function dispatchSystemEvent(
  env: Env,
  event: string,
  opts: { resumeOnly?: boolean; email?: string | null; contactId?: string | null; payload?: Record<string, unknown> },
): Promise<void> {
  try {
    // Fast-path check: skip work if no enabled automations AND no waiting runs listen for this event
    const [autoHit, waitHit] = await env.DB.batch<{ n: number }>([
      env.DB.prepare("SELECT 1 AS n FROM automations WHERE status = 'enabled' AND trigger_event = ? LIMIT 1").bind(event),
      env.DB.prepare("SELECT 1 AS n FROM automation_runs WHERE status = 'waiting' AND waiting_event = ? LIMIT 1").bind(event),
    ]);
    if (!autoHit?.results.length && !waitHit?.results.length) return;
    await dispatchEvent(env, {
      event,
      email: opts.email ?? null,
      contactId: opts.contactId ?? null,
      payload: opts.payload ?? {},
      source: "system",
      resumeOnly: opts.resumeOnly,
    });
  } catch (e) {
    console.error(`dispatchSystemEvent(${event}) failed:`, e instanceof Error ? e.message : e);
  }
}

/**
 * Advance a `running` automation run through synchronous steps until it pauses (`delay`, `wait_for_event`),
 * finishes (`completed`), or errors (`failed`).
 */
export async function advanceRun(env: Env, runId: string, depth = 0): Promise<void> {
  for (let iter = 0; iter < MAX_EXEC_STEPS_PER_TICK; iter++) {
    const run = await env.DB.prepare("SELECT * FROM automation_runs WHERE id = ?").bind(runId).first<AutomationRunRow>();
    if (!run || run.status !== "running" || !run.current_step_key) return;

    const auto = await env.DB.prepare("SELECT * FROM automations WHERE id = ?").bind(run.automation_id).first<AutomationRow>();
    if (!auto) {
      await failRun(env, run.id, "Automation was deleted");
      return;
    }

    const { steps, conns, outputs } = executionState(run, auto);
    const step = steps.find((s) => s.key === run.current_step_key);
    if (!step) {
      await failRun(env, run.id, `Step "${run.current_step_key}" no longer exists`);
      return;
    }

    const stepStart = now();
    const stepLogId = crypto.randomUUID();
    const eventPayload = json<Record<string, unknown>>(run.trigger_payload, {});

    try {
      const res = await executeStep(env, auto, run, step, eventPayload, outputs, depth);

      if (res.kind === "wait") {
        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO automation_run_steps (id, run_id, step_key, step_type, status, output, started_at)
             VALUES (?, ?, ?, ?, 'waiting', ?, ?)`,
          ).bind(stepLogId, run.id, step.key, step.type, JSON.stringify(res.output), stepStart),
          env.DB.prepare(
            `UPDATE automation_runs
                SET status = 'waiting', waiting_event = ?, resume_at = ?, updated_at = ?
              WHERE id = ? AND status = 'running'`,
          ).bind(res.waitingEvent ?? null, res.resumeAt, now(), run.id),
        ]);
        return;
      }

      const stepEnd = now();
      const nextKey = nextStepKey(conns, step.key, res.branch);
      const nextCtx = { ...outputs, [step.key]: res.output, ...(nextKey && { $graph: { steps, conns } }) };
      const updatedContactId = res.contactId ?? run.contact_id;

      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO automation_run_steps (id, run_id, step_key, step_type, status, branch_taken, output, started_at, completed_at)
           VALUES (?, ?, ?, ?, 'completed', ?, ?, ?, ?)`,
        ).bind(stepLogId, run.id, step.key, step.type, res.branch, JSON.stringify(res.output), stepStart, stepEnd),
        env.DB.prepare(
          `UPDATE automation_runs
              SET status = ?, current_step_key = ?, contact_id = ?, context = ?, completed_at = ?, updated_at = ?
            WHERE id = ? AND status = 'running'`,
        ).bind(
          nextKey ? "running" : "completed",
          nextKey,
          updatedContactId,
          JSON.stringify(nextCtx),
          nextKey ? null : stepEnd,
          stepEnd,
          run.id,
        ),
      ]);

      if (!nextKey) return;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const failTs = now();
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO automation_run_steps (id, run_id, step_key, step_type, status, error, started_at, completed_at)
           VALUES (?, ?, ?, ?, 'failed', ?, ?, ?)`,
        ).bind(stepLogId, run.id, step.key, step.type, msg, stepStart, failTs),
        env.DB.prepare(
          `UPDATE automation_runs SET status = 'failed', context = NULL, error = ?, completed_at = ?, updated_at = ? WHERE id = ? AND status = 'running'`,
        ).bind(msg, failTs, failTs, run.id),
      ]);
      return;
    }
  }
}

async function failRun(env: Env, runId: string, error: string): Promise<void> {
  const ts = now();
  await env.DB.prepare("UPDATE automation_runs SET status = 'failed', context = NULL, error = ?, completed_at = ?, updated_at = ? WHERE id = ?")
    .bind(error, ts, ts, runId)
    .run();
}

type StepExecResult =
  | { kind: "continue"; branch: ConnectionType; output: Record<string, unknown>; contactId?: string | null }
  | { kind: "wait"; resumeAt: string; waitingEvent?: string | null; output: Record<string, unknown> };

async function executeStep(
  env: Env,
  auto: AutomationRow,
  run: AutomationRunRow,
  step: AutomationStep,
  eventPayload: Record<string, unknown>,
  stepsCtx: Record<string, unknown>,
  _depth: number,
): Promise<StepExecResult> {
  const { ctx, contact } = await loadEvalContext(env, run.contact_id, run.contact_email, eventPayload, stepsCtx);

  switch (step.type) {
    case "trigger":
      return { kind: "continue", branch: "default", output: { event: run.trigger_event } };

    case "delay": {
      const cfg = step.config as unknown as DelayConfig;
      const ms = parseDurationMs(cfg.duration);
      if (!ms) throw new Error(`Invalid delay duration: ${String(cfg.duration)}`);
      const resumeAt = new Date(Date.now() + ms).toISOString();
      return { kind: "wait", resumeAt, output: { duration: cfg.duration, resume_at: resumeAt } };
    }

    case "wait_for_event": {
      const cfg = step.config as unknown as WaitForEventConfig;
      const ms = parseDurationMs(cfg.timeout);
      if (!ms) throw new Error(`Invalid wait_for_event timeout: ${String(cfg.timeout)}`);
      const resumeAt = new Date(Date.now() + ms).toISOString();
      return {
        kind: "wait",
        resumeAt,
        waitingEvent: cfg.eventName,
        output: { waiting_for: cfg.eventName, timeout: cfg.timeout, timeout_at: resumeAt },
      };
    }

    case "condition": {
      const cond = step.config as unknown as ConditionNode;
      const matched = evaluateCondition(cond, ctx);
      return {
        kind: "continue",
        branch: matched ? "condition_met" : "condition_not_met",
        output: { matched },
      };
    }

    case "send_email": {
      const cfg = step.config as unknown as SendEmailConfig;
      const respectUnsub = cfg.respectUnsubscribed !== false;
      if (respectUnsub && contact?.unsubscribed) {
        return { kind: "continue", branch: "default", output: { skipped: true, reason: "contact_unsubscribed" } };
      }

      const baseUrl = await getPublicUrl(env);
      const unsubUrl = baseUrl
        ? await buildUnsubscribeUrl(baseUrl, env, { e: run.contact_email, b: auto.id })
        : "";

      const payloadBody: Record<string, unknown> = {
        to: run.contact_email,
        tags: [
          { name: "automation_id", value: auto.id },
          { name: "automation_run_id", value: run.id },
        ],
      };

      if (cfg.from?.trim()) payloadBody.from = cfg.from.trim();
      if (cfg.replyTo?.trim()) payloadBody.reply_to = cfg.replyTo.trim();

      if (cfg.template?.id) {
        const resolvedVars: Record<string, string | number> = {};
        for (const [k, v] of Object.entries(cfg.template.variables ?? {})) {
          if (typeof v === "string") {
            resolvedVars[k] = interpolateAutomationText(v, ctx, { unsubscribeUrl: unsubUrl });
          } else if (typeof v === "number") {
            resolvedVars[k] = v;
          } else if (typeof v === "boolean") {
            resolvedVars[k] = String(v);
          }
        }
        // Also pass contact & event properties so template merge tags resolve naturally
        if (ctx.contact.first_name) resolvedVars.first_name ??= ctx.contact.first_name;
        if (ctx.contact.last_name) resolvedVars.last_name ??= ctx.contact.last_name;
        if (unsubUrl) resolvedVars.unsubscribe_url ??= unsubUrl;

        payloadBody.template = { id: cfg.template.id, variables: resolvedVars };
        if (cfg.subject?.trim()) {
          payloadBody.subject = interpolateAutomationText(cfg.subject, ctx, { unsubscribeUrl: unsubUrl });
        }
      } else {
        if (!cfg.from?.trim()) throw new Error("Add a sender address to the email step");
        payloadBody.subject = interpolateAutomationText(cfg.subject ?? "", ctx, { unsubscribeUrl: unsubUrl });
        if (cfg.html) payloadBody.html = interpolateAutomationText(cfg.html, ctx, { html: true, unsubscribeUrl: unsubUrl });
        if (cfg.text) payloadBody.text = interpolateAutomationText(cfg.text, ctx, { html: false, unsubscribeUrl: unsubUrl });
      }

      const sent = await createEmailDetailed(env, payloadBody, {
        apiKeyId: null,
        baseUrl,
        idempotencyKey: `auto:${run.id}:${step.key}`,
      });
      return {
        kind: "continue",
        branch: "default",
        output: { email_id: sent.id, outcome: sent.outcome, to: run.contact_email },
      };
    }

    case "add_to_segment": {
      const cfg = step.config as unknown as SegmentActionConfig;
      const seg = await env.DB.prepare("SELECT id, name, filter FROM segments WHERE id = ?").bind(cfg.segmentId).first<{ id: string; name: string; filter: string | null }>();
      if (!seg) throw new Error(`Segment "${cfg.segmentId}" not found`);
      if (seg.filter) throw new Error(`Cannot manually add contacts to dynamic segment "${seg.name}"`);

      let cid = contact?.id ?? null;
      if (!cid) {
        const up = await upsertContact(env, { email: run.contact_email }, { source: `automation:${auto.id}` });
        cid = up.id;
      }
      await env.DB.prepare("INSERT OR IGNORE INTO contact_segments (contact_id, segment_id, created_at) VALUES (?, ?, ?)")
        .bind(cid, seg.id, now())
        .run();
      return { kind: "continue", branch: "default", contactId: cid, output: { segment_id: seg.id, segment_name: seg.name, contact_id: cid } };
    }

    case "remove_from_segment": {
      const cfg = step.config as unknown as SegmentActionConfig;
      if (contact) {
        await env.DB.prepare("DELETE FROM contact_segments WHERE contact_id = ? AND segment_id = ?")
          .bind(contact.id, cfg.segmentId)
          .run();
      }
      return { kind: "continue", branch: "default", output: { segment_id: cfg.segmentId, removed: Boolean(contact) } };
    }

    case "contact_update": {
      const cfg = step.config as unknown as ContactUpdateConfig;
      const interp = (s?: string) => (s !== undefined ? interpolateAutomationText(s, ctx) : undefined);
      const nextProps: Record<string, string | number | null> | undefined = cfg.properties
        ? Object.fromEntries(
            Object.entries(cfg.properties).map(([k, v]) => [k, typeof v === "string" ? interpolateAutomationText(v, ctx) : v]),
          )
        : undefined;

      // Auto-register any new contact property keys so automation updates never fail on an undefined property.
      if (nextProps && Object.keys(nextProps).length > 0) {
        const ts = now();
        for (const [k, v] of Object.entries(nextProps)) {
          if (!/^[A-Za-z0-9_]{1,50}$/.test(k)) continue;
          const pType = typeof v === "number" ? "number" : "string";
          await env.DB.prepare(
            "INSERT OR IGNORE INTO contact_properties (id, key, type, fallback_value, created_at) VALUES (?, ?, ?, NULL, ?)",
          )
            .bind(crypto.randomUUID(), k, pType, ts)
            .run();
        }
      }

      if (!contact) {
        const up = await upsertContact(
          env,
          {
            email: run.contact_email,
            first_name: interp(cfg.firstName),
            last_name: interp(cfg.lastName),
            unsubscribed: cfg.unsubscribed,
            properties: nextProps,
          },
          { source: `automation:${auto.id}`, allowResubscribe: cfg.unsubscribed === false },
        );
        return { kind: "continue", branch: "default", contactId: up.id, output: { contact_id: up.id, created: true } };
      }

      const updated = await patchContact(env, contact, {
        ...(cfg.firstName !== undefined ? { first_name: interp(cfg.firstName) } : {}),
        ...(cfg.lastName !== undefined ? { last_name: interp(cfg.lastName) } : {}),
        ...(cfg.unsubscribed !== undefined ? { unsubscribed: cfg.unsubscribed } : {}),
        ...(nextProps ? { properties: nextProps } : {}),
      });
      return { kind: "continue", branch: "default", contactId: updated.id, output: { contact_id: updated.id, updated: true } };
    }

    case "contact_delete": {
      if (contact) {
        await deleteContact(env, contact.id);
      }
      return { kind: "continue", branch: "default", output: { deleted: Boolean(contact), contact_id: contact?.id ?? null } };
    }

    case "webhook": {
      const cfg = step.config as unknown as WebhookStepConfig;
      const url = interpolateAutomationText(cfg.url, ctx);
      const check = checkWebhookEndpoint(url);
      if (!check.ok) throw new Error(`Blocked webhook URL: ${check.reason}`);

      const method = cfg.method ?? "POST";
      const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "Orangepost-Automations/1.0" };
      for (const [k, v] of Object.entries(cfg.headers ?? {})) {
        headers[k] = interpolateAutomationText(v, ctx);
      }

      const rawBody = cfg.body && Object.keys(cfg.body).length > 0
        ? deepInterpolate(cfg.body, ctx)
        : {
            automation_id: auto.id,
            run_id: run.id,
            step_key: step.key,
            event: run.trigger_event,
            contact: { email: ctx.contact.email, first_name: ctx.contact.first_name, last_name: ctx.contact.last_name, properties: ctx.contact.properties },
            payload: eventPayload,
          };

      const resp = await fetch(check.url.toString(), {
        method,
        headers,
        body: JSON.stringify(rawBody),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!resp.ok) {
        const snippet = (await resp.text().catch(() => "")).slice(0, 200);
        throw new Error(`Webhook returned HTTP ${resp.status}${snippet ? `: ${snippet}` : ""}`);
      }
      return { kind: "continue", branch: "default", output: { url: check.url.toString(), status: resp.status } };
    }
  }
}

function deepInterpolate(val: unknown, ctx: EvaluationContext): unknown {
  if (typeof val === "string") return interpolateAutomationText(val, ctx);
  if (Array.isArray(val)) return val.map((x) => deepInterpolate(x, ctx));
  if (val && typeof val === "object") {
    return Object.fromEntries(Object.entries(val as Record<string, unknown>).map(([k, v]) => [k, deepInterpolate(v, ctx)]));
  }
  return val;
}

/**
 * Called every minute by `runCron` (lib/cron.ts).
 * Wakes waiting runs whose `resume_at` has elapsed:
 *  - `delay` steps proceed down `default`
 *  - `wait_for_event` steps proceed down `timeout`
 */
export async function processDueAutomations(env: Env): Promise<{ woken: number; completed: number; failed: number }> {
  const currentTs = now();
  let rows: AutomationRunRow[] = [];
  try {
    const res = await env.DB.prepare(
      "SELECT * FROM automation_runs WHERE status = 'waiting' AND resume_at IS NOT NULL AND resume_at <= ? AND automation_id IN (SELECT id FROM automations WHERE status = 'enabled') ORDER BY resume_at ASC LIMIT 50",
    )
      .bind(currentTs)
      .all<AutomationRunRow>();
    rows = res.results;
  } catch {
    return { woken: 0, completed: 0, failed: 0 }; // migration 0017 not yet applied
  }

  let woken = 0;
  let completed = 0;
  let failed = 0;

  for (const run of rows) {
    // Claim row atomically so overlapping cron ticks never double-wake
    const claim = await env.DB.prepare(
      "UPDATE automation_runs SET status = 'running', updated_at = ? WHERE id = ? AND status = 'waiting' AND current_step_key = ? AND resume_at <= ? AND automation_id IN (SELECT id FROM automations WHERE status = 'enabled')",
    )
      .bind(now(), run.id, run.current_step_key, currentTs)
      .run();
    if (!claim.meta.changes) continue;

    woken++;
    const auto = await env.DB.prepare("SELECT * FROM automations WHERE id = ?").bind(run.automation_id).first<AutomationRow>();
    if (!auto) {
      await failRun(env, run.id, "Automation was deleted");
      failed++;
      continue;
    }

    const { steps, conns } = executionState(run, auto);
    const step = steps.find((s) => s.key === run.current_step_key);
    const branch: ConnectionType = step?.type === "wait_for_event" ? "timeout" : "default";
    const nextKey = step ? nextStepKey(conns, step.key, branch) : null;
    const doneAt = now();

    await env.DB.batch([
      env.DB.prepare(
        `UPDATE automation_run_steps
            SET status = 'completed', branch_taken = ?, completed_at = ?
          WHERE run_id = ? AND step_key = ? AND status = 'waiting'`,
      ).bind(branch, doneAt, run.id, run.current_step_key ?? ""),
      env.DB.prepare(
        `UPDATE automation_runs
            SET status = ?, current_step_key = ?, waiting_event = NULL, resume_at = NULL,
                completed_at = ?, updated_at = ?, context = CASE WHEN ? IS NULL THEN NULL ELSE context END
          WHERE id = ? AND status = 'running'`,
      ).bind(nextKey ? "running" : "completed", nextKey, nextKey ? null : doneAt, doneAt, nextKey, run.id),
    ]);

    if (nextKey) {
      await advanceRun(env, run.id, 0);
      const after = await env.DB.prepare("SELECT status FROM automation_runs WHERE id = ?").bind(run.id).first<{ status: string }>();
      if (after?.status === "completed") completed++;
      else if (after?.status === "failed") failed++;
    } else {
      completed++;
    }
  }

  return { woken, completed, failed };
}

/** Daily maintenance: drop event_logs older than 30 days. */
export async function pruneEventLogs(env: Env, at: number): Promise<number> {
  try {
    const cutoff = new Date(at - 30 * 86_400_000).toISOString();
    const res = await env.DB.prepare("DELETE FROM event_logs WHERE created_at < ?").bind(cutoff).run();
    return res.meta.changes ?? 0;
  } catch {
    return 0;
  }
}

/** Cancel a running or waiting run. */
export async function cancelAutomationRun(env: Env, automationId: string, runId: string): Promise<AutomationRunRow> {
  const run = await env.DB.prepare("SELECT * FROM automation_runs WHERE id = ? AND automation_id = ?")
    .bind(runId, automationId)
    .first<AutomationRunRow>();
  if (!run) throw new ApiError(404, "not_found", "Automation run not found");
  if (run.status === "completed" || run.status === "failed" || run.status === "canceled") {
    throw new ApiError(409, "invalid_state", `Run is already ${run.status}`);
  }
  const ts = now();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE automation_run_steps SET status = 'skipped', completed_at = ? WHERE run_id = ? AND status IN ('running', 'waiting')",
    ).bind(ts, runId),
    env.DB.prepare(
      "UPDATE automation_runs SET status = 'canceled', context = NULL, waiting_event = NULL, resume_at = NULL, completed_at = ?, updated_at = ? WHERE id = ?",
    ).bind(ts, ts, runId),
  ]);
  return (await env.DB.prepare("SELECT * FROM automation_runs WHERE id = ?").bind(runId).first<AutomationRunRow>())!;
}

// ---------------------------------------------------------------------------------------------
// Dry-run simulator (executes the exact same graph + conditions + template rendering, zero side effects!)

export interface SimulatedStep {
  step_key: string;
  step_type: string;
  status: "completed" | "waiting" | "skipped" | "failed";
  branch_taken?: ConnectionType | null;
  summary: string;
  output?: Record<string, unknown>;
  error?: string;
}

export interface SimulationResult {
  dry_run: true;
  trigger_matched: boolean;
  status: "completed" | "waiting" | "skipped" | "failed";
  steps: SimulatedStep[];
}

export async function simulateAutomation(
  env: Env,
  steps: AutomationStep[],
  connections: AutomationConnection[],
  opts: {
    email: string;
    payload?: Record<string, unknown>;
    /** If true, step right past `delay` and pick `wait_event_outcome` for `wait_for_event` to preview the full path. */
    fastForward?: boolean;
    waitOutcome?: "event_received" | "timeout";
  },
): Promise<SimulationResult> {
  const email = normalizeEmail(opts.email);
  if (!email) throw new ApiError(422, "validation_error", "Valid `email` is required for testing");
  const payload = opts.payload ?? {};
  const triggerStep = steps.find((s) => s.type === "trigger");
  if (!triggerStep) throw new ApiError(422, "validation_error", "Automation has no trigger step");

  const { ctx } = await loadEvalContext(env, null, email, payload);
  const tcfg = triggerStep.config as unknown as TriggerConfig;
  if (tcfg.filter && !evaluateCondition(tcfg.filter, ctx)) {
    return {
      dry_run: true,
      trigger_matched: false,
      status: "skipped",
      steps: [
        {
          step_key: triggerStep.key,
          step_type: "trigger",
          status: "skipped",
          summary: `Trigger filter did not match for ${email}`,
        },
      ],
    };
  }

  const trace: SimulatedStep[] = [
    {
      step_key: triggerStep.key,
      step_type: "trigger",
      status: "completed",
      branch_taken: "default",
      summary: `Triggered by ${tcfg.eventName}`,
      output: { event: tcfg.eventName, email, payload },
    },
  ];

  let curKey = nextStepKey(connections, triggerStep.key, "default");
  let finalStatus: SimulationResult["status"] = "completed";

  for (let i = 0; i < MAX_EXEC_STEPS_PER_TICK && curKey; i++) {
    const step = steps.find((s) => s.key === curKey);
    if (!step) break;

    if (step.type === "delay") {
      const cfg = step.config as unknown as DelayConfig;
      const ms = parseDurationMs(cfg.duration);
      if (!opts.fastForward) {
        trace.push({
          step_key: step.key,
          step_type: step.type,
          status: "waiting",
          summary: `Would pause for ${cfg.duration}`,
          output: { duration: cfg.duration, duration_ms: ms },
        });
        finalStatus = "waiting";
        break;
      }
      trace.push({
        step_key: step.key,
        step_type: step.type,
        status: "completed",
        branch_taken: "default",
        summary: `Fast-forwarded ${cfg.duration} delay`,
        output: { duration: cfg.duration, fast_forwarded: true },
      });
      curKey = nextStepKey(connections, step.key, "default");
      continue;
    }

    if (step.type === "wait_for_event") {
      const cfg = step.config as unknown as WaitForEventConfig;
      if (!opts.fastForward) {
        trace.push({
          step_key: step.key,
          step_type: step.type,
          status: "waiting",
          summary: `Would wait up to ${cfg.timeout} for ${cfg.eventName}`,
          output: { eventName: cfg.eventName, timeout: cfg.timeout },
        });
        finalStatus = "waiting";
        break;
      }
      const outcome = opts.waitOutcome ?? "event_received";
      trace.push({
        step_key: step.key,
        step_type: step.type,
        status: "completed",
        branch_taken: outcome,
        summary: outcome === "event_received" ? `Simulated "${cfg.eventName}" received` : `Simulated ${cfg.timeout} timeout`,
        output: { outcome, eventName: cfg.eventName },
      });
      curKey = nextStepKey(connections, step.key, outcome);
      continue;
    }

    if (step.type === "condition") {
      const matched = evaluateCondition(step.config as unknown as ConditionNode, ctx);
      const branch: ConnectionType = matched ? "condition_met" : "condition_not_met";
      trace.push({
        step_key: step.key,
        step_type: step.type,
        status: "completed",
        branch_taken: branch,
        summary: matched ? "Condition matched → Yes path" : "Condition did not match → No path",
        output: { matched },
      });
      curKey = nextStepKey(connections, step.key, branch);
      continue;
    }

    if (step.type === "send_email") {
      const cfg = step.config as unknown as SendEmailConfig;
      let subject = cfg.subject ? interpolateAutomationText(cfg.subject, ctx) : "";
      let templateName: string | null = null;
      if (cfg.template?.id) {
        const t = await env.DB.prepare("SELECT name, subject, status FROM templates WHERE id = ? OR alias = ? LIMIT 1")
          .bind(cfg.template.id, cfg.template.id)
          .first<{ name: string; subject: string | null; status: string }>();
        if (!t) {
          trace.push({ step_key: step.key, step_type: step.type, status: "failed", summary: "Template not found", error: `Template "${cfg.template.id}" not found` });
          finalStatus = "failed";
          break;
        }
        templateName = t.name;
        if (!subject && t.subject) subject = interpolateAutomationText(t.subject, ctx);
      }
      trace.push({
        step_key: step.key,
        step_type: step.type,
        status: "completed",
        branch_taken: "default",
        summary: templateName ? `Would send template "${templateName}" to ${email}` : `Would send "${subject || "(no subject)"}" to ${email}`,
        output: { to: email, subject, ...(templateName ? { template: templateName } : {}) },
      });
      curKey = nextStepKey(connections, step.key, "default");
      continue;
    }

    if (step.type === "add_to_segment" || step.type === "remove_from_segment") {
      const cfg = step.config as unknown as SegmentActionConfig;
      const seg = await env.DB.prepare("SELECT name FROM segments WHERE id = ?").bind(cfg.segmentId).first<{ name: string }>();
      const label = seg?.name ?? cfg.segmentId;
      trace.push({
        step_key: step.key,
        step_type: step.type,
        status: "completed",
        branch_taken: "default",
        summary: step.type === "add_to_segment" ? `Would add ${email} to "${label}"` : `Would remove ${email} from "${label}"`,
        output: { segment_id: cfg.segmentId, segment_name: label },
      });
      curKey = nextStepKey(connections, step.key, "default");
      continue;
    }

    if (step.type === "contact_update") {
      const cfg = step.config as unknown as ContactUpdateConfig;
      trace.push({
        step_key: step.key,
        step_type: step.type,
        status: "completed",
        branch_taken: "default",
        summary: `Would update contact ${email}`,
        output: { patch: cfg },
      });
      curKey = nextStepKey(connections, step.key, "default");
      continue;
    }

    if (step.type === "contact_delete") {
      trace.push({
        step_key: step.key,
        step_type: step.type,
        status: "completed",
        branch_taken: "default",
        summary: `Would delete contact ${email}`,
        output: { email },
      });
      curKey = nextStepKey(connections, step.key, "default");
      continue;
    }

    if (step.type === "webhook") {
      const cfg = step.config as unknown as WebhookStepConfig;
      const url = interpolateAutomationText(cfg.url, ctx);
      const check = checkWebhookEndpoint(url);
      if (!check.ok) {
        trace.push({ step_key: step.key, step_type: step.type, status: "failed", summary: "Blocked webhook URL", error: check.reason });
        finalStatus = "failed";
        break;
      }
      trace.push({
        step_key: step.key,
        step_type: step.type,
        status: "completed",
        branch_taken: "default",
        summary: `Would ${cfg.method ?? "POST"} ${check.url.hostname}${check.url.pathname}`,
        output: { method: cfg.method ?? "POST", url: check.url.toString() },
      });
      curKey = nextStepKey(connections, step.key, "default");
      continue;
    }
  }

  return { dry_run: true, trigger_matched: true, status: finalStatus, steps: trace };
}
