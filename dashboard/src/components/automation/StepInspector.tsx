import { useMemo, useState } from "react";
import { Plus, Trash, X } from "@phosphor-icons/react";
import type {
  AutomationStep,
  ConditionGroup,
  ConditionNode,
  ConditionOperator,
  ConditionRule,
  CustomEvent,
  Domain,
  Segment,
  SystemEventMeta,
  Template,
} from "../../api";
import { OPERATOR_LABELS, STEP_CATALOG } from "./catalog";

interface InspectorProps {
  step: AutomationStep;
  onChange: (next: AutomationStep) => void;
  onDelete: () => void;
  onClose: () => void;
  customEvents: CustomEvent[];
  systemEvents: SystemEventMeta[];
  templates: Template[];
  segments: Segment[];
  domains: Domain[];
  propertyKeys: string[];
  onQuickCreateEvent?: (name: string) => Promise<void>;
}

const DURATION_PRESETS = ["15 minutes", "1 hour", "4 hours", "1 day", "3 days", "1 week"];
const OPERATORS: ConditionOperator[] = [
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
];

function parseDurationParts(raw: string | undefined): { amount: number; unit: "minutes" | "hours" | "days" | "weeks" } {
  const m = (raw ?? "1 day").trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*([a-z]+)/);
  if (!m) return { amount: 1, unit: "days" };
  const amount = Math.max(1, Math.round(Number(m[1]) || 1));
  const u = m[2]!;
  if (u.startsWith("min") || u === "m") return { amount, unit: "minutes" };
  if (u.startsWith("h")) return { amount, unit: "hours" };
  if (u.startsWith("w")) return { amount, unit: "weeks" };
  return { amount, unit: "days" };
}

function formatDurationParts(amount: number, unit: "minutes" | "hours" | "days" | "weeks"): string {
  const n = Math.max(1, Math.round(amount || 1));
  const singular = unit.slice(0, -1);
  return `${n} ${n === 1 ? singular : unit}`;
}

export function StepInspector({
  step,
  onChange,
  onDelete,
  onClose,
  customEvents,
  systemEvents,
  templates,
  segments,
  domains,
  propertyKeys,
  onQuickCreateEvent,
}: InspectorProps) {
  const meta = STEP_CATALOG[step.type];
  const Icon = meta.Icon;
  const cfg = step.config ?? {};

  const setConfig = (patch: Record<string, any>) => {
    onChange({ ...step, config: { ...cfg, ...patch } });
  };

  const replaceConfig = (nextConfig: Record<string, any>) => {
    onChange({ ...step, config: nextConfig });
  };

  const staticSegments = useMemo(() => segments.filter((s) => !s.dynamic), [segments]);
  const publishedTemplates = useMemo(() => templates.filter((t) => t.status === "published"), [templates]);

  const fieldSuggestions = useMemo(
    () => [
      "event.plan",
      "event.amount",
      "event.link",
      "contact.email",
      "contact.first_name",
      "contact.last_name",
      "contact.unsubscribed",
      "contact.in_segment",
      ...propertyKeys.map((k) => `contact.${k}`),
    ],
    [propertyKeys],
  );

  return (
    <aside
      className="w-full sm:w-[372px] flex-none border-l border-line bg-raised flex flex-col min-h-0"
      aria-label="Step inspector"
    >
      {/* Header */}
      <div className="h-[52px] px-4 border-b border-line flex items-center gap-2.5 flex-none">
        <span className="w-7 h-7 rounded-lg grid place-items-center bg-active text-fg flex-none">
          <Icon size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-fg leading-tight">{meta.label}</div>
          <div className="text-[11px] text-faint mono truncate">{step.key}</div>
        </div>
        {step.type !== "trigger" && (
          <button
            type="button"
            className="icon-btn hover:text-[var(--danger)]"
            title="Delete step"
            aria-label="Delete step"
            onClick={onDelete}
          >
            <Trash size={14} />
          </button>
        )}
        <button type="button" className="icon-btn" title="Close inspector" aria-label="Close inspector" onClick={onClose}>
          <X size={14} />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto thin-scroll p-4 space-y-5">
        {/* Step Label */}
        <div>
          <label className="label">Step label</label>
          <input
            className="input"
            value={step.label ?? ""}
            placeholder={meta.shortLabel}
            onChange={(e) => onChange({ ...step, label: e.target.value })}
          />
        </div>

        {/* TRIGGER */}
        {step.type === "trigger" && (
          <TriggerEditor
            eventName={String(cfg.eventName ?? "")}
            filter={cfg.filter as ConditionNode | undefined}
            customEvents={customEvents}
            systemEvents={systemEvents}
            fieldSuggestions={fieldSuggestions}
            onChangeEvent={(eventName) => setConfig({ eventName })}
            onChangeFilter={(filter) => {
              const next = { ...cfg };
              if (filter) next.filter = filter;
              else delete next.filter;
              replaceConfig(next);
            }}
            onQuickCreateEvent={onQuickCreateEvent}
          />
        )}

        {/* SEND EMAIL */}
        {step.type === "send_email" && (
          <SendEmailEditor
            cfg={cfg}
            templates={publishedTemplates}
            domains={domains}
            onReplace={replaceConfig}
            onPatch={setConfig}
          />
        )}

        {/* DELAY */}
        {step.type === "delay" && (
          <DurationEditor
            label="Wait duration"
            value={String(cfg.duration ?? "1 day")}
            onChange={(duration) => setConfig({ duration })}
          />
        )}

        {/* WAIT FOR EVENT */}
        {step.type === "wait_for_event" && (
          <div className="space-y-4">
            <EventSelectField
              label="Wait for event"
              value={String(cfg.eventName ?? "")}
              customEvents={customEvents}
              systemEvents={systemEvents}
              onChange={(eventName) => setConfig({ eventName })}
              onQuickCreateEvent={onQuickCreateEvent}
            />
            <DurationEditor
              label="Timeout after"
              value={String(cfg.timeout ?? "2 days")}
              onChange={(timeout) => setConfig({ timeout })}
            />
            <p className="field-hint">
              If the event arrives before timeout, the run takes the <strong className="text-fg-2">Received</strong> branch; otherwise it takes <strong className="text-fg-2">Timed out</strong>.
            </p>
          </div>
        )}

        {/* CONDITION */}
        {step.type === "condition" && (
          <ConditionEditor
            value={cfg as ConditionNode}
            fieldSuggestions={fieldSuggestions}
            onChange={(next) => replaceConfig(next as Record<string, any>)}
          />
        )}

        {/* ADD / REMOVE SEGMENT */}
        {(step.type === "add_to_segment" || step.type === "remove_from_segment") && (
          <div>
            <label className="label">Static segment</label>
            <select
              className="input"
              value={String(cfg.segmentId ?? "")}
              onChange={(e) => setConfig({ segmentId: e.target.value })}
            >
              <option value="">Choose a segment…</option>
              {staticSegments.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.contacts_count ?? 0})
                </option>
              ))}
            </select>
            {staticSegments.length === 0 && (
              <p className="field-hint">Create a static segment under Audience → Segments first.</p>
            )}
          </div>
        )}

        {/* CONTACT UPDATE */}
        {step.type === "contact_update" && (
          <ContactUpdateEditor cfg={cfg} propertyKeys={propertyKeys} onPatch={setConfig} />
        )}

        {/* CONTACT DELETE */}
        {step.type === "contact_delete" && (
          <div className="callout" data-tone="danger">
            <div className="text-[12.5px] text-fg-2">
              Permanently deletes the contact record and its segment memberships when reached.
            </div>
          </div>
        )}

        {/* WEBHOOK */}
        {step.type === "webhook" && <WebhookEditor cfg={cfg} onPatch={setConfig} />}
      </div>
    </aside>
  );
}

/* ---------- Trigger & Event selector ---------- */

function EventSelectField({
  label,
  value,
  customEvents,
  systemEvents,
  onChange,
  onQuickCreateEvent,
}: {
  label: string;
  value: string;
  customEvents: CustomEvent[];
  systemEvents: SystemEventMeta[];
  onChange: (name: string) => void;
  onQuickCreateEvent?: (name: string) => Promise<void>;
}) {
  const [customMode, setCustomMode] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  const known = useMemo(
    () => new Set([...customEvents.map((e) => e.name), ...systemEvents.map((e) => e.name)]),
    [customEvents, systemEvents],
  );
  const isUnlisted = Boolean(value && !known.has(value));

  const create = async () => {
    const clean = newName.trim();
    if (!clean) return;
    if (onQuickCreateEvent) {
      setCreating(true);
      try {
        await onQuickCreateEvent(clean);
        onChange(clean);
        setNewName("");
        setCustomMode(false);
      } finally {
        setCreating(false);
      }
    } else {
      onChange(clean);
      setCustomMode(false);
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <label className="label !mb-0">{label}</label>
        <button
          type="button"
          className="text-[11.5px] text-accent hover:underline"
          onClick={() => setCustomMode((v) => !v)}
        >
          {customMode ? "Pick existing" : "+ New custom event"}
        </button>
      </div>

      {customMode ? (
        <div className="flex gap-1.5">
          <input
            className="input mono"
            placeholder="e.g. trial.expired"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void create()}
          />
          <button type="button" className="btn btn-primary btn-sm" disabled={creating || !newName.trim()} onClick={() => void create()}>
            Add
          </button>
        </div>
      ) : (
        <select className="input mono" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose an event…</option>
          {isUnlisted && <option value={value}>{value} (ad-hoc event)</option>}
          <optgroup label="Orangepost system triggers">
            {systemEvents.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name} — {s.label}
              </option>
            ))}
          </optgroup>
          {customEvents.length > 0 && (
            <optgroup label="Custom events (POST /events/send)">
              {customEvents.map((e) => (
                <option key={e.id} value={e.name}>
                  {e.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      )}
    </div>
  );
}

function TriggerEditor({
  eventName,
  filter,
  customEvents,
  systemEvents,
  fieldSuggestions,
  onChangeEvent,
  onChangeFilter,
  onQuickCreateEvent,
}: {
  eventName: string;
  filter?: ConditionNode;
  customEvents: CustomEvent[];
  systemEvents: SystemEventMeta[];
  fieldSuggestions: string[];
  onChangeEvent: (v: string) => void;
  onChangeFilter: (v: ConditionNode | undefined) => void;
  onQuickCreateEvent?: (name: string) => Promise<void>;
}) {
  const sys = systemEvents.find((s) => s.name === eventName);
  const custom = customEvents.find((c) => c.name === eventName);

  return (
    <div className="space-y-4">
      <EventSelectField
        label="Trigger event"
        value={eventName}
        customEvents={customEvents}
        systemEvents={systemEvents}
        onChange={onChangeEvent}
        onQuickCreateEvent={onQuickCreateEvent}
      />

      {sys && <p className="field-hint !mt-0">{sys.description}</p>}
      {custom?.description && <p className="field-hint !mt-0">{custom.description}</p>}

      {/* Available merge tags hint */}
      {(sys?.fields?.length || (custom?.schema && Object.keys(custom.schema).length > 0)) && (
        <div className="p-2.5 rounded-lg bg-sunk border border-line">
          <div className="eyebrow mb-1.5">Available event fields</div>
          <div className="flex flex-wrap gap-1">
            {sys?.fields.map((f) => (
              <span key={f.key} className="chip mono text-[11px]">
                event.{f.key}
              </span>
            ))}
            {custom?.schema &&
              Object.entries(custom.schema).map(([k, t]) => (
                <span key={k} className="chip mono text-[11px]">
                  event.{k} <span className="text-faint">{t}</span>
                </span>
              ))}
          </div>
        </div>
      )}

      {/* Optional trigger filter */}
      <div className="pt-2 border-t border-line">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[12px] font-medium text-fg-2">Trigger filter (optional)</span>
          <button
            type="button"
            className="text-[11.5px] text-accent hover:underline"
            onClick={() =>
              onChangeFilter(filter ? undefined : { type: "rule", field: "event.plan", operator: "eq", value: "pro" })
            }
          >
            {filter ? "Remove filter" : "+ Add filter"}
          </button>
        </div>
        {filter && <ConditionEditor value={filter} fieldSuggestions={fieldSuggestions} onChange={onChangeFilter} />}
      </div>
    </div>
  );
}

/* ---------- Send Email ---------- */

function SendEmailEditor({
  cfg,
  templates,
  domains,
  onReplace,
  onPatch,
}: {
  cfg: Record<string, any>;
  templates: Template[];
  domains: Domain[];
  onReplace: (next: Record<string, any>) => void;
  onPatch: (patch: Record<string, any>) => void;
}) {
  const mode: "template" | "inline" = cfg.template?.id !== undefined ? "template" : "inline";
  const selectedTemplate = templates.find((t) => t.id === cfg.template?.id || t.alias === cfg.template?.id);

  const switchMode = (next: "template" | "inline") => {
    if (next === mode) return;
    if (next === "template") {
      onReplace({
        template: { id: templates[0]?.id ?? "", variables: {} },
        from: cfg.from ?? "",
        respectUnsubscribed: cfg.respectUnsubscribed ?? true,
      });
    } else {
      onReplace({
        from: cfg.from ?? (domains[0]?.name ? `hello@${domains[0].name}` : ""),
        subject: cfg.subject ?? "Hello, {{{contact.first_name|there}}}",
        html: cfg.html ?? "<p>Hi {{{contact.first_name|there}}},</p><p>Write your message here.</p>",
        respectUnsubscribed: cfg.respectUnsubscribed ?? true,
      });
    }
  };

  const insertTag = (tag: string) => {
    onPatch({ html: `${String(cfg.html ?? "")}${tag}` });
  };

  return (
    <div className="space-y-4">
      <div className="seg w-full">
        <button
          type="button"
          className="seg-item flex-1"
          aria-selected={mode === "inline"}
          onClick={() => switchMode("inline")}
        >
          Quick email
        </button>
        <button
          type="button"
          className="seg-item flex-1"
          aria-selected={mode === "template"}
          onClick={() => switchMode("template")}
        >
          Template
        </button>
      </div>

      {mode === "template" ? (
        <div className="space-y-3">
          <div>
            <label className="label">Published template</label>
            <select
              className="input"
              value={String(cfg.template?.id ?? "")}
              onChange={(e) => onPatch({ template: { ...(cfg.template ?? {}), id: e.target.value } })}
            >
              <option value="">Choose a template…</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} {t.alias ? `(${t.alias})` : ""}
                </option>
              ))}
            </select>
            {templates.length === 0 && (
              <p className="field-hint">Publish a template under Templates, or switch to Quick email.</p>
            )}
          </div>
          <div>
            <label className="label">From override (optional)</label>
            <input
              className="input"
              placeholder={domains[0]?.name ? `Hello <hello@${domains[0].name}>` : "Hello <hello@example.com>"}
              value={String(cfg.from ?? "")}
              onChange={(e) => onPatch({ from: e.target.value })}
            />
          </div>
          <div>
            <label className="label">Subject override (optional)</label>
            <input
              className="input"
              placeholder={selectedTemplate?.subject ?? "Uses template subject"}
              value={String(cfg.subject ?? "")}
              onChange={(e) => onPatch({ subject: e.target.value })}
            />
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div>
            <label className="label">From</label>
            <input
              className="input"
              placeholder={domains[0]?.name ? `Team <hello@${domains[0].name}>` : "Team <hello@example.com>"}
              value={String(cfg.from ?? "")}
              onChange={(e) => onPatch({ from: e.target.value })}
            />
            <p className="field-hint">Use a sender address on a verified domain.</p>
          </div>
          <div>
            <label className="label">Subject</label>
            <input
              className="input"
              placeholder="Welcome aboard, {{{contact.first_name|there}}}"
              value={String(cfg.subject ?? "")}
              onChange={(e) => onPatch({ subject: e.target.value })}
            />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="label !mb-0">HTML body</label>
            </div>
            <textarea
              className="input mono text-[12px]"
              rows={6}
              value={String(cfg.html ?? "")}
              onChange={(e) => onPatch({ html: e.target.value })}
            />
            <div className="flex flex-wrap gap-1 mt-1.5">
              {["{{{contact.first_name|there}}}", "{{{event.plan}}}", "{{{unsubscribe_url}}}"].map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className="chip mono text-[10.5px] hover:text-fg"
                  onClick={() => insertTag(tag)}
                >
                  + {tag}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      <label className="flex items-center justify-between pt-2 border-t border-line cursor-pointer">
        <div>
          <div className="text-[12.5px] font-medium text-fg-2">Skip unsubscribed contacts</div>
          <div className="text-[11.5px] text-faint">Turn off only for strictly transactional emails.</div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={cfg.respectUnsubscribed !== false}
          className="toggle"
          onClick={() => onPatch({ respectUnsubscribed: cfg.respectUnsubscribed === false })}
        />
      </label>
    </div>
  );
}

/* ---------- Duration Editor ---------- */

function DurationEditor({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const { amount, unit } = parseDurationParts(value);
  return (
    <div className="space-y-3">
      <label className="label">{label}</label>
      <div className="flex gap-2">
        <input
          type="number"
          min={1}
          max={365}
          className="input mono w-[92px]"
          value={amount}
          onChange={(e) => onChange(formatDurationParts(Number(e.target.value), unit))}
        />
        <select
          className="input flex-1"
          value={unit}
          onChange={(e) => onChange(formatDurationParts(amount, e.target.value as any))}
        >
          <option value="minutes">Minutes</option>
          <option value="hours">Hours</option>
          <option value="days">Days</option>
          <option value="weeks">Weeks</option>
        </select>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {DURATION_PRESETS.map((p) => (
          <button
            key={p}
            type="button"
            className={`chip mono ${value.toLowerCase() === p ? "chip-accent" : ""}`}
            onClick={() => onChange(p)}
          >
            {p}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ---------- Condition Builder (If / Else) ---------- */

function ConditionEditor({
  value,
  fieldSuggestions,
  onChange,
}: {
  value: ConditionNode;
  fieldSuggestions: string[];
  onChange: (next: ConditionNode) => void;
}) {
  const isGroup = value.type === "and" || value.type === "or";
  const match: "and" | "or" = isGroup ? value.type : "and";
  const rules: ConditionRule[] = isGroup
    ? (value as ConditionGroup).rules.filter((r): r is ConditionRule => r.type === "rule")
    : [value.type === "rule" ? value : { type: "rule", field: "event.plan", operator: "eq", value: "pro" }];

  const emit = (nextMatch: "and" | "or", nextRules: ConditionRule[]) => {
    const clean = nextRules.length ? nextRules : [{ type: "rule" as const, field: "event.plan", operator: "eq" as const, value: "" }];
    if (clean.length === 1) onChange(clean[0]!);
    else onChange({ type: nextMatch, rules: clean });
  };

  return (
    <div className="space-y-2.5">
      {rules.length > 1 && (
        <div className="flex items-center gap-2">
          <span className="text-[12px] text-muted">Match</span>
          <div className="seg">
            <button type="button" className="seg-item" aria-selected={match === "and"} onClick={() => emit("and", rules)}>
              All (AND)
            </button>
            <button type="button" className="seg-item" aria-selected={match === "or"} onClick={() => emit("or", rules)}>
              Any (OR)
            </button>
          </div>
        </div>
      )}

      <datalist id="op-cond-fields">
        {fieldSuggestions.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>

      {rules.map((r, idx) => {
        const needsValue = r.operator !== "exists" && r.operator !== "not_exists";
        return (
          <div key={idx} className="p-2.5 rounded-lg bg-sunk border border-line space-y-2">
            <div className="flex items-center gap-1.5">
              <input
                list="op-cond-fields"
                className="input mono flex-1"
                placeholder="event.plan or contact.email"
                value={r.field}
                onChange={(e) => {
                  const copy = [...rules];
                  copy[idx] = { ...r, field: e.target.value };
                  emit(match, copy);
                }}
              />
              {rules.length > 1 && (
                <button
                  type="button"
                  className="icon-btn hover:text-[var(--danger)]"
                  onClick={() => emit(match, rules.filter((_, i) => i !== idx))}
                >
                  <X size={13} />
                </button>
              )}
            </div>
            <div className="flex gap-1.5">
              <select
                className="input flex-1"
                value={r.operator}
                onChange={(e) => {
                  const copy = [...rules];
                  copy[idx] = { ...r, operator: e.target.value as ConditionOperator };
                  emit(match, copy);
                }}
              >
                {OPERATORS.map((op) => (
                  <option key={op} value={op}>
                    {OPERATOR_LABELS[op]}
                  </option>
                ))}
              </select>
              {needsValue && (
                <input
                  className="input flex-1"
                  placeholder="value"
                  value={r.value === undefined ? "" : String(r.value)}
                  onChange={(e) => {
                    const copy = [...rules];
                    copy[idx] = { ...r, value: e.target.value };
                    emit(match, copy);
                  }}
                />
              )}
            </div>
          </div>
        );
      })}

      <button
        type="button"
        className="btn btn-secondary btn-sm w-full"
        onClick={() => emit(match, [...rules, { type: "rule", field: "contact.email", operator: "contains", value: "" }])}
      >
        <Plus size={12} /> Add condition rule
      </button>
    </div>
  );
}

/* ---------- Contact Update ---------- */

function ContactUpdateEditor({
  cfg,
  propertyKeys,
  onPatch,
}: {
  cfg: Record<string, any>;
  propertyKeys: string[];
  onPatch: (patch: Record<string, any>) => void;
}) {
  const entries = Object.entries((cfg.properties as Record<string, string | number | null> | undefined) ?? {});
  const [newKey, setNewKey] = useState("");
  const [newVal, setNewVal] = useState("");

  const addProp = () => {
    const k = newKey.trim();
    if (!k) return;
    onPatch({ properties: { ...(cfg.properties ?? {}), [k]: newVal } });
    setNewKey("");
    setNewVal("");
  };

  return (
    <div className="space-y-3">
      <div>
        <label className="label">First name (optional)</label>
        <input
          className="input"
          placeholder="e.g. {{{event.first_name}}}"
          value={cfg.firstName ?? ""}
          onChange={(e) => onPatch({ firstName: e.target.value || undefined })}
        />
      </div>
      <div>
        <label className="label">Last name (optional)</label>
        <input
          className="input"
          placeholder="Leave blank to keep unchanged"
          value={cfg.lastName ?? ""}
          onChange={(e) => onPatch({ lastName: e.target.value || undefined })}
        />
      </div>

      <div className="pt-2 border-t border-line space-y-2">
        <div className="label !mb-0">Custom properties</div>
        {entries.map(([k, v]) => (
          <div key={k} className="flex items-center gap-1.5">
            <span className="chip mono">{k}</span>
            <input
              className="input flex-1 mono text-[12px]"
              value={v == null ? "" : String(v)}
              onChange={(e) => onPatch({ properties: { ...(cfg.properties ?? {}), [k]: e.target.value } })}
            />
            <button
              type="button"
              className="icon-btn hover:text-[var(--danger)]"
              onClick={() => {
                const next = { ...(cfg.properties ?? {}) };
                delete next[k];
                onPatch({ properties: next });
              }}
            >
              <X size={13} />
            </button>
          </div>
        ))}

        <datalist id="op-prop-keys">
          {propertyKeys.map((k) => (
            <option key={k} value={k} />
          ))}
        </datalist>
        <div className="flex gap-1.5">
          <input
            list="op-prop-keys"
            className="input mono flex-1"
            placeholder="key"
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
          />
          <input
            className="input mono flex-1"
            placeholder="value or {{{event.x}}}"
            value={newVal}
            onChange={(e) => setNewVal(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addProp()}
          />
          <button type="button" className="btn btn-secondary btn-sm" onClick={addProp}>
            <Plus size={12} />
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------- Webhook Editor ---------- */

function WebhookEditor({ cfg, onPatch }: { cfg: Record<string, any>; onPatch: (patch: Record<string, any>) => void }) {
  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <div className="w-[96px]">
          <label className="label">Method</label>
          <select className="input mono" value={cfg.method ?? "POST"} onChange={(e) => onPatch({ method: e.target.value })}>
            <option value="POST">POST</option>
            <option value="PUT">PUT</option>
          </select>
        </div>
        <div className="flex-1">
          <label className="label">Endpoint URL</label>
          <input
            className="input mono"
            placeholder="https://api.example.com/hook"
            value={cfg.url ?? ""}
            onChange={(e) => onPatch({ url: e.target.value })}
          />
        </div>
      </div>
      <p className="field-hint">
        Sends JSON with contact info, event payload, and run ID. Protected against private/SSRF targets automatically.
      </p>
    </div>
  );
}
