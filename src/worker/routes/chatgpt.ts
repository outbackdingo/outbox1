import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError } from "../errors";
import {
  CHATGPT_APPS,
  completeChatGptCallbackUrl,
  completeChatGptOAuth,
  disconnectChatGpt,
  getChatGptStatus,
  runChatGptApp,
  saveChatGptConfig,
  startChatGptOAuth,
  type ChatGptAppDef,
} from "../lib/chatgpt";
import { runChatGptAgent } from "../lib/chatgpt-agent";
import { dispatchEvent } from "../lib/automations";

// Management routes mounted at /chatgpt (auth + full_access enforced in index.ts).
export const chatgptRoute = new Hono<AppEnv>();

// Public OAuth callback route mounted separately at /chatgpt/oauth/callback (browser redirect from auth.openai.com).
export const chatgptPublicRoute = new Hono<AppEnv>();

const configSchema = z.object({
  client_id: z.string().max(200).nullable().optional(),
  client_secret: z.string().max(400).nullable().optional(),
  model: z.string().max(80).nullable().optional(),
  api_key: z.string().max(400).nullable().optional(),
});

const runAppSchema = z.object({
  prompt: z.string().trim().min(1, "prompt is required").max(8000),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(8000) }))
    .max(20)
    .optional(),
  model: z.string().max(80).optional(),
  extra_context: z.record(z.string(), z.unknown()).optional(),
});

const chatSchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(16000) }))
    .min(1, "At least one message is required")
    .max(40),
  page_context: z
    .object({
      path: z.string().max(300),
      section: z.string().max(80),
      entity_id: z.string().max(160).nullable().optional(),
      sub: z.string().max(80).nullable().optional(),
    })
    .nullable()
    .optional(),
  model: z.string().max(80).optional(),
});

async function parseBody<T>(c: { req: { json(): Promise<unknown> } }, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError(400, "invalid_request", "Invalid JSON body");
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0]!;
    throw new ApiError(422, "validation_error", i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message);
  }
  return r.data;
}

chatgptRoute.get("/status", async (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json(await getChatGptStatus(c.env, origin));
});

chatgptRoute.post("/config", async (c) => {
  const body = await parseBody(c, configSchema);
  await saveChatGptConfig(c.env, body);
  const origin = new URL(c.req.url).origin;
  return c.json(await getChatGptStatus(c.env, origin));
});

chatgptRoute.post("/oauth/start", async (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json(await startChatGptOAuth(c.env, origin));
});

chatgptRoute.post("/oauth/complete", async (c) => {
  const body = await parseBody(c, z.object({ callback_url: z.string().trim().min(10, "callback_url is required").max(4000) }));
  await completeChatGptCallbackUrl(c.env, body.callback_url);
  const origin = new URL(c.req.url).origin;
  return c.json(await getChatGptStatus(c.env, origin));
});

chatgptRoute.post("/disconnect", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { clear_api_key?: boolean };
  await disconnectChatGpt(c.env, { clearApiKey: Boolean(body.clear_api_key) });
  const origin = new URL(c.req.url).origin;
  return c.json(await getChatGptStatus(c.env, origin));
});

chatgptRoute.post("/chat", async (c) => {
  const body = await parseBody(c, chatSchema);
  const res = await runChatGptAgent(c.env, {
    messages: body.messages,
    pageContext: body.page_context ?? null,
    model: body.model,
  });
  return c.json(res);
});

chatgptRoute.post("/apps/:appId/run", async (c) => {
  const appId = c.req.param("appId") as ChatGptAppDef["id"];
  if (!CHATGPT_APPS.some((a) => a.id === appId)) {
    throw new ApiError(404, "not_found", `Unknown ChatGPT app "${appId}"`);
  }
  const body = await parseBody(c, runAppSchema);
  const res = await runChatGptApp(c.env, appId, {
    prompt: body.prompt,
    history: body.history,
    model: body.model,
    extraContext: body.extra_context,
  });
  return c.json(res);
});

/**
 * Lightweight MCP JSON-RPC endpoint (`POST /chatgpt/mcp`, authenticated with Orangepost API key / admin token)
 * for clients that support a preconfigured full-access bearer key.
 */
chatgptRoute.post("/mcp", async (c) => {
  const req = (await c.req.json().catch(() => null)) as { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> } | null;
  if (!req || !req.method) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }, 400);
  const ok = (result: unknown) => c.json({ jsonrpc: "2.0", id: req.id ?? null, result });

  if (req.method === "notifications/initialized") return c.body(null, 202);
  if (req.method === "ping") return ok({});
  if (req.method === "initialize") {
    return ok({
      protocolVersion: "2025-03-26",
      serverInfo: { name: "orangepost", version: "1.0.0" },
      capabilities: { tools: {} },
    });
  }
  if (req.method === "tools/list") {
    return ok({
      tools: [
        {
          name: "list_automations",
          description: "List Orangepost email automations and their run statistics",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "send_event",
          description: "Fire an Orangepost custom event to trigger or resume matching automations",
          inputSchema: {
            type: "object",
            required: ["event", "email"],
            properties: {
              event: { type: "string" },
              email: { type: "string" },
              payload: { type: "object" },
            },
          },
        },
        {
          name: "list_segments",
          description: "List Orangepost audience segments",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "list_templates",
          description: "List Orangepost email templates",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
  }
  if (req.method === "tools/call") {
    const name = String(req.params?.name ?? "");
    const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
    if (name === "list_automations") {
      const { results } = await c.env.DB.prepare("SELECT id, name, status, trigger_event, updated_at FROM automations ORDER BY updated_at DESC LIMIT 50").all();
      return ok({ content: [{ type: "text", text: JSON.stringify(results, null, 2) }] });
    }
    if (name === "list_segments") {
      const { results } = await c.env.DB.prepare("SELECT id, name, filter, created_at FROM segments ORDER BY created_at DESC LIMIT 50").all();
      return ok({ content: [{ type: "text", text: JSON.stringify(results, null, 2) }] });
    }
    if (name === "list_templates") {
      const { results } = await c.env.DB.prepare("SELECT id, name, alias, subject, status FROM templates ORDER BY updated_at DESC LIMIT 50").all();
      return ok({ content: [{ type: "text", text: JSON.stringify(results, null, 2) }] });
    }
    if (name === "send_event") {
      const res = await dispatchEvent(c.env, {
        event: String(args.event ?? ""),
        email: String(args.email ?? ""),
        payload: (args.payload as Record<string, unknown>) ?? {},
        source: "api",
      });
      return ok({ content: [{ type: "text", text: JSON.stringify(res, null, 2) }] });
    }
    return c.json({ jsonrpc: "2.0", id: req.id ?? null, error: { code: -32601, message: `Unknown tool: ${name}` } }, 404);
  }
  return c.json({ jsonrpc: "2.0", id: req.id ?? null, error: { code: -32601, message: `Method not found: ${req.method}` } }, 404);
});

// Public browser OAuth callback: exchanges PKCE code and redirects cleanly back with right-hand ChatGPT dock open
chatgptPublicRoute.get("/callback", async (c) => {
  const err = c.req.query("error");
  const errDesc = c.req.query("error_description");
  if (err) {
    return c.redirect(`/#/?chatgpt_error=${encodeURIComponent(errDesc || err)}`);
  }
  const code = c.req.query("code");
  const state = c.req.query("state");
  const clientId = c.req.query("client_id");
  if (!code || !state) {
    return c.redirect(`/#/?chatgpt_error=${encodeURIComponent("Missing code or state parameter")}`);
  }
  try {
    await completeChatGptOAuth(c.env, code, state, clientId);
    return c.redirect("/#/?chatgpt=connected");
  } catch (e) {
    const msg = e instanceof Error ? e.message : "OAuth exchange failed";
    return c.redirect(`/#/?chatgpt_error=${encodeURIComponent(msg)}`);
  }
});
