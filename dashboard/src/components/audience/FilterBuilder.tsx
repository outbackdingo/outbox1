import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, X } from "@phosphor-icons/react";
import { Button, IconButton, Input, Num, Segmented, Select, Skeleton, fmtInt } from "../../ui";
import { propertiesApi, segmentsApi, topicsApi, useApi, type ContactProperty, type FilterField, type FilterRule, type List, type SegmentFilter, type SegmentPreview, type Topic } from "../../api";

/* Segment filter builder: rows of field / operator / value, match all or any, and a live "N contacts match" line.
   The filter shape is documented in src/worker/lib/segment-filter.ts. Rules are capped at 20 there too. */

export const MAX_RULES = 20;

const TEXT_OPS = ["equals", "not_equals", "contains", "not_contains", "starts_with", "ends_with", "is_set", "is_not_set"];
const OPS: Record<FilterField, string[]> = {
  email: TEXT_OPS, first_name: TEXT_OPS, last_name: TEXT_OPS, property: TEXT_OPS,
  created_at: ["before", "after"], status: ["equals", "not_equals"], topic: ["in_topic", "not_in_topic"],
};
const OP_LABEL: Record<string, string> = {
  equals: "is", not_equals: "is not", contains: "contains", not_contains: "doesn't contain", starts_with: "starts with", ends_with: "ends with",
  is_set: "is set", is_not_set: "is empty", before: "is before", after: "is after", in_topic: "is subscribed to", not_in_topic: "is not subscribed to",
};
const FIELD_LABEL: Record<FilterField, string> = {
  email: "Email", first_name: "First name", last_name: "Last name", created_at: "Created", status: "Status", topic: "Topic", property: "Property",
};
const FIELD_ORDER: FilterField[] = ["email", "first_name", "last_name", "created_at", "status", "topic", "property"];
const STATUSES = [
  { value: "subscribed", label: "Subscribed" }, { value: "unsubscribed", label: "Unsubscribed" }, { value: "bounced", label: "Bounced" },
  { value: "complained", label: "Complained" }, { value: "suppressed", label: "Suppressed" },
];
const NO_VALUE = new Set(["is_set", "is_not_set"]);

export interface RuleDraft { id: number; field: FilterField; key: string; op: string; value: string }
export interface FilterDraft { match: "all" | "any"; rules: RuleDraft[] }

let nextId = 1;
export const newRule = (field: FilterField = "email"): RuleDraft => ({ id: nextId++, field, key: "", op: OPS[field][0]!, value: "" });
export const emptyDraft = (): FilterDraft => ({ match: "all", rules: [newRule()] });

export function draftFrom(f: SegmentFilter | null | undefined): FilterDraft {
  if (!f || !f.rules.length) return emptyDraft();
  return { match: f.match, rules: f.rules.map((r) => ({ id: nextId++, field: r.field, key: r.key ?? "", op: r.op, value: r.value ?? "" })) };
}

const ruleComplete = (r: RuleDraft) => (r.field !== "property" || !!r.key.trim()) && (NO_VALUE.has(r.op) || !!r.value.trim());

/** The API filter, or null while any rule is unfinished. */
export function toFilter(d: FilterDraft): SegmentFilter | null {
  if (!d.rules.length || !d.rules.every(ruleComplete)) return null;
  return {
    match: d.match,
    rules: d.rules.map((r): FilterRule => ({
      field: r.field, op: r.op,
      ...(NO_VALUE.has(r.op) ? {} : { value: r.value.trim() }),
      ...(r.field === "property" ? { key: r.key.trim() } : {}),
    })),
  };
}

/** Live count for a filter. Debounced; stale answers are dropped. */
function usePreview(filter: SegmentFilter | null) {
  const [state, setState] = useState<{ loading: boolean; data?: SegmentPreview; error?: string }>({ loading: false });
  const key = useMemo(() => (filter ? JSON.stringify(filter) : ""), [filter]);
  const last = useRef("");
  useEffect(() => {
    if (!filter) { setState({ loading: false }); last.current = ""; return; }
    const ac = new AbortController();
    setState((s) => ({ ...s, loading: true, error: undefined }));
    const t = setTimeout(() => {
      segmentsApi.preview(filter, ac.signal)
        .then((data) => { last.current = key; setState({ loading: false, data }); })
        .catch((e: Error) => { if (e.name !== "AbortError") setState({ loading: false, error: e.message }); });
    }, 350);
    return () => { clearTimeout(t); ac.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
}

export function FilterBuilder({ value, onChange }: { value: FilterDraft; onChange: (d: FilterDraft) => void }) {
  const props = useApi<List<ContactProperty>>(propertiesApi.listPath());
  const topics = useApi<List<Topic>>(topicsApi.listPath());
  const filter = useMemo(() => toFilter(value), [value]);
  const preview = usePreview(filter);
  const setRule = (id: number, patch: Partial<RuleDraft>) => onChange({ ...value, rules: value.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  const setField = (id: number, field: FilterField) => setRule(id, { field, op: OPS[field][0]!, value: "", key: "" });
  const propOptions = (props.data?.data ?? []).map((p) => ({ value: p.key, label: p.key }));
  const topicOptions = (topics.data?.data ?? []).map((t) => ({ value: t.id, label: t.name }));
  const full = value.rules.length >= MAX_RULES;

  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2 text-[13px] text-fg-2 mb-2">
        <span>Match</span>
        <Segmented<"all" | "any"> label="Match rule" value={value.match} onChange={(match) => onChange({ ...value, match })} options={[{ id: "all", label: "All" }, { id: "any", label: "Any" }]} />
        <span>of these rules</span>
      </div>
      <ul className="divide-y divide-line border-y border-line" aria-label="Filter rules">
        {value.rules.map((r, i) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
            <Select aria-label={`Rule ${i + 1} field`} className="!w-[128px]" value={r.field} onChange={(v) => setField(r.id, v as FilterField)} options={FIELD_ORDER.map((f) => ({ value: f, label: FIELD_LABEL[f] }))} />
            {r.field === "property" && (
              propOptions.length
                ? <Select aria-label={`Rule ${i + 1} property`} className="!w-[132px]" value={r.key} onChange={(v) => setRule(r.id, { key: v })} options={[{ value: "", label: "Choose…", disabled: true }, ...propOptions]} />
                : <Input aria-label={`Rule ${i + 1} property key`} mono className="!w-[132px]" value={r.key} placeholder="plan" maxLength={50} onChange={(e) => setRule(r.id, { key: e.target.value.replace(/[^A-Za-z0-9_]/g, "") })} />
            )}
            <Select aria-label={`Rule ${i + 1} operator`} className="!w-[160px]" value={r.op} onChange={(v) => setRule(r.id, { op: v })} options={OPS[r.field].map((o) => ({ value: o, label: OP_LABEL[o] ?? o }))} />
            {!NO_VALUE.has(r.op) && (
              r.field === "status" ? (
                <Select aria-label={`Rule ${i + 1} value`} className="!w-[140px]" value={r.value} onChange={(v) => setRule(r.id, { value: v })} options={[{ value: "", label: "Choose…", disabled: true }, ...STATUSES]} />
              ) : r.field === "topic" ? (
                <Select aria-label={`Rule ${i + 1} topic`} className="!w-[180px]" value={r.value} onChange={(v) => setRule(r.id, { value: v })} options={[{ value: "", label: topics.loading ? "Loading…" : "Choose…", disabled: true }, ...topicOptions]} />
              ) : r.field === "created_at" ? (
                <Input aria-label={`Rule ${i + 1} date`} type="date" mono className="!w-[150px]" value={r.value} onChange={(e) => setRule(r.id, { value: e.target.value })} />
              ) : (
                <Input aria-label={`Rule ${i + 1} value`} className="min-w-[120px] flex-1" value={r.value} maxLength={200} placeholder={r.field === "email" ? "@example.com" : "Value"} onChange={(e) => setRule(r.id, { value: e.target.value })} />
              )
            )}
            <IconButton
              label="Remove rule" icon={<X size={14} />} className="ml-auto" size="sm"
              disabled={value.rules.length === 1} onClick={() => onChange({ ...value, rules: value.rules.filter((x) => x.id !== r.id) })}
            />
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-between gap-3 mt-2">
        <Button size="sm" variant="ghost" icon={<Plus size={13} />} disabled={full} onClick={() => onChange({ ...value, rules: [...value.rules, newRule()] })}>Add rule</Button>
        {full && <span className="text-[12px] text-faint"><Num>{MAX_RULES}</Num> rules is the limit.</span>}
      </div>
      <div className="mt-3 min-h-[38px]" aria-live="polite">
        {!filter ? (
          <p className="text-[12.5px] text-muted">Finish each rule to see how many contacts match.</p>
        ) : preview.error ? (
          <p className="text-[12.5px] text-danger">Couldn't count: {preview.error}</p>
        ) : !preview.data ? (
          <Skeleton h={14} w={220} />
        ) : (
          <div className={preview.loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
            <p className="text-[13px] text-fg">
              <Num>{fmtInt(preview.data.count)}</Num> {preview.data.count === 1 ? "contact matches" : "contacts match"}
              <span className="text-muted"> · <Num>{fmtInt(preview.data.subscribed_count)}</Num> can receive broadcasts</span>
            </p>
            {preview.data.sample.length > 0 ? (
              <p className="mono text-[12px] text-faint truncate">{preview.data.sample.join(", ")}{preview.data.count > preview.data.sample.length ? ", …" : ""}</p>
            ) : (
              <p className="text-[12px] text-faint">No one matches yet. Loosen a rule, or switch Match to Any.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** "email ends with @example.com and status is subscribed" for headers and tooltips. */
export function describeFilter(f: SegmentFilter): string {
  const bit = (r: FilterRule) => `${r.field === "property" ? r.key : FIELD_LABEL[r.field].toLowerCase()} ${OP_LABEL[r.op] ?? r.op}${NO_VALUE.has(r.op) ? "" : ` ${r.value}`}`;
  return f.rules.map(bit).join(f.match === "any" ? " or " : " and ");
}
