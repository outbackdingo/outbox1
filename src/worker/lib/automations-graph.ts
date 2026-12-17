import { z } from "zod";

/** Validation error thrown by pure graph/event helpers (mapped to 422 validation_error by the Worker). */
export class GraphValidationError extends Error {
  readonly status = 422;
  readonly code = "validation_error";
  constructor(message: string) {
    super(message);
    this.name = "GraphValidationError";
  }
}

/**
 * Pure Automation Graph, Condition Evaluator, Duration Parser & Event Schema Validator.
 *
 * Reverse-engineered from Resend Automations (steps + typed connections DAG, event triggers,
 * composable conditions, delays, wait_for_event, send_email, segment/contact actions) and
 * extended with inline emails, remove_from_segment, HTTP webhooks, and Orangepost system triggers.
 */

export const MAX_STEPS = 50;

export const STEP_TYPES = [
  "trigger",
  "send_email",
  "delay",
  "wait_for_event",
  "condition",
  "add_to_segment",
  "remove_from_segment",
  "contact_update",
  "contact_delete",
  "webhook",
] as const;
export type StepType = (typeof STEP_TYPES)[number];

export const CONNECTION_TYPES = [
  "default",
  "condition_met",
  "condition_not_met",
  "event_received",
  "timeout",
] as const;
export type ConnectionType = (typeof CONNECTION_TYPES)[number];

export const CONDITION_OPERATORS = [
  "eq",
  "neq",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
  "gt",
  "gte",
  "lt",
  "lte",
  "exists",
  "not_exists",
  "in",
  "not_in",
] as const;
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

export const EVENT_SCHEMA_TYPES = ["string", "number", "boolean", "date"] as const;
export type EventSchemaFieldType = (typeof EVENT_SCHEMA_TYPES)[number];
export type EventSchema = Record<string, EventSchemaFieldType>;

export interface ConditionRule {
  type: "rule";
  field: string;
  operator: ConditionOperator;
  value?: string | number | boolean | string[];
}

export interface ConditionGroup {
  type: "and" | "or";
  rules: ConditionNode[];
}

export type ConditionNode = ConditionRule | ConditionGroup;

export interface TriggerConfig {
  eventName: string;
  filter?: ConditionNode;
}

export interface SendEmailConfig {
  template?: {
    id: string;
    variables?: Record<string, string | number | boolean | null>;
  };
  from?: string;
  subject?: string;
  html?: string;
  text?: string;
  replyTo?: string;
  /** Respect contact unsubscribed status (default true for marketing/lifecycle; false for transactional). */
  respectUnsubscribed?: boolean;
}

export interface DelayConfig {
  duration: string;
}

export interface WaitForEventConfig {
  eventName: string;
  timeout: string;
  filter?: ConditionNode;
}

export interface SegmentActionConfig {
  segmentId: string;
}

export interface ContactUpdateConfig {
  firstName?: string;
  lastName?: string;
  unsubscribed?: boolean;
  properties?: Record<string, string | number | null>;
}

export interface WebhookStepConfig {
  url: string;
  method?: "POST" | "PUT";
  headers?: Record<string, string>;
  body?: Record<string, unknown>;
}

export interface AutomationStep {
  key: string;
  type: StepType;
  label?: string;
  config: Record<string, unknown>;
}

export interface AutomationConnection {
  from: string;
  to: string;
  type?: ConnectionType;
}

export interface SystemEventMeta {
  name: string;
  label: string;
  category: "contacts" | "emails";
  description: string;
  fields: { key: string; type: EventSchemaFieldType; example: string | number | boolean }[];
}

/** Built-in Orangepost lifecycle events that can trigger automations with zero extra API calls. */
export const SYSTEM_EVENTS: SystemEventMeta[] = [
  {
    name: "contact.created",
    label: "Contact created",
    category: "contacts",
    description: "Fires whenever a new contact is added via API, dashboard, or CSV import.",
    fields: [
      { key: "email", type: "string", example: "alex@acme.com" },
      { key: "first_name", type: "string", example: "Alex" },
      { key: "source", type: "string", example: "api" },
    ],
  },
  {
    name: "contact.updated",
    label: "Contact updated",
    category: "contacts",
    description: "Fires when a contact's name, properties, or subscription state changes.",
    fields: [
      { key: "email", type: "string", example: "alex@acme.com" },
      { key: "first_name", type: "string", example: "Alex" },
      { key: "unsubscribed", type: "boolean", example: false },
    ],
  },
  {
    name: "contact.added_to_segment",
    label: "Added to segment",
    category: "contacts",
    description: "Fires when a contact is added to a static segment.",
    fields: [
      { key: "segment_id", type: "string", example: "seg_123" },
      { key: "segment_name", type: "string", example: "Beta users" },
    ],
  },
  {
    name: "email.delivered",
    label: "Email delivered",
    category: "emails",
    description: "Fires when a recipient's mail server accepts an email.",
    fields: [
      { key: "email_id", type: "string", example: "em_123" },
      { key: "subject", type: "string", example: "Welcome aboard" },
      { key: "from", type: "string", example: "hello@example.com" },
    ],
  },
  {
    name: "email.opened",
    label: "Email opened",
    category: "emails",
    description: "Fires on a human (non-machine) open when open tracking is enabled.",
    fields: [
      { key: "email_id", type: "string", example: "em_123" },
      { key: "subject", type: "string", example: "Welcome aboard" },
    ],
  },
  {
    name: "email.clicked",
    label: "Link clicked",
    category: "emails",
    description: "Fires when a recipient clicks a tracked link in an email.",
    fields: [
      { key: "email_id", type: "string", example: "em_123" },
      { key: "link", type: "string", example: "https://example.com/pricing" },
      { key: "subject", type: "string", example: "Welcome aboard" },
    ],
  },
  {
    name: "email.bounced",
    label: "Email bounced",
    category: "emails",
    description: "Fires when an email bounces (hard or soft).",
    fields: [
      { key: "email_id", type: "string", example: "em_123" },
      { key: "bounce_type", type: "string", example: "Permanent" },
      { key: "subject", type: "string", example: "Welcome aboard" },
    ],
  },
  {
    name: "email.received",
    label: "Inbound email received",
    category: "emails",
    description: "Fires when an email arrives at your Cloudflare Email Routing address.",
    fields: [
      { key: "email_id", type: "string", example: "in_123" },
      { key: "from", type: "string", example: "user@gmail.com" },
      { key: "to", type: "string", example: "support@example.com" },
      { key: "subject", type: "string", example: "Need help with billing" },
    ],
  },
];

export const SYSTEM_EVENT_SET = new Set(SYSTEM_EVENTS.map((e) => e.name));

// ---------------------------------------------------------------------------------------------
// Duration parsing (Resend-compatible human-readable strings: "5 minutes", "2h", "1 day", "1 week")

const UNIT_MS: Record<string, number> = {
  s: 1_000,
  sec: 1_000,
  secs: 1_000,
  second: 1_000,
  seconds: 1_000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  days: 86_400_000,
  w: 7 * 86_400_000,
  wk: 7 * 86_400_000,
  wks: 7 * 86_400_000,
  week: 7 * 86_400_000,
  weeks: 7 * 86_400_000,
};

export const MAX_DURATION_MS = 365 * 86_400_000; // 1 year cap

/** Parse a human-readable duration (e.g. "30 minutes", "2 days", "1h") into milliseconds, or null if invalid. */
export function parseDurationMs(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0 && raw <= MAX_DURATION_MS) return Math.round(raw);
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  const m = s.match(/^(\d+(?:\.\d+)?)\s*([a-z]+)$/);
  if (!m) return null;
  const n = Number(m[1]);
  const mult = UNIT_MS[m[2]!];
  if (!Number.isFinite(n) || n <= 0 || !mult) return null;
  const ms = Math.round(n * mult);
  if (ms < 1_000 || ms > MAX_DURATION_MS) return null;
  return ms;
}

export function formatDuration(ms: number): string {
  if (ms % (7 * 86_400_000) === 0) {
    const w = ms / (7 * 86_400_000);
    return `${w} ${w === 1 ? "week" : "weeks"}`;
  }
  if (ms % 86_400_000 === 0) {
    const d = ms / 86_400_000;
    return `${d} ${d === 1 ? "day" : "days"}`;
  }
  if (ms % 3_600_000 === 0) {
    const h = ms / 3_600_000;
    return `${h} ${h === 1 ? "hour" : "hours"}`;
  }
  if (ms % 60_000 === 0) {
    const m = ms / 60_000;
    return `${m} ${m === 1 ? "minute" : "minutes"}`;
  }
  const s = Math.max(1, Math.round(ms / 1_000));
  return `${s} ${s === 1 ? "second" : "seconds"}`;
}

// ---------------------------------------------------------------------------------------------
// Event name & payload schema validation

const EVENT_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/;

export function validateEventName(name: string, opts: { allowCustom?: boolean } = {}): string {
  const n = name.trim();
  if (!EVENT_NAME_RE.test(n)) {
    throw new GraphValidationError("Event name must start with a letter/digit and use only letters, digits, '.', '_', '-', or ':' (max 100 chars)");
  }
  if (opts.allowCustom && SYSTEM_EVENT_SET.has(n)) throw new GraphValidationError("Built-in event names are reserved");
  if (opts.allowCustom && /^(resend|orangepost):/i.test(n)) {
    throw new GraphValidationError("Event names starting with `resend:` or `orangepost:` are reserved");
  }
  return n;
}

export const eventSchemaValidator = z.record(
  z.string().regex(/^[A-Za-z0-9_]{1,64}$/, "Schema keys use letters, digits, and _ (max 64)"),
  z.enum(EVENT_SCHEMA_TYPES),
);

/** Validate an event payload against a defined EventSchema (throws 422 on mismatch). */
export function validateEventPayload(schema: EventSchema | null | undefined, payload: Record<string, unknown> | null | undefined): void {
  if (!schema || !Object.keys(schema).length) return;
  const data = payload ?? {};
  for (const [key, expected] of Object.entries(schema)) {
    const val = data[key];
    if (val === undefined || val === null) continue; // optional unless provided; typed when present
    if (expected === "string" && typeof val !== "string") {
      throw new GraphValidationError(`payload.${key} must be a string`);
    }
    if (expected === "number" && (typeof val !== "number" || !Number.isFinite(val))) {
      throw new GraphValidationError(`payload.${key} must be a number`);
    }
    if (expected === "boolean" && typeof val !== "boolean") {
      throw new GraphValidationError(`payload.${key} must be a boolean`);
    }
    if (expected === "date") {
      if (typeof val !== "string" || Number.isNaN(Date.parse(val))) {
        throw new GraphValidationError(`payload.${key} must be a valid ISO date string`);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Condition schema & evaluator

const conditionRuleSchema: z.ZodType<ConditionRule> = z.object({
  type: z.literal("rule"),
  field: z.string().trim().min(1, "Condition field is required").max(120),
  operator: z.enum(CONDITION_OPERATORS),
  value: z.union([z.string().max(500), z.number(), z.boolean(), z.array(z.string().max(200)).max(50)]).optional(),
});

export const conditionNodeSchema: z.ZodType<ConditionNode> = z.lazy(() =>
  z.union([
    conditionRuleSchema,
    z.object({
      type: z.enum(["and", "or"]),
      rules: z.array(conditionNodeSchema).min(1, "Condition group needs at least one rule").max(20),
    }),
  ]),
);

export interface EvaluationContext {
  event: Record<string, unknown>;
  contact: {
    id?: string | null;
    email: string;
    first_name?: string | null;
    last_name?: string | null;
    unsubscribed?: boolean;
    properties?: Record<string, unknown>;
    segment_ids?: string[];
  };
  steps?: Record<string, unknown>;
}

/** Resolve a dotted path like `event.plan`, `contact.first_name`, `contact.company`, `contact.in_segment`. */
export function resolvePath(field: string, ctx: EvaluationContext): unknown {
  const f = field.trim();
  if (f === "contact.in_segment") return ctx.contact.segment_ids ?? [];
  if (f.startsWith("event.")) {
    return walkPath(ctx.event, f.slice(6));
  }
  if (f.startsWith("contact.")) {
    const rest = f.slice(8);
    if (rest === "email") return ctx.contact.email;
    if (rest === "first_name" || rest === "firstName") return ctx.contact.first_name ?? "";
    if (rest === "last_name" || rest === "lastName") return ctx.contact.last_name ?? "";
    if (rest === "unsubscribed") return Boolean(ctx.contact.unsubscribed);
    if (rest === "id") return ctx.contact.id ?? "";
    if (rest.startsWith("properties.")) return walkPath(ctx.contact.properties ?? {}, rest.slice(11));
    return walkPath(ctx.contact.properties ?? {}, rest);
  }
  if (f.startsWith("step.") && ctx.steps) {
    return walkPath(ctx.steps, f.slice(5));
  }
  // Bare key fallback: check event first, then contact built-ins, then contact properties.
  if (f in ctx.event) return ctx.event[f];
  if (f === "email") return ctx.contact.email;
  if (f === "first_name") return ctx.contact.first_name ?? "";
  if (f === "last_name") return ctx.contact.last_name ?? "";
  return ctx.contact.properties?.[f];
}

function walkPath(obj: Record<string, unknown> | undefined | null, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function toNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function normalizeStr(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v).trim().toLowerCase();
}

export function evaluateCondition(node: ConditionNode, ctx: EvaluationContext): boolean {
  if (node.type === "and") return node.rules.every((r) => evaluateCondition(r, ctx));
  if (node.type === "or") return node.rules.some((r) => evaluateCondition(r, ctx));
  if (node.type !== "rule") return false;

  const actual = resolvePath(node.field, ctx);
  const expected = node.value;

  // Special handling when actual is an array (e.g., contact.in_segment)
  if (Array.isArray(actual)) {
    const list = actual.map(normalizeStr);
    const target = normalizeStr(expected);
    switch (node.operator) {
      case "eq":
      case "contains":
      case "in":
        return list.includes(target);
      case "neq":
      case "not_contains":
      case "not_in":
        return !list.includes(target);
      case "exists":
        return list.length > 0;
      case "not_exists":
        return list.length === 0;
      default:
        return false;
    }
  }

  switch (node.operator) {
    case "exists":
      return actual !== undefined && actual !== null && String(actual).trim() !== "";
    case "not_exists":
      return actual === undefined || actual === null || String(actual).trim() === "";
    case "eq":
      if (typeof actual === "boolean" || typeof expected === "boolean") {
        return normalizeStr(actual) === normalizeStr(expected);
      }
      return normalizeStr(actual) === normalizeStr(expected);
    case "neq":
      return normalizeStr(actual) !== normalizeStr(expected);
    case "contains":
      return normalizeStr(actual).includes(normalizeStr(expected));
    case "not_contains":
      return !normalizeStr(actual).includes(normalizeStr(expected));
    case "starts_with":
      return normalizeStr(actual).startsWith(normalizeStr(expected));
    case "ends_with":
      return normalizeStr(actual).endsWith(normalizeStr(expected));
    case "gt": {
      const a = toNum(actual);
      const b = toNum(expected);
      return a !== null && b !== null && a > b;
    }
    case "gte": {
      const a = toNum(actual);
      const b = toNum(expected);
      return a !== null && b !== null && a >= b;
    }
    case "lt": {
      const a = toNum(actual);
      const b = toNum(expected);
      return a !== null && b !== null && a < b;
    }
    case "lte": {
      const a = toNum(actual);
      const b = toNum(expected);
      return a !== null && b !== null && a <= b;
    }
    case "in": {
      const vals = Array.isArray(expected)
        ? expected.map(normalizeStr)
        : String(expected ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      return vals.includes(normalizeStr(actual));
    }
    case "not_in": {
      const vals = Array.isArray(expected)
        ? expected.map(normalizeStr)
        : String(expected ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      return !vals.includes(normalizeStr(actual));
    }
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Merge interpolation for automation strings (supports {{{event.xxx|fallback}}} & {{{contact.xxx|fallback}}})

const INTERP_RE = /\{\{\{?\s*([A-Za-z0-9_.]+)(?:\s*\|\s*("?)([^}"]*)\2)?\s*\}?\}\}/g;

export function interpolateAutomationText(template: string, ctx: EvaluationContext, opts: { html?: boolean; unsubscribeUrl?: string } = {}): string {
  const esc = (s: string) =>
    opts.html
      ? s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")
      : s;

  return template.replace(INTERP_RE, (match, rawKey: string, _q: string, fb?: string) => {
    const fallback = fb !== undefined ? fb.trim() : undefined;
    const lower = rawKey.toLowerCase();
    if (lower === "unsubscribe_url" || lower === "resend_unsubscribe_url" || lower === "unsubscribe") {
      return esc(opts.unsubscribeUrl ?? fallback ?? "");
    }
    const val = resolvePath(rawKey, ctx);
    if (val !== undefined && val !== null && String(val).trim() !== "") {
      return esc(typeof val === "object" ? JSON.stringify(val) : String(val));
    }
    if (fallback !== undefined) return esc(fallback);
    return match;
  });
}

// ---------------------------------------------------------------------------------------------
// Graph validation (Resend-compatible steps + connections DAG)

const STEP_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function allowedOutgoingTypes(stepType: StepType): ConnectionType[] {
  if (stepType === "condition") return ["condition_met", "condition_not_met"];
  if (stepType === "wait_for_event") return ["event_received", "timeout"];
  return ["default"];
}

export interface ValidatedGraph {
  steps: AutomationStep[];
  connections: Required<AutomationConnection>[];
  triggerStep: AutomationStep;
  triggerEvent: string;
}

export function validateAutomationGraph(rawSteps: unknown, rawConnections: unknown): ValidatedGraph {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw new GraphValidationError("`steps` must be a non-empty array");
  }
  if (rawSteps.length > MAX_STEPS) {
    throw new GraphValidationError(`An automation can have at most ${MAX_STEPS} steps`);
  }
  const connsInput = rawConnections === undefined || rawConnections === null ? [] : rawConnections;
  if (!Array.isArray(connsInput)) {
    throw new GraphValidationError("`connections` must be an array");
  }

  const steps: AutomationStep[] = [];
  const stepMap = new Map<string, AutomationStep>();
  let triggerStep: AutomationStep | null = null;

  for (let i = 0; i < rawSteps.length; i++) {
    const item = rawSteps[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new GraphValidationError(`steps[${i}] must be an object`);
    }
    const s = item as Record<string, unknown>;
    const key = typeof s.key === "string" ? s.key.trim() : "";
    if (!STEP_KEY_RE.test(key)) {
      throw new GraphValidationError(`steps[${i}].key must match ^[A-Za-z0-9_-]{1,64}$`);
    }
    if (stepMap.has(key)) {
      throw new GraphValidationError(`Duplicate step key "${key}"`);
    }
    const type = s.type as StepType;
    if (!(STEP_TYPES as readonly string[]).includes(type)) {
      throw new GraphValidationError(`steps[${i}].type "${String(s.type)}" is invalid`);
    }
    const config = s.config && typeof s.config === "object" && !Array.isArray(s.config) ? (s.config as Record<string, unknown>) : {};
    validateStepConfig(key, type, config);

    const step: AutomationStep = {
      key,
      type,
      ...(typeof s.label === "string" && s.label.trim() ? { label: s.label.trim().slice(0, 80) } : {}),
      config,
    };
    if (type === "trigger") {
      if (triggerStep) throw new GraphValidationError("An automation must have exactly one trigger step");
      triggerStep = step;
    }
    steps.push(step);
    stepMap.set(key, step);
  }

  if (!triggerStep) {
    throw new GraphValidationError("An automation must include a `trigger` step");
  }

  const connections: Required<AutomationConnection>[] = [];
  const usedSlots = new Set<string>();
  const adj = new Map<string, string[]>();

  for (let i = 0; i < connsInput.length; i++) {
    const item = connsInput[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new GraphValidationError(`connections[${i}] must be an object`);
    }
    const c = item as Record<string, unknown>;
    const from = typeof c.from === "string" ? c.from.trim() : "";
    const to = typeof c.to === "string" ? c.to.trim() : "";
    const fromStep = stepMap.get(from);
    const toStep = stepMap.get(to);
    if (!fromStep) throw new GraphValidationError(`connections[${i}].from "${from}" does not match any step`);
    if (!toStep) throw new GraphValidationError(`connections[${i}].to "${to}" does not match any step`);
    if (toStep.type === "trigger") throw new GraphValidationError("The trigger step cannot have incoming connections");
    if (from === to) throw new GraphValidationError(`Step "${from}" cannot connect to itself`);

    const allowed = allowedOutgoingTypes(fromStep.type);
    const rawType = typeof c.type === "string" && c.type.trim() ? (c.type.trim() as ConnectionType) : allowed[0]!;
    if (!allowed.includes(rawType)) {
      throw new GraphValidationError(
        `connections[${i}].type "${rawType}" is not valid for ${fromStep.type} step "${from}" (use ${allowed.join(" or ")})`,
      );
    }
    const slot = `${from}::${rawType}`;
    if (usedSlots.has(slot)) {
      throw new GraphValidationError(`Step "${from}" already has a "${rawType}" connection`);
    }
    usedSlots.add(slot);
    connections.push({ from, to, type: rawType });
    const list = adj.get(from) ?? [];
    list.push(to);
    adj.set(from, list);
  }

  // Cycle check (DFS 3-color)
  const color = new Map<string, 0 | 1 | 2>();
  const visit = (k: string) => {
    color.set(k, 1);
    for (const next of adj.get(k) ?? []) {
      const c = color.get(next) ?? 0;
      if (c === 1) throw new GraphValidationError("Automation graph contains a cycle");
      if (c === 0) visit(next);
    }
    color.set(k, 2);
  };
  for (const s of steps) {
    if ((color.get(s.key) ?? 0) === 0) visit(s.key);
  }

  const triggerEvent = String(triggerStep.config.eventName ?? "").trim();
  return { steps, connections, triggerStep, triggerEvent };
}

function validateStepConfig(key: string, type: StepType, cfg: Record<string, unknown>): void {
  const err = (msg: string) => {
    throw new GraphValidationError(`Step "${key}" (${type}): ${msg}`);
  };
  switch (type) {
    case "trigger": {
      const ev = typeof cfg.eventName === "string" ? cfg.eventName.trim() : "";
      if (!ev) err("config.eventName is required");
      validateEventName(ev);
      if (cfg.filter !== undefined && cfg.filter !== null) {
        const r = conditionNodeSchema.safeParse(cfg.filter);
        if (!r.success) err(`invalid filter: ${r.error.issues[0]?.message ?? "bad condition"}`);
      }
      break;
    }
    case "send_email": {
      const tmpl = cfg.template as { id?: unknown } | undefined;
      const hasTemplate = tmpl && typeof tmpl === "object" && typeof tmpl.id === "string" && tmpl.id.trim().length > 0;
      const hasInline = typeof cfg.subject === "string" && cfg.subject.trim().length > 0 && (typeof cfg.html === "string" || typeof cfg.text === "string");
      if (!hasTemplate && !hasInline) {
        err("provide either config.template.id or inline subject + html/text");
      }
      break;
    }
    case "delay": {
      const ms = parseDurationMs(cfg.duration);
      if (!ms) err("config.duration must be a positive duration like '30 minutes', '2 hours', or '1 day'");
      break;
    }
    case "wait_for_event": {
      const ev = typeof cfg.eventName === "string" ? cfg.eventName.trim() : "";
      if (!ev) err("config.eventName is required");
      validateEventName(ev);
      const ms = parseDurationMs(cfg.timeout);
      if (!ms) err("config.timeout must be a positive duration like '1 hour' or '3 days'");
      if (cfg.filter !== undefined && cfg.filter !== null) {
        const r = conditionNodeSchema.safeParse(cfg.filter);
        if (!r.success) err(`invalid filter: ${r.error.issues[0]?.message ?? "bad condition"}`);
      }
      break;
    }
    case "condition": {
      const r = conditionNodeSchema.safeParse(cfg);
      if (!r.success) err(`invalid condition: ${r.error.issues[0]?.message ?? "bad rule"}`);
      break;
    }
    case "add_to_segment":
    case "remove_from_segment": {
      if (typeof cfg.segmentId !== "string" || !cfg.segmentId.trim()) err("config.segmentId is required");
      break;
    }
    case "contact_update": {
      // Allow empty draft config or any combination of firstName/lastName/unsubscribed/properties
      if (cfg.properties !== undefined && (typeof cfg.properties !== "object" || Array.isArray(cfg.properties))) {
        err("config.properties must be an object");
      }
      break;
    }
    case "contact_delete":
      break;
    case "webhook": {
      if (typeof cfg.url !== "string" || !cfg.url.trim()) err("config.url is required");
      if (cfg.method !== undefined && cfg.method !== "POST" && cfg.method !== "PUT") {
        err("config.method must be POST or PUT");
      }
      break;
    }
  }
}
