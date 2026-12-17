import type { Env } from "../env";
import { ApiError } from "../errors";
import {
  CfApiError, cloudflareView, createCfClient, last4, probePermissions, verifyToken,
  type CfAccount, type CfClient, type CloudflareView, type StoredCloudflareStatus,
} from "./cloudflare-api";
import { now } from "./util";

/*
 * The Cloudflare API token, optional. A `CF_API_TOKEN` Worker secret wins over a token pasted in the dashboard.
 * Both the token (`cf_api_token`) and the last verification (`cf_status`, JSON) live in the settings table but are
 * NOT in SETTINGS_KEYS, so loadSettings() and the settings view can never carry them.
 */
const TOKEN_KEY = "cf_api_token";
const STATUS_KEY = "cf_status";

async function readKey(env: Env, key: string): Promise<string | null> {
  try {
    return (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>())?.value || null;
  } catch {
    return null;
  }
}
async function writeKey(env: Env, key: string, value: string | null): Promise<void> {
  if (value === null) await env.DB.prepare("DELETE FROM settings WHERE key = ?").bind(key).run();
  else
    await env.DB.prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    ).bind(key, value, now()).run();
}

export async function effectiveToken(env: Env): Promise<{ token: string; source: "secret" | "dashboard" } | null> {
  const secret = env.CF_API_TOKEN?.trim();
  if (secret) return { token: secret, source: "secret" };
  const stored = await readKey(env, TOKEN_KEY);
  return stored ? { token: stored, source: "dashboard" } : null;
}

async function readStatus(env: Env): Promise<StoredCloudflareStatus | null> {
  const raw = await readKey(env, STATUS_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredCloudflareStatus;
  } catch {
    return null;
  }
}

export async function cloudflareSettingsView(env: Env): Promise<CloudflareView> {
  const t = await effectiveToken(env);
  return cloudflareView({ token: t?.token ?? null, source: t?.source ?? null, status: t ? await readStatus(env) : null });
}

/** Verify the effective token, probe its read permissions and store the result. Throws ApiError(422) when rejected. */
export async function verifyAndStore(env: Env, opts: { accountId?: string | null; cf?: CfClient } = {}): Promise<CloudflareView> {
  const t = await effectiveToken(env);
  if (!t) throw new ApiError(422, "validation_error", "No Cloudflare token is set.");
  const cf = opts.cf ?? createCfClient(t.token);
  let accounts: CfAccount[];
  try {
    accounts = (await verifyToken(cf)).accounts;
  } catch (e) {
    throw new ApiError(422, "validation_error", e instanceof CfApiError ? e.message : "Couldn't verify the token.");
  }
  const prev = await readStatus(env);
  const wanted = opts.accountId ?? (prev && prev.token_last4 === last4(t.token) ? prev.account_id : null);
  if (opts.accountId && !accounts.some((a) => a.id === opts.accountId)) throw new ApiError(422, "validation_error", "That account isn't visible to this token.");
  const account = accounts.find((a) => a.id === wanted) ?? (accounts.length === 1 ? accounts[0]! : null);
  const missing = account ? await probePermissions(cf, account.id) : [];
  const status: StoredCloudflareStatus = {
    token_last4: last4(t.token),
    account_id: account?.id ?? null,
    account_name: account?.name ?? null,
    verified_at: now(),
    missing_permissions: missing,
    accounts,
  };
  await writeKey(env, STATUS_KEY, JSON.stringify(status));
  return cloudflareView({ token: t.token, source: t.source, status });
}

/** Save (and verify) a dashboard token. A rejected token is not kept, and the previous one stays. */
export async function saveDashboardToken(env: Env, token: string): Promise<CloudflareView> {
  const t = token.trim();
  if (t.length < 20 || /\s/.test(t)) throw new ApiError(422, "validation_error", "cloudflare.api_token: that doesn't look like a Cloudflare API token.");
  if (env.CF_API_TOKEN?.trim()) throw new ApiError(422, "validation_error", "cloudflare.api_token: the CF_API_TOKEN secret is set and wins. Remove the secret to use a dashboard token.");
  const cf = createCfClient(t);
  try {
    await verifyToken(cf);
  } catch (e) {
    throw new ApiError(422, "validation_error", `cloudflare.api_token: ${e instanceof CfApiError ? e.message : "couldn't verify the token."}`);
  }
  await writeKey(env, TOKEN_KEY, t);
  await writeKey(env, STATUS_KEY, null);
  return verifyAndStore(env, { cf });
}

export async function clearDashboardToken(env: Env): Promise<void> {
  await writeKey(env, TOKEN_KEY, null);
  await writeKey(env, STATUS_KEY, null);
}

/** A ready client plus the account to use, verifying lazily (a fresh secret has no stored status yet). */
export async function connectedClient(env: Env): Promise<{ cf: CfClient; accountId: string; accountName: string | null } | null> {
  const t = await effectiveToken(env);
  if (!t) return null;
  let view = cloudflareView({ token: t.token, source: t.source, status: await readStatus(env) });
  if (!view.connected) {
    try {
      view = await verifyAndStore(env);
    } catch {
      return null;
    }
  }
  if (!view.connected || !view.account_id) return null;
  return { cf: createCfClient(t.token), accountId: view.account_id, accountName: view.account_name };
}
