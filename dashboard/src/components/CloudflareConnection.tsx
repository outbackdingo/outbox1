import { useState } from "react";
import { ArrowSquareOut, Check, WarningCircle } from "@phosphor-icons/react";
import { settingsApi, type ApiError, type CloudflareConnection as Conn } from "../api";
import { Button } from "./Button";
import { Field, Input, Select } from "./Form";
import { Time } from "./Layout";

/** Token page. Cloudflare has no documented prefill parameters, so the permissions are listed instead. */
export const CF_TOKEN_URL = "https://dash.cloudflare.com/profile/api-tokens";
export const CF_PERMISSIONS = ["Account Settings: Read", "Zone: Read", "DNS: Read", "Email Sending: Write", "Queues: Write"];

/** Body of the Advanced > Cloudflare connection setting row. The token is write-only: only its last 4 characters ever come back. */
export function CloudflareConnection({ cf, onChange }: { cf: Conn; onChange: (next: Conn) => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<"save" | "disconnect" | "account" | "verify" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [account, setAccount] = useState("");

  const run = async (kind: NonNullable<typeof busy>, patch: Parameters<typeof settingsApi.update>[0], after?: () => void) => {
    setBusy(kind);
    setError(null);
    try {
      const v = await settingsApi.update(patch);
      if (v.cloudflare) onChange(v.cloudflare);
      after?.();
    } catch (e) {
      setError(((e as ApiError).message ?? "Couldn't save").replace(/^[\w.]+: /, ""));
    } finally {
      setBusy(null);
    }
  };

  const fromSecret = cf.source === "secret";
  const hasToken = cf.source !== null;
  const needsAccount = hasToken && !cf.connected && !!cf.accounts?.length;

  return (
    <div className="grid gap-3 min-w-0">
      <div className="text-[13px] leading-[1.5]" aria-live="polite">
        {cf.connected ? (
          <span className="flex items-start gap-2">
            <Check size={14} weight="bold" className="text-ok flex-none mt-[3px]" />
            <span className="min-w-0">
              Connected as <span className="font-medium text-fg">{cf.account_name ?? cf.account_id}</span>
              <span className="text-faint"> · </span>token <span className="mono text-fg-2">••••{cf.token_last4}</span>
              <span className="text-faint"> · </span><span className="text-muted">{fromSecret ? "CF_API_TOKEN secret" : "saved in Settings"}</span>
              {cf.verified_at && <span className="block text-[12px] text-faint">Checked <Time value={cf.verified_at} /></span>}
            </span>
          </span>
        ) : hasToken ? (
          <span className="text-muted">
            {fromSecret ? <>Using the <span className="mono text-fg-2">CF_API_TOKEN</span> secret</> : <>Token <span className="mono text-fg-2">••••{cf.token_last4}</span> saved</>}
            {needsAccount ? ". Pick the account to use." : cf.verified_at ? ", but it isn't connected." : ". Not checked yet."}
          </span>
        ) : (
          <span className="text-muted">Not connected. Add domains with <span className="mono text-fg-2">npm run setup</span>, or paste a token to do it from here.</span>
        )}
      </div>

      {needsAccount && (
        <div className="flex flex-wrap items-center gap-2">
          <Select className="max-w-[280px]" aria-label="Cloudflare account" value={account} placeholder="Choose an account" onChange={setAccount}
            options={(cf.accounts ?? []).map((a) => ({ value: a.id, label: a.name }))} />
          <Button variant="primary" disabled={!account} busy={busy === "account"} onClick={() => run("account", { cloudflare: { account_id: account } })}>Use account</Button>
        </div>
      )}

      {hasToken && !cf.connected && !needsAccount && (
        <div><Button variant="secondary" busy={busy === "verify"} onClick={() => run("verify", { cloudflare: { verify: true } })}>Check token</Button></div>
      )}

      {cf.connected && cf.missing_permissions.length > 0 && (
        <p className="text-[12px] text-warn leading-[1.5]">
          This token can't read: <span className="mono">{cf.missing_permissions.join(", ")}</span>. Onboarding will stop at that step until you add it.
        </p>
      )}

      {!fromSecret && (
        <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (token.trim()) void run("save", { cloudflare: { api_token: token.trim() } }, () => setToken("")); }}>
          <Field error={error ?? undefined}>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="password" mono autoComplete="off" spellCheck={false} aria-label="Cloudflare API token" className="flex-1 min-w-[200px]"
                placeholder={cf.source === "dashboard" ? "Paste a new token to replace it" : "Paste a Cloudflare API token"}
                value={token} onChange={(e) => setToken(e.target.value)} invalid={!!error}
              />
              <Button type="submit" variant="primary" disabled={!token.trim()} busy={busy === "save"}>Save</Button>
              {cf.source === "dashboard" && (
                <Button variant="ghost" busy={busy === "disconnect"} onClick={() => run("disconnect", { cloudflare: { api_token: null } })}>Disconnect</Button>
              )}
            </div>
          </Field>
        </form>
      )}
      {fromSecret && (
        <p className="text-[12px] text-faint leading-[1.5]">
          Set in the Worker's secrets, so it can't be changed here. To disconnect, run <span className="mono text-fg-2">npx wrangler secret delete CF_API_TOKEN</span>.
          {error && <span className="field-error"><WarningCircle size={12} weight="bold" className="flex-none" />{error}</span>}
        </p>
      )}

      {!hasToken && (
        <p className="text-[12px] text-muted leading-[1.5]">
          <a className="link inline-flex" href={CF_TOKEN_URL} target="_blank" rel="noreferrer">Create a token <ArrowSquareOut size={12} /></a>
          {" "}with <span className="mono text-fg-2">{CF_PERMISSIONS.join(", ")}</span>. It stays in this Worker's database and is never shown again.
        </p>
      )}
    </div>
  );
}
