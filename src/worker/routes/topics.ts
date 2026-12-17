import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import { emitWebhook } from "../lib/events";
import { listPage, mapPage, parseListParams } from "../lib/paginate";
import { now } from "../lib/util";
import { parseJson } from "./contacts";

// Mounted at /topics (full access). FEATURE_PLAN §5.1 (P1). `default_subscription` is immutable.
export const topics = new Hono<AppEnv>();

interface TopicRow {
  id: string;
  name: string;
  description: string | null;
  default_subscription: "opt_in" | "opt_out";
  visibility: "public" | "private";
  created_at: string;
  subscribers?: number;
}

// [ext] subscribers = contacts that would receive a broadcast scoped to this topic.
const SELECT = `t.*, CASE t.default_subscription
    WHEN 'opt_in' THEN (SELECT COUNT(*) FROM contacts c WHERE c.unsubscribed = 0)
      - (SELECT COUNT(*) FROM contact_topics ct JOIN contacts c ON c.id = ct.contact_id WHERE ct.topic_id = t.id AND ct.subscription = 'opt_out' AND c.unsubscribed = 0)
    ELSE (SELECT COUNT(*) FROM contact_topics ct JOIN contacts c ON c.id = ct.contact_id WHERE ct.topic_id = t.id AND ct.subscription = 'opt_in' AND c.unsubscribed = 0)
  END AS subscribers`;

const serialize = (t: TopicRow) => ({
  object: "topic",
  id: t.id,
  name: t.name,
  description: t.description,
  default_subscription: t.default_subscription,
  visibility: t.visibility,
  created_at: t.created_at,
  subscribers: t.subscribers ?? 0, // [ext]
});

const createSchema = z.object({
  name: z.string().trim().min(1).max(50),
  default_subscription: z.enum(["opt_in", "opt_out"]),
  description: z.string().max(200).nullable().optional(),
  visibility: z.enum(["public", "private"]).optional(),
});
const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(50).optional(),
    description: z.string().max(200).nullable().optional(),
    visibility: z.enum(["public", "private"]).optional(),
    default_subscription: z.unknown().optional(),
  })
  .refine((b) => b.default_subscription === undefined, "`default_subscription` cannot be changed after the topic is created");

/** `topic.*` webhook data (Resend topic object without the [ext] subscriber count). */
const webhookData = (t: TopicRow) => ({
  id: t.id,
  name: t.name,
  description: t.description,
  default_subscription: t.default_subscription,
  visibility: t.visibility,
  created_at: t.created_at,
});

async function requireTopic(db: D1Database, id: string): Promise<TopicRow> {
  const row = await db.prepare(`SELECT ${SELECT} FROM topics t WHERE t.id = ?`).bind(id).first<TopicRow>();
  if (!row) throw new ApiError(404, "not_found", "Topic not found");
  return row;
}

topics.post("/", async (c) => {
  const body = await parseJson(c, createSchema);
  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO topics (id, name, description, default_subscription, visibility, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, body.name, body.description ?? null, body.default_subscription, body.visibility ?? "private", now())
    .run();
  await emitWebhook(c.env, "topic.created", webhookData(await requireTopic(c.env.DB, id)));
  return c.json({ object: "topic", id }, 201);
});

topics.get("/", async (c) => {
  const page = await listPage<TopicRow>(c.env.DB, "topics", {
    ...parseListParams((k) => c.req.query(k)),
    from: "topics t",
    alias: "t",
    select: SELECT,
  });
  return c.json(mapPage(page, serialize));
});

topics.get("/:id", async (c) => c.json(serialize(await requireTopic(c.env.DB, c.req.param("id")))));

topics.patch("/:id", async (c) => {
  const t = await requireTopic(c.env.DB, c.req.param("id"));
  const body = await parseJson(c, patchSchema);
  await c.env.DB.prepare("UPDATE topics SET name = ?, description = ?, visibility = ? WHERE id = ?")
    .bind(body.name ?? t.name, body.description === undefined ? t.description : body.description, body.visibility ?? t.visibility, t.id)
    .run();
  await emitWebhook(c.env, "topic.updated", webhookData(await requireTopic(c.env.DB, t.id)));
  return c.json({ object: "topic", id: t.id });
});

topics.delete("/:id", async (c) => {
  const t = await requireTopic(c.env.DB, c.req.param("id"));
  const busy = await c.env.DB.prepare("SELECT name, status FROM broadcasts WHERE topic_id = ? AND status IN ('scheduled', 'running', 'paused') LIMIT 1")
    .bind(t.id)
    .first<{ name: string; status: string }>();
  if (busy) throw new ApiError(409, "resource_in_use", `Topic is used by broadcast "${busy.name}" (${busy.status}). Cancel it first.`);
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM contact_topics WHERE topic_id = ?").bind(t.id),
    c.env.DB.prepare("DELETE FROM topics WHERE id = ?").bind(t.id),
  ]);
  await emitWebhook(c.env, "topic.deleted", webhookData(t));
  return c.json({ object: "topic", id: t.id, deleted: true });
});
