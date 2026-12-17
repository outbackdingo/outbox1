import { z } from "zod";
import type { Env } from "../env";
import { ApiError } from "../errors";
import { validateAutomationGraph, SYSTEM_EVENTS } from "./automations-graph";
import { parseSegmentFilter } from "./segment-filter";
import { json, now } from "./util";

// OpenAI API key by default. Hosted plan access requires a separately approved client.
// Dashboard credentials use private settings keys, excluded from GET /settings.
export const OPENAI_ISSUER = "https://auth.openai.com";
export const OPENAI_AUTHORIZE_URL = "https://auth.openai.com/api/accounts/authorize";
export const OPENAI_TOKEN_URL = "https://auth.openai.com/api/accounts/oauth/token";
export const OPENAI_MODELS_URL = "https://api.openai.com/v1/models";
export const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
export const OPENAI_RESOURCE = "https://api.openai.com/v1";
export const OPENAI_SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
export const OPENAI_DYNAMIC_CLIENT_ID = "dynamic_agent_client";
export const OPENAI_LOOPBACK_CALLBACK = "http://127.0.0.1:1455/auth/callback";

const K_CONFIG = "chatgpt_config";
const K_SESSION = "chatgpt_session";
const K_API_KEY = "chatgpt_api_key";
const K_OAUTH_STATE = "chatgpt_oauth_state";
const K_HOST_ID = "chatgpt_host_id";
const K_DYNAMIC_CLIENT = "chatgpt_dynamic_client";
const K_MODEL_CACHE = "chatgpt_models_cache";

export interface ChatGptModelOption {
  id: string;
  label: string;
  hint: string;
}

export const CHATGPT_MODELS: readonly ChatGptModelOption[] = [
  { id: "gpt-5.4", label: "GPT-5.4", hint: "Best quality for workflows & strategy" },
  { id: "gpt-5-mini", label: "GPT-5 mini", hint: "Fast, crisp copy & rules" },
  { id: "gpt-4.1", label: "GPT-4.1", hint: "Reliable structured JSON" },
  { id: "o4-mini", label: "o4-mini", hint: "Deep reasoning for complex logic" },
];

export interface ChatGptAppDef {
  id: "workflow-architect" | "email-writer" | "segment-builder" | "deliverability-lab" | "workspace-copilot";
  name: string;
  tagline: string;
  category: "Automations" | "Content" | "Audience" | "Deliverability" | "Assistant";
  placeholder: string;
  starters: string[];
}

export const CHATGPT_APPS: ChatGptAppDef[] = [
  {
    id: "workflow-architect",
    name: "Workflow Architect",
    tagline: "Draft a workflow with triggers, branches, delays and actions.",
    category: "Automations",
    placeholder: "e.g. When user.created fires, send a welcome email, wait 2 days for project.created, and if they don't activate send a founder nudge…",
    starters: [
      "Welcome drip: on contact.created send welcome email, wait 2 days, if plan=pro add to VIP segment else send upgrade tip",
      "Abandoned checkout: on checkout.started wait 4 hours for order.completed; on timeout send reminder email, wait 1 day, send final nudge",
      "High-intent click alert: on email.clicked if link contains /pricing update contact property intent=high and notify our webhook",
    ],
  },
  {
    id: "email-writer",
    name: "Campaign & Email Writer",
    tagline: "Draft product updates, onboarding emails, and templates with Orangepost merge tags.",
    category: "Content",
    placeholder: "e.g. Write a crisp, founder-voice YC library launch email to ~500 signups with {{{contact.first_name|there}}}…",
    starters: [
      "Write a warm, minimal founder welcome email for new signups with 1 clear CTA",
      "Write a concise product launch update announcing our new Automations feature",
      "Write a gentle 3-day activation nudge for users who signed up but haven't sent their first email yet",
    ],
  },
  {
    id: "segment-builder",
    name: "Segment Builder",
    tagline: "Describe who you want to reach and compile a live dynamic Orangepost segment filter.",
    category: "Audience",
    placeholder: "e.g. Subscribed contacts on gmail.com with first name set who signed up after 2026-11-01…",
    starters: [
      "Subscribed Gmail users who have a first name set",
      "Contacts on the pro plan who haven't unsubscribed",
      "Recently added contacts from this month excluding yahoo and hotmail",
    ],
  },
  {
    id: "deliverability-lab",
    name: "Deliverability & Subject Lab",
    tagline: "Audit subject lines, spam triggers, and your live 7-day domain health & warmup pace.",
    category: "Deliverability",
    placeholder: "Paste a subject line & email draft (or ask for an audit of your current sending domains)…",
    starters: [
      "Audit my current domain health, bounce/complaint rates, and suggest a safe ramp schedule for 500 signups",
      "Give me 5 clean, non-spammy subject line variants for: 'We just launched Automations in Orangepost'",
      "Review this email for Gmail Primary tab placement vs Promotions tab triggers",
    ],
  },
  {
    id: "workspace-copilot",
    name: "Workspace Copilot",
    tagline: "ChatGPT grounded directly in your live Orangepost stats, templates, segments & flows.",
    category: "Assistant",
    placeholder: "Ask anything about your workspace, lifecycle strategy, Resend migration, or email copy…",
    starters: [
      "Summarize my workspace health and tell me what to set up next",
      "Design a complete 14-day SaaS onboarding lifecycle across broadcasts and automations",
      "How should I structure custom events from my Next.js backend to trigger Orangepost flows?",
    ],
  },
];

export interface StoredChatGptConfig {
  client_id?: string | null;
  client_secret?: string | null;
  model?: string | null;
}

export interface StoredChatGptProfile {
  sub?: string | null;
  name?: string | null;
  email?: string | null;
  picture?: string | null;
  plan?: string | null;
}

export interface StoredChatGptSession {
  access_token: string;
  refresh_token?: string | null;
  id_token?: string | null;
  client_id?: string | null;
  expires_at?: number | null; // epoch ms
  scope?: string | null;
  profile?: StoredChatGptProfile | null;
  connected_at: string;
}

interface PendingOAuthState {
  state: string;
  nonce: string;
  verifier: string;
  redirect_uri: string;
  client_id: string;
  dynamic: boolean;
  created_at: number;
}

async function readSetting(env: Env, key: string): Promise<string | null> {
  try {
    return (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>())?.value || null;
  } catch {
    return null;
  }
}

async function writeSetting(env: Env, key: string, value: string | null): Promise<void> {
  if (value === null) {
    await env.DB.prepare("DELETE FROM settings WHERE key = ?").bind(key).run();
  } else {
    await env.DB.prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
      .bind(key, value, now())
      .run();
  }
}

export async function loadChatGptConfig(env: Env): Promise<StoredChatGptConfig> {
  const stored = json<StoredChatGptConfig>(await readSetting(env, K_CONFIG), {});
  return {
    client_id: env.OPENAI_OAUTH_CLIENT_ID?.trim() || stored.client_id || null,
    client_secret: env.OPENAI_OAUTH_CLIENT_SECRET?.trim() || stored.client_secret || null,
    model: stored.model || null,
  };
}

export async function saveChatGptConfig(
  env: Env,
  patch: { client_id?: string | null; client_secret?: string | null; model?: string | null; api_key?: string | null },
): Promise<void> {
  const cur = json<StoredChatGptConfig>(await readSetting(env, K_CONFIG), {});
  const next: StoredChatGptConfig = {
    client_id: patch.client_id !== undefined ? (patch.client_id?.trim() || null) : cur.client_id,
    client_secret: patch.client_secret !== undefined ? (patch.client_secret?.trim() || null) : cur.client_secret,
    model: patch.model !== undefined ? (patch.model?.trim() || null) : (cur.model || null),
  };
  await writeSetting(env, K_CONFIG, JSON.stringify(next));
  if (patch.api_key !== undefined) {
    const k = patch.api_key?.trim() || null;
    if (k && !/^sk-[A-Za-z0-9_-]{16,}$/.test(k)) {
      throw new ApiError(422, "validation_error", "API key should start with `sk-`");
    }
    await writeSetting(env, K_API_KEY, k);
  }
}

export async function loadChatGptSession(env: Env): Promise<StoredChatGptSession | null> {
  const raw = await readSetting(env, K_SESSION);
  if (!raw) return null;
  return json<StoredChatGptSession | null>(raw, null);
}

export async function disconnectChatGpt(env: Env, opts: { clearApiKey?: boolean } = {}): Promise<void> {
  await writeSetting(env, K_SESSION, null);
  await writeSetting(env, K_OAUTH_STATE, null);
  await writeSetting(env, K_MODEL_CACHE, null);
  if (opts.clearApiKey) await writeSetting(env, K_API_KEY, null);
}

interface ModelCache {
  fetched_at: number;
  models: ChatGptModelOption[];
}

/**
 * Fetch the signed-in ChatGPT account's live model catalog via `GET https://api.openai.com/v1/models`
 * (OpenAI SIWC docs: `.models[] | select(.visibility == "list") | {slug, display_name}`).
 * Cached in D1 for 10 minutes so dashboard status polls stay instant.
 */
export async function loadOAuthModels(env: Env, forceRefresh = false): Promise<ChatGptModelOption[]> {
  if (!forceRefresh) {
    const cached = json<ModelCache | null>(await readSetting(env, K_MODEL_CACHE), null);
    if (cached && Array.isArray(cached.models) && cached.models.length > 0 && Date.now() - cached.fetched_at < 10 * 60_000) {
      return cached.models;
    }
  }
  try {
    const auth = await effectiveBearerToken(env);
    if (auth.mode !== "oauth") return [...CHATGPT_MODELS];
    const resp = await fetch(OPENAI_MODELS_URL, {
      headers: { Authorization: `Bearer ${auth.token}`, Accept: "application/json" },
    });
    if (!resp.ok) return [...CHATGPT_MODELS];
    const body = (await resp.json().catch(() => ({}))) as {
      models?: { slug?: string; id?: string; display_name?: string; description?: string; visibility?: string }[];
      data?: { id?: string }[];
    };
    let list: ChatGptModelOption[] = [];
    if (Array.isArray(body.models) && body.models.length > 0) {
      const visible = body.models.filter((m) => !m.visibility || m.visibility === "list");
      const source = visible.length > 0 ? visible : body.models;
      list = source
        .map((m) => {
          const id = (m.slug || m.id || "").trim();
          return id ? { id, label: (m.display_name || id).trim(), hint: (m.description || "").trim() } : null;
        })
        .filter((x): x is ChatGptModelOption => x !== null);
    } else if (Array.isArray(body.data) && body.data.length > 0) {
      list = body.data
        .map((m) => (m.id ? { id: m.id, label: m.id, hint: "" } : null))
        .filter((x): x is ChatGptModelOption => x !== null)
        .slice(0, 20);
    }
    if (list.length > 0) {
      await writeSetting(env, K_MODEL_CACHE, JSON.stringify({ fetched_at: Date.now(), models: list } satisfies ModelCache));
      return list;
    }
  } catch {
    // fallback below
  }
  return [...CHATGPT_MODELS];
}

export async function getChatGptStatus(env: Env, origin: string) {
  const cfg = await loadChatGptConfig(env);
  const session = await loadChatGptSession(env);
  const storedKey = await readSetting(env, K_API_KEY);
  const envKey = env.OPENAI_API_KEY?.trim() || null;
  const effectiveKey = envKey || storedKey;

  const mode = session?.access_token ? "oauth" : effectiveKey ? "api_key" : null;
  const redirectUri = `${origin.replace(/\/+$/, "")}/chatgpt/oauth/callback`;
  const models = mode === "oauth" ? await loadOAuthModels(env) : [...CHATGPT_MODELS];
  const activeModel =
    cfg.model && models.some((m) => m.id === cfg.model)
      ? cfg.model
      : (models[0]?.id ?? CHATGPT_MODELS[0]!.id);

  return {
    connected: mode !== null,
    mode,
    oauth_configured: Boolean(cfg.client_id),
    client_id: cfg.client_id ? maskClientId(cfg.client_id) : null,
    client_id_raw: cfg.client_id,
    client_id_source: env.OPENAI_OAUTH_CLIENT_ID?.trim() ? "secret" : cfg.client_id ? "dashboard" : null,
    has_client_secret: Boolean(cfg.client_secret),
    api_key_last4: effectiveKey ? effectiveKey.slice(-4) : null,
    api_key_source: envKey ? "secret" : storedKey ? "dashboard" : null,
    redirect_uri: redirectUri,
    issuer: OPENAI_ISSUER,
    scopes: session?.scope ? session.scope.split(/\s+/) : OPENAI_SCOPES.split(/\s+/),
    profile: session?.profile ?? null,
    connected_at: session?.connected_at ?? null,
    expires_at: session?.expires_at ? new Date(session.expires_at).toISOString() : null,
    has_refresh_token: Boolean(session?.refresh_token),
    model: activeModel,
    models,
    apps: CHATGPT_APPS,
  };
}

function maskClientId(id: string): string {
  if (id.length <= 12) return id;
  return `${id.slice(0, 10)}…${id.slice(-4)}`;
}

// ---------------------------------------------------------------------------------------------
// PKCE OAuth 2.0 flow ("Sign in with ChatGPT")

function base64Url(bytes: Uint8Array): string {
  let str = "";
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return base64Url(new Uint8Array(digest));
}

function randomBase64Url(len = 32): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

function requirePlanScope(scope: unknown): string {
  if (typeof scope !== "string" || !scope.split(/\s+/).includes("chatgpt.tokens.use.direct")) {
    throw new ApiError(422, "oauth_error", "Plan access was not granted. Connect an OpenAI API key instead.");
  }
  return scope;
}

async function ensureHostId(env: Env): Promise<string> {
  const existing = await readSetting(env, K_HOST_ID);
  if (existing && existing.startsWith("urn:uuid:")) return existing;
  const fresh = `urn:uuid:${crypto.randomUUID()}`;
  await writeSetting(env, K_HOST_ID, fresh);
  return fresh;
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return {};
    const b64 = parts[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    return u.protocol === "http:" && u.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

export async function startChatGptOAuth(
  env: Env,
  origin: string,
): Promise<{ authorize_url: string; redirect_uri: string; flow: "redirect" | "paste_callback"; dynamic: boolean }> {
  const cfg = await loadChatGptConfig(env);
  const state = randomBase64Url(24);
  const nonce = randomBase64Url(24);
  const verifier = randomBase64Url(48);
  const challenge = await sha256Base64Url(verifier);

  // If the operator explicitly configured a static hosted OpenAI OAuth client, use direct HTTPS redirect.
  if (cfg.client_id) {
    const redirectUri = `${origin.replace(/\/+$/, "")}/chatgpt/oauth/callback`;
    const pending: PendingOAuthState = {
      state,
      nonce,
      verifier,
      redirect_uri: redirectUri,
      client_id: cfg.client_id,
      dynamic: false,
      created_at: Date.now(),
    };
    await writeSetting(env, K_OAUTH_STATE, JSON.stringify(pending));

    const url = new URL(OPENAI_AUTHORIZE_URL);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", cfg.client_id);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("scope", OPENAI_SCOPES);
    url.searchParams.set("resource", OPENAI_RESOURCE);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", state);
    url.searchParams.set("nonce", nonce);

    return { authorize_url: url.toString(), redirect_uri: redirectUri, flow: "redirect", dynamic: false };
  }

  // Zero-setup Open-Source Dynamic Registration (`client_id=dynamic_agent_client` per OpenAI SIWC spec).
  const hostId = await ensureHostId(env);
  const savedDynamicClientId = await readSetting(env, K_DYNAMIC_CLIENT);
  const prevSession = await loadChatGptSession(env);
  const loopback = isLoopbackOrigin(origin);
  const redirectUri = loopback ? `${origin.replace(/\/+$/, "")}/chatgpt/oauth/callback` : OPENAI_LOOPBACK_CALLBACK;
  const clientId = savedDynamicClientId || OPENAI_DYNAMIC_CLIENT_ID;

  const pending: PendingOAuthState = {
    state,
    nonce,
    verifier,
    redirect_uri: redirectUri,
    client_id: clientId,
    dynamic: true,
    created_at: Date.now(),
  };
  await writeSetting(env, K_OAUTH_STATE, JSON.stringify(pending));

  const url = new URL(OPENAI_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  if (!savedDynamicClientId) {
    url.searchParams.set("agent_name_hint", "Orangepost");
  } else if (prevSession?.id_token) {
    url.searchParams.set("id_token_hint", prevSession.id_token);
  }
  url.searchParams.set("ext_agent_host_id", hostId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", OPENAI_SCOPES);
  url.searchParams.set("resource", OPENAI_RESOURCE);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);

  return {
    authorize_url: url.toString(),
    redirect_uri: redirectUri,
    flow: loopback ? "redirect" : "paste_callback",
    dynamic: true,
  };
}

export async function completeChatGptOAuth(
  env: Env,
  code: string,
  state: string,
  callbackClientId?: string | null,
): Promise<StoredChatGptSession> {
  const pending = json<PendingOAuthState | null>(await readSetting(env, K_OAUTH_STATE), null);
  if (!pending || pending.state !== state) {
    throw new ApiError(400, "invalid_state", "OAuth state mismatch or expired. Click Continue with ChatGPT again.");
  }
  if (Date.now() - pending.created_at > 15 * 60_000) {
    await writeSetting(env, K_OAUTH_STATE, null);
    throw new ApiError(400, "expired_state", "Sign in with ChatGPT session expired. Please try again.");
  }

  const cfg = await loadChatGptConfig(env);
  let effectiveClientId = pending.client_id;
  if (pending.dynamic) {
    if (pending.client_id === OPENAI_DYNAMIC_CLIENT_ID) {
      if (!callbackClientId || callbackClientId === OPENAI_DYNAMIC_CLIENT_ID) {
        throw new ApiError(400, "missing_client_id", "Callback did not include an issued client_id. Make sure you pasted the full redirect URL.");
      }
      effectiveClientId = callbackClientId;
    } else if (callbackClientId && callbackClientId !== pending.client_id) {
      throw new ApiError(400, "client_mismatch", "Callback client_id did not match the pending registration.");
    }
  } else if (!effectiveClientId) {
    effectiveClientId = cfg.client_id ?? "";
  }
  if (!effectiveClientId) throw new ApiError(400, "missing_client_id", "OpenAI OAuth Client ID is not configured.");

  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: effectiveClientId,
    code,
    redirect_uri: pending.redirect_uri,
    code_verifier: pending.verifier,
    resource: OPENAI_RESOURCE,
  });
  if (!pending.dynamic && cfg.client_secret) form.set("client_secret", cfg.client_secret);

  const resp = await fetch(OPENAI_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: form.toString(),
  });

  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok || typeof data.access_token !== "string") {
    const msg = String(data.error_description ?? data.error ?? `Token exchange failed (${resp.status})`);
    throw new ApiError(502, "oauth_error", msg);
  }

  const idToken = typeof data.id_token === "string" ? data.id_token : null;
  const idClaims = idToken ? decodeJwtPayload(idToken) : {};
  if (idClaims.nonce && pending.nonce && idClaims.nonce !== pending.nonce) {
    throw new ApiError(400, "invalid_nonce", "ID token nonce mismatch. Please try signing in again.");
  }
  const authClaim = (idClaims["https://api.openai.com/auth"] as Record<string, unknown> | undefined) ?? {};
  const profile: StoredChatGptProfile | null =
    idClaims.email || idClaims.name || idClaims.sub
      ? {
          sub: typeof idClaims.sub === "string" ? idClaims.sub : null,
          name: typeof idClaims.name === "string" ? idClaims.name : null,
          email: typeof idClaims.email === "string" ? idClaims.email : null,
          picture: typeof idClaims.picture === "string" ? idClaims.picture : null,
          plan: typeof authClaim.chatgpt_plan_type === "string" ? authClaim.chatgpt_plan_type : null,
        }
      : null;

  const expiresIn = typeof data.expires_in === "number" ? data.expires_in : 3600;
  const session: StoredChatGptSession = {
    access_token: data.access_token,
    refresh_token: typeof data.refresh_token === "string" ? data.refresh_token : null,
    id_token: idToken,
    client_id: effectiveClientId,
    expires_at: Date.now() + expiresIn * 1000,
    scope: requirePlanScope(data.scope),
    profile,
    connected_at: now(),
  };

  if (pending.dynamic) {
    await writeSetting(env, K_DYNAMIC_CLIENT, effectiveClientId);
  }
  await writeSetting(env, K_SESSION, JSON.stringify(session));
  await writeSetting(env, K_OAUTH_STATE, null);
  await writeSetting(env, K_MODEL_CACHE, null);
  return session;
}

/** Parse a pasted loopback callback URL (`http://127.0.0.1:1455/auth/callback?code=...&state=...&client_id=...`) and finish OAuth. */
export async function completeChatGptCallbackUrl(env: Env, rawUrl: string): Promise<StoredChatGptSession> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ApiError(422, "validation_error", "Paste the full URL from the ChatGPT redirect tab (starts with http://127.0.0.1:1455/auth/callback?…).");
  }
  const err = parsed.searchParams.get("error");
  if (err) {
    const desc = parsed.searchParams.get("error_description") || err;
    throw new ApiError(422, "oauth_error", desc);
  }
  const code = parsed.searchParams.get("code");
  const state = parsed.searchParams.get("state");
  const clientId = parsed.searchParams.get("client_id");
  if (!code || !state) {
    throw new ApiError(422, "validation_error", "That URL is missing `code` or `state`. Copy the full address bar URL after clicking Allow on ChatGPT.");
  }
  return completeChatGptOAuth(env, code, state, clientId);
}

/** Obtain a valid Bearer token (auto-refreshing OAuth access_token if expiring within 2 minutes). */
export async function effectiveBearerToken(env: Env): Promise<{ token: string; mode: "oauth" | "api_key" }> {
  const session = await loadChatGptSession(env);
  if (session?.access_token) {
    requirePlanScope(session.scope);
    const expiring = session.expires_at != null && session.expires_at < Date.now() + 120_000;
    if (expiring && session.refresh_token) {
      const cfg = await loadChatGptConfig(env);
      const refreshClientId = session.client_id || (await readSetting(env, K_DYNAMIC_CLIENT)) || cfg.client_id;
      if (refreshClientId) {
        const form = new URLSearchParams({
          grant_type: "refresh_token",
          client_id: refreshClientId,
          refresh_token: session.refresh_token,
          resource: OPENAI_RESOURCE,
        });
        if (cfg.client_id && refreshClientId === cfg.client_id && cfg.client_secret) {
          form.set("client_secret", cfg.client_secret);
        }
        const resp = await fetch(OPENAI_TOKEN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
          body: form.toString(),
        });
        const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        if (resp.ok && typeof data.access_token === "string") {
          const updated: StoredChatGptSession = {
            ...session,
            scope: requirePlanScope(data.scope ?? session.scope),
            access_token: data.access_token,
            refresh_token: typeof data.refresh_token === "string" ? data.refresh_token : session.refresh_token,
            expires_at: Date.now() + (typeof data.expires_in === "number" ? data.expires_in : 3600) * 1000,
          };
          await writeSetting(env, K_SESSION, JSON.stringify(updated));
          return { token: updated.access_token, mode: "oauth" };
        }
      }
    }
    return { token: session.access_token, mode: "oauth" };
  }

  const key = env.OPENAI_API_KEY?.trim() || (await readSetting(env, K_API_KEY));
  if (key) return { token: key, mode: "api_key" };

  throw new ApiError(
    422,
    "chatgpt_not_connected",
    "Connect ChatGPT (Sign in with ChatGPT or add an OpenAI API key) to run Orangepost AI Apps.",
  );
}

// ---------------------------------------------------------------------------------------------
// Workspace snapshot + OpenAI Responses API execution

async function buildWorkspaceSnapshot(env: Env): Promise<string> {
  const [domains, segments, templates, props, autos, health, customEvs] = await Promise.all([
    env.DB.prepare("SELECT name, status FROM domains ORDER BY created_at DESC LIMIT 10").all<{ name: string; status: string }>().catch(() => ({ results: [] })),
    env.DB.prepare("SELECT id, name, filter FROM segments ORDER BY created_at DESC LIMIT 20").all<{ id: string; name: string; filter: string | null }>().catch(() => ({ results: [] })),
    env.DB.prepare("SELECT id, name, alias, subject, status FROM templates ORDER BY updated_at DESC LIMIT 20").all<{ id: string; name: string; alias: string | null; subject: string | null; status: string }>().catch(() => ({ results: [] })),
    env.DB.prepare("SELECT key, type FROM contact_properties ORDER BY key ASC LIMIT 30").all<{ key: string; type: string }>().catch(() => ({ results: [] })),
    env.DB.prepare("SELECT id, name, status, trigger_event FROM automations ORDER BY updated_at DESC LIMIT 15").all<{ id: string; name: string; status: string; trigger_event: string }>().catch(() => ({ results: [] })),
    env.DB.prepare("SELECT scope, level, sent, delivered, bounced, complained, bounce_rate_7d, complaint_rate_7d FROM health_snapshots ORDER BY day DESC LIMIT 5").all<Record<string, unknown>>().catch(() => ({ results: [] })),
    env.DB.prepare("SELECT name, schema FROM custom_events ORDER BY created_at DESC LIMIT 20").all<{ name: string; schema: string | null }>().catch(() => ({ results: [] })),
  ]);

  return JSON.stringify(
    {
      domains: domains.results,
      segments: segments.results.map((s) => ({ id: s.id, name: s.name, dynamic: Boolean(s.filter) })),
      templates: templates.results,
      contact_properties: props.results,
      custom_events: customEvs.results.map((e) => ({ name: e.name, schema: e.schema ? json(e.schema, null) : null })),
      system_events: SYSTEM_EVENTS.map((e) => e.name),
      automations: autos.results,
      recent_health: health.results,
    },
    null,
    2,
  );
}

function appSystemPrompt(appId: ChatGptAppDef["id"], snapshot: string): string {
  const base = `You are an expert email systems & lifecycle growth AI running inside Orangepost (an open-source, Resend-compatible email API on Cloudflare).
Always be concise, practical, and directly usable inside Orangepost.
Here is the user's live Orangepost workspace context (use real IDs when referencing their templates, segments, domains, or events):
${snapshot}`;

  switch (appId) {
    case "workflow-architect":
      return `${base}

TASK: Design a valid Orangepost Automation DAG matching the user's request.
Respond ONLY with a valid JSON object (no markdown fences) with this exact shape:
{
  "message": "1-2 sentence explanation of the workflow",
  "automation": {
    "name": "Short workflow name",
    "description": "Concise 1-line summary",
    "steps": [
      { "key": "start", "type": "trigger", "label": "Optional short label", "config": { "eventName": "contact.created" } },
      { "key": "step_2", "type": "send_email|delay|wait_for_event|condition|add_to_segment|remove_from_segment|contact_update|contact_delete|webhook", "label": "...", "config": { ... } }
    ],
    "connections": [
      { "from": "start", "to": "step_2", "type": "default|condition_met|condition_not_met|event_received|timeout" }
    ]
  }
}
Step config rules:
- trigger: { "eventName": "<custom or system event>" }
- send_email: either { "template": { "id": "<published template id from workspace>" } } OR inline { "from": "Hello <hello@domain>", "subject": "...", "html": "<p>...</p>" }. You can use merge tags like {{{contact.first_name|there}}} and {{{event.plan}}}.
- delay: { "duration": "2 days" } (e.g. "15 minutes", "4 hours", "1 day", "3 days", "1 week")
- wait_for_event: { "eventName": "order.completed", "timeout": "1 day" } -> outgoing connections MUST use type "event_received" and/or "timeout"
- condition: { "type": "rule", "field": "event.plan", "operator": "eq|neq|contains|not_contains|gt|gte|lt|lte|exists|not_exists", "value": "pro" } OR { "type": "and"|"or", "rules": [...] } -> outgoing connections MUST use type "condition_met" and/or "condition_not_met"
- add_to_segment / remove_from_segment: { "segmentId": "<real static segment id from workspace if available, else 'seg_placeholder'>" }
- contact_update: { "firstName"?: "...", "properties"?: { "key": "value" } }
- webhook: { "url": "https://example.com/webhook", "method": "POST" }
Every key must match ^[A-Za-z0-9_-]{1,64}$, no cycles, exactly one trigger step.`;

    case "email-writer":
      return `${base}

TASK: Draft a crisp, high-deliverability email ready for Orangepost (templates or broadcasts).
Respond ONLY with a valid JSON object (no markdown fences) with this exact shape:
{
  "message": "Brief note on tone and strategy",
  "email": {
    "name": "Short template/broadcast name",
    "subject": "Email subject line (may use {{{contact.first_name|there}}})",
    "preheader": "Optional short preview text",
    "html": "Clean, minimal semantic HTML body using inline-friendly tags (<p>, <a>, <ul>, <strong>) and {{{contact.first_name|there}}} merge tags",
    "text": "Clean plain-text version"
  }
}`;

    case "segment-builder":
      return `${base}

TASK: Compile the user's audience description into a valid Orangepost dynamic Segment Filter.
Respond ONLY with a valid JSON object (no markdown fences) with this exact shape:
{
  "message": "1-2 sentence explanation of who this segment matches",
  "segment": {
    "name": "Short segment name",
    "filter": {
      "match": "all" | "any",
      "rules": [
        { "field": "email|first_name|last_name|property|created_at|status|topic", "op": "...", "value": "...", "key"?: "..." }
      ]
    }
  }
}
Allowed ops per field:
- email, first_name, last_name, property: equals, not_equals, contains, not_contains, starts_with, ends_with, is_set, is_not_set (property requires "key")
- created_at: before, after (YYYY-MM-DD)
- status: equals, not_equals (values: subscribed, unsubscribed, bounced, complained, suppressed)
- topic: in_topic, not_in_topic`;

    case "deliverability-lab":
      return `${base}

TASK: Act as a senior email deliverability engineer. Audit the user's subject, copy, or live domain health metrics.
Respond ONLY with a valid JSON object (no markdown fences) with this exact shape:
{
  "message": "Concise executive audit summary",
  "score": 88,
  "variants": ["Subject variant 1", "Subject variant 2", "Subject variant 3"],
  "issues": ["Specific issue or risk found"],
  "tips": ["Actionable fix or warmup recommendation"]
}`;

    case "workspace-copilot":
      return `${base}

TASK: Help the user operate and grow with Orangepost (emails, broadcasts, warmup, automations, events, templates, Resend SDK). Be direct, concise, and concrete. Use Markdown when helpful.`;
  }
}

// Plan inference requires a stream. Only apply a fully completed response.
export function completedResponse(stream: string): Record<string, unknown> {
  for (const line of stream.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    const event = json<{type?: string; response?: Record<string, unknown>}>(data, {});
    if (event.type === "response.completed" && event.response) return event.response;
  }
  throw new ApiError(502, "openai_error", "OpenAI did not complete the response. Please retry.");
}

export function extractResponseText(data: Record<string, unknown>): string {
  if (typeof data.output_text === "string" && data.output_text.trim()) return data.output_text;
  const output = Array.isArray(data.output) ? data.output : [];
  const chunks: string[] = [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const content = (item as { content?: unknown[] }).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
        chunks.push((part as { text: string }).text);
      }
    }
  }
  return chunks.join("\n").trim();
}

function parseJsonLoose(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    const first = candidate.indexOf("{");
    const last = candidate.lastIndexOf("}");
    if (first >= 0 && last > first) {
      try {
        const parsed = JSON.parse(candidate.slice(first, last + 1));
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function runChatGptApp(
  env: Env,
  appId: ChatGptAppDef["id"],
  opts: {
    prompt: string;
    history?: { role: "user" | "assistant"; content: string }[];
    model?: string;
    extraContext?: Record<string, unknown>;
  },
): Promise<Record<string, unknown>> {
  const auth = await effectiveBearerToken(env);
  const cfg = await loadChatGptConfig(env);
  let model = opts.model || cfg.model || CHATGPT_MODELS[0]!.id;
  if (auth.mode === "oauth") {
    const allowed = await loadOAuthModels(env);
    if (allowed.length > 0 && !allowed.some((m) => m.id === model)) {
      model = allowed[0]!.id;
    }
  }
  const snapshot = await buildWorkspaceSnapshot(env);
  const instructions = appSystemPrompt(appId, snapshot);

  const inputMessages: { role: string; content: string }[] = [];
  for (const h of (opts.history ?? []).slice(-12)) {
    inputMessages.push({ role: h.role, content: h.content });
  }
  const userPrompt = opts.extraContext
    ? `${opts.prompt}\n\nCurrent context:\n${JSON.stringify(opts.extraContext, null, 2)}`
    : opts.prompt;
  inputMessages.push({ role: "user", content: appId === "workspace-copilot" ? userPrompt : userPrompt + "\nReturn a JSON object." });

  const resp = await fetch(OPENAI_RESPONSES_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${auth.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      instructions,
      input: inputMessages,
      store: false,
      stream: auth.mode === "oauth",
      ...(appId !== "workspace-copilot" ? { text: { format: { type: "json_object" } } } : {}),
    }),
  });

  const raw = resp.ok && auth.mode === "oauth"
    ? completedResponse(await resp.text())
    : (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const errObj = raw.error as { message?: string } | undefined;
    throw new ApiError(
      502,
      "openai_error",
      errObj?.message || `OpenAI API returned HTTP ${resp.status}`,
    );
  }

  const text = extractResponseText(raw);
  const usage = raw.usage ?? null;

  if (appId === "workspace-copilot") {
    return { app: appId, model, mode: auth.mode, message: text, usage };
  }

  const parsed = parseJsonLoose(text);
  if (!parsed) throw new ApiError(502, "invalid_output", "The assistant returned an incomplete draft. Please try again.");

  // Reject malformed suggestions before the dashboard renders or applies them.
  if (typeof parsed.message !== "string") parsed.message = "";
  if (appId === "email-writer") {
    const email = z.object({
      name: z.string().optional(), subject: z.string().min(1), html: z.string().min(1),
      text: z.string().nullish(), preheader: z.string().nullish(),
    }).safeParse(parsed.email);
    if (!email.success) throw new ApiError(502, "invalid_output", "The draft needs a subject and an HTML body. Please retry.");
    parsed.email = email.data;
  }
  if (appId === "deliverability-lab") {
    for (const key of ["tips", "issues", "variants"]) {
      const items = parsed[key];
      parsed[key] = Array.isArray(items) ? items.filter(v => typeof v === "string") : [];
    }
  }
  delete parsed.valid;
  if (appId === "workflow-architect" && parsed.automation && typeof parsed.automation === "object") {
    const auto = parsed.automation as Record<string, unknown>;
    try {
      const validated = validateAutomationGraph(auto.steps, auto.connections);
      parsed.automation = {
        name: typeof auto.name === "string" && auto.name.trim() ? auto.name.trim() : "Untitled automation",
        description: typeof auto.description === "string" ? auto.description.trim() : null,
        trigger_event: validated.triggerEvent,
        steps: validated.steps,
        connections: validated.connections,
      };
      parsed.valid = true;
    } catch (e) {
      parsed.valid = false;
      parsed.validation_error = e instanceof Error ? e.message : String(e);
    }
  }

  if (appId === "segment-builder" && parsed.segment && typeof parsed.segment === "object") {
    const seg = parsed.segment as Record<string, unknown>;
    const check = parseSegmentFilter(seg.filter);
    if (check.ok) {
      parsed.segment = {
        name: typeof seg.name === "string" && seg.name.trim() ? seg.name.trim() : "New segment",
        filter: check.filter,
      };
      parsed.valid = true;
    } else {
      parsed.valid = false;
      parsed.validation_error = check.error;
    }
  }

  if ((appId === "workflow-architect" || appId === "segment-builder") && parsed.valid !== true) {
    throw new ApiError(502, "invalid_output", String(parsed.validation_error || "Incomplete draft. Please retry."));
  }
  return { ...parsed, app: appId, model, mode: auth.mode, usage };
}
