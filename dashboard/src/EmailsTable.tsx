import type { ReactNode } from "react";
import type { Email } from "./api";
import { abs, parseTime, rel } from "./format";
import { DataTable, type Col, type DataTableProps } from "./Table";
import { StatusBadge, statusDef, TONE_COLOR } from "./ui";

/* Emails table (DESIGN_SPEC §5.2). Recipient in sans 13/500, subject muted, StatusBadge,
   opened (mono, hidden below xl) and sent (relative mono, absolute in the tooltip).
   Below lg the subject folds under the recipient; below md the status glyph folds in too. */

const asTime = (v?: string | null) => parseTime(v)?.getTime() ?? 0;

/** Tiny status glyph for folded rows (no label). */
function StatusGlyph({ status }: { status: string }) {
  const def = statusDef(status);
  const I = def.icon;
  return <I size={12} weight="bold" style={{ color: TONE_COLOR[def.tone] }} aria-label={def.label} />;
}

export const EMAIL_COLS: Col<Email>[] = [
  {
    id: "recipient", head: "Recipient", w: "minmax(0,1.3fr)", sortLabel: "Recipient", sort: (e) => (e.to[0] ?? "").toLowerCase(),
    cell: (e) => {
      const more = Math.max(0, (e.to?.length ?? 0) - 1);
      return (
        <div className="min-w-0 py-[6px]">
          <div className="flex items-center gap-2 min-w-0">
            <span className="md:hidden flex-none inline-flex"><StatusGlyph status={e.status} /></span>
            <span className="dt-primary truncate">{e.to?.[0] ?? "—"}</span>
            {more > 0 && <span className="mono text-[12px] text-faint flex-none">+{more}</span>}
          </div>
          <div className="lg:hidden dt-sub truncate mt-[2px]">{e.subject || <span className="text-faint">(no subject)</span>}</div>
        </div>
      );
    },
  },
  {
    id: "subject", head: "Subject", w: "minmax(0,2fr)", hideBelow: "lg",
    cell: (e) => <span className="block truncate text-[13px] text-muted">{e.subject || <span className="text-faint">(no subject)</span>}</span>,
  },
  { id: "status", head: "Status", w: "128px", hideBelow: "md", sortLabel: "Status", sort: (e) => e.status, cell: (e) => <StatusBadge status={e.status} /> },
  {
    id: "opened", head: "Opened", w: "72px", hideBelow: "xl", right: true, sortLabel: "Opened", sort: (e) => asTime(e.opened_at),
    cell: (e) => e.opened_at
      ? <time className="mono text-[12px] text-fg-2" title={abs(e.opened_at)}>{rel(e.opened_at).replace(" ago", "")}</time>
      : <span className="mono text-[12px] text-faint">—</span>,
  },
  {
    id: "sent", head: "Sent", w: "88px", right: true, sortLabel: "Sent", sort: (e) => asTime(e.sent_at ?? e.created_at), skeleton: 44,
    cell: (e) => {
      const v = e.status === "scheduled" ? e.scheduled_at ?? e.created_at : e.sent_at ?? e.created_at;
      return <time className="mono text-[12px] text-muted whitespace-nowrap" title={abs(v)} dateTime={v ?? undefined}>{rel(v)}</time>;
    },
  },
];

export interface EmailsTableProps extends Omit<DataTableProps<Email>, "rowKey" | "cols" | "columns"> {
  /** legacy: rendered as a filter row (prefer a <Toolbar/> above the table) */
  filter?: ReactNode;
  cols?: Col<Email>[];
}

export function EmailsTable({ cols = EMAIL_COLS, noun = "email", ...rest }: EmailsTableProps) {
  return (
    <DataTable<Email>
      rowKey={(e) => e.id}
      cols={cols}
      noun={noun}
      rowHref={(e) => `/emails/${e.id}`}
      rowLabel={(e) => `Open email to ${e.to?.[0] ?? ""}: ${e.subject ?? ""}`}
      {...rest}
    />
  );
}
