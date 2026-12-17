import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { ApiError } from "../errors";
import { editorJsonColumn, editorJsonOut } from "../lib/editor-json";
import { findUnknownMergeTags, parseMergeTags, renderMergeTags, type MergeVars, type PropertyValue } from "../lib/merge";
import { listPage, mapPage, parseListParams } from "../lib/paginate";
import { json, now } from "../lib/util";

// Templates (FEATURE_PLAN §5.3, Resend shapes). Mounted at /templates (full access).
// The `templates` row is the editable draft; `template_versions` keeps history, and exactly one version
// (`templates.current_version_id`, `published = 1`) is what `template: {id, variables}` sends.
export const templates = new Hono<AppEnv>();

type VarType = "string" | "number";
export interface TemplateVariable {
  id: string;
  key: string;
  type: VarType;
  fallback_value: string | number | null;
  created_at: string;
  updated_at: string;
}

interface TemplateRow {
  id: string;
  name: string;
  subject: string; // NOT NULL in 0002: "" means none
  html: string | null;
  text: string | null;
  created_at: string;
  updated_at: string;
  alias: string | null;
  from_addr: string | null;
  reply_to: string | null;
  variables: string | null;
  status: "draft" | "published";
  published_at: string | null;
  current_version_id: string | null;
  has_unpublished: number;
  /** Visual editor document (JSON string). Migration 0009. */
  editor_json?: string | null;
}

interface VersionRow {
  id: string;
  template_id: string;
  version: number;
  subject: string | null;
  from_addr: string | null;
  reply_to: string | null;
  html: string;
  text: string | null;
  variables: string | null;
  published: number;
  created_at: string;
  editor_json?: string | null;
}

const RESERVED_VARS = new Set(["first_name", "last_name", "email", "unsubscribe_url", "resend_unsubscribe_url", "contact", "this"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Autosaves within this window update the latest unpublished version instead of adding one per keystroke. */
const VERSION_COALESCE_MS = 10 * 60_000;

const variableInput = z.object({
  key: z.string().regex(/^[A-Za-z0-9_]{1,50}$/, "variable keys use letters, digits and _ (max 50)"),
  type: z.enum(["string", "number"]),
  fallback_value: z.union([z.string().max(2000), z.number(), z.null()]).optional(),
});
const addressList = z.union([z.string().min(3), z.array(z.string().min(3)).max(50)]);

const fields = {
  name: z.string().trim().min(1, "name is required").max(255),
  html: z.string().min(1, "html is required"),
  alias: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{1,100}$/, "alias uses letters, digits, '.', '_' and '-' (max 100)")
    .refine((a) => !UUID_RE.test(a), "alias cannot look like an id")
    .nullable()
    .optional(),
  from: z.string().trim().min(3).max(320).nullable().optional(),
  subject: z.string().max(998).nullable().optional(),
  reply_to: addressList.nullable().optional(),
  replyTo: addressList.nullable().optional(),
  text: z.string().nullable().optional(),
  variables: z.array(variableInput).max(50, "a template has at most 50 variables").optional(),
  /** [ext] Visual editor document: {version: 1, ...} or null. Validated by editorJsonColumn. */
  editor_json: z.unknown().optional(),
};
const createSchema = z.object(fields);
const patchSchema = z.object({ ...fields, name: fields.name.optional(), html: fields.html.optional() });
type CreateInput = z.infer<typeof createSchema>;
type PatchInput = z.infer<typeof patchSchema>;

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) {
    const issue = r.error.issues[0]!;
    const path = issue.path.join(".");
    throw new ApiError(422, "validation_error", path ? `${path}: ${issue.message}` : issue.message);
  }
  return r.data;
}

/** Validate keys (unique, not reserved) and fallbacks (typed), keeping ids/created_at of keys that already existed. */
function buildVariables(input: z.infer<typeof variableInput>[], previous: TemplateVariable[], ts: string): TemplateVariable[] {
  const seen = new Set<string>();
  const prev = new Map(previous.map((v) => [v.key, v]));
  return input.map((v) => {
    if (RESERVED_VARS.has(v.key.toLowerCase())) throw new ApiError(422, "validation_error", `variables: "${v.key}" is a reserved name`);
    if (seen.has(v.key)) throw new ApiError(422, "validation_error", `variables: "${v.key}" is defined twice`);
    seen.add(v.key);
    let fallback: string | number | null = v.fallback_value ?? null;
    if (fallback !== null && v.type === "number") {
      const n = typeof fallback === "number" ? fallback : Number(fallback);
      if (!Number.isFinite(n) || (typeof fallback === "string" && fallback.trim() === ""))
        throw new ApiError(422, "validation_error", `variables: fallback_value of "${v.key}" must be a number`);
      fallback = n;
    }
    if (fallback !== null && v.type === "string") fallback = String(fallback);
    const old = prev.get(v.key);
    const unchanged = old && old.type === v.type && old.fallback_value === fallback;
    return {
      id: old?.id ?? crypto.randomUUID(),
      key: v.key,
      type: v.type,
      fallback_value: fallback,
      created_at: old?.created_at ?? ts,
      updated_at: unchanged ? old.updated_at : ts,
    };
  });
}

const replyToJson = (v: string | string[] | null | undefined): string | null =>
  v == null ? null : JSON.stringify(Array.isArray(v) ? v : [v]);

const variablesOf = (raw: string | null) => json<TemplateVariable[]>(raw, []);

function serializeListItem(t: Pick<TemplateRow, "id" | "name" | "status" | "published_at" | "created_at" | "updated_at" | "alias" | "has_unpublished" | "subject">) {
  return {
    object: "template" as const,
    id: t.id,
    name: t.name,
    status: t.status,
    published_at: t.published_at,
    created_at: t.created_at,
    updated_at: t.updated_at,
    alias: t.alias,
    // [ext] for the dashboard list
    subject: t.subject || null,
    has_unpublished_versions: !!t.has_unpublished,
  };
}

function serializeTemplate(t: TemplateRow) {
  return {
    ...serializeListItem(t),
    current_version_id: t.current_version_id,
    from: t.from_addr,
    subject: t.subject || null,
    reply_to: json<string[] | null>(t.reply_to, null),
    html: t.html ?? "",
    text: t.text,
    variables: variablesOf(t.variables),
    has_unpublished_versions: !!t.has_unpublished,
    editor_json: editorJsonOut(t.editor_json), // [ext]
  };
}

async function findTemplate(env: Env, idOrAlias: string): Promise<TemplateRow> {
  const t = await env.DB.prepare("SELECT * FROM templates WHERE id = ? OR alias = ? LIMIT 1").bind(idOrAlias, idOrAlias).first<TemplateRow>();
  if (!t) throw new ApiError(404, "not_found", "Template not found");
  return t;
}

async function assertAliasFree(env: Env, alias: string | null | undefined, selfId?: string) {
  if (!alias) return;
  const other = await env.DB.prepare("SELECT id FROM templates WHERE alias = ? AND id <> ?").bind(alias, selfId ?? "").first<{ id: string }>();
  if (other) throw new ApiError(422, "invalid_parameter", `alias "${alias}" is already used by another template`);
}

/** Snapshot the draft into template_versions (coalescing rapid autosaves into the latest unpublished version). */
async function writeVersion(env: Env, t: TemplateRow, opts: { forceNew?: boolean; published?: boolean } = {}): Promise<VersionRow> {
  const ts = now();
  const latest = await env.DB.prepare("SELECT * FROM template_versions WHERE template_id = ? ORDER BY version DESC LIMIT 1").bind(t.id).first<VersionRow>();
  const content = [t.subject || null, t.from_addr, t.reply_to, t.html ?? "", t.text, t.variables, t.editor_json ?? null] as const;
  const reuse = latest && !latest.published && !opts.forceNew && (opts.published || Date.now() - Date.parse(latest.created_at) < VERSION_COALESCE_MS);
  if (latest && reuse) {
    await env.DB.prepare(
      "UPDATE template_versions SET subject = ?, from_addr = ?, reply_to = ?, html = ?, text = ?, variables = ?, editor_json = ?, published = ? WHERE id = ?",
    )
      .bind(...content, opts.published ? 1 : 0, latest.id)
      .run();
    return {
      ...latest,
      subject: content[0],
      from_addr: content[1],
      reply_to: content[2],
      html: content[3],
      text: content[4],
      variables: content[5],
      editor_json: content[6],
      published: opts.published ? 1 : 0,
    };
  }
  const row: VersionRow = {
    id: crypto.randomUUID(),
    template_id: t.id,
    version: (latest?.version ?? 0) + 1,
    subject: content[0],
    from_addr: content[1],
    reply_to: content[2],
    html: content[3],
    text: content[4],
    variables: content[5],
    editor_json: content[6],
    published: opts.published ? 1 : 0,
    created_at: ts,
  };
  await env.DB.prepare(
    "INSERT INTO template_versions (id, template_id, version, subject, from_addr, reply_to, html, text, variables, editor_json, published, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(row.id, row.template_id, row.version, row.subject, row.from_addr, row.reply_to, row.html, row.text, row.variables, row.editor_json, row.published, row.created_at)
    .run();
  return row;
}

/** `editorJson` (an already-stored column value) overrides `input.editor_json`; duplicate uses it to skip re-validation. */
async function insertTemplate(env: Env, input: CreateInput, ts: string, editorJson?: string | null): Promise<TemplateRow> {
  await assertAliasFree(env, input.alias);
  const editor = editorJson !== undefined ? editorJson : input.editor_json !== undefined ? editorJsonColumn(input.editor_json) : null;
  const row: TemplateRow = {
    id: crypto.randomUUID(),
    name: input.name,
    subject: input.subject ?? "",
    html: input.html,
    text: input.text ?? null,
    created_at: ts,
    updated_at: ts,
    alias: input.alias ?? null,
    from_addr: input.from ?? null,
    reply_to: replyToJson(input.reply_to ?? input.replyTo),
    variables: JSON.stringify(buildVariables(input.variables ?? [], [], ts)),
    status: "draft",
    published_at: null,
    current_version_id: null,
    has_unpublished: 1,
    editor_json: editor,
  };
  await env.DB.prepare(
    `INSERT INTO templates (id, name, subject, html, text, created_at, updated_at, alias, from_addr, reply_to, variables, editor_json, status, published_at, current_version_id, has_unpublished)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', NULL, NULL, 1)`,
  )
    .bind(row.id, row.name, row.subject, row.html, row.text, ts, ts, row.alias, row.from_addr, row.reply_to, row.variables, row.editor_json)
    .run();
  await writeVersion(env, row, { forceNew: true });
  return row;
}

templates.post("/", async (c) => {
  const input = parse(createSchema, await c.req.json().catch(() => null));
  const row = await insertTemplate(c.env, input, now());
  return c.json({ object: "template", id: row.id }, 201);
});

templates.get("/", async (c) => {
  const params = parseListParams((k) => c.req.query(k));
  const where: string[] = [];
  const args: unknown[] = [];
  const status = c.req.query("status");
  if (status === "draft" || status === "published") {
    where.push("status = ?");
    args.push(status);
  }
  const q = c.req.query("q")?.trim();
  if (q) {
    where.push("(name LIKE ? OR alias LIKE ?)");
    args.push(`%${q}%`, `%${q}%`);
  }
  const page = await listPage<TemplateRow>(c.env.DB, "templates", {
    ...params,
    where,
    args,
    defaultLimit: 20,
    select: "id, name, status, published_at, created_at, updated_at, alias, has_unpublished, subject",
  });
  return c.json(mapPage(page, serializeListItem));
});

templates.get("/:id", async (c) => c.json(serializeTemplate(await findTemplate(c.env, c.req.param("id")))));

templates.patch("/:id", async (c) => {
  const t = await findTemplate(c.env, c.req.param("id"));
  const input: PatchInput = parse(patchSchema, await c.req.json().catch(() => null));
  if (input.alias !== undefined) await assertAliasFree(c.env, input.alias, t.id);
  const ts = now();
  const next: TemplateRow = {
    ...t,
    name: input.name ?? t.name,
    html: input.html ?? t.html,
    subject: input.subject !== undefined ? (input.subject ?? "") : t.subject,
    text: input.text !== undefined ? input.text : t.text,
    alias: input.alias !== undefined ? input.alias : t.alias,
    from_addr: input.from !== undefined ? input.from : t.from_addr,
    reply_to: input.reply_to !== undefined || input.replyTo !== undefined ? replyToJson(input.reply_to ?? input.replyTo) : t.reply_to,
    variables: input.variables !== undefined ? JSON.stringify(buildVariables(input.variables, variablesOf(t.variables), ts)) : t.variables,
    // html without editor_json is a hand edit (any Resend-compatible client): detach the now-stale visual doc.
    editor_json: input.editor_json !== undefined ? editorJsonColumn(input.editor_json) : input.html !== undefined ? null : (t.editor_json ?? null),
    updated_at: ts,
  };
  const contentChanged =
    next.html !== t.html || next.subject !== t.subject || next.text !== t.text || next.from_addr !== t.from_addr || next.reply_to !== t.reply_to || next.variables !== t.variables;
  // editor_json alone never marks the template unpublished: what sends is html. It rides along with every version write.
  next.has_unpublished = contentChanged ? 1 : t.has_unpublished;
  await c.env.DB.prepare(
    "UPDATE templates SET name = ?, html = ?, subject = ?, text = ?, alias = ?, from_addr = ?, reply_to = ?, variables = ?, editor_json = ?, has_unpublished = ?, updated_at = ? WHERE id = ?",
  )
    .bind(next.name, next.html, next.subject, next.text, next.alias, next.from_addr, next.reply_to, next.variables, next.editor_json, next.has_unpublished, ts, t.id)
    .run();
  if (contentChanged) await writeVersion(c.env, next);
  return c.json({ object: "template", id: t.id });
});

templates.post("/:id/publish", async (c) => {
  const t = await findTemplate(c.env, c.req.param("id"));
  if (!t.html?.trim()) throw new ApiError(422, "validation_error", "html is required before publishing");
  const declared = variablesOf(t.variables).map((v) => v.key);
  const unknown = findUnknownMergeTags(`${t.subject}\n${t.html}\n${t.text ?? ""}`, { vars: declared });
  if (unknown.length)
    throw new ApiError(422, "validation_error", `Undefined variables: ${unknown.join(", ")}. Declare them under variables or give each tag a fallback.`);
  if (!t.has_unpublished && t.current_version_id && t.status === "published") return c.json({ object: "template", id: t.id });

  const version = await writeVersion(c.env, t, { published: true });
  const ts = now();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE template_versions SET published = 0 WHERE template_id = ? AND id <> ?").bind(t.id, version.id),
    c.env.DB.prepare("UPDATE templates SET status = 'published', published_at = ?, current_version_id = ?, has_unpublished = 0, updated_at = ? WHERE id = ?").bind(ts, version.id, ts, t.id),
  ]);
  return c.json({ object: "template", id: t.id });
});

templates.post("/:id/duplicate", async (c) => {
  const t = await findTemplate(c.env, c.req.param("id"));
  const ts = now();
  const copy = await insertTemplate(
    c.env,
    {
      name: `${t.name} (copy)`.slice(0, 255),
      html: t.html || " ",
      subject: t.subject || null,
      text: t.text,
      from: t.from_addr,
      reply_to: json<string[] | null>(t.reply_to, null),
      variables: variablesOf(t.variables).map(({ key, type, fallback_value }) => ({ key, type, fallback_value })),
    },
    ts,
    t.editor_json ?? null,
  );
  return c.json({ object: "template", id: copy.id }, 201);
});

templates.delete("/:id", async (c) => {
  const t = await findTemplate(c.env, c.req.param("id"));
  let usedBy: { id: string; name: string | null; status: string }[] = [];
  try {
    usedBy = (
      await c.env.DB.prepare("SELECT id, name, status FROM broadcasts WHERE template_id = ? AND status IN ('draft', 'scheduled') LIMIT 20")
        .bind(t.id)
        .all<{ id: string; name: string | null; status: string }>()
    ).results;
  } catch {
    usedBy = []; // broadcasts.template_id not migrated yet
  }
  if (usedBy.length) {
    return c.json(
      {
        statusCode: 409,
        name: "resource_in_use",
        message: `This template is used by ${usedBy.length} draft or scheduled broadcast${usedBy.length === 1 ? "" : "s"}.`,
        used_by: usedBy.map((b) => ({ object: "broadcast", id: b.id, name: b.name, status: b.status })),
      },
      409,
    );
  }
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM template_versions WHERE template_id = ?").bind(t.id),
    c.env.DB.prepare("DELETE FROM templates WHERE id = ?").bind(t.id),
  ]);
  return c.json({ object: "template", id: t.id, deleted: true });
});

// ---- [ext] version history -------------------------------------------------------------------

const serializeVersion = (v: VersionRow, currentId: string | null) => ({
  object: "template_version" as const,
  id: v.id,
  version: v.version,
  published: !!v.published,
  current: v.id === currentId,
  subject: v.subject,
  created_at: v.created_at,
});

templates.get("/:id/versions", async (c) => {
  const t = await findTemplate(c.env, c.req.param("id"));
  const { results } = await c.env.DB.prepare(
    "SELECT id, template_id, version, subject, published, created_at FROM template_versions WHERE template_id = ? ORDER BY version DESC LIMIT 200",
  )
    .bind(t.id)
    .all<VersionRow>();
  return c.json({ object: "list", has_more: false, data: results.map((v) => serializeVersion(v, t.current_version_id)) });
});

templates.get("/:id/versions/:vid", async (c) => {
  const t = await findTemplate(c.env, c.req.param("id"));
  const v = await c.env.DB.prepare("SELECT * FROM template_versions WHERE template_id = ? AND id = ?").bind(t.id, c.req.param("vid")).first<VersionRow>();
  if (!v) throw new ApiError(404, "not_found", "Version not found");
  return c.json({
    ...serializeVersion(v, t.current_version_id),
    from: v.from_addr,
    reply_to: json<string[] | null>(v.reply_to, null),
    html: v.html,
    text: v.text,
    variables: variablesOf(v.variables),
    editor_json: editorJsonOut(v.editor_json), // [ext]
  });
});

/** Restoring copies the version into the draft and records it as a new (unpublished) version. */
templates.post("/:id/versions/:vid/restore", async (c) => {
  const t = await findTemplate(c.env, c.req.param("id"));
  const v = await c.env.DB.prepare("SELECT * FROM template_versions WHERE template_id = ? AND id = ?").bind(t.id, c.req.param("vid")).first<VersionRow>();
  if (!v) throw new ApiError(404, "not_found", "Version not found");
  const ts = now();
  const next: TemplateRow = {
    ...t,
    subject: v.subject ?? "",
    from_addr: v.from_addr,
    reply_to: v.reply_to,
    html: v.html,
    text: v.text,
    variables: v.variables,
    editor_json: v.editor_json ?? null,
    has_unpublished: 1,
    updated_at: ts,
  };
  await c.env.DB.prepare(
    "UPDATE templates SET subject = ?, from_addr = ?, reply_to = ?, html = ?, text = ?, variables = ?, editor_json = ?, has_unpublished = 1, updated_at = ? WHERE id = ?",
  )
    .bind(next.subject, next.from_addr, next.reply_to, next.html, next.text, next.variables, next.editor_json, ts, t.id)
    .run();
  const version = await writeVersion(c.env, next, { forceNew: true });
  return c.json({ object: "template", id: t.id, version_id: version.id });
});

/** [ext] Render the draft (default) or the published version with test variables. Non-strict: reports `missing`. */
templates.post("/:id/preview", async (c) => {
  const t = await findTemplate(c.env, c.req.param("id"));
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { variables?: Record<string, unknown>; version?: string };
  let content: PublishedTemplate;
  if (body.version === "published") content = await resolveTemplateForSend(c.env, t.id);
  else
    content = {
      id: t.id,
      version_id: null,
      name: t.name,
      subject: t.subject || null,
      from: t.from_addr,
      reply_to: json<string[] | null>(t.reply_to, null),
      html: t.html ?? "",
      text: t.text,
      variables: variablesOf(t.variables),
    };
  const values = checkVariableValues(content.variables, body.variables ?? {});
  const tvars = templateVars(content.variables, values);
  const missing = content.variables
    .filter((v) => tvars[v.key] === undefined && parseMergeTags(`${content.subject ?? ""}${content.html}${content.text ?? ""}`).some((m) => m.key === v.key && m.fallback === null))
    .map((v) => v.key);
  const base: MergeVars = { email: "preview@example.com", unsubscribe_url: "#unsubscribe-preview" };
  return c.json({
    object: "template_preview",
    subject: renderMergeTags(content.subject ?? "", base, { vars: tvars }),
    html: renderMergeTags(content.html, base, { vars: tvars, html: true }),
    text: content.text ? renderMergeTags(content.text, base, { vars: tvars }) : null,
    missing,
  });
});

// ---- helpers for sending with `template: {id, variables}` (B-engine: lib/send.ts) ---------------

export interface PublishedTemplate {
  id: string;
  version_id: string | null;
  name: string;
  subject: string | null;
  from: string | null;
  reply_to: string[] | null;
  html: string;
  text: string | null;
  variables: TemplateVariable[];
}

/** The published version of a template by id or alias. 404 if missing, 422 if it was never published. */
export async function resolveTemplateForSend(env: Env, idOrAlias: string): Promise<PublishedTemplate> {
  const t = await env.DB.prepare("SELECT id, name, current_version_id FROM templates WHERE id = ? OR alias = ? LIMIT 1")
    .bind(idOrAlias, idOrAlias)
    .first<Pick<TemplateRow, "id" | "name" | "current_version_id">>();
  if (!t) throw new ApiError(404, "not_found", `Template "${idOrAlias}" not found`);
  if (!t.current_version_id) throw new ApiError(422, "validation_error", `Template "${idOrAlias}" has no published version. Publish it first.`);
  const v = await env.DB.prepare("SELECT * FROM template_versions WHERE id = ?").bind(t.current_version_id).first<VersionRow>();
  if (!v) throw new ApiError(422, "validation_error", `Template "${idOrAlias}" has no published version. Publish it first.`);
  return {
    id: t.id,
    version_id: v.id,
    name: t.name,
    subject: v.subject || null,
    from: v.from_addr,
    reply_to: json<string[] | null>(v.reply_to, null),
    html: v.html,
    text: v.text,
    variables: variablesOf(v.variables),
  };
}

/** Validate provided values against declared types (string ≤ 2000 chars, number). Unknown keys are ignored. */
export function checkVariableValues(declared: TemplateVariable[], values: Record<string, unknown>): Record<string, PropertyValue> {
  const out: Record<string, PropertyValue> = {};
  for (const v of declared) {
    const raw = values[v.key];
    if (raw === undefined || raw === null) continue;
    if (v.type === "number") {
      const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
      if (!Number.isFinite(n)) throw new ApiError(422, "validation_error", `template.variables.${v.key} must be a number`);
      out[v.key] = n;
    } else {
      if (typeof raw !== "string" && typeof raw !== "number") throw new ApiError(422, "validation_error", `template.variables.${v.key} must be a string`);
      const s = String(raw);
      if (s.length > 2000) throw new ApiError(422, "validation_error", `template.variables.${v.key} is longer than 2000 characters`);
      out[v.key] = s;
    }
  }
  return out;
}

/** Declared variables → render map: the value, else the fallback, else undefined (strict rendering then throws). */
function templateVars(declared: TemplateVariable[], values: Record<string, PropertyValue>): Record<string, PropertyValue> {
  const out: Record<string, PropertyValue> = {};
  for (const v of declared) out[v.key] = values[v.key] ?? v.fallback_value ?? undefined;
  return out;
}

/**
 * Render a published template for one send. A declared variable with no value, no fallback_value and no
 * inline `|fallback` throws `422 validation_error` (Resend: the email is not sent). `merge` supplies reserved
 * names (`{{{EMAIL}}}`, `{{{RESEND_UNSUBSCRIBE_URL}}}`, contact fields for broadcasts).
 */
export function renderTemplate(
  tpl: PublishedTemplate,
  values: Record<string, unknown>,
  merge: MergeVars = { email: "", unsubscribe_url: "" },
): { subject: string | null; html: string; text: string | null } {
  const tvars = templateVars(tpl.variables, checkVariableValues(tpl.variables, values));
  return {
    subject: tpl.subject ? renderMergeTags(tpl.subject, merge, { vars: tvars, strict: true }) : null,
    html: renderMergeTags(tpl.html, merge, { vars: tvars, strict: true, html: true }),
    text: tpl.text ? renderMergeTags(tpl.text, merge, { vars: tvars, strict: true }) : null,
  };
}
