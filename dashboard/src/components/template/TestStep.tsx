import { useState } from "react";
import { Plus, X } from "@phosphor-icons/react";
import { Button, Field, Input, Segmented, Select, Textarea } from "../../ui";
import { RESERVED_VARIABLES } from "../audience/merge";

/* Template editor, step 3 (Test): variables and their defaults, the test values the preview uses, and the plain-text part. */

export interface Var { uid: string; key: string; type: "string" | "number"; fallback: string }
type Aux = "variables" | "test" | "text";

const uid = () => Math.random().toString(36).slice(2, 10);

export function TestStep({ vars, errors, undeclared, onVars, text, onText, testVals, onTestVals }: {
  vars: Var[]; errors: (string | null)[]; undeclared: string[]; onVars: (v: Var[]) => void;
  text: string; onText: (v: string) => void;
  testVals: Record<string, string>; onTestVals: (v: Record<string, string>) => void;
}) {
  const [aux, setAux] = useState<Aux>("variables");
  const [dataMode, setDataMode] = useState<"form" | "json">("form");
  const [json, setJson] = useState("");
  const [jsonErr, setJsonErr] = useState<string | null>(null);
  const patch = (u: string, p: Partial<Var>) => onVars(vars.map((x) => (x.uid === u ? { ...x, ...p } : x)));

  return (
    <div className="pt-4">
      <Segmented<Aux> label="Test step section" value={aux} onChange={setAux} options={[
        { id: "variables", label: "Variables" }, { id: "test", label: "Test data" }, { id: "text", label: "Plain text" },
      ]} />
      <div className="mt-4">
        {aux === "variables" && (
          <div className="grid gap-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12.5px] text-muted">Declare each variable with a default, used when a send leaves it out.</span>
              <Button size="sm" variant="ghost" icon={<Plus size={13} />} onClick={() => onVars([...vars, { uid: uid(), key: "", type: "string", fallback: "" }])}>Add variable</Button>
            </div>
            {vars.length > 0 ? (
              <div>
                <div className="hidden sm:grid grid-cols-[minmax(0,1.3fr)_104px_minmax(0,1fr)_28px] gap-2 text-[12px] text-muted pb-1">
                  <span>Key</span><span>Type</span><span>Default</span><span />
                </div>
                {vars.map((v, i) => (
                  <div key={v.uid} className="grid grid-cols-[minmax(0,1fr)_96px_28px] sm:grid-cols-[minmax(0,1.3fr)_104px_minmax(0,1fr)_28px] gap-2 items-start py-1">
                    <div className="min-w-0">
                      <Input aria-label="Variable key" mono value={v.key} invalid={!!errors[i]} placeholder="ORDER_ID" onChange={(e) => patch(v.uid, { key: e.target.value })} />
                      {errors[i] && <p className="field-error">{errors[i]}</p>}
                    </div>
                    <Select aria-label="Variable type" value={v.type} onChange={(val) => patch(v.uid, { type: val as Var["type"] })} options={[{ value: "string", label: "string" }, { value: "number", label: "number" }]} />
                    <Input aria-label="Default value" mono value={v.fallback} placeholder="default" className="col-span-2 sm:col-span-1 order-last sm:order-none" onChange={(e) => patch(v.uid, { fallback: e.target.value })} />
                    <button type="button" className="icon-btn mt-[2px]" aria-label={`Remove ${v.key || "variable"}`} onClick={() => onVars(vars.filter((x) => x.uid !== v.uid))}><X size={13} /></button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[13px] text-muted">No variables. Add one, then use it as <span className="mono text-fg-2">{"{{{KEY|fallback}}}"}</span>.</p>
            )}
            {undeclared.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                <span className="text-warn">Used but not declared:</span>
                {undeclared.map((k) => (
                  <button key={k} type="button" className="chip chip-warn mono hover:opacity-80 transition-opacity" onClick={() => onVars([...vars, { uid: uid(), key: k, type: "string", fallback: "" }])} title="Declare it">
                    {k} <Plus size={10} weight="bold" />
                  </button>
                ))}
              </div>
            )}
            <p className="text-[12px] text-faint">Reserved: <span className="mono">{RESERVED_VARIABLES.join(", ")}</span>. Contact data is always available as <span className="mono">{"{{{contact.first_name}}}"}</span>.</p>
          </div>
        )}
        {aux === "test" && (
          <div>
            <div className="flex items-center justify-between gap-3 mb-3">
              <span className="text-[12.5px] text-muted">Values used in the preview.</span>
              <Segmented label="Test data input" value={dataMode} onChange={(m) => {
                if (m === "json") { setJson(JSON.stringify(Object.fromEntries(vars.map((v) => [v.key, testVals[v.key] ?? ""])), null, 2)); setJsonErr(null); }
                setDataMode(m);
              }} options={[{ id: "form", label: "Form" }, { id: "json", label: "JSON" }]} />
            </div>
            {vars.length === 0 ? (
              <p className="text-[13px] text-muted">Declare variables to try values here. Contact tags preview as <span className="text-fg-2">Inès Okafor</span>.</p>
            ) : dataMode === "form" ? (
              <div className="grid gap-2">
                {vars.filter((v) => v.key).map((v) => (
                  <div key={v.uid} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-3">
                    <span className="mono text-[12.5px] text-fg-2 truncate">{v.key}</span>
                    <Input aria-label={`Test value for ${v.key}`} mono={v.type === "number"} value={testVals[v.key] ?? ""} placeholder={v.fallback || "empty"} onChange={(e) => onTestVals({ ...testVals, [v.key]: e.target.value })} />
                  </div>
                ))}
              </div>
            ) : (
              <Field error={jsonErr}>
                <Textarea mono value={json} invalid={!!jsonErr} className="!min-h-[120px] !text-[12.5px]"
                  onChange={(e) => {
                    setJson(e.target.value);
                    try {
                      const o = JSON.parse(e.target.value) as Record<string, unknown>;
                      if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("Use an object of KEY: value");
                      onTestVals(Object.fromEntries(Object.entries(o).map(([k, val]) => [k, val == null ? "" : String(val)])));
                      setJsonErr(null);
                    } catch (err) { setJsonErr((err as Error).message); }
                  }} />
              </Field>
            )}
          </div>
        )}
        {aux === "text" && (
          <Field label="Plain-text version" optional hint="Leave empty and Orangepost generates it from the HTML.">
            <Textarea mono value={text} onChange={(e) => onText(e.target.value)} className="!min-h-[96px] !text-[12.5px]" placeholder={"Hi {{{contact.first_name|there}}},\nYour order {{{ORDER_ID}}} has shipped."} />
          </Field>
        )}
      </div>
    </div>
  );
}
