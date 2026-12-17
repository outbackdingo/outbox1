import { Hono } from "hono";
import { cors } from "hono/cors";
import { auth, requireFullAccess } from "./auth";
import { handleEmailEventBatch, type CfEmailEvent } from "./consumers/events";
import { handleWebhookBatch } from "./consumers/webhooks";
import type { AppEnv, Env, WebhookJob } from "./env";
import { ApiError, errorResponse } from "./errors";
import { GraphValidationError } from "./lib/automations-graph";
import { runCron } from "./lib/cron";
import { handleInboundEmail } from "./lib/inbound";
import { requestLogger } from "./lib/request-log";
import { learnPublicUrl } from "./lib/public-url";
import { apiKeys } from "./routes/api-keys";
import { assets, publicAssets } from "./routes/assets";
import { audiences } from "./routes/audiences";
import { automationsRoute } from "./routes/automations";
import { broadcasts } from "./routes/broadcasts";
import { chatgptPublicRoute, chatgptRoute } from "./routes/chatgpt";
import { contactProperties } from "./routes/contact-properties";
import { contacts } from "./routes/contacts";
import { emails } from "./routes/emails";
import { eventsRoute } from "./routes/events";
import { logs } from "./routes/logs";
import { receiving } from "./routes/receiving";
import { usage } from "./routes/usage";
import { segments } from "./routes/segments";
import { settingsRoute } from "./routes/settings";
import { setup } from "./routes/setup";
import { domains } from "./routes/domains";
import { stats } from "./routes/stats";
import { suppressions } from "./routes/suppressions";
import { templates } from "./routes/templates";
import { topics } from "./routes/topics";
import { tracking } from "./routes/tracking";
import { unsubscribePage } from "./routes/unsubscribe";
import { webhooks } from "./routes/webhooks";

const app = new Hono<AppEnv>();

app.use(
  "*",
  cors({
    origin: "*",
    allowHeaders: ["Authorization", "Content-Type", "Idempotency-Key", "x-batch-validation"],
    allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
  }),
);

app.use("*", async (c, next) => {
  learnPublicUrl(c.env, c.executionCtx, c.req.url);
  return next();
});

// Request log: records authenticated API calls after the response (waitUntil), see lib/request-log.ts.
app.use("*", requestLogger);

// Public routes: health, open/click tracking, hosted unsubscribe / preference page, OAuth callback.
app.get("/health", (c) => c.json({ ok: true, name: "outbox" }));
app.route("/chatgpt/oauth", chatgptPublicRoute); // OpenAI Sign in with ChatGPT browser callback
app.route("/t", tracking);
app.route("/u", unsubscribePage);
app.route("/a", publicAssets); // uploaded editor images, served to mail clients

// Auth: sending-only keys may POST /emails and /emails/batch; everything else needs full access.
app.use("/emails/*", auth);
app.use("/emails", auth);
app.use("/emails/*", async (c, next) => (c.req.method === "POST" && /^\/emails(\/batch)?\/?$/.test(c.req.path) ? next() : requireFullAccess(c, next)));
app.use("/emails", async (c, next) => (c.req.method === "POST" ? next() : requireFullAccess(c, next)));
// Every management prefix needs full access. Keep in sync with wrangler.jsonc assets.run_worker_first.
const MANAGEMENT_PREFIXES = [
  "/api-keys",
  "/webhooks",
  "/stats",
  "/domains",
  "/broadcasts",
  "/automations",
  "/events",
  "/chatgpt",
  "/audiences",
  "/contacts",
  "/segments",
  "/assets", // editor image uploads (the public /a/:id below needs no auth)
  "/topics",
  "/contact-properties",
  "/templates",
  "/suppressions",
  "/settings",
  "/logs",
  "/usage",
];
for (const p of MANAGEMENT_PREFIXES) {
  app.use(p, auth, requireFullAccess);
  app.use(`${p}/*`, auth, requireFullAccess);
}

// Received email first, so GET /emails/:id never swallows /emails/receiving.
app.route("/emails/receiving", receiving);
app.route("/emails", emails);
app.route("/api-keys", apiKeys);
app.route("/webhooks", webhooks);
// /setup* is not worker-first in wrangler.jsonc, so these live under /stats (which is).
app.route("/stats/setup", setup);
app.route("/stats", stats);
app.route("/domains", domains);
app.route("/broadcasts", broadcasts);
app.route("/automations", automationsRoute);
app.route("/events", eventsRoute);
app.route("/chatgpt", chatgptRoute);
app.route("/audiences", audiences); // legacy aliases onto segments + contacts
app.route("/contacts", contacts); // includes /contacts/imports, /:id/segments, /:id/topics
app.route("/segments", segments);
app.route("/assets", assets);
app.route("/topics", topics);
app.route("/contact-properties", contactProperties);
app.route("/templates", templates);
app.route("/suppressions", suppressions);
app.route("/settings", settingsRoute); // [ext] postal address, alert email, preference page, defaults

app.route("/logs", logs);
app.route("/usage", usage);

/** Concrete (non-middleware) routes as regexes, built on first use: a known path with another method → 405. */
let routeMatchers: RegExp[] | null = null;
const knownPath = (path: string): boolean => {
  routeMatchers ??= app.routes
    .filter((r) => r.method !== "ALL")
    .map((r) => new RegExp(`^${r.path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\/:[^/]+/g, "/[^/]+").replace(/\*/g, ".*")}/?$`));
  return routeMatchers.some((re) => re.test(path));
};

app.notFound((c) =>
  knownPath(c.req.path)
    ? errorResponse(c, new ApiError(405, "method_not_allowed", "Method not allowed"))
    : errorResponse(c, new ApiError(404, "not_found", "Route not found")),
);
app.onError((err, c) => {
  if (err instanceof ApiError) return errorResponse(c, err);
  if (err instanceof GraphValidationError) return errorResponse(c, new ApiError(422, "validation_error", err.message));
  console.error(err);
  return errorResponse(c, new ApiError(500, "application_error", "Internal server error"));
});

export default {
  fetch: app.fetch,

  async queue(batch: MessageBatch<unknown>, env: Env) {
    if (batch.queue.startsWith("outbox-webhooks")) return handleWebhookBatch(batch as MessageBatch<WebhookJob>, env);
    return handleEmailEventBatch(batch as MessageBatch<CfEmailEvent>, env);
  },

  // Cloudflare Email Routing -> "Send to a Worker". Stores the message and fires email.received.
  async email(message: ForwardableEmailMessage, env: Env) {
    try {
      await handleInboundEmail(env, message);
    } catch (e) {
      console.error("inbound email failed", e instanceof Error ? e.message : e);
      message.setReject("Temporary failure storing this message");
    }
  },

  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runCron(env, event.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
