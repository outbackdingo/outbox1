import {
  ArrowsSplit,
  Clock,
  EnvelopeSimple,
  Hourglass,
  Lightning,
  Trash,
  UserGear,
  UserMinus,
  UserPlus,
  WebhooksLogo,
  type Icon as PhIcon,
} from "@phosphor-icons/react";
import type { AutomationConnection, AutomationStep, ConditionNode, ConnectionType, StepType } from "../../api";

export interface StepMeta {
  type: StepType;
  label: string;
  shortLabel: string;
  category: "trigger" | "actions" | "logic";
  description: string;
  Icon: PhIcon;
  tone: "accent" | "neutral" | "ok" | "warn" | "danger";
  defaultConfig: () => Record<string, any>;
}

export const STEP_CATALOG: Record<StepType, StepMeta> = {
  trigger: {
    type: "trigger",
    label: "Trigger",
    shortLabel: "When event fires",
    category: "trigger",
    description: "Starts this workflow when a custom or system event arrives.",
    Icon: Lightning,
    tone: "accent",
    defaultConfig: () => ({ eventName: "contact.created" }),
  },
  send_email: {
    type: "send_email",
    label: "Send email",
    shortLabel: "Send email",
    category: "actions",
    description: "Send a published template or quick email with merge tags.",
    Icon: EnvelopeSimple,
    tone: "accent",
    defaultConfig: () => ({
      from: "",
      subject: "Welcome, {{{contact.first_name|there}}}",
      html: "<p>Hi {{{contact.first_name|there}}},</p><p>Glad to have you here.</p>",
      respectUnsubscribed: true,
    }),
  },
  delay: {
    type: "delay",
    label: "Delay",
    shortLabel: "Wait duration",
    category: "logic",
    description: "Pause the contact for minutes, hours, days, or weeks.",
    Icon: Clock,
    tone: "warn",
    defaultConfig: () => ({ duration: "1 day" }),
  },
  condition: {
    type: "condition",
    label: "Condition",
    shortLabel: "If / Else branch",
    category: "logic",
    description: "Split contacts down Yes or No paths using event or contact data.",
    Icon: ArrowsSplit,
    tone: "neutral",
    defaultConfig: () => ({
      type: "rule",
      field: "event.plan",
      operator: "eq",
      value: "pro",
    }),
  },
  wait_for_event: {
    type: "wait_for_event",
    label: "Wait for event",
    shortLabel: "Wait for event",
    category: "logic",
    description: "Hold until a follow-up event fires, or take the timeout branch.",
    Icon: Hourglass,
    tone: "warn",
    defaultConfig: () => ({ eventName: "order.completed", timeout: "2 days" }),
  },
  add_to_segment: {
    type: "add_to_segment",
    label: "Add to segment",
    shortLabel: "Add segment",
    category: "actions",
    description: "Add this contact to a static audience segment.",
    Icon: UserPlus,
    tone: "ok",
    defaultConfig: () => ({ segmentId: "" }),
  },
  remove_from_segment: {
    type: "remove_from_segment",
    label: "Remove from segment",
    shortLabel: "Remove segment",
    category: "actions",
    description: "Remove this contact from a static audience segment.",
    Icon: UserMinus,
    tone: "neutral",
    defaultConfig: () => ({ segmentId: "" }),
  },
  contact_update: {
    type: "contact_update",
    label: "Update contact",
    shortLabel: "Update contact",
    category: "actions",
    description: "Set contact attributes or custom properties dynamically.",
    Icon: UserGear,
    tone: "neutral",
    defaultConfig: () => ({ properties: { status: "active" } }),
  },
  webhook: {
    type: "webhook",
    label: "Call webhook",
    shortLabel: "HTTP webhook",
    category: "actions",
    description: "POST event & contact context to Slack, Discord, or your backend.",
    Icon: WebhooksLogo,
    tone: "neutral",
    defaultConfig: () => ({ url: "https://example.com/webhooks/orangepost", method: "POST" }),
  },
  contact_delete: {
    type: "contact_delete",
    label: "Delete contact",
    shortLabel: "Delete contact",
    category: "actions",
    description: "Permanently remove the contact record from your audience.",
    Icon: Trash,
    tone: "danger",
    defaultConfig: () => ({}),
  },
};

export const PICKER_ACTIONS: StepType[] = [
  "send_email",
  "add_to_segment",
  "remove_from_segment",
  "contact_update",
  "webhook",
  "contact_delete",
];

export const PICKER_LOGIC: StepType[] = ["condition", "delay", "wait_for_event"];

export const OPERATOR_LABELS: Record<string, string> = {
  eq: "equals",
  neq: "does not equal",
  contains: "contains",
  not_contains: "doesn't contain",
  starts_with: "starts with",
  ends_with: "ends with",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  exists: "is set",
  not_exists: "is empty",
  in: "is one of",
  not_in: "is not one of",
};

export const BRANCH_LABELS: Record<ConnectionType, { label: string; tone: "neutral" | "ok" | "danger" | "warn" }> = {
  default: { label: "Next", tone: "neutral" },
  condition_met: { label: "Yes", tone: "ok" },
  condition_not_met: { label: "No", tone: "danger" },
  event_received: { label: "Received", tone: "ok" },
  timeout: { label: "Timed out", tone: "warn" },
};

export function summarizeCondition(node: ConditionNode | undefined): string {
  if (!node) return "Configure condition…";
  if (node.type === "rule") {
    const op = OPERATOR_LABELS[node.operator] ?? node.operator;
    if (node.operator === "exists" || node.operator === "not_exists") return `${node.field} ${op}`;
    return `${node.field} ${op} ${String(node.value ?? "…")}`;
  }
  const glue = node.type === "and" ? " AND " : " OR ";
  if (node.rules.length === 1) return summarizeCondition(node.rules[0]);
  return `${node.rules.length} rules (${glue.trim()})`;
}

export function summarizeStep(
  step: AutomationStep,
  lookups: { templates?: Map<string, string>; segments?: Map<string, string> } = {},
): string {
  const c = step.config ?? {};
  switch (step.type) {
    case "trigger":
      return c.eventName ? String(c.eventName) : "Pick a trigger event";
    case "send_email":
      if (c.template?.id) {
        const name = lookups.templates?.get(c.template.id);
        return name ? `Template: ${name}` : `Template ${String(c.template.id).slice(0, 8)}…`;
      }
      return c.subject ? String(c.subject) : "Compose email…";
    case "delay":
      return c.duration ? `Pause for ${c.duration}` : "Set duration…";
    case "wait_for_event":
      return c.eventName ? `${c.eventName} · ${c.timeout || "1 day"} timeout` : "Pick event to wait for…";
    case "condition":
      return summarizeCondition(c as ConditionNode);
    case "add_to_segment":
    case "remove_from_segment": {
      if (!c.segmentId) return "Choose a segment…";
      return lookups.segments?.get(c.segmentId) ?? `Segment ${String(c.segmentId).slice(0, 8)}…`;
    }
    case "contact_update": {
      const keys = [
        ...(c.firstName ? ["first_name"] : []),
        ...(c.lastName ? ["last_name"] : []),
        ...(c.unsubscribed !== undefined ? ["unsubscribed"] : []),
        ...Object.keys(c.properties ?? {}),
      ];
      return keys.length ? `Set ${keys.slice(0, 3).join(", ")}${keys.length > 3 ? ` +${keys.length - 3}` : ""}` : "Set properties…";
    }
    case "webhook":
      if (!c.url) return "Set webhook URL…";
      try {
        const u = new URL(String(c.url));
        return `${c.method || "POST"} ${u.hostname}${u.pathname === "/" ? "" : u.pathname}`;
      } catch {
        return String(c.url);
      }
    case "contact_delete":
      return "Deletes contact permanently";
  }
}

export function makeStepKey(type: StepType, existing: AutomationStep[]): string {
  const base = type === "trigger" ? "trigger" : type.replace(/_/g, "_");
  const used = new Set(existing.map((s) => s.key));
  if (!used.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const k = `${base}_${i}`;
    if (!used.has(k)) return k;
  }
  return `${base}_${Date.now()}`;
}

export interface StarterRecipe {
  id: string;
  name: string;
  tag: string;
  description: string;
  steps: AutomationStep[];
  connections: AutomationConnection[];
}

export const STARTER_RECIPES: StarterRecipe[] = [
  {
    id: "welcome-series",
    name: "Welcome series",
    tag: "Onboarding",
    description: "Greet new contacts immediately, wait 2 days, then branch Pro vs Free users.",
    steps: [
      { key: "start", type: "trigger", label: "New signup", config: { eventName: "contact.created" } },
      {
        key: "welcome_email",
        type: "send_email",
        label: "Send welcome email",
        config: {
          from: "",
          subject: "Welcome aboard, {{{contact.first_name|there}}}",
          html: "<p>Hey {{{contact.first_name|there}}},</p><p>Thanks for signing up! Reply directly to this email if you need anything.</p>",
          respectUnsubscribed: true,
        },
      },
      { key: "wait_2d", type: "delay", label: "Wait 2 days", config: { duration: "2 days" } },
      {
        key: "check_plan",
        type: "condition",
        label: "On Pro plan?",
        config: { type: "rule", field: "contact.plan", operator: "eq", value: "pro" },
      },
      {
        key: "pro_tips",
        type: "send_email",
        label: "Pro power tips",
        config: {
          from: "",
          subject: "3 quick shortcuts for Pro teams",
          html: "<p>Hey {{{contact.first_name|there}}},</p><p>Here are three fast ways to get the most out of Pro.</p>",
          respectUnsubscribed: true,
        },
      },
      {
        key: "free_nudge",
        type: "send_email",
        label: "Getting started guide",
        config: {
          from: "",
          subject: "Ready for your first send?",
          html: "<p>Hey {{{contact.first_name|there}}},</p><p>Need a hand setting up your domain? Takes 2 minutes.</p>",
          respectUnsubscribed: true,
        },
      },
    ],
    connections: [
      { from: "start", to: "welcome_email", type: "default" },
      { from: "welcome_email", to: "wait_2d", type: "default" },
      { from: "wait_2d", to: "check_plan", type: "default" },
      { from: "check_plan", to: "pro_tips", type: "condition_met" },
      { from: "check_plan", to: "free_nudge", type: "condition_not_met" },
    ],
  },
  {
    id: "activation-wait",
    name: "Activation check-in",
    tag: "Wait for event",
    description: "Wait up to 3 days for `project.created`. Celebrate if activated, nudge if timed out.",
    steps: [
      { key: "start", type: "trigger", label: "User signed up", config: { eventName: "user.created" } },
      {
        key: "wait_project",
        type: "wait_for_event",
        label: "Wait for first project",
        config: { eventName: "project.created", timeout: "3 days" },
      },
      {
        key: "mark_activated",
        type: "contact_update",
        label: "Mark activated",
        config: { properties: { activated: "true" } },
      },
      {
        key: "nudge_email",
        type: "send_email",
        label: "Send gentle nudge",
        config: {
          from: "",
          subject: "Still setting things up, {{{contact.first_name|there}}}?",
          html: "<p>Hey {{{contact.first_name|there}}},</p><p>Saw you haven't created your first project yet — hit reply if you're stuck.</p>",
          respectUnsubscribed: true,
        },
      },
    ],
    connections: [
      { from: "start", to: "wait_project", type: "default" },
      { from: "wait_project", to: "mark_activated", type: "event_received" },
      { from: "wait_project", to: "nudge_email", type: "timeout" },
    ],
  },
  {
    id: "pricing-click-intent",
    name: "High-intent link click",
    tag: "Behavioral",
    description: "When someone clicks `/pricing` in any email, tag intent and alert your team webhook.",
    steps: [
      { key: "start", type: "trigger", label: "Link clicked", config: { eventName: "email.clicked" } },
      {
        key: "is_pricing",
        type: "condition",
        label: "Clicked pricing?",
        config: { type: "rule", field: "event.link", operator: "contains", value: "/pricing" },
      },
      {
        key: "tag_intent",
        type: "contact_update",
        label: "Tag high intent",
        config: { properties: { intent: "high" } },
      },
      {
        key: "notify_team",
        type: "webhook",
        label: "Ping team webhook",
        config: { url: "https://example.com/webhooks/high-intent", method: "POST" },
      },
    ],
    connections: [
      { from: "start", to: "is_pricing", type: "default" },
      { from: "is_pricing", to: "tag_intent", type: "condition_met" },
      { from: "tag_intent", to: "notify_team", type: "default" },
    ],
  },
  {
    id: "blank",
    name: "Start from scratch",
    tag: "Blank",
    description: "Begin with a single trigger node and build any custom flow step-by-step.",
    steps: [
      { key: "start", type: "trigger", label: "Trigger", config: { eventName: "user.created" } },
    ],
    connections: [],
  },
];
