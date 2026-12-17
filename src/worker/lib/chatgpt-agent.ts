import type { Env } from "../env";
import { ApiError } from "../errors";
import { simulateAutomation, type AutomationRow } from "./automations";
import { SYSTEM_EVENTS, validateAutomationGraph, validateEventName, type AutomationConnection, type AutomationStep } from "./automations-graph";
import { getBroadcast, logBroadcastEvent, type BroadcastRow } from "./broadcasts";
import {
  CHATGPT_MODELS,
  OPENAI_RESPONSES_URL,
  completedResponse,
  effectiveBearerToken,
  extractResponseText,
  loadChatGptConfig,
  loadOAuthModels,
} from "./chatgpt";
import { audienceStats, listContacts, upsertContact } from "./contacts";
import { parseSegmentFilter, parseStoredFilter, previewFilter, type SegmentFilter } from "./segment-filter";
import { json, now } from "./util";
import { broadcastDefaults, loadSettings } from "../routes/settings";

export interface ChatPageContext {
  path: string;
  section: string;
  entity_id?: string | null;
  sub?: string | null;
}

export interface ChatTurnMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ChatToolTrace {
  name: string;
  label: string;
  ok: boolean;
  summary: string;
  route?: string | null;
}

export type ChatArtifact =
  | {
      kind: "automation";
      id: string;
      name: string;
      description?: string | null;
      status: string;
      trigger_event: string;
      steps: { key: string; type: string; label?: string }[];
      route: string;
    }
  | {
      kind: "template";
      id: string;
      name: string;
      subject: string;
      status: string;
      html_preview: string;
      route: string;
    }
  | {
      kind: "broadcast";
      id: string;
      name: string;
      subject: string;
      status: string;
      html_preview: string;
      route: string;
    }
  | {
      kind: "segment";
      id: string;
      name: string;
      dynamic: boolean;
      match_count?: number;
      filter?: SegmentFilter | null;
      route: string;
    };

export interface ChatAgentResult {
  message: string;
  model: string;
  mode: "oauth" | "api_key";
  tool_calls: ChatToolTrace[];
  artifacts: ChatArtifact[];
  context_summary: string | null;
  usage: unknown;
}

const MAX_TOOL_ROUNDS = 6;
const DAY_MS = 86_400_000;

function clip(s: string | null | undefined, max = 4000): string | null {
  if (s == null) return null;
  return s.length > max ? `${s.slice(0, max)}… (truncated, ${s.length} chars total)` : s;
}

function scrubSteps(steps: AutomationStep[]): AutomationStep[] {
  return steps.map((st) =>
    st.type === "webhook"
      ? { ...st, config: { method: st.config.method ?? "POST", url: st.config.url ? "[configured]" : "" } }
      : st,
  );
}

// ============================================================================
// Deep workspace & active-page context hydrator

async function hydrateFocusedEntity(
  env: Env,
  ctx: ChatPageContext | null | undefined,
): Promise<{ summary: string | null; detail: Record<string, unknown> | null }> {
  if (!ctx || !ctx.section) return { summary: null, detail: null };
  const section = ctx.section;
  const id = ctx.entity_id?.trim() || null;

  try {
    if (section === "broadcasts" && id && id !== "new") {
      const b = await getBroadcast(env, id);
      if (b) {
        return {
          summary: `Broadcast "${b.name}" (${b.status})`,
          detail: {
            viewing: "broadcast",
            id: b.id,
            name: b.name,
            status: b.status,
            subject: b.subject,
            preview_text: b.preview_text,
            from_addr: b.from_addr,
            segment_id: b.segment_id,
            template_id: b.template_id,
            ramp_mode: b.ramp_mode,
            daily_cap: b.daily_cap,
            warmup_schedule: b.warmup_schedule ? json(b.warmup_schedule, null) : null,
            counts: {
              total_recipients: b.total_recipients,
              sent: b.sent_count,
              delivered: b.delivered_count,
              bounced: b.bounced_count,
              failed: b.failed_count,
            },
            html: clip(b.html, 5000),
            text: clip(b.text, 2500),
          },
        };
      }
    }

    if (section === "automations" && id) {
      const row = await env.DB.prepare("SELECT * FROM automations WHERE id = ?").bind(id).first<AutomationRow>();
      if (row) {
        const steps = scrubSteps(json<AutomationStep[]>(row.steps, []));
        const connections = json<AutomationConnection[]>(row.connections, []);
        const runs = await env.DB.prepare(
          "SELECT id, contact_email, status, current_step_key, error, started_at, completed_at FROM automation_runs WHERE automation_id = ? ORDER BY started_at DESC LIMIT 6",
        )
          .bind(id)
          .all<Record<string, unknown>>()
          .catch(() => ({ results: [] }));
        return {
          summary: `Automation "${row.name}" (${row.status})`,
          detail: {
            viewing: "automation",
            id: row.id,
            name: row.name,
            description: row.description,
            status: row.status,
            trigger_event: row.trigger_event,
            steps,
            connections,
            recent_runs: runs.results,
          },
        };
      }
    }

    if (section === "templates" && id) {
      const t = await env.DB.prepare(
        "SELECT id, name, alias, subject, from_addr, status, html, text, variables, updated_at FROM templates WHERE id = ? OR alias = ? LIMIT 1",
      )
        .bind(id, id)
        .first<Record<string, unknown>>();
      if (t) {
        return {
          summary: `Template "${String(t.name)}" (${String(t.status)})`,
          detail: {
            viewing: "template",
            id: t.id,
            name: t.name,
            alias: t.alias,
            subject: t.subject,
            from_addr: t.from_addr,
            status: t.status,
            variables: typeof t.variables === "string" ? json(t.variables, []) : [],
            html: clip(typeof t.html === "string" ? t.html : null, 5000),
            text: clip(typeof t.text === "string" ? t.text : null, 2500),
          },
        };
      }
    }

    if (section === "emails" && id && id !== "receiving") {
      const em = await env.DB.prepare(
        "SELECT id, from_addr, to_addr, subject, status, sent_at, created_at, html, text FROM emails WHERE id = ?",
      )
        .bind(id)
        .first<Record<string, unknown>>();
      if (em) {
        const evs = await env.DB.prepare(
          "SELECT type, data, created_at FROM email_events WHERE email_id = ? ORDER BY created_at ASC LIMIT 20",
        )
          .bind(id)
          .all<{ type: string; data: string | null; created_at: string }>()
          .catch(() => ({ results: [] }));
        return {
          summary: `Email "${String(em.subject || em.id).slice(0, 40)}" (${String(em.status)})`,
          detail: {
            viewing: "email",
            id: em.id,
            from_addr: em.from_addr,
            to_addr: em.to_addr,
            subject: em.subject,
            status: em.status,
            sent_at: em.sent_at,
            created_at: em.created_at,
            events: evs.results.map((e) => ({ type: e.type, created_at: e.created_at, data: e.data ? json(e.data, null) : null })),
            html: clip(typeof em.html === "string" ? em.html : null, 3500),
          },
        };
      }
    }

    if ((section === "contacts" || (section === "audience" && ctx.sub === "contacts")) && id) {
      const c = await env.DB.prepare(
        "SELECT id, email, first_name, last_name, unsubscribed, properties, created_at FROM contacts WHERE id = ? OR lower(email) = lower(?) LIMIT 1",
      )
        .bind(id, id)
        .first<Record<string, unknown>>();
      if (c) {
        const segs = await env.DB.prepare(
          "SELECT s.id, s.name FROM contact_segments cs JOIN segments s ON s.id = cs.segment_id WHERE cs.contact_id = ?",
        )
          .bind(c.id)
          .all<{ id: string; name: string }>()
          .catch(() => ({ results: [] }));
        return {
          summary: `Contact ${String(c.email)}`,
          detail: {
            viewing: "contact",
            id: c.id,
            email: c.email,
            first_name: c.first_name,
            last_name: c.last_name,
            unsubscribed: Boolean(c.unsubscribed),
            properties: typeof c.properties === "string" ? json(c.properties, {}) : {},
            static_segments: segs.results,
          },
        };
      }
    }

    if (section === "domains" && id) {
      const d = await env.DB.prepare("SELECT id, name, status, region, created_at FROM domains WHERE id = ? OR name = ? LIMIT 1")
        .bind(id, id)
        .first<Record<string, unknown>>();
      if (d) {
        const sinceDay = new Date(Date.now() - 6 * DAY_MS).toISOString().slice(0, 10);
        const usage = await env.DB.prepare(
          "SELECT day, sent, delivered, bounced, complained FROM domain_usage WHERE domain = ? AND day >= ? ORDER BY day ASC",
        )
          .bind(String(d.name), sinceDay)
          .all<Record<string, unknown>>()
          .catch(() => ({ results: [] }));
        return {
          summary: `Domain ${String(d.name)} (${String(d.status)})`,
          detail: { viewing: "domain", ...d, usage_7d: usage.results },
        };
      }
    }

    if (section === "webhooks" && id) {
      const w = await env.DB.prepare("SELECT id, endpoint, events, status, created_at FROM webhooks WHERE id = ?")
        .bind(id)
        .first<Record<string, unknown>>()
        .catch(() => null);
      if (w) {
        return {
          summary: `Webhook ${String(w.endpoint ?? id)}`,
          detail: { viewing: "webhook", ...w },
        };
      }
    }
  } catch {
    // non-fatal; fall back to route label
  }

  const labels: Record<string, string> = {
    "": "Overview",
    emails: "Emails",
    broadcasts: "Broadcasts",
    automations: "Automations",
    templates: "Templates",
    audience: ctx.sub ? `Audience · ${ctx.sub}` : "Audience",
    domains: "Domains",
    webhooks: "Webhooks",
    "api-keys": "API keys",
    logs: "Logs",
    usage: "Usage",
    settings: "Settings",
    setup: "Setup",
  };
  return { summary: labels[section] ?? (ctx.path || "Overview"), detail: { viewing_route: ctx.path || "/" } };
}

async function buildDeepWorkspaceContext(env: Env, pageContext?: ChatPageContext | null) {
  const since7d = new Date(Date.now() - 7 * DAY_MS).toISOString();

  const [aud, emailEvents7d, domains, segments, templates, broadcasts, autos, props, customEvs, health, settings, focused] =
    await Promise.all([
      audienceStats(env).catch(() => null),
      env.DB.prepare("SELECT type, COUNT(*) AS n FROM email_events WHERE created_at >= ? GROUP BY type")
        .bind(since7d)
        .all<{ type: string; n: number }>()
        .catch(() => ({ results: [] })),
      env.DB.prepare("SELECT id, name, status FROM domains ORDER BY created_at DESC LIMIT 12")
        .all<{ id: string; name: string; status: string }>()
        .catch(() => ({ results: [] })),
      env.DB.prepare("SELECT id, name, filter FROM segments ORDER BY created_at DESC LIMIT 20")
        .all<{ id: string; name: string; filter: string | null }>()
        .catch(() => ({ results: [] })),
      env.DB.prepare("SELECT id, name, alias, subject, status FROM templates ORDER BY updated_at DESC LIMIT 15")
        .all<{ id: string; name: string; alias: string | null; subject: string | null; status: string }>()
        .catch(() => ({ results: [] })),
      env.DB.prepare(
        "SELECT id, name, subject, status, sent_count, total_recipients, updated_at FROM broadcasts ORDER BY updated_at DESC LIMIT 10",
      )
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] })),
      env.DB.prepare("SELECT id, name, status, trigger_event, updated_at FROM automations ORDER BY updated_at DESC LIMIT 15")
        .all<{ id: string; name: string; status: string; trigger_event: string; updated_at: string }>()
        .catch(() => ({ results: [] })),
      env.DB.prepare("SELECT key, type FROM contact_properties ORDER BY key ASC LIMIT 30")
        .all<{ key: string; type: string }>()
        .catch(() => ({ results: [] })),
      env.DB.prepare("SELECT name, description FROM custom_events ORDER BY created_at DESC LIMIT 20")
        .all<{ name: string; description: string | null }>()
        .catch(() => ({ results: [] })),
      env.DB.prepare("SELECT scope, level, sent, delivered, bounced, complained, bounce_rate_7d, complaint_rate_7d FROM health_snapshots ORDER BY day DESC LIMIT 5")
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] })),
      loadSettings(env).catch(() => ({} as Record<string, string | null>)),
      hydrateFocusedEntity(env, pageContext),
    ]);

  const stats7d: Record<string, number> = {};
  for (const r of emailEvents7d.results) stats7d[r.type.replace("email.", "")] = r.n;

  const snapshot = {
    now_utc: now(),
    active_page: focused.detail,
    workspace_defaults: {
      default_from: (settings as Record<string, unknown>).default_from ?? null,
      default_reply_to: (settings as Record<string, unknown>).default_reply_to ?? null,
      public_url: (settings as Record<string, unknown>).public_url ?? null,
    },
    audience: aud
      ? {
          total: aud.total,
          subscribed: aud.subscribed,
          unsubscribed: aud.unsubscribed,
          suppressed: aud.suppressed,
        }
      : null,
    last_7d_events: stats7d,
    domains: domains.results,
    recent_health: health.results,
    segments: segments.results.map((s) => ({ id: s.id, name: s.name, dynamic: Boolean(s.filter) })),
    templates: templates.results,
    broadcasts: broadcasts.results,
    automations: autos.results,
    contact_properties: props.results,
    custom_events: customEvs.results,
    system_events: SYSTEM_EVENTS.map((e) => e.name),
  };

  return { snapshot, contextSummary: focused.summary };
}

// ============================================================================
// Function-calling tool definitions for OpenAI Responses API

const AGENT_TOOLS = [
  {
    type: "function",
    name: "get_workspace_stats",
    description: "Get live email delivery counts (sent, delivered, bounced, complained, opened, clicked), audience totals, and domain health over the last N days (1-90).",
    parameters: {
      type: "object",
      properties: {
        days: { type: "integer", description: "Number of days to look back (default 14, max 90)" },
        domain: { type: "string", description: "Optional sending domain filter, e.g. updates.refs.video" },
      },
    },
  },
  {
    type: "function",
    name: "list_emails",
    description: "List recent outbound emails with recipient, subject, status, and timestamps.",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", description: "Optional status filter: sent, delivered, bounced, complained, failed, scheduled, suppressed" },
        search: { type: "string", description: "Optional substring search on recipient email or subject" },
        limit: { type: "integer", description: "Max rows (default 15, max 40)" },
      },
    },
  },
  {
    type: "function",
    name: "get_email_detail",
    description: "Inspect a single email's full event timeline, bounce/failure reason, headers, and HTML/text snippet.",
    parameters: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" } },
    },
  },
  {
    type: "function",
    name: "list_contacts",
    description: "Search or list contacts in the audience, optionally filtered by status or segment.",
    parameters: {
      type: "object",
      properties: {
        search: { type: "string", description: "Search email, first name, or last name" },
        status: { type: "string", description: "subscribed, unsubscribed, bounced, complained, suppressed" },
        segment_id: { type: "string", description: "Filter by segment ID" },
        limit: { type: "integer", description: "Max contacts to return (default 20, max 50)" },
      },
    },
  },
  {
    type: "function",
    name: "list_segments",
    description: "List all static and dynamic segments with their filter rules and contact counts.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function",
    name: "preview_segment_filter",
    description: "Test a dynamic segment filter without creating it. Returns exact matching contact count and sample emails.",
    parameters: {
      type: "object",
      required: ["filter"],
      properties: {
        filter: {
          type: "object",
          description: '{ "match": "all"|"any", "rules": [{ "field": "email|first_name|last_name|property|created_at|status|topic", "op": "...", "value"?: "...", "key"?: "..." }] }',
        },
      },
    },
  },
  {
    type: "function",
    name: "list_broadcasts",
    description: "List broadcasts with status, subject, recipient counts, and ramp configuration.",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", description: "Optional status filter: draft, scheduled, running, paused, completed, canceled" },
        limit: { type: "integer" },
      },
    },
  },
  {
    type: "function",
    name: "get_broadcast_detail",
    description: "Read full details of a broadcast including subject, HTML/text body, warmup ramp settings, and delivery counts.",
    parameters: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" } },
    },
  },
  {
    type: "function",
    name: "list_templates",
    description: "List all email templates with alias, subject, and publish status.",
    parameters: {
      type: "object",
      properties: { status: { type: "string", description: "draft or published" } },
    },
  },
  {
    type: "function",
    name: "get_template_detail",
    description: "Read a template's full HTML, text, subject, variables, and alias.",
    parameters: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string", description: "Template ID or alias" } },
    },
  },
  {
    type: "function",
    name: "list_automations",
    description: "List all email automations with trigger event, status, step count, and run stats.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function",
    name: "get_automation_detail",
    description: "Inspect an automation's full step graph, connections, and recent runs.",
    parameters: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" } },
    },
  },
  {
    type: "function",
    name: "list_automation_runs",
    description: "Inspect recent execution runs and step logs for a specific automation.",
    parameters: {
      type: "object",
      required: ["automation_id"],
      properties: {
        automation_id: { type: "string" },
        limit: { type: "integer" },
      },
    },
  },
  {
    type: "function",
    name: "list_domains_and_suppressions",
    description: "List sending domains, 7-day domain usage, and suppression summary (bounces, complaints, unsubscribes).",
    parameters: { type: "object", properties: {} },
  },
  // ---- Control / Write tools (safe: never send real outbound email or delete domains/contacts) ----
  {
    type: "function",
    name: "create_automation",
    description: "Create a new Orangepost automation DAG in the workspace (saved as disabled by default unless the user explicitly asks to enable it).",
    parameters: {
      type: "object",
      required: ["name", "steps", "connections"],
      properties: {
        name: { type: "string" },
        description: { type: "string" },
        status: { type: "string", enum: ["disabled", "enabled"] },
        steps: {
          type: "array",
          description: "Array of { key, type, label?, config }. Exactly one trigger step. Valid types: trigger, send_email, delay, wait_for_event, condition, add_to_segment, remove_from_segment, contact_update, contact_delete, webhook.",
          items: { type: "object" },
        },
        connections: {
          type: "array",
          description: "Array of { from, to, type } where type is default | condition_met | condition_not_met | event_received | timeout.",
          items: { type: "object" },
        },
      },
    },
  },
  {
    type: "function",
    name: "update_automation",
    description: "Update an existing automation's name, description, status (enabled/disabled), or step graph.",
    parameters: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        status: { type: "string", enum: ["disabled", "enabled"] },
        steps: { type: "array", items: { type: "object" } },
        connections: { type: "array", items: { type: "object" } },
      },
    },
  },
  {
    type: "function",
    name: "simulate_automation",
    description: "Run a safe dry-run simulation of an automation for a test email without sending any real email or mutating contacts.",
    parameters: {
      type: "object",
      required: ["id", "email"],
      properties: {
        id: { type: "string" },
        email: { type: "string" },
        payload: { type: "object" },
        wait_outcome: { type: "string", enum: ["event_received", "timeout"] },
      },
    },
  },
  {
    type: "function",
    name: "create_template",
    description: "Create a new email template draft in Orangepost with clean semantic HTML and Orangepost merge tags (e.g. {{{contact.first_name|there}}}).",
    parameters: {
      type: "object",
      required: ["name", "html"],
      properties: {
        name: { type: "string" },
        subject: { type: "string" },
        html: { type: "string" },
        text: { type: "string" },
        alias: { type: "string" },
        from: { type: "string" },
      },
    },
  },
  {
    type: "function",
    name: "update_template",
    description: "Update an existing email template's draft name, subject, HTML, text, or from address.",
    parameters: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        subject: { type: "string" },
        html: { type: "string" },
        text: { type: "string" },
        from: { type: "string" },
      },
    },
  },
  {
    type: "function",
    name: "create_broadcast_draft",
    description: "Create a new broadcast DRAFT in Orangepost (never sends automatically). The user can review and launch it from the composer.",
    parameters: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string" },
        subject: { type: "string" },
        preview_text: { type: "string" },
        html: { type: "string" },
        text: { type: "string" },
        from: { type: "string" },
        segment_id: { type: "string" },
      },
    },
  },
  {
    type: "function",
    name: "update_broadcast_draft",
    description: "Update an existing DRAFT broadcast's name, subject, preview_text, HTML, text, from address, or target segment. Refuses non-draft broadcasts.",
    parameters: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        subject: { type: "string" },
        preview_text: { type: "string" },
        html: { type: "string" },
        text: { type: "string" },
        from: { type: "string" },
        segment_id: { type: "string" },
      },
    },
  },
  {
    type: "function",
    name: "create_segment",
    description: "Create a new static or dynamic audience segment. Provide `filter` for a dynamic segment or omit it for a static segment.",
    parameters: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string" },
        filter: {
          type: "object",
          description: '{ "match": "all"|"any", "rules": [{ "field": "email|first_name|last_name|property|created_at|status|topic", "op": "...", "value"?: "...", "key"?: "..." }] }',
        },
      },
    },
  },
  {
    type: "function",
    name: "create_custom_event",
    description: "Register a custom event definition (e.g. user.upgraded, trial.expiring) so it can trigger automations.",
    parameters: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string" },
        description: { type: "string" },
        schema: { type: "object", description: "Map of payload field name to type (string | number | boolean)" },
      },
    },
  },
  {
    type: "function",
    name: "upsert_contact",
    description: "Create or update a contact in the audience, auto-creating any new custom contact properties and optionally adding them to a static segment.",
    parameters: {
      type: "object",
      required: ["email"],
      properties: {
        email: { type: "string" },
        first_name: { type: "string" },
        last_name: { type: "string" },
        properties: { type: "object" },
        segment_id: { type: "string" },
      },
    },
  },
] as const;

// ============================================================================
// Tool execution

async function ensureContactProperties(env: Env, props: Record<string, unknown>) {
  const ts = now();
  for (const [key, val] of Object.entries(props)) {
    if (!/^[A-Za-z0-9_]{1,50}$/.test(key) || val === null || val === undefined) continue;
    const type = typeof val === "number" ? "number" : "string";
    await env.DB.prepare(
      "INSERT OR IGNORE INTO contact_properties (id, key, type, fallback_value, created_at) VALUES (?, ?, ?, NULL, ?)",
    )
      .bind(crypto.randomUUID(), key, type, ts)
      .run()
      .catch(() => {});
  }
}

async function executeAgentTool(
  env: Env,
  name: string,
  args: Record<string, unknown>,
  artifacts: ChatArtifact[],
): Promise<{ output: unknown; trace: ChatToolTrace }> {
  try {
    switch (name) {
      case "get_workspace_stats": {
        const days = Math.min(Math.max(Number(args.days ?? 14) || 14, 1), 90);
        const domain = typeof args.domain === "string" && args.domain.trim() ? args.domain.trim().toLowerCase() : null;
        const since = new Date(Date.now() - (days - 1) * DAY_MS).toISOString().slice(0, 10);
        const fromDom = "lower(rtrim(substr(e.from_addr, instr(e.from_addr, '@') + 1), '> '))";
        const where = domain ? ` AND ${fromDom} = ?` : "";
        const bind = domain ? [since, domain] : [since];
        const [evs, aud, health] = await Promise.all([
          env.DB.prepare(
            `SELECT ev.type, COUNT(*) AS n FROM email_events ev ${domain ? "JOIN emails e ON e.id = ev.email_id" : ""} WHERE ev.created_at >= ?${where} GROUP BY ev.type`,
          )
            .bind(...bind)
            .all<{ type: string; n: number }>(),
          audienceStats(env).catch(() => null),
          env.DB.prepare(
            "SELECT scope, day, level, sent, delivered, bounced, complained, bounce_rate_7d, complaint_rate_7d FROM health_snapshots ORDER BY day DESC LIMIT 10",
          ).all<Record<string, unknown>>(),
        ]);
        const totals: Record<string, number> = {};
        for (const r of evs.results) totals[r.type.replace("email.", "")] = r.n;
        return {
          output: { days, domain, totals, audience: aud, health_snapshots: health.results },
          trace: {
            name,
            label: domain ? `Checked ${days}d stats for ${domain}` : `Checked ${days}-day workspace stats`,
            ok: true,
            summary: `${totals.sent ?? 0} sent, ${totals.delivered ?? 0} delivered, ${totals.bounced ?? 0} bounced`,
          },
        };
      }

      case "list_emails": {
        const limit = Math.min(Math.max(Number(args.limit ?? 15) || 15, 1), 40);
        const where: string[] = [];
        const bind: unknown[] = [];
        if (typeof args.status === "string" && args.status.trim()) {
          where.push("status = ?");
          bind.push(args.status.trim());
        }
        if (typeof args.search === "string" && args.search.trim()) {
          const q = `%${args.search.trim().toLowerCase()}%`;
          where.push("(lower(to_addr) LIKE ? OR lower(subject) LIKE ?)");
          bind.push(q, q);
        }
        const sql = `SELECT id, from_addr, to_addr, subject, status, sent_at, created_at FROM emails ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`;
        const { results } = await env.DB.prepare(sql).bind(...bind, limit).all<Record<string, unknown>>();
        return {
          output: { count: results.length, emails: results },
          trace: { name, label: "Listed recent emails", ok: true, summary: `${results.length} email${results.length === 1 ? "" : "s"}` },
        };
      }

      case "get_email_detail": {
        const id = String(args.id ?? "").trim();
        const em = await env.DB.prepare("SELECT id, from_addr, to_addr, subject, status, sent_at, created_at, html, text FROM emails WHERE id = ?")
          .bind(id)
          .first<Record<string, unknown>>();
        if (!em) throw new Error(`Email "${id}" not found`);
        const evs = await env.DB.prepare("SELECT type, data, created_at FROM email_events WHERE email_id = ? ORDER BY created_at ASC")
          .bind(id)
          .all<{ type: string; data: string | null; created_at: string }>();
        return {
          output: {
            ...em,
            html: clip(typeof em.html === "string" ? em.html : null, 3500),
            text: clip(typeof em.text === "string" ? em.text : null, 2000),
            events: evs.results.map((e) => ({ type: e.type, created_at: e.created_at, data: e.data ? json(e.data, null) : null })),
          },
          trace: {
            name,
            label: `Inspected email "${String(em.subject || id).slice(0, 32)}"`,
            ok: true,
            summary: `${String(em.status)} · ${evs.results.length} events`,
            route: `/emails/${id}`,
          },
        };
      }

      case "list_contacts": {
        const limit = Math.min(Math.max(Number(args.limit ?? 20) || 20, 1), 50);
        const page = await listContacts(env, {
          limit,
          after: null,
          before: null,
          search: typeof args.search === "string" ? args.search : null,
          status: typeof args.status === "string" ? args.status : null,
          segmentId: typeof args.segment_id === "string" ? args.segment_id : null,
          email: null,
          topicId: null,
        });
        const items = page.data.map((c) => ({
          id: c.id,
          email: c.email,
          first_name: c.first_name,
          last_name: c.last_name,
          unsubscribed: Boolean(c.unsubscribed),
          properties: typeof c.properties === "string" ? json(c.properties, {}) : (c.properties ?? {}),
          created_at: c.created_at,
        }));
        return {
          output: { count: items.length, has_more: page.has_more, contacts: items },
          trace: { name, label: "Searched contacts", ok: true, summary: `${items.length} contact${items.length === 1 ? "" : "s"}` },
        };
      }

      case "list_segments": {
        const { results } = await env.DB.prepare("SELECT id, name, filter, created_at FROM segments ORDER BY created_at DESC LIMIT 50").all<{
          id: string;
          name: string;
          filter: string | null;
          created_at: string;
        }>();
        const enriched = await Promise.all(
          results.map(async (s) => {
            const parsed = parseStoredFilter(s.filter);
            if (parsed) {
              const prev = await previewFilter(env.DB, parsed).catch(() => ({ count: 0, sample: [] }));
              return { id: s.id, name: s.name, dynamic: true, filter: parsed, contacts_count: prev.count };
            }
            const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM contact_segments WHERE segment_id = ?")
              .bind(s.id)
              .first<{ n: number }>();
            return { id: s.id, name: s.name, dynamic: false, filter: null, contacts_count: c?.n ?? 0 };
          }),
        );
        return {
          output: { count: enriched.length, segments: enriched },
          trace: { name, label: "Listed segments", ok: true, summary: `${enriched.length} segment${enriched.length === 1 ? "" : "s"}` },
        };
      }

      case "preview_segment_filter": {
        const check = parseSegmentFilter(args.filter);
        if (!check.ok) throw new Error(`Invalid segment filter: ${check.error}`);
        const prev = await previewFilter(env.DB, check.filter);
        return {
          output: { filter: check.filter, match_count: prev.count, sample: prev.sample },
          trace: { name, label: "Previewed segment filter", ok: true, summary: `Matches ${prev.count} contacts` },
        };
      }

      case "list_broadcasts": {
        const limit = Math.min(Math.max(Number(args.limit ?? 15) || 15, 1), 40);
        const hasStatus = typeof args.status === "string" && args.status.trim().length > 0;
        const sql = `SELECT id, name, subject, status, from_addr, segment_id, ramp_mode, sent_count, delivered_count, bounced_count, total_recipients, updated_at FROM broadcasts ${hasStatus ? "WHERE status = ?" : ""} ORDER BY updated_at DESC LIMIT ?`;
        const { results } = await env.DB.prepare(sql)
          .bind(...(hasStatus ? [String(args.status).trim(), limit] : [limit]))
          .all<Record<string, unknown>>();
        return {
          output: { count: results.length, broadcasts: results },
          trace: { name, label: "Listed broadcasts", ok: true, summary: `${results.length} broadcast${results.length === 1 ? "" : "s"}` },
        };
      }

      case "get_broadcast_detail": {
        const id = String(args.id ?? "").trim();
        const b = await getBroadcast(env, id);
        if (!b) throw new Error(`Broadcast "${id}" not found`);
        return {
          output: {
            id: b.id,
            name: b.name,
            status: b.status,
            subject: b.subject,
            preview_text: b.preview_text,
            from_addr: b.from_addr,
            segment_id: b.segment_id,
            ramp_mode: b.ramp_mode,
            daily_cap: b.daily_cap,
            warmup_schedule: b.warmup_schedule ? json(b.warmup_schedule, null) : null,
            counts: {
              total_recipients: b.total_recipients,
              sent: b.sent_count,
              delivered: b.delivered_count,
              bounced: b.bounced_count,
              failed: b.failed_count,
            },
            html: clip(b.html, 5000),
            text: clip(b.text, 2500),
          },
          trace: {
            name,
            label: `Read broadcast "${b.name}"`,
            ok: true,
            summary: b.status,
            route: b.status === "draft" ? `/broadcasts/${b.id}/edit` : `/broadcasts/${b.id}`,
          },
        };
      }

      case "list_templates": {
        const hasStatus = typeof args.status === "string" && args.status.trim().length > 0;
        const { results } = await env.DB.prepare(
          `SELECT id, name, alias, subject, status, updated_at FROM templates ${hasStatus ? "WHERE status = ?" : ""} ORDER BY updated_at DESC LIMIT 40`,
        )
          .bind(...(hasStatus ? [String(args.status).trim()] : []))
          .all<Record<string, unknown>>();
        return {
          output: { count: results.length, templates: results },
          trace: { name, label: "Listed templates", ok: true, summary: `${results.length} template${results.length === 1 ? "" : "s"}` },
        };
      }

      case "get_template_detail": {
        const id = String(args.id ?? "").trim();
        const t = await env.DB.prepare(
          "SELECT id, name, alias, subject, from_addr, status, html, text, variables, updated_at FROM templates WHERE id = ? OR alias = ? LIMIT 1",
        )
          .bind(id, id)
          .first<Record<string, unknown>>();
        if (!t) throw new Error(`Template "${id}" not found`);
        return {
          output: {
            ...t,
            variables: typeof t.variables === "string" ? json(t.variables, []) : [],
            html: clip(typeof t.html === "string" ? t.html : null, 5000),
            text: clip(typeof t.text === "string" ? t.text : null, 2500),
          },
          trace: {
            name,
            label: `Read template "${String(t.name)}"`,
            ok: true,
            summary: String(t.status),
            route: `/templates/${String(t.id)}/edit`,
          },
        };
      }

      case "list_automations": {
        const { results } = await env.DB.prepare(
          `SELECT a.id, a.name, a.description, a.status, a.trigger_event, a.steps, a.updated_at,
            (SELECT COUNT(*) FROM automation_runs r WHERE r.automation_id = a.id) AS runs_total,
            (SELECT COUNT(*) FROM automation_runs r WHERE r.automation_id = a.id AND r.status = 'failed') AS runs_failed
           FROM automations a ORDER BY a.updated_at DESC LIMIT 40`,
        ).all<Record<string, unknown>>();
        const items = results.map((a) => ({
          id: a.id,
          name: a.name,
          description: a.description,
          status: a.status,
          trigger_event: a.trigger_event,
          step_count: json<unknown[]>(typeof a.steps === "string" ? a.steps : "[]", []).length,
          runs_total: a.runs_total ?? 0,
          runs_failed: a.runs_failed ?? 0,
          updated_at: a.updated_at,
        }));
        return {
          output: { count: items.length, automations: items },
          trace: { name, label: "Listed automations", ok: true, summary: `${items.length} automation${items.length === 1 ? "" : "s"}` },
        };
      }

      case "get_automation_detail": {
        const id = String(args.id ?? "").trim();
        const row = await env.DB.prepare("SELECT * FROM automations WHERE id = ?").bind(id).first<AutomationRow>();
        if (!row) throw new Error(`Automation "${id}" not found`);
        const steps = scrubSteps(json<AutomationStep[]>(row.steps, []));
        const connections = json<AutomationConnection[]>(row.connections, []);
        return {
          output: {
            id: row.id,
            name: row.name,
            description: row.description,
            status: row.status,
            trigger_event: row.trigger_event,
            steps,
            connections,
          },
          trace: {
            name,
            label: `Read automation "${row.name}"`,
            ok: true,
            summary: `${steps.length} steps · ${row.status}`,
            route: `/automations/${row.id}/edit`,
          },
        };
      }

      case "list_automation_runs": {
        const automationId = String(args.automation_id ?? "").trim();
        const limit = Math.min(Math.max(Number(args.limit ?? 15) || 15, 1), 30);
        const { results } = await env.DB.prepare(
          "SELECT id, contact_email, status, current_step_key, error, started_at, completed_at FROM automation_runs WHERE automation_id = ? ORDER BY started_at DESC LIMIT ?",
        )
          .bind(automationId, limit)
          .all<Record<string, unknown>>();
        return {
          output: { count: results.length, runs: results },
          trace: {
            name,
            label: "Checked automation runs",
            ok: true,
            summary: `${results.length} recent run${results.length === 1 ? "" : "s"}`,
            route: `/automations/${automationId}/edit`,
          },
        };
      }

      case "list_domains_and_suppressions": {
        const sinceDay = new Date(Date.now() - 6 * DAY_MS).toISOString().slice(0, 10);
        const [domains, usage, supCounts] = await Promise.all([
          env.DB.prepare("SELECT id, name, status, region, created_at FROM domains ORDER BY created_at DESC LIMIT 20").all<Record<string, unknown>>(),
          env.DB.prepare(
            "SELECT domain, SUM(sent) AS sent, SUM(delivered) AS delivered, SUM(bounced) AS bounced, SUM(complained) AS complained FROM domain_usage WHERE day >= ? GROUP BY domain",
          )
            .bind(sinceDay)
            .all<Record<string, unknown>>(),
          env.DB.prepare("SELECT reason, COUNT(*) AS n FROM suppressions GROUP BY reason").all<{ reason: string; n: number }>(),
        ]);
        return {
          output: { domains: domains.results, domain_usage_7d: usage.results, suppressions_by_reason: supCounts.results },
          trace: {
            name,
            label: "Checked domains & suppressions",
            ok: true,
            summary: `${domains.results.length} domain${domains.results.length === 1 ? "" : "s"}`,
          },
        };
      }

      // ---- Write / Control tools ----

      case "create_automation": {
        const autoName = String(args.name ?? "").trim();
        if (!autoName) throw new Error("name is required");
        const description = typeof args.description === "string" && args.description.trim() ? args.description.trim().slice(0, 500) : null;
        const status = args.status === "enabled" ? "enabled" : "disabled";
        const validated = validateAutomationGraph(args.steps, args.connections ?? []);
        const id = crypto.randomUUID();
        const ts = now();
        await env.DB.prepare(
          `INSERT INTO automations (id, name, description, status, trigger_event, steps, connections, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            id,
            autoName.slice(0, 160),
            description,
            status,
            validated.triggerEvent,
            JSON.stringify(validated.steps),
            JSON.stringify(validated.connections),
            ts,
            ts,
          )
          .run();

        const route = `/automations/${id}/edit`;
        artifacts.push({
          kind: "automation",
          id,
          name: autoName.slice(0, 160),
          description,
          status,
          trigger_event: validated.triggerEvent,
          steps: validated.steps.map((s) => ({ key: s.key, type: s.type, label: s.label })),
          route,
        });
        return {
          output: { id, name: autoName, status, trigger_event: validated.triggerEvent, step_count: validated.steps.length, route },
          trace: {
            name,
            label: `Created automation "${autoName.slice(0, 36)}"`,
            ok: true,
            summary: `${validated.steps.length} steps · ${status}`,
            route,
          },
        };
      }

      case "update_automation": {
        const id = String(args.id ?? "").trim();
        const existing = await env.DB.prepare("SELECT * FROM automations WHERE id = ?").bind(id).first<AutomationRow>();
        if (!existing) throw new Error(`Automation "${id}" not found`);

        const nextName = typeof args.name === "string" && args.name.trim() ? args.name.trim().slice(0, 160) : existing.name;
        const nextDesc =
          args.description !== undefined
            ? typeof args.description === "string" && args.description.trim()
              ? args.description.trim().slice(0, 500)
              : null
            : existing.description;
        const nextStatus = args.status === "enabled" || args.status === "disabled" ? args.status : existing.status;

        let nextSteps = json<AutomationStep[]>(existing.steps, []);
        let nextConns = json<AutomationConnection[]>(existing.connections, []);
        let nextTrigger = existing.trigger_event;

        if (args.steps !== undefined || args.connections !== undefined) {
          const validated = validateAutomationGraph(args.steps ?? nextSteps, args.connections ?? nextConns);
          nextSteps = validated.steps;
          nextConns = validated.connections;
          nextTrigger = validated.triggerEvent;
        }

        const ts = now();
        await env.DB.prepare(
          `UPDATE automations SET name = ?, description = ?, status = ?, trigger_event = ?, steps = ?, connections = ?, updated_at = ? WHERE id = ?`,
        )
          .bind(nextName, nextDesc, nextStatus, nextTrigger, JSON.stringify(nextSteps), JSON.stringify(nextConns), ts, id)
          .run();

        const route = `/automations/${id}/edit`;
        artifacts.push({
          kind: "automation",
          id,
          name: nextName,
          description: nextDesc,
          status: nextStatus,
          trigger_event: nextTrigger,
          steps: nextSteps.map((s) => ({ key: s.key, type: s.type, label: s.label })),
          route,
        });
        return {
          output: { id, name: nextName, status: nextStatus, trigger_event: nextTrigger, step_count: nextSteps.length, route },
          trace: {
            name,
            label: `Updated automation "${nextName.slice(0, 36)}"`,
            ok: true,
            summary: `${nextSteps.length} steps · ${nextStatus}`,
            route,
          },
        };
      }

      case "simulate_automation": {
        const id = String(args.id ?? "").trim();
        const email = String(args.email ?? "").trim();
        if (!email || !email.includes("@")) throw new Error("Valid test email is required");
        const existing = await env.DB.prepare("SELECT * FROM automations WHERE id = ?").bind(id).first<AutomationRow>();
        if (!existing) throw new Error(`Automation "${id}" not found`);
        const steps = json<AutomationStep[]>(existing.steps, []);
        const connections = json<AutomationConnection[]>(existing.connections, []);
        const sim = await simulateAutomation(env, steps, connections, {
          email,
          payload: (args.payload as Record<string, unknown>) ?? {},
          waitOutcome: args.wait_outcome === "timeout" ? "timeout" : "event_received",
        });
        return {
          output: sim,
          trace: {
            name,
            label: `Simulated "${existing.name.slice(0, 30)}"`,
            ok: true,
            summary: `${sim.steps.length} steps traced (dry-run)`,
            route: `/automations/${id}/edit`,
          },
        };
      }

      case "create_template": {
        const tplName = String(args.name ?? "").trim().slice(0, 255);
        const html = String(args.html ?? "");
        if (!tplName || !html.trim()) throw new Error("name and html are required");
        const subject = typeof args.subject === "string" ? args.subject.slice(0, 998) : "";
        const text = typeof args.text === "string" ? args.text : null;
        const fromAddr = typeof args.from === "string" && args.from.trim() ? args.from.trim().slice(0, 320) : null;
        let alias = typeof args.alias === "string" && args.alias.trim() ? args.alias.trim() : null;
        if (alias && !/^[A-Za-z0-9._-]{1,100}$/.test(alias)) alias = null;
        if (alias) {
          const exists = await env.DB.prepare("SELECT id FROM templates WHERE alias = ?").bind(alias).first<{ id: string }>();
          if (exists) alias = null;
        }
        const id = crypto.randomUUID();
        const ts = now();
        await env.DB.prepare(
          `INSERT INTO templates (id, name, subject, html, text, created_at, updated_at, alias, from_addr, reply_to, variables, editor_json, status, published_at, current_version_id, has_unpublished)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', NULL, 'draft', NULL, NULL, 1)`,
        )
          .bind(id, tplName, subject, html, text, ts, ts, alias, fromAddr)
          .run();
        await env.DB.prepare(
          `INSERT INTO template_versions (id, template_id, version, subject, from_addr, reply_to, html, text, variables, editor_json, published, created_at)
           VALUES (?, ?, 1, ?, ?, NULL, ?, ?, '[]', NULL, 0, ?)`,
        )
          .bind(crypto.randomUUID(), id, subject || null, fromAddr, html, text, ts)
          .run();

        const route = `/templates/${id}/edit`;
        artifacts.push({
          kind: "template",
          id,
          name: tplName,
          subject,
          status: "draft",
          html_preview: html.slice(0, 12_000),
          route,
        });
        return {
          output: { id, name: tplName, subject, status: "draft", route },
          trace: { name, label: `Created template "${tplName.slice(0, 36)}"`, ok: true, summary: "draft", route },
        };
      }

      case "update_template": {
        const id = String(args.id ?? "").trim();
        const cur = await env.DB.prepare("SELECT * FROM templates WHERE id = ? OR alias = ? LIMIT 1")
          .bind(id, id)
          .first<Record<string, unknown>>();
        if (!cur) throw new Error(`Template "${id}" not found`);
        const tplId = String(cur.id);
        const nextName = typeof args.name === "string" && args.name.trim() ? args.name.trim().slice(0, 255) : String(cur.name);
        const nextSubject = typeof args.subject === "string" ? args.subject.slice(0, 998) : String(cur.subject ?? "");
        const nextHtml = typeof args.html === "string" && args.html.trim() ? args.html : String(cur.html ?? "");
        const nextText = args.text !== undefined ? (typeof args.text === "string" ? args.text : null) : ((cur.text as string | null) ?? null);
        const nextFrom = args.from !== undefined ? (typeof args.from === "string" && args.from.trim() ? args.from.trim().slice(0, 320) : null) : ((cur.from_addr as string | null) ?? null);
        const ts = now();

        await env.DB.prepare(
          "UPDATE templates SET name = ?, subject = ?, html = ?, text = ?, from_addr = ?, editor_json = NULL, has_unpublished = 1, updated_at = ? WHERE id = ?",
        )
          .bind(nextName, nextSubject, nextHtml, nextText, nextFrom, ts, tplId)
          .run();

        const latest = await env.DB.prepare("SELECT MAX(version) AS v FROM template_versions WHERE template_id = ?")
          .bind(tplId)
          .first<{ v: number | null }>();
        await env.DB.prepare(
          `INSERT INTO template_versions (id, template_id, version, subject, from_addr, reply_to, html, text, variables, editor_json, published, created_at)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, 0, ?)`,
        )
          .bind(crypto.randomUUID(), tplId, (latest?.v ?? 0) + 1, nextSubject || null, nextFrom, nextHtml, nextText, String(cur.variables ?? "[]"), ts)
          .run();

        const route = `/templates/${tplId}/edit`;
        artifacts.push({
          kind: "template",
          id: tplId,
          name: nextName,
          subject: nextSubject,
          status: String(cur.status ?? "draft"),
          html_preview: nextHtml.slice(0, 12_000),
          route,
        });
        return {
          output: { id: tplId, name: nextName, subject: nextSubject, route },
          trace: { name, label: `Updated template "${nextName.slice(0, 36)}"`, ok: true, summary: "saved draft", route },
        };
      }

      case "create_broadcast_draft": {
        const bName = String(args.name ?? "").trim().slice(0, 200) || "Untitled broadcast";
        const subject = typeof args.subject === "string" ? args.subject.slice(0, 998) : "";
        const previewText = typeof args.preview_text === "string" ? args.preview_text.slice(0, 500) : null;
        const html = typeof args.html === "string" ? args.html : null;
        const text = typeof args.text === "string" ? args.text : null;
        const settings = await loadSettings(env).catch(() => ({} as Record<string, string | null>));
        const bd = broadcastDefaults(settings as any);
        const fromAddr =
          typeof args.from === "string" && args.from.trim()
            ? args.from.trim().slice(0, 320)
            : String((settings as Record<string, unknown>).default_from ?? "");
        let segId: string | null = null;
        if (typeof args.segment_id === "string" && args.segment_id.trim()) {
          const exists = await env.DB.prepare("SELECT id FROM segments WHERE id = ?").bind(args.segment_id.trim()).first<{ id: string }>();
          if (!exists) throw new Error(`Segment "${args.segment_id}" not found`);
          segId = exists.id;
        }
        const id = crypto.randomUUID();
        const ts = now();
        const rampMode = bd.delivery_mode === "gradual" ? "schedule" : "none";
        const warmupSchedule = bd.delivery_mode === "gradual" ? JSON.stringify(bd.warmup_schedule) : null;

        await env.DB.prepare(
          `INSERT INTO broadcasts (
            id, audience_id, segment_id, name, from_addr, subject, preview_text, html, text,
            status, ramp_mode, warmup_schedule, day_gap_hours,
            threshold_preset, max_bounce_rate, max_complaint_rate, min_sample, pause_on_complaint, pause_on_bounce,
            created_via, content_updated_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'dashboard', ?, ?, ?)`,
        )
          .bind(
            id,
            segId ?? "",
            segId,
            bName,
            fromAddr,
            subject,
            previewText,
            html,
            text,
            rampMode,
            warmupSchedule,
            bd.day_gap_hours,
            bd.safety.threshold_preset,
            bd.safety.max_bounce_rate,
            bd.safety.max_complaint_rate,
            bd.safety.min_sample,
            bd.safety.pause_on_complaint,
            bd.safety.pause_on_bounce,
            ts,
            ts,
            ts,
          )
          .run();
        await logBroadcastEvent(env, id, "created", "chatgpt", null, { created_via: "chatgpt" }).catch(() => {});

        const route = `/broadcasts/${id}/edit`;
        artifacts.push({
          kind: "broadcast",
          id,
          name: bName,
          subject,
          status: "draft",
          html_preview: (html ?? "").slice(0, 12_000),
          route,
        });
        return {
          output: { id, name: bName, subject, status: "draft", segment_id: segId, route },
          trace: { name, label: `Created broadcast draft "${bName.slice(0, 34)}"`, ok: true, summary: "draft", route },
        };
      }

      case "update_broadcast_draft": {
        const id = String(args.id ?? "").trim();
        const b = (await getBroadcast(env, id)) as BroadcastRow | null;
        if (!b) throw new Error(`Broadcast "${id}" not found`);
        if (b.status !== "draft") throw new Error(`Broadcast "${b.name}" is "${b.status}" — only drafts can be edited by ChatGPT.`);

        const nextName = typeof args.name === "string" && args.name.trim() ? args.name.trim().slice(0, 200) : b.name;
        const nextSubject = typeof args.subject === "string" ? args.subject.slice(0, 998) : b.subject;
        const nextPreview = args.preview_text !== undefined ? (typeof args.preview_text === "string" ? args.preview_text.slice(0, 500) : null) : b.preview_text;
        const nextHtml = args.html !== undefined ? (typeof args.html === "string" ? args.html : null) : b.html;
        const nextText = args.text !== undefined ? (typeof args.text === "string" ? args.text : null) : b.text;
        const nextFrom = typeof args.from === "string" && args.from.trim() ? args.from.trim().slice(0, 320) : b.from_addr;
        let nextSeg = b.segment_id;
        if (args.segment_id !== undefined) {
          if (!args.segment_id) nextSeg = null;
          else {
            const exists = await env.DB.prepare("SELECT id FROM segments WHERE id = ?").bind(String(args.segment_id)).first<{ id: string }>();
            if (!exists) throw new Error(`Segment "${String(args.segment_id)}" not found`);
            nextSeg = exists.id;
          }
        }
        const ts = now();
        await env.DB.prepare(
          `UPDATE broadcasts SET name = ?, subject = ?, preview_text = ?, html = ?, text = ?, from_addr = ?, segment_id = ?, audience_id = ?, editor_json = CASE WHEN ? THEN NULL ELSE editor_json END, content_updated_at = ?, updated_at = ? WHERE id = ?`,
        )
          .bind(nextName, nextSubject, nextPreview, nextHtml, nextText, nextFrom, nextSeg, nextSeg ?? "", args.html !== undefined ? 1 : 0, ts, ts, id)
          .run();

        const route = `/broadcasts/${id}/edit`;
        artifacts.push({
          kind: "broadcast",
          id,
          name: nextName,
          subject: nextSubject,
          status: "draft",
          html_preview: (nextHtml ?? "").slice(0, 12_000),
          route,
        });
        return {
          output: { id, name: nextName, subject: nextSubject, status: "draft", route },
          trace: { name, label: `Updated broadcast "${nextName.slice(0, 34)}"`, ok: true, summary: "draft saved", route },
        };
      }

      case "create_segment": {
        const segName = String(args.name ?? "").trim().slice(0, 100);
        if (!segName) throw new Error("name is required");
        let filter: SegmentFilter | null = null;
        let matchCount: number | undefined;
        if (args.filter != null) {
          const check = parseSegmentFilter(args.filter);
          if (!check.ok) throw new Error(`Invalid filter: ${check.error}`);
          filter = check.filter;
          const prev = await previewFilter(env.DB, filter).catch(() => ({ count: 0 }));
          matchCount = prev.count;
        }
        const id = crypto.randomUUID();
        const ts = now();
        await env.DB.prepare("INSERT INTO segments (id, name, filter, created_at) VALUES (?, ?, ?, ?)")
          .bind(id, segName, filter ? JSON.stringify(filter) : null, ts)
          .run();

        const route = "/audience/segments";
        artifacts.push({
          kind: "segment",
          id,
          name: segName,
          dynamic: filter !== null,
          match_count: matchCount,
          filter,
          route,
        });
        return {
          output: { id, name: segName, dynamic: filter !== null, match_count: matchCount, filter, route },
          trace: {
            name,
            label: `Created segment "${segName.slice(0, 34)}"`,
            ok: true,
            summary: filter ? `dynamic · ${matchCount ?? 0} matches` : "static",
            route,
          },
        };
      }

      case "create_custom_event": {
        const evName = validateEventName(String(args.name ?? ""), { allowCustom: true });
        const existing = await env.DB.prepare("SELECT id FROM custom_events WHERE name = ?").bind(evName).first<{ id: string }>();
        if (existing) {
          return {
            output: { id: existing.id, name: evName, already_existed: true },
            trace: { name, label: `Event "${evName}" already exists`, ok: true, summary: "already defined", route: "/automations" },
          };
        }
        const id = crypto.randomUUID();
        const ts = now();
        const desc = typeof args.description === "string" && args.description.trim() ? args.description.trim().slice(0, 500) : null;
        const schemaJson = args.schema && typeof args.schema === "object" && Object.keys(args.schema).length ? JSON.stringify(args.schema) : null;
        await env.DB.prepare(
          "INSERT INTO custom_events (id, name, description, schema, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
          .bind(id, evName, desc, schemaJson, ts, ts)
          .run();
        return {
          output: { id, name: evName, description: desc },
          trace: { name, label: `Created event "${evName}"`, ok: true, summary: "custom event", route: "/automations" },
        };
      }

      case "upsert_contact": {
        const email = String(args.email ?? "").trim();
        if (!email || !email.includes("@")) throw new Error("Valid email is required");
        const props = args.properties && typeof args.properties === "object" && !Array.isArray(args.properties)
          ? (args.properties as Record<string, string | number | null>)
          : undefined;
        if (props) await ensureContactProperties(env, props);

        let segments: { id: string }[] | undefined;
        if (typeof args.segment_id === "string" && args.segment_id.trim()) {
          const seg = await env.DB.prepare("SELECT id, filter FROM segments WHERE id = ?")
            .bind(args.segment_id.trim())
            .first<{ id: string; filter: string | null }>();
          if (!seg) throw new Error(`Segment "${args.segment_id}" not found`);
          if (seg.filter) throw new Error("Cannot manually add a contact to a dynamic segment.");
          segments = [{ id: seg.id }];
        }

        const res = await upsertContact(env, {
          email,
          first_name: typeof args.first_name === "string" ? args.first_name : undefined,
          last_name: typeof args.last_name === "string" ? args.last_name : undefined,
          properties: props,
          segments,
        });
        const route = `/audience/contacts/${res.id}`;
        return {
          output: { id: res.id, email: email.toLowerCase(), created: res.created, route },
          trace: {
            name,
            label: `${res.created ? "Added" : "Updated"} contact ${email.toLowerCase()}`,
            ok: true,
            summary: res.created ? "created" : "updated",
            route,
          },
        };
      }

      default:
        throw new Error(`Unknown tool "${name}"`);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      output: { ok: false, error: msg },
      trace: { name, label: `Tool ${name} failed`, ok: false, summary: msg.slice(0, 120) },
    };
  }
}

// ============================================================================
// Main ChatGPT Agent runner (multi-turn Responses API tool loop)

function buildAgentInstructions(snapshot: Record<string, unknown>): string {
  return `You are ChatGPT, the built-in AI operator and email systems copilot inside Orangepost (an open-source, Resend-compatible email API on Cloudflare).

CAPABILITIES & CONTROL:
- You have direct read & write tools for this live Orangepost workspace. USE THEM proactively whenever inspecting data or making changes!
- You know what page/entity the user is currently looking at (see \`active_page\` in the workspace context below). If they say "this broadcast", "this automation", "fix the subject", "add a branch here", act directly on the active item without asking for its ID.
- When asked to create or update an automation, template, broadcast draft, segment, custom event, or contact, ACTUALLY CALL THE TOOL to create/update it in Orangepost — don't just paste JSON or tell them how to do it manually!
- Always validate segment filters with \`preview_segment_filter\` or inspect existing data when helpful.
- For automations:
  - \`steps\`: array of \`{ key, type, label?, config }\` with exactly one \`trigger\` step.
  - \`trigger\`: \`{ eventName }\` (system events: contact.created, contact.updated, email.sent, email.delivered, email.opened, email.clicked, email.bounced, email.complained, or any custom event).
  - \`send_email\`: \`{ template: { id } }\` OR inline \`{ from, subject, html }\` (use merge tags like \`{{{contact.first_name|there}}}\`).
  - \`delay\`: \`{ duration: "2 days" }\` (minutes/hours/days/weeks).
  - \`wait_for_event\`: \`{ eventName, timeout: "1 day" }\` -> outgoing connections MUST use type \`event_received\` and/or \`timeout\`.
  - \`condition\`: \`{ type: "rule", field: "event.plan", operator: "eq|neq|contains|not_contains|gt|gte|lt|lte|exists|not_exists", value: "pro" }\` -> outgoing connections MUST use \`condition_met\` and/or \`condition_not_met\`.
  - \`add_to_segment\` / \`remove_from_segment\`: \`{ segmentId }\` (static segments only).
  - \`contact_update\`: \`{ firstName?, lastName?, properties?: { key: value } }\`.
  - \`webhook\`: \`{ url, method: "POST" }\`.
- For dynamic segments:
  - \`filter\`: \`{ match: "all"|"any", rules: [{ field: "email|first_name|last_name|property|created_at|status|topic", op, value?, key? }] }\`.
  - Text ops: equals, not_equals, contains, not_contains, starts_with, ends_with, is_set, is_not_set. Date ops (created_at): before, after (YYYY-MM-DD). Status ops: equals, not_equals (subscribed|unsubscribed|bounced|complained|suppressed).

SAFETY GUARDRAILS:
- You NEVER send real outbound emails or launch live broadcasts. You create/update drafts, templates, segments, and automations (defaulting new automations to \`disabled\` unless the user explicitly asks to enable them), and run safe dry-run simulations.
- Never fabricate metrics or IDs — rely on the live snapshot and tool outputs.

STYLE:
- Conversational, concise, sharp, and helpful (match the user's language — English or Hinglish).
- Batch independent read tool calls together in one turn so replies stay fast.
- Keep responses compact and scannable for a narrow side panel (tight bullets, bold numbers, inline code — avoid long walls of text unless asked for a deep report).
- After running tools, briefly summarize what you checked or created. The UI automatically displays clickable cards for any artifacts you created/updated.

LIVE WORKSPACE SNAPSHOT:
${JSON.stringify(snapshot, null, 2)}`;
}

async function callResponsesApi(
  token: string,
  mode: "oauth" | "api_key",
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const resp = await fetch(OPENAI_RESPONSES_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ...payload,
      store: false,
      stream: mode === "oauth",
    }),
  });

  if (!resp.ok) {
    const errRaw = (await resp.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new ApiError(502, "openai_error", errRaw.error?.message || `OpenAI API returned HTTP ${resp.status}`);
  }

  return mode === "oauth"
    ? completedResponse(await resp.text())
    : ((await resp.json().catch(() => ({}))) as Record<string, unknown>);
}

interface FunctionCallItem {
  call_id: string;
  name: string;
  arguments: string;
}

function extractFunctionCalls(data: Record<string, unknown>): FunctionCallItem[] {
  const output = Array.isArray(data.output) ? data.output : [];
  const calls: FunctionCallItem[] = [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.type === "function_call" && typeof rec.name === "string" && typeof rec.call_id === "string") {
      calls.push({
        call_id: rec.call_id,
        name: rec.name,
        arguments: typeof rec.arguments === "string" ? rec.arguments : JSON.stringify(rec.arguments ?? {}),
      });
    }
  }
  return calls;
}

export async function runChatGptAgent(
  env: Env,
  opts: {
    messages: ChatTurnMessage[];
    pageContext?: ChatPageContext | null;
    model?: string;
  },
): Promise<ChatAgentResult> {
  const auth = await effectiveBearerToken(env);
  const cfg = await loadChatGptConfig(env);
  let model = opts.model || cfg.model || CHATGPT_MODELS[0]!.id;
  if (auth.mode === "oauth") {
    const allowed = await loadOAuthModels(env);
    if (allowed.length > 0 && !allowed.some((m) => m.id === model)) {
      model = allowed[0]!.id;
    }
  }

  const { snapshot, contextSummary } = await buildDeepWorkspaceContext(env, opts.pageContext);
  const instructions = buildAgentInstructions(snapshot);

  const input: Record<string, unknown>[] = opts.messages
    .slice(-18)
    .map((m) => ({ role: m.role, content: m.content }));

  const toolCalls: ChatToolTrace[] = [];
  const artifacts: ChatArtifact[] = [];
  let lastRaw: Record<string, unknown> = {};

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    lastRaw = await callResponsesApi(auth.token, auth.mode, {
      model,
      instructions,
      input,
      tools: AGENT_TOOLS,
    });

    const calls = extractFunctionCalls(lastRaw);
    if (calls.length === 0) break;

    // Append model's tool calls + our tool results for stateless continuation (store: false)
    for (const call of calls) {
      input.push({
        type: "function_call",
        call_id: call.call_id,
        name: call.name,
        arguments: call.arguments,
      });
    }

    const results = await Promise.all(
      calls.map(async (call) => {
        let parsedArgs: Record<string, unknown> = {};
        try {
          const rawArgs = JSON.parse(call.arguments || "{}");
          if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
            parsedArgs = rawArgs as Record<string, unknown>;
          }
        } catch {
          parsedArgs = {};
        }
        const exec = await executeAgentTool(env, call.name, parsedArgs, artifacts);
        return { call, exec };
      }),
    );

    for (const { call, exec } of results) {
      toolCalls.push(exec.trace);
      input.push({
        type: "function_call_output",
        call_id: call.call_id,
        output: JSON.stringify(exec.output),
      });
    }

    // If this was the final allowed tool round, do one concluding turn without tools so the model replies cleanly.
    if (round === MAX_TOOL_ROUNDS - 1) {
      lastRaw = await callResponsesApi(auth.token, auth.mode, {
        model,
        instructions,
        input,
      });
    }
  }

  const message = extractResponseText(lastRaw) || (toolCalls.length > 0 ? "Done — check the actions above." : "I couldn't generate a response. Please try again.");

  // Deduplicate artifacts by kind+id (keep latest version if updated multiple times in one turn)
  const dedupedArtifacts = [...new Map(artifacts.map((a) => [`${a.kind}:${a.id}`, a])).values()];

  return {
    message,
    model,
    mode: auth.mode,
    tool_calls: toolCalls,
    artifacts: dedupedArtifacts,
    context_summary: contextSummary,
    usage: lastRaw.usage ?? null,
  };
}
