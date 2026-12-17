import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowsOutLineHorizontal,
  ArrowsInLineHorizontal,
  ArrowRight,
  CaretDown,
  CaretRight,
  Check,
  CheckCircle,
  Copy,
  EnvelopeSimple,
  FileText,
  FlowArrow,
  FunnelSimple,
  GearSix,
  Key,
  Lightning,
  PaperPlaneTilt,
  PlugsConnected,
  Plus,
  SignOut,
  Sparkle,
  Terminal,
  WarningCircle,
  Wrench,
  X,
} from "@phosphor-icons/react";
import {
  chatgptApi,
  useApi,
  type ChatArtifact,
  type ChatGptAppDef,
  type ChatGptStatus,
  type ChatPageContext,
  type ChatToolTrace,
} from "../api";
import { navigate } from "../router";
import { Button, Skeleton, toast } from "../ui";
import { STEP_CATALOG } from "./automation/catalog";

/* =====================================================================================
 * Right-hand ChatGPT Agent Side Dock — lives inside `.frame` beside Orangepost pages.
 *
 * - True persistent chat interface with multi-turn memory (persisted in localStorage).
 * - Deep live context: automatically attaches the active page & focused entity
 *   (current broadcast, automation, template, email, contact, or domain) + workspace pulse.
 * - Real control: ChatGPT calls Orangepost tools directly (inspect stats/emails/contacts,
 *   build/edit automations, draft broadcasts & templates, create dynamic segments, simulate flows)
 *   without ever sending real outbound email.
 * - Inline Sign in with ChatGPT (OAuth 2.0 + PKCE), OpenAI API key, and MCP settings.
 * ===================================================================================== */

const THREAD_KEY = "orangepost.chatgpt.thread.v1";
const WIDE_KEY = "orangepost.chatgpt.wide";

interface ThreadItem {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  model?: string;
  contextSummary?: string | null;
  toolCalls?: ChatToolTrace[];
  artifacts?: ChatArtifact[];
  error?: string | null;
}

export function defaultAppForRoute(section: string): ChatGptAppDef["id"] {
  if (section === "automations") return "workflow-architect";
  if (section === "broadcasts" || section === "templates" || section === "emails") return "email-writer";
  if (section === "audience" || section === "contacts" || section === "suppressions") return "segment-builder";
  if (section === "domains") return "deliverability-lab";
  return "workspace-copilot";
}

/** Open the right-hand ChatGPT dock from any page (optionally seeding a starter prompt or app intent). */
export function openChatGptDock(appOrPrompt?: ChatGptAppDef["id"] | { prompt?: string; app?: ChatGptAppDef["id"] }) {
  const detail =
    typeof appOrPrompt === "string"
      ? { open: true, app: appOrPrompt, prompt: null }
      : { open: true, app: appOrPrompt?.app ?? null, prompt: appOrPrompt?.prompt ?? null };
  window.dispatchEvent(new CustomEvent("orangepost:chatgpt", { detail }));
}

function loadThread(): ThreadItem[] {
  try {
    const raw = localStorage.getItem(THREAD_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-40) : [];
  } catch {
    return [];
  }
}

function saveThread(items: ThreadItem[]) {
  try {
    localStorage.setItem(THREAD_KEY, JSON.stringify(items.slice(-40)));
  } catch {
    // storage full or disabled
  }
}

function readWide(): boolean {
  try {
    return localStorage.getItem(WIDE_KEY) === "1";
  } catch {
    return false;
  }
}

function formatContextBadge(ctx?: ChatPageContext | null): string {
  if (!ctx || !ctx.section) return "Overview";
  const sectionLabels: Record<string, string> = {
    "": "Overview",
    emails: "Emails",
    broadcasts: "Broadcasts",
    automations: "Automations",
    templates: "Templates",
    audience: ctx.sub ? `Audience · ${ctx.sub}` : "Audience",
    contacts: "Contacts",
    suppressions: "Suppressions",
    domains: "Domains",
    webhooks: "Webhooks",
    "api-keys": "API keys",
    logs: "Logs",
    usage: "Usage",
    settings: "Settings",
    setup: "Setup",
  };
  const base = sectionLabels[ctx.section] ?? ctx.section;
  if (ctx.entity_id && ctx.entity_id !== "new" && ctx.entity_id !== "receiving") {
    const shortId = ctx.entity_id.length > 12 ? `${ctx.entity_id.slice(0, 8)}…` : ctx.entity_id;
    return `${base.replace(/s$/, "")} · ${shortId}`;
  }
  return base;
}

function startersForContext(ctx?: ChatPageContext | null): { label: string; prompt: string }[] {
  const sec = ctx?.section ?? "";
  const hasEntity = Boolean(ctx?.entity_id && ctx.entity_id !== "new");

  if (sec === "broadcasts" && hasEntity) {
    return [
      { label: "Review this broadcast", prompt: "Review this broadcast's subject, copy, and deliverability risk. Suggest concrete improvements." },
      { label: "Sharpen the subject & copy", prompt: "Rewrite this broadcast draft to be crisper and more personal with {{{contact.first_name|there}}} and save the updated draft." },
      { label: "Suggest warmup ramp", prompt: "Check my domain health and recommend a safe warmup ramp schedule for sending this broadcast." },
    ];
  }
  if (sec === "automations" && hasEntity) {
    return [
      { label: "Audit & improve this flow", prompt: "Inspect this automation, point out any gaps, and suggest how to improve activation." },
      { label: "Dry-run simulate", prompt: "Run a dry-run simulation of this automation for test@example.com and explain what happens at each step." },
      { label: "Add a follow-up nudge", prompt: "Update this automation to add a 2-day delay and a friendly follow-up email nudge." },
    ];
  }
  if (sec === "templates" && hasEntity) {
    return [
      { label: "Polish this template", prompt: "Audit this template's HTML and subject line for Gmail Primary placement, then update the draft with your improvements." },
      { label: "Write 5 subject variants", prompt: "Give me 5 punchy, non-spammy subject line variants for this template." },
    ];
  }
  if (sec === "automations") {
    return [
      { label: "Build a welcome flow", prompt: "Create a welcome onboarding automation: on contact.created send a warm welcome email, wait 2 days, then send a check-in email." },
      { label: "Abandoned checkout flow", prompt: "Create an automation: on checkout.started wait 4 hours for order.completed; on timeout send a reminder email." },
      { label: "Audit existing flows", prompt: "List my automations and their recent runs, and tell me what I should set up next." },
    ];
  }
  if (sec === "broadcasts" || sec === "templates") {
    return [
      { label: "Draft a product update", prompt: "Create a crisp, founder-voice product update broadcast draft announcing our latest release with {{{contact.first_name|there}}}." },
      { label: "Create a welcome template", prompt: "Create a clean, minimal welcome email template draft with high Gmail Primary deliverability." },
      { label: "Check deliverability health", prompt: "Check my 14-day sending stats, bounce rate, and domain health." },
    ];
  }
  if (sec === "audience" || sec === "contacts") {
    return [
      { label: "Create a dynamic segment", prompt: "Preview and create a dynamic segment of subscribed contacts who have a first name set." },
      { label: "Analyze my audience", prompt: "Check my audience stats, segments, and suppressions and summarize what stands out." },
      { label: "Find Gmail subscribers", prompt: "Preview how many subscribed contacts use gmail.com and create a segment if there are any." },
    ];
  }
  if (sec === "domains") {
    return [
      { label: "Audit domain health", prompt: "Check all my domains, 7-day bounce/complaint rates, and suppressions, and give me a deliverability health report." },
      { label: "Plan a warmup ramp", prompt: "Based on my current domain stats, recommend a safe warmup ramp schedule for my next 500-contact send." },
    ];
  }
  return [
    { label: "Summarize workspace health", prompt: "Check my workspace stats, domains, broadcasts, and automations, and tell me what looks good or needs attention." },
    { label: "Build a welcome automation", prompt: "Create a welcome drip automation triggered by contact.created with a warm welcome email, a 2-day delay, and a follow-up tip." },
    { label: "Draft an update broadcast", prompt: "Create a clean, founder-voice product update broadcast draft I can review in the composer." },
    { label: "Create a smart segment", prompt: "Preview and create a dynamic segment of subscribed contacts with a first name set." },
  ];
}

// ============================================================================
// Lightweight, safe Markdown renderer (zero dangerouslySetInnerHTML)

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const regex = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\*[^*\n]+\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let k = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const tok = match[0];
    if (tok.startsWith("**") && tok.endsWith("**")) {
      nodes.push(<strong key={k++} className="font-semibold text-fg">{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("`") && tok.endsWith("`")) {
      nodes.push(
        <code key={k++} className="mono text-[11.5px] px-1 py-[1px] rounded bg-sunk border border-line text-fg">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("[")) {
      const m = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
      if (m) {
        nodes.push(
          <a key={k++} href={m[2]} target="_blank" rel="noreferrer" className="text-accent hover:underline">
            {m[1]}
          </a>,
        );
      } else {
        nodes.push(tok);
      }
    } else if (tok.startsWith("*") && tok.endsWith("*")) {
      nodes.push(<em key={k++} className="italic">{tok.slice(1, -1)}</em>);
    }
    last = match.index + tok.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="my-2 rounded-lg border border-line bg-sunk overflow-hidden">
      <div className="px-2.5 py-1 border-b border-line flex items-center justify-between text-[10.5px] text-faint">
        <span className="mono">{lang || "code"}</span>
        <button
          type="button"
          className="inline-flex items-center gap-1 hover:text-fg transition-colors"
          onClick={() => {
            navigator.clipboard?.writeText(code);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="p-2.5 overflow-x-auto thin-scroll mono text-[11.5px] leading-relaxed text-fg-2 m-0">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function MarkdownBody({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  let k = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
        codeLines.push(lines[i]!);
        i++;
      }
      i++; // skip closing fence
      blocks.push(<CodeBlock key={k++} lang={lang} code={codeLines.join("\n")} />);
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    if (/^---+$/.test(line.trim())) {
      blocks.push(<hr key={k++} className="my-2.5 border-0 border-t border-line" />);
      i++;
      continue;
    }

    // GFM Table: header row + separator row (|---|---|) + body rows
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1]!)
    ) {
      const splitRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      const headers = splitRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) {
        bodyRows.push(splitRow(lines[i]!));
        i++;
      }
      blocks.push(
        <div key={k++} className="my-2 overflow-x-auto thin-scroll rounded-lg border border-line bg-raised">
          <table className="w-full border-collapse text-[11.5px]">
            <thead>
              <tr className="border-b border-line bg-sunk">
                {headers.map((h, hi) => (
                  <th key={hi} className="px-2.5 py-1.5 text-left font-medium text-fg-2 whitespace-nowrap">
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {bodyRows.map((row, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci} className="px-2.5 py-1.5 text-fg-2 align-top">
                      {renderInline(row[ci] ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        qLines.push(lines[i]!.replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote key={k++} className="my-2 pl-2.5 border-l-2 border-[var(--accent-line)] text-muted italic">
          {renderInline(qLines.join(" "))}
        </blockquote>,
      );
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      const lvl = heading[1]!.length;
      blocks.push(
        <div
          key={k++}
          className={
            lvl === 1
              ? "text-[13.5px] font-semibold text-fg mt-2.5 mb-1"
              : lvl === 2
                ? "text-[13px] font-semibold text-fg mt-2 mb-1"
                : "text-[12.5px] font-semibold text-fg-2 mt-1.5 mb-0.5"
          }
        >
          {renderInline(heading[2]!)}
        </div>,
      );
      i++;
      continue;
    }

    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*•]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={k++} className="my-1.5 pl-4 space-y-1 list-disc text-fg-2">
          {items.map((it, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInline(it)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        <ol key={k++} className="my-1.5 pl-4 space-y-1 list-decimal text-fg-2">
          {items.map((it, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInline(it)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    const para: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !lines[i]!.trim().startsWith("```") &&
      !/^#{1,3}\s+/.test(lines[i]!) &&
      !/^\s*[-*•]\s+/.test(lines[i]!) &&
      !/^\s*\d+\.\s+/.test(lines[i]!)
    ) {
      para.push(lines[i]!);
      i++;
    }
    blocks.push(
      <p key={k++} className="my-1.5 leading-relaxed text-fg-2">
        {renderInline(para.join(" "))}
      </p>,
    );
  }

  return <div className="text-[12.5px] break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">{blocks}</div>;
}

// ============================================================================
// Tool activity & artifact cards

function ToolTraceStrip({ calls }: { calls: ChatToolTrace[] }) {
  const [expanded, setExpanded] = useState(false);
  if (!calls.length) return null;
  const allOk = calls.every((c) => c.ok);
  const headline =
    calls.length === 1
      ? calls[0]!.label
      : `${calls.length} actions · ${calls.map((c) => c.label).slice(0, 2).join(", ")}${calls.length > 2 ? "…" : ""}`;

  return (
    <div className="mb-2 rounded-lg border border-line bg-raised overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-2.5 py-1.5 flex items-center gap-2 text-left text-[11.5px] text-muted hover:text-fg transition-colors"
      >
        <Wrench size={12} className="flex-none" style={{ color: allOk ? "var(--ok)" : "var(--warn)" }} />
        <span className="flex-1 truncate">{headline}</span>
        {expanded ? <CaretDown size={11} className="flex-none" /> : <CaretRight size={11} className="flex-none" />}
      </button>
      {expanded && (
        <div className="border-t border-line divide-y divide-line">
          {calls.map((c, idx) => (
            <div key={idx} className="px-2.5 py-1.5 flex items-center gap-2 text-[11.5px]">
              {c.ok ? (
                <CheckCircle size={12} weight="fill" className="flex-none" style={{ color: "var(--ok)" }} />
              ) : (
                <WarningCircle size={12} weight="fill" className="flex-none" style={{ color: "var(--danger)" }} />
              )}
              <span className="text-fg-2 truncate flex-1">{c.label}</span>
              <span className="mono text-[10.5px] text-faint truncate max-w-[120px]">{c.summary}</span>
              {c.route && (
                <button
                  type="button"
                  onClick={() => navigate(c.route!)}
                  className="text-[11px] text-accent hover:underline flex-none"
                >
                  Open
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ArtifactCard({ artifact }: { artifact: ChatArtifact }) {
  if (artifact.kind === "automation") {
    return (
      <div className="mt-2 p-3 rounded-[10px] border border-line bg-raised space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <FlowArrow size={13} style={{ color: "var(--accent)" }} />
              <span className="text-[12.5px] font-semibold text-fg truncate">{artifact.name}</span>
            </div>
            {artifact.description && <div className="text-[11px] text-muted mt-0.5 line-clamp-2">{artifact.description}</div>}
          </div>
          <span className="chip mono text-[10px] flex-none">
            <Lightning size={9.5} weight="fill" style={{ color: "var(--accent)" }} />
            {artifact.trigger_event}
          </span>
        </div>
        <div className="space-y-1">
          {artifact.steps.slice(0, 6).map((st, idx) => {
            const meta = STEP_CATALOG[st.type as keyof typeof STEP_CATALOG];
            const Icon = meta?.Icon ?? Lightning;
            return (
              <div key={st.key} className="flex items-center gap-2 px-2 py-1 rounded-md bg-sunk border border-line text-[11.5px]">
                <span className="mono text-[10px] text-faint">{idx + 1}.</span>
                <Icon size={12} className="text-muted flex-none" />
                <span className="text-fg-2 truncate">{st.label || meta?.label || st.type}</span>
              </div>
            );
          })}
          {artifact.steps.length > 6 && (
            <div className="text-[10.5px] text-faint pl-1">+{artifact.steps.length - 6} more steps</div>
          )}
        </div>
        <Button variant="primary" size="sm" className="w-full" icon={<ArrowRight size={13} />} onClick={() => navigate(artifact.route)}>
          Open in Visual Builder
        </Button>
      </div>
    );
  }

  if (artifact.kind === "broadcast" || artifact.kind === "template") {
    const isBroadcast = artifact.kind === "broadcast";
    return (
      <div className="mt-2 rounded-[10px] border border-line bg-raised overflow-hidden">
        <div className="px-3 py-2 border-b border-line flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-fg truncate">
              {isBroadcast ? <EnvelopeSimple size={13} style={{ color: "var(--accent)" }} /> : <FileText size={13} style={{ color: "var(--accent)" }} />}
              <span className="truncate">{artifact.name}</span>
            </div>
            {artifact.subject && <div className="text-[11px] text-muted truncate mt-0.5">{artifact.subject}</div>}
          </div>
          <span className="chip mono text-[10px] flex-none">{artifact.status}</span>
        </div>
        {artifact.html_preview && (
          <iframe
            title={`${artifact.name} preview`}
            className="block w-full h-[156px] bg-white"
            sandbox=""
            srcDoc={`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><style>body{font:13px/1.5 system-ui;margin:12px;color:#111;overflow-wrap:anywhere}</style>${artifact.html_preview}`}
          />
        )}
        <div className="p-2 border-t border-line">
          <Button variant="primary" size="sm" className="w-full" icon={<ArrowRight size={13} />} onClick={() => navigate(artifact.route)}>
            {isBroadcast ? "Open in Broadcast Composer" : "Open Template Editor"}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-2 p-3 rounded-[10px] border border-line bg-raised space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <FunnelSimple size={13} style={{ color: "var(--accent)" }} />
          <span className="text-[12.5px] font-semibold text-fg truncate">{artifact.name}</span>
        </div>
        <span className="chip mono text-[10px] flex-none">
          {artifact.dynamic ? `${artifact.match_count ?? 0} match` : "static"}
        </span>
      </div>
      {artifact.filter && artifact.filter.rules.length > 0 && (
        <div className="space-y-1">
          {artifact.filter.rules.map((r, idx) => (
            <div key={idx} className="px-2 py-1 rounded-md bg-sunk border border-line mono text-[11px] text-fg-2 truncate">
              {r.field}
              {r.key ? `.${r.key}` : ""} <span className="text-accent">{r.op}</span> {r.value ?? ""}
            </div>
          ))}
        </div>
      )}
      <Button variant="secondary" size="sm" className="w-full" icon={<ArrowRight size={13} />} onClick={() => navigate(artifact.route)}>
        View in Audience
      </Button>
    </div>
  );
}

// ============================================================================
// Main Dock Component

export interface ChatGptDockProps {
  open: boolean;
  onClose: () => void;
  routeSection: string;
  pageContext?: ChatPageContext | null;
  requestedApp?: ChatGptAppDef["id"] | null;
  requestedPrompt?: string | null;
  onConsumeRequest?: () => void;
}

export function ChatGptDock({
  open,
  onClose,
  routeSection,
  pageContext,
  requestedApp,
  requestedPrompt,
  onConsumeRequest,
}: ChatGptDockProps) {
  const status = useApi<ChatGptStatus>(open ? chatgptApi.statusPath() : null);

  const [showSetup, setShowSetup] = useState(false);
  const [authTab, setAuthTab] = useState<"oauth" | "api_key" | "mcp">("oauth");
  const [wide, setWide] = useState(readWide);
  const [includeContext, setIncludeContext] = useState(true);

  // Connection form state
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [savingCfg, setSavingCfg] = useState(false);
  const [startingOAuth, setStartingOAuth] = useState(false);
  const [pendingAuthUrl, setPendingAuthUrl] = useState<string | null>(null);
  const [callbackInput, setCallbackInput] = useState("");
  const [completingOAuth, setCompletingOAuth] = useState(false);

  // Chat state
  const [thread, setThread] = useState<ThreadItem[]>(loadThread);
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const activeCtx: ChatPageContext = useMemo(
    () => pageContext ?? { path: routeSection ? `/${routeSection}` : "/", section: routeSection },
    [pageContext, routeSection],
  );
  const contextLabel = useMemo(() => formatContextBadge(activeCtx), [activeCtx]);
  const starters = useMemo(() => startersForContext(activeCtx), [activeCtx]);

  useEffect(() => {
    saveThread(thread);
  }, [thread]);

  useEffect(() => {
    if (status.data?.client_id_raw && !clientId) {
      setClientId(status.data.client_id_raw);
    }
  }, [status.data, clientId]);

  // Pre-seed prompt when launched from a page button (e.g. "Build with ChatGPT" in Automations)
  useEffect(() => {
    if (!open) return;
    if (requestedPrompt) {
      setShowSetup(false);
      setPrompt(requestedPrompt);
      onConsumeRequest?.();
    } else if (requestedApp) {
      setShowSetup(false);
      if (requestedApp === "workflow-architect" && !prompt.trim()) {
        setPrompt("Build an automation: when ");
      }
      onConsumeRequest?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, requestedApp, requestedPrompt]);

  useEffect(() => {
    if (open && !showSetup) {
      const t = window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 80);
      return () => window.clearTimeout(t);
    }
  }, [open, showSetup]);

  // Smooth auto-scroll on new messages or pending indicator
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || showSetup) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [thread.length, sending, showSetup]);

  if (!open) return null;

  const toggleWide = () =>
    setWide((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(WIDE_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });

  const copyText = (text: string, label: string) => {
    navigator.clipboard?.writeText(text).then(() => toast.success(`${label} copied`));
  };

  const handleSaveOAuthConfig = async () => {
    setSavingCfg(true);
    try {
      await chatgptApi.saveConfig({
        client_id: clientId.trim() || null,
        ...(clientSecret.trim() ? { client_secret: clientSecret.trim() } : {}),
      });
      toast.success("ChatGPT OAuth config saved");
      status.reload();
    } catch (e: any) {
      toast.error("Couldn't save OAuth config", { body: e?.message ?? String(e) });
    } finally {
      setSavingCfg(false);
    }
  };

  const handleSignInWithChatGpt = async () => {
    setStartingOAuth(true);
    try {
      if (clientId.trim() && clientId.trim() !== status.data?.client_id_raw) {
        await chatgptApi.saveConfig({
          client_id: clientId.trim(),
          ...(clientSecret.trim() ? { client_secret: clientSecret.trim() } : {}),
        });
      }
      const res = await chatgptApi.startOAuth();
      if (res.flow === "redirect") {
        window.location.href = res.authorize_url;
        return;
      }
      setPendingAuthUrl(res.authorize_url);
      setCallbackInput("");
      setAuthTab("oauth");
      setShowSetup(true);
      window.open(res.authorize_url, "_blank", "noopener,noreferrer");
    } catch (e: any) {
      toast.error("Couldn't start ChatGPT sign-in", { body: e?.message ?? String(e) });
      setShowSetup(true);
      setAuthTab("oauth");
    } finally {
      setStartingOAuth(false);
    }
  };

  const handleCompleteCallback = async (raw?: string) => {
    const val = (raw ?? callbackInput).trim();
    if (!val || completingOAuth) return;
    setCompletingOAuth(true);
    try {
      await chatgptApi.completeOAuth(val);
      setPendingAuthUrl(null);
      setCallbackInput("");
      setShowSetup(false);
      toast.success("Signed in with ChatGPT", { body: "Your ChatGPT plan is now connected." });
      status.reload();
    } catch (e: any) {
      toast.error("Couldn't finish ChatGPT sign-in", { body: e?.message ?? String(e) });
    } finally {
      setCompletingOAuth(false);
    }
  };

  const handleSaveApiKey = async () => {
    if (!apiKey.trim()) return;
    setSavingCfg(true);
    try {
      await chatgptApi.saveConfig({ api_key: apiKey.trim() });
      setApiKey("");
      toast.success("OpenAI API key saved");
      status.reload();
      setShowSetup(false);
    } catch (e: any) {
      toast.error("Invalid API key", { body: e?.message ?? String(e) });
    } finally {
      setSavingCfg(false);
    }
  };

  const handleModelChange = async (model: string) => {
    try {
      await chatgptApi.saveConfig({ model });
      status.reload();
      toast.success(`Model: ${model}`);
    } catch (e: any) {
      toast.error("Couldn't switch model", { body: e?.message ?? String(e) });
    }
  };

  const handleDisconnect = async () => {
    try {
      await chatgptApi.disconnect(status.data?.mode === "api_key");
      toast.success("Disconnected");
      status.reload();
    } catch (error) {
      toast.error("Could not disconnect", { body: String(error) });
    }
  };

  const startNewChat = () => {
    setThread([]);
    setPrompt("");
    setShowSetup(false);
    window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 40);
  };

  const sendMessage = async (overrideText?: string) => {
    const text = (overrideText ?? prompt).trim();
    if (!text || sending) return;
    if (!status.data?.connected) {
      setShowSetup(true);
      return;
    }

    const userMsg: ThreadItem = {
      id: `u_${Date.now()}`,
      role: "user",
      content: text,
      createdAt: Date.now(),
      contextSummary: includeContext ? contextLabel : null,
    };
    const nextThread = [...thread, userMsg];
    setThread(nextThread);
    setPrompt("");
    setSending(true);

    try {
      const wireMessages = nextThread
        .filter((m) => !m.error && m.content.trim().length > 0)
        .slice(-18)
        .map((m) => ({ role: m.role, content: m.content }));

      const res = await chatgptApi.chat({
        messages: wireMessages,
        page_context: includeContext ? activeCtx : null,
        model: status.data.model,
      });

      const assistantMsg: ThreadItem = {
        id: `a_${Date.now()}`,
        role: "assistant",
        content: res.message,
        createdAt: Date.now(),
        model: res.model,
        contextSummary: res.context_summary,
        toolCalls: res.tool_calls,
        artifacts: res.artifacts,
      };
      setThread((cur) => [...cur, assistantMsg]);

      if (res.artifacts?.length) {
        window.dispatchEvent(new CustomEvent("orangepost:workspace-changed", { detail: { artifacts: res.artifacts } }));
      }
    } catch (e: any) {
      const errText = e?.message ?? String(e);
      setThread((cur) => [
        ...cur,
        {
          id: `e_${Date.now()}`,
          role: "assistant",
          content: "",
          error: errText,
          createdAt: Date.now(),
        },
      ]);
      toast.error("ChatGPT error", { body: errText });
    } finally {
      setSending(false);
      window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 40);
    }
  };

  const mcpUrl = status.data?.redirect_uri
    ? status.data.redirect_uri.replace(/\/chatgpt\/oauth\/callback$/, "/chatgpt/mcp")
    : `${window.location.origin}/chatgpt/mcp`;

  const panelContent = (
    <div className="flex-1 flex flex-col min-h-0 h-full bg-side">
      {/* Compact Chat Header */}
      <div className="h-[48px] px-3 border-b border-line flex items-center gap-1.5 flex-none">
        <span
          className="w-6 h-6 rounded-md grid place-items-center flex-none"
          style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
        >
          <Sparkle size={14} weight="fill" />
        </span>
        <span className="text-[13.5px] font-semibold text-fg">ChatGPT</span>
        {status.data?.connected && (
          <span
            className="w-[6px] h-[6px] rounded-full flex-none"
            style={{ background: "var(--ok)" }}
            title={
              status.data.mode === "oauth"
                ? `Signed in as ${status.data.profile?.email || "ChatGPT user"}`
                : "OpenAI API key connected"
            }
          />
        )}
        <div className="flex-1" />
        {status.data?.connected && !showSetup && (
          <select
            aria-label="Model"
            className="input !h-[26px] !w-auto max-w-[136px] !px-2 !pr-6 mono text-[11px]"
            value={status.data.model}
            onChange={(e) => void handleModelChange(e.target.value)}
          >
            {status.data.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        )}
        {!showSetup && thread.length > 0 && (
          <button type="button" className="icon-btn" title="New chat" aria-label="New chat" onClick={startNewChat}>
            <Plus size={14} />
          </button>
        )}
        <button
          type="button"
          className="icon-btn hidden lg:inline-grid"
          title={wide ? "Compact width" : "Expand width"}
          aria-label={wide ? "Compact width" : "Expand width"}
          onClick={toggleWide}
        >
          {wide ? <ArrowsInLineHorizontal size={14} /> : <ArrowsOutLineHorizontal size={14} />}
        </button>
        <button
          type="button"
          className={`icon-btn ${showSetup ? "!bg-active !text-fg" : ""}`}
          title="Connection & MCP settings"
          aria-label="ChatGPT settings"
          onClick={() => setShowSetup((v) => !v)}
        >
          <GearSix size={14} />
        </button>
        <button type="button" className="icon-btn" title="Close (⌘J)" aria-label="Close ChatGPT" onClick={onClose}>
          <X size={14} />
        </button>
      </div>

      {/* Main Scrollable Area: either Connection Setup OR Live Chat Stream */}
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto thin-scroll px-3.5 py-3.5">
        {status.loading && !status.data ? (
          <div className="space-y-2.5">
            <Skeleton h={48} />
            <Skeleton h={48} i={1} />
            <Skeleton h={48} i={2} />
          </div>
        ) : showSetup ? (
          /* INLINE CONNECTION / SIGN IN WITH CHATGPT VIEW */
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="text-[13px] font-semibold text-fg">Connection</div>
              <button type="button" className="text-[11.5px] text-accent hover:underline" onClick={() => setShowSetup(false)}>
                ← Back to chat
              </button>
            </div>

            {status.data?.connected && (
              <div className="p-3 rounded-lg border border-line bg-raised flex items-center gap-2.5">
                <CheckCircle size={15} weight="fill" style={{ color: "var(--ok)" }} />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-medium text-fg truncate">
                    {status.data.mode === "oauth"
                      ? status.data.profile?.name || status.data.profile?.email || "Signed in with ChatGPT"
                      : `OpenAI API key ••${status.data.api_key_last4}`}
                  </div>
                  {status.data.mode === "oauth" && (
                    <div className="text-[11px] text-faint mono truncate">
                      {status.data.profile?.email || "chatgpt.tokens.use.direct"}
                    </div>
                  )}
                </div>
                {status.data.mode === "api_key" && status.data.api_key_source === "secret" ? (
                  <span className="text-[11px] text-muted">Worker secret</span>
                ) : (
                  <button
                    type="button"
                    className="icon-btn hover:text-[var(--danger)]"
                    title="Disconnect"
                    onClick={() => void handleDisconnect()}
                  >
                    <SignOut size={14} />
                  </button>
                )}
              </div>
            )}

            <div className="seg w-full">
              <button type="button" className="seg-item flex-1" aria-selected={authTab === "oauth"} onClick={() => setAuthTab("oauth")}>
                ChatGPT OAuth
              </button>
              <button type="button" className="seg-item flex-1" aria-selected={authTab === "api_key"} onClick={() => setAuthTab("api_key")}>
                API key
              </button>
              <button type="button" className="seg-item flex-1" aria-selected={authTab === "mcp"} onClick={() => setAuthTab("mcp")}>
                MCP
              </button>
            </div>

            {authTab === "oauth" && (
              <div className="space-y-3">
                <p className="text-[12px] text-muted leading-relaxed">
                  Sign in or sign up with your ChatGPT account to use your Plus/Pro plan directly inside Orangepost — no API key needed.
                </p>

                <Button
                  variant="primary"
                  size="sm"
                  className="w-full"
                  busy={startingOAuth}
                  icon={<PlugsConnected size={14} />}
                  onClick={() => void handleSignInWithChatGpt()}
                >
                  Continue with ChatGPT
                </Button>

                {pendingAuthUrl && (
                  <div className="p-3 rounded-[10px] border border-[var(--accent-line)] bg-raised space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-semibold text-fg">Finish sign-in</span>
                      <a
                        href={pendingAuthUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11.5px] text-accent hover:underline"
                      >
                        Open ChatGPT tab ↗
                      </a>
                    </div>
                    <p className="text-[11.5px] text-muted leading-snug">
                      After clicking <strong className="text-fg-2">Allow</strong> on ChatGPT, copy the redirect URL from that tab&apos;s address bar (
                      <span className="mono text-[10.5px]">http://127.0.0.1:1455/auth/callback?…</span>) and paste it below.
                    </p>
                    <input
                      className="input mono text-[11.5px]"
                      placeholder="http://127.0.0.1:1455/auth/callback?code=…"
                      value={callbackInput}
                      onChange={(e) => {
                        const v = e.target.value;
                        setCallbackInput(v);
                        if (v.includes("code=") && v.includes("state=")) {
                          void handleCompleteCallback(v);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void handleCompleteCallback();
                      }}
                    />
                    <div className="flex gap-1.5">
                      <Button
                        variant="primary"
                        size="sm"
                        className="flex-1"
                        busy={completingOAuth}
                        disabled={!callbackInput.trim()}
                        onClick={() => void handleCompleteCallback()}
                      >
                        Complete sign-in
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => setPendingAuthUrl(null)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}

                <details className="pt-2 border-t border-line">
                  <summary className="text-[11.5px] text-muted cursor-pointer hover:text-fg select-none">
                    Custom OAuth Client ID (optional)
                  </summary>
                  <div className="mt-3 space-y-3">
                    <div>
                      <label className="label">Redirect URI</label>
                      <div className="flex gap-1.5">
                        <input readOnly className="input mono text-[11.5px]" value={status.data?.redirect_uri ?? ""} />
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm !px-2"
                          onClick={() => status.data?.redirect_uri && copyText(status.data.redirect_uri, "Redirect URI")}
                        >
                          <Copy size={13} />
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className="label">OpenAI OAuth Client ID</label>
                      <input
                        className="input mono text-[12px]"
                        placeholder="oaiapp_…"
                        value={clientId}
                        onChange={(e) => setClientId(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="label">Client Secret (optional)</label>
                      <input
                        type="password"
                        className="input mono text-[12px]"
                        placeholder={status.data?.has_client_secret ? "•••••••• (saved)" : "Leave blank for PKCE"}
                        value={clientSecret}
                        onChange={(e) => setClientSecret(e.target.value)}
                      />
                    </div>
                    <Button variant="secondary" size="sm" busy={savingCfg} onClick={() => void handleSaveOAuthConfig()}>
                      Save custom client
                    </Button>
                  </div>
                </details>
              </div>
            )}

            {authTab === "api_key" && (
              <div className="space-y-3">
                <p className="text-[12px] text-muted">
                  Set the <span className="mono">OPENAI_API_KEY</span> Worker secret or save a key in D1 for this workspace. OpenAI bills API usage separately.
                </p>
                <input
                  type="password"
                  className="input mono text-[12px]"
                  disabled={status.data?.api_key_source === "secret"}
                  placeholder={status.data?.api_key_last4 ? `sk-••••${status.data.api_key_last4}` : "sk-proj-…"}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                />
                <Button
                  variant="primary"
                  size="sm"
                  className="w-full"
                  busy={savingCfg}
                  disabled={status.data?.api_key_source === "secret" || !apiKey.trim()}
                  icon={<Key size={13} />}
                  onClick={() => void handleSaveApiKey()}
                >
                  Connect API key
                </Button>
              </div>
            )}

            {authTab === "mcp" && (
              <div className="space-y-3">
                <p className="text-[12px] text-muted">
                  For external MCP clients using a full-access Orangepost bearer key.
                </p>
                <div>
                  <label className="label">MCP Endpoint</label>
                  <div className="flex gap-1.5">
                    <input readOnly className="input mono text-[11.5px]" value={mcpUrl} />
                    <button type="button" className="btn btn-secondary btn-sm !px-2" onClick={() => copyText(mcpUrl, "MCP URL")}>
                      <Copy size={13} />
                    </button>
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-raised border border-line text-[11.5px] text-muted">
                  <div className="font-medium text-fg-2 mb-1 flex items-center gap-1.5">
                    <Terminal size={12} /> Exposed tools
                  </div>
                  <div className="mono text-[11px]">list_automations · send_event · list_segments · list_templates</div>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* TRUE CHAT INTERFACE */
          <div className="flex flex-col min-h-full">
            {status.data && !status.data.connected && (
              <div className="p-3 mb-3.5 rounded-[10px] border border-[var(--accent-line)] bg-raised space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <PlugsConnected size={16} style={{ color: "var(--accent)" }} className="mt-0.5 flex-none" />
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-fg">Continue with ChatGPT</div>
                    <p className="text-[11.5px] text-muted mt-0.5">
                      Sign in with your ChatGPT account to chat with live workspace context and tools, or add an OpenAI API key.
                    </p>
                  </div>
                </div>
                <div className="flex gap-1.5">
                  <Button
                    variant="primary"
                    size="sm"
                    className="flex-1"
                    busy={startingOAuth}
                    onClick={() => void handleSignInWithChatGpt()}
                  >
                    Continue with ChatGPT
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setAuthTab("api_key");
                      setShowSetup(true);
                    }}
                  >
                    API key
                  </Button>
                </div>
              </div>
            )}

            {thread.length === 0 ? (
              <div className="my-auto py-4 space-y-4">
                <div className="space-y-1.5">
                  <div
                    className="w-8 h-8 rounded-lg grid place-items-center"
                    style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    <Sparkle size={16} weight="fill" />
                  </div>
                  <div className="text-[14px] font-semibold text-fg">Ask or build anything in Orangepost</div>
                  <p className="text-[12px] text-muted leading-relaxed">
                    ChatGPT sees your live stats, domains, contacts, and the page you&apos;re viewing — and can build automations, drafts, templates, and segments for you.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <div className="eyebrow">Try asking</div>
                  {starters.map((s) => (
                    <button
                      key={s.label}
                      type="button"
                      onClick={() => {
                        if (status.data?.connected) void sendMessage(s.prompt);
                        else setPrompt(s.prompt);
                      }}
                      className="w-full px-3 py-2 rounded-[9px] border border-line bg-raised hover:border-line-strong text-left flex items-center gap-2.5 group transition-colors"
                    >
                      <Sparkle size={12.5} className="text-faint group-hover:text-accent flex-none" />
                      <div className="min-w-0 flex-1">
                        <div className="text-[12px] font-medium text-fg truncate">{s.label}</div>
                        <div className="text-[11px] text-muted truncate">{s.prompt}</div>
                      </div>
                      <ArrowRight size={12} className="text-faint group-hover:text-fg flex-none" />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {thread.map((msg) =>
                  msg.role === "user" ? (
                    <div key={msg.id} className="flex flex-col items-end gap-1">
                      <div className="max-w-[88%] px-3 py-2 rounded-[12px] rounded-br-[4px] bg-active text-fg text-[12.5px] leading-relaxed whitespace-pre-wrap break-words">
                        {msg.content}
                      </div>
                      {msg.contextSummary && (
                        <span className="text-[10px] text-faint mono pr-1">via {msg.contextSummary}</span>
                      )}
                    </div>
                  ) : (
                    <div key={msg.id} className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-[11px] text-faint">
                        <Sparkle size={11.5} weight="fill" style={{ color: "var(--accent)" }} />
                        <span className="font-medium text-fg-2">ChatGPT</span>
                        {msg.model && <span className="mono text-[10px]">· {msg.model}</span>}
                      </div>

                      {msg.toolCalls && msg.toolCalls.length > 0 && <ToolTraceStrip calls={msg.toolCalls} />}

                      {msg.error ? (
                        <div className="p-2.5 rounded-lg border border-line bg-raised text-[12px] text-[var(--danger)] flex items-start gap-2">
                          <WarningCircle size={14} className="flex-none mt-0.5" />
                          <span className="break-words">{msg.error}</span>
                        </div>
                      ) : (
                        <MarkdownBody text={msg.content} />
                      )}

                      {msg.artifacts && msg.artifacts.map((art) => <ArtifactCard key={`${art.kind}:${art.id}`} artifact={art} />)}
                    </div>
                  ),
                )}

                {sending && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-[11px] text-muted">
                      <Sparkle size={11.5} weight="fill" className="breathe" style={{ color: "var(--accent)" }} />
                      <span>Checking workspace &amp; thinking…</span>
                    </div>
                    <div className="space-y-1.5 max-w-[85%]">
                      <Skeleton h={12} w="92%" />
                      <Skeleton h={12} w="70%" i={1} />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Sticky Chat Composer */}
      {!showSetup && (
        <div className="p-3 border-t border-line bg-side flex-none space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setIncludeContext((v) => !v)}
              title="Toggle sending your active page & entity context to ChatGPT"
              className={`h-[22px] px-2 rounded-full inline-flex items-center gap-1.5 text-[11px] transition-colors ${
                includeContext ? "bg-active text-fg-2" : "bg-raised text-faint hover:text-muted"
              }`}
            >
              <span
                className="w-[6px] h-[6px] rounded-full flex-none"
                style={{ background: includeContext ? "var(--accent)" : "var(--faint)" }}
              />
              <span className="truncate max-w-[200px]">{includeContext ? `Context: ${contextLabel}` : "Context off"}</span>
            </button>
            <span className="text-[10.5px] text-faint">Draft-safe · no auto-sends</span>
          </div>

          <div className="relative rounded-[11px] border border-line bg-raised focus-within:border-line-strong transition-colors">
            <textarea
              ref={inputRef}
              className="w-full bg-transparent px-3 pt-2.5 pb-9 text-[12.5px] text-fg placeholder:text-faint outline-none resize-none leading-relaxed max-h-[140px]"
              rows={2}
              placeholder={
                status.data?.connected
                  ? `Message ChatGPT about ${contextLabel.toLowerCase()}…`
                  : "Connect ChatGPT above to start chatting…"
              }
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void sendMessage();
                }
              }}
            />
            <div className="absolute left-2.5 right-2 bottom-2 flex items-center justify-between pointer-events-none">
              <span className="text-[10.5px] text-faint">Enter to send · ⇧Enter newline</span>
              <button
                type="button"
                disabled={sending || !prompt.trim()}
                onClick={() => void sendMessage()}
                aria-label="Send message"
                className="pointer-events-auto h-[26px] px-2.5 rounded-md inline-flex items-center gap-1 text-[11.5px] font-medium transition-opacity disabled:opacity-40"
                style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
              >
                <PaperPlaneTilt size={12.5} weight="fill" />
                <span>Send</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <>
      {/* Desktop: persistent docked right-hand side pane inside `.frame` */}
      <aside
        aria-label="ChatGPT"
        className="hidden lg:flex flex-col flex-none h-full border-l border-line bg-side overflow-hidden"
        style={{
          width: wide ? 540 : 400,
          transition: "width var(--t-base) var(--ease)",
        }}
      >
        {panelContent}
      </aside>

      {/* Mobile / tablet: right-hand slide-over sheet */}
      <div className="lg:hidden fixed inset-0 z-[68]" role="dialog" aria-modal="true" aria-label="ChatGPT">
        <div className="absolute inset-0 fade-in" style={{ background: "var(--overlay)" }} onClick={onClose} />
        <div className="sheet absolute right-0 top-0 bottom-0 w-[92%] max-w-[420px] flex flex-col border-l border-line bg-side overflow-hidden">
          {panelContent}
        </div>
      </div>
    </>
  );
}
