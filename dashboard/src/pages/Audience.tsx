import { useState } from "react";
import { Plus, UploadSimple } from "@phosphor-icons/react";
import { Button, PageHeader, Tabs, setQuery, useQueryParam } from "../ui";
import { AddContactModal } from "../components/audience/AddContactModal";
import { ContactsTable } from "../components/audience/ContactsTable";
import { PropertiesTab, SegmentDetail, SegmentsTab, TopicsTab, useTabCounts } from "../components/audience/AudienceTabs";
import { ApiButton, type ApiCall } from "../components/audience/shared";

/* #/audience (+ /segments, /topics, /properties, /segments/:id). DESIGN_SPEC §5.7. */

type Tab = "contacts" | "segments" | "topics" | "properties";
const TABS: Tab[] = ["contacts", "segments", "topics", "properties"];

const API: Record<Tab, ApiCall[]> = {
  contacts: [
    { method: "GET", path: "/contacts?limit=40", node: `const { data } = await resend.contacts.list();` },
    { method: "POST", path: "/contacts", body: { email: "ines@harbourline.co", first_name: "Inès", segments: [{ id: "<segment_id>" }] }, node: `await resend.contacts.create({ email: "ines@harbourline.co", firstName: "Inès" });` },
  ],
  segments: [
    { method: "GET", path: "/segments", node: `const { data } = await resend.segments.list();` },
    { method: "POST", path: "/segments", body: { name: "Waitlist" }, node: `await resend.segments.create({ name: "Waitlist" });` },
  ],
  topics: [
    { method: "GET", path: "/topics" },
    { method: "POST", path: "/topics", body: { name: "Product updates", default_subscription: "opt_out" } },
  ],
  properties: [
    { method: "GET", path: "/contact-properties" },
    { method: "POST", path: "/contact-properties", body: { key: "company", type: "string", fallback_value: "your team" } },
  ],
};

const PRIMARY: Record<Tab, string> = { contacts: "Add contact", segments: "New segment", topics: "New topic", properties: "New property" };

export default function Audience({ tab: tabProp, id }: { tab?: string; id?: string }) {
  const known = tabProp == null || TABS.includes(tabProp as Tab);
  const tab: Tab = known ? ((tabProp as Tab | undefined) ?? "contacts") : "contacts";
  const [newParam] = useQueryParam("new");
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState(0);
  const counts = useTabCounts();

  // An unknown tab (typo in the URL) is a not-found page, not a silent fall back to Contacts.
  if (!known) {
    return (
      <div className="pad pt-6">
        <h1 className="t-h1">Page not found</h1>
        <p className="text-[13px] text-muted mt-1">There is no <span className="mono text-fg-2">{tabProp}</span> tab in Audience.</p>
        <div className="mt-4"><Button to="/audience">Back to Audience</Button></div>
      </div>
    );
  }
  if (tab === "segments" && id) return <SegmentDetail id={id} />;

  const creating = newParam === "1";
  const doneCreating = () => setQuery({ new: null });
  const primary = () => (tab === "contacts" ? setAdding(true) : setQuery({ new: "1" }));

  return (
    <>
      <PageHeader
        title="Audience"
        sub="Contacts are global. Segments group them; topics are what they can opt out of."
        actions={
          <>
            <ApiButton title={`${PRIMARY[tab].replace(/^(Add|New) /, "").replace(/^\w/, (c) => c.toUpperCase())} API`} calls={API[tab]} />
            <Button icon={<UploadSimple size={14} />} to="/audience/import">Import CSV</Button>
            <Button variant="primary" icon={<Plus size={14} weight="bold" />} onClick={primary}>{PRIMARY[tab]}</Button>
          </>
        }
        tabs={
          <Tabs
            label="Audience views" value={tab}
            items={[
              { id: "contacts", label: "Contacts", to: "/audience", count: counts.contacts },
              { id: "segments", label: "Segments", to: "/audience/segments", count: counts.segments },
              { id: "topics", label: "Topics", to: "/audience/topics", count: counts.topics },
              { id: "properties", label: "Properties", to: "/audience/properties", count: counts.properties },
              { id: "suppressions", label: "Suppressions", to: "/suppressions" },
            ]}
          />
        }
      />
      {tab === "contacts" && <ContactsTable refreshKey={created} />}
      {tab === "segments" && <SegmentsTab creating={creating} onCreateDone={doneCreating} />}
      {tab === "topics" && <TopicsTab creating={creating} onCreateDone={doneCreating} />}
      {tab === "properties" && <PropertiesTab creating={creating} onCreateDone={doneCreating} />}
      <AddContactModal open={adding} onClose={() => setAdding(false)} onCreated={(cid) => { setCreated((n) => n + 1); setQuery({ drawer: `contact:${cid}` }); }} />
    </>
  );
}

