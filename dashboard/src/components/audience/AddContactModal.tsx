import { useEffect, useState } from "react";
import { Button, Chip, Combobox, Field, Input, Modal, Toggle, useAction } from "../../ui";
import { contactsApi, propertiesApi, segmentsApi, useApi, type ContactInput, type ContactProperty, type List, type PropertyValue, type Segment } from "../../api";
import { looksLikeEmail } from "./shared";

/** Add contact: email, first/last name, segments, subscribed toggle, then one field per contact property. */
export function AddContactModal({ open, onClose, onCreated, segmentId }: { open: boolean; onClose: () => void; onCreated: (id: string) => void; segmentId?: string }) {
  const segs = useApi<List<Segment>>(open ? segmentsApi.listPath() : null);
  const props = useApi<List<ContactProperty>>(open ? propertiesApi.listPath() : null);
  const [email, setEmail] = useState("");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [subscribed, setSubscribed] = useState(true);
  const [segments, setSegments] = useState<string[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!open) return;
    setEmail(""); setFirst(""); setLast(""); setSubscribed(true); setValues({}); setTouched(false);
    setSegments(segmentId ? [segmentId] : []);
  }, [open, segmentId]);

  const create = useAction((body: ContactInput) => contactsApi.create(body), {
    success: "Contact added",
    toastOnError: false,
    onSuccess: (r) => { onCreated(r.id); onClose(); },
  });

  const emailErr = touched && !looksLikeEmail(email) ? "Enter a valid email address." : create.field === "email" ? create.error : null;
  const propList = props.data?.data ?? [];
  const propErr = (p: ContactProperty) => (p.type === "number" && values[p.key] && !Number.isFinite(Number(values[p.key])) ? "Must be a number." : null);
  const invalid = !looksLikeEmail(email) || propList.some((p) => propErr(p));

  const submit = () => {
    setTouched(true);
    if (invalid || create.busy) return;
    const properties: Record<string, PropertyValue> = {};
    for (const p of propList) {
      const v = values[p.key]?.trim();
      if (v) properties[p.key] = p.type === "number" ? Number(v) : v;
    }
    void create.run({
      email: email.trim(),
      first_name: first.trim() || null,
      last_name: last.trim() || null,
      unsubscribed: !subscribed,
      ...(segments.length ? { segments: segments.map((id) => ({ id })) } : {}),
      ...(Object.keys(properties).length ? { properties } : {}),
    });
  };

  const segOptions = (segs.data?.data ?? []).filter((s) => !segments.includes(s.id)).map((s) => ({ value: s.id, label: s.name, meta: s.contacts_count != null ? s.contacts_count.toLocaleString("en-US") : undefined }));
  const segName = (id: string) => segs.data?.data.find((s) => s.id === id)?.name ?? id;

  return (
    <Modal
      open={open} onClose={onClose} title="Add contact" sub="Contacts are global. Adding an existing email updates it and never resubscribes it."
      footer={<><Button variant="ghost" kbd="Esc" onClick={onClose}>Cancel</Button><Button variant="primary" kbd="⌘↵" busy={create.busy} disabled={invalid} onClick={submit}>Add contact</Button></>}
    >
      <form
        className="grid gap-4"
        onSubmit={(e) => { e.preventDefault(); submit(); }}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } }}
      >
        <Field label="Email" htmlFor="ac-email" error={emailErr}>
          <Input id="ac-email" type="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} onBlur={() => email && setTouched(true)} placeholder="ines@harbourline.co" invalid={!!emailErr} />
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="First name" htmlFor="ac-first" optional><Input id="ac-first" value={first} onChange={(e) => setFirst(e.target.value)} placeholder="Inès" /></Field>
          <Field label="Last name" htmlFor="ac-last" optional><Input id="ac-last" value={last} onChange={(e) => setLast(e.target.value)} placeholder="Okafor" /></Field>
        </div>
        <Field label="Segments" optional hint={segments.length ? undefined : "Without a segment, a broadcast can't target this contact."}>
          <div className="flex flex-wrap items-center gap-1">
            {segments.map((id) => <Chip key={id} onRemove={() => setSegments(segments.filter((x) => x !== id))}>{segName(id)}</Chip>)}
            <Combobox
              label="Add to segment" placeholder={segs.loading ? "Loading segments…" : segOptions.length ? "Add to segment…" : "No more segments"}
              value={null} options={segOptions} onChange={(v) => setSegments([...segments, v])} disabled={!segOptions.length} width={300}
            />
          </div>
        </Field>
        <div className="flex items-center justify-between gap-4 py-1">
          <div>
            <div className="text-[13px] text-fg">Subscribed to broadcasts</div>
            <div className="text-[12px] text-muted">Off adds them as unsubscribed. Transactional email still sends.</div>
          </div>
          <Toggle checked={subscribed} onChange={setSubscribed} label="Subscribed" />
        </div>
        {propList.length > 0 && (
          <div className="grid gap-3 pt-3 border-t border-line">
            <div className="eyebrow">Properties</div>
            {propList.map((p) => (
              <Field key={p.id} label={<span className="mono">{p.key}</span>} htmlFor={`ac-p-${p.key}`} aside={p.type} error={touched ? propErr(p) : null}>
                <Input
                  id={`ac-p-${p.key}`} mono={p.type === "number"} inputMode={p.type === "number" ? "decimal" : undefined}
                  value={values[p.key] ?? ""} onChange={(e) => setValues({ ...values, [p.key]: e.target.value })}
                  placeholder={p.fallback_value != null ? `fallback: ${p.fallback_value}` : ""}
                />
              </Field>
            ))}
          </div>
        )}
        {create.error && create.field !== "email" && <p className="field-error">{create.error}</p>}
      </form>
    </Modal>
  );
}
