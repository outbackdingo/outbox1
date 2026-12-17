import { useEffect, useState } from "react";
import { Eye, EyeSlash, WarningCircle } from "@phosphor-icons/react";
import { saveToken, useAuth } from "./api";
import { BrandMark, Button, Field } from "./ui";
import mascot from "../../site/assets/mascot-sm.png";
import postmark from "../../site/assets/cancel.svg";

function MailArtwork() {
  return (
    <section className="mail-art hidden lg:grid" aria-hidden="true">
      <div className="mail-seal">
        <div className="mail-stamp">
          <span>First class</span>
          <img src={mascot} alt="" width="160" height="104" />
          <strong>Orangepost</strong>
        </div>
        <img className="mail-cancel" src={postmark} alt="" width="365" height="162" />
      </div>
    </section>
  );
}

export function Login() {
  useEffect(() => { document.title = "Sign in · Orangepost"; }, []);
  const { error: kicked } = useAuth();
  const [token, setToken] = useState("");
  const [show, setShow] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const t = token.trim();
    if (!t) { setErr("Paste your admin token or a full-access API key."); return; }
    setBusy(true); setErr(null);
    // Check the candidate token before committing it, so a rejection keeps this form (and its message) mounted.
    let res: Response;
    try {
      res = await fetch("/stats?days=1", { headers: { Authorization: `Bearer ${t}` } });
    } catch {
      setErr("Couldn't reach this Orangepost deployment. Check that the worker is running.");
      setBusy(false);
      return;
    }
    if (res.ok) { saveToken(t); return; }
    let body: { name?: string; message?: string } | null = null;
    try { body = await res.json(); } catch { /* empty body */ }
    setErr(
      res.status === 401 || res.status === 403
        ? body?.name === "restricted_api_key"
          ? "That key is restricted to sending. Use the admin token or a full-access key."
          : body?.name === "weak_admin_token" && body.message
            ? body.message
            : "That token was rejected. Check it and try again."
        : body?.message ?? `Sign-in failed (${res.status}).`,
    );
    setBusy(false);
  }

  const shown = err ?? kicked;
  return (
    <div className="stage">
      <main className="frame !flex-row">
        <section className="flex flex-col justify-center w-full items-center lg:w-[43%] lg:flex-none min-h-[100dvh] lg:min-h-0 pad py-12 overflow-y-auto">
          <form onSubmit={submit} className="w-full max-w-[348px] my-auto reveal" noValidate>
            <BrandMark size={42} />
            <h1 className="text-[30px] tracking-[-0.045em] font-semibold mt-10">Sign in</h1>
            <p className="text-[13px] text-muted mt-1 leading-[1.55]">
              Use the admin token from <span className="mono text-fg-2">npm run setup</span> or a full-access API key for this deployment.
            </p>
            <Field label="Admin token" htmlFor="admin-token" className="mt-6">
              <div className="relative">
                <input
                  id="admin-token" className="input mono !pr-[38px]" type={show ? "text" : "password"} autoComplete="current-password" spellCheck={false} autoFocus
                  placeholder="ob_… or your admin token" value={token} onChange={(e) => setToken(e.target.value)} aria-invalid={!!shown || undefined}
                  aria-describedby={shown ? "login-error" : undefined}
                />
                <button type="button" className="icon-btn absolute right-[3px] top-1/2 -translate-y-1/2 !w-[26px] !h-[26px]" aria-label={show ? "Hide token" : "Show token"} onClick={() => setShow((s) => !s)}>
                  {show ? <EyeSlash size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </Field>
            <Button type="submit" variant="primary" kbd="↵" busy={busy} className="w-full mt-4 justify-center">Sign in</Button>
            {shown && (
              <p id="login-error" role="alert" className="flex items-start gap-2 text-[12.5px] text-danger mt-3 pop-in">
                <WarningCircle size={14} weight="bold" className="mt-[1px] flex-none" />
                <span className="min-w-0 break-words">{shown}</span>
              </p>
            )}
            <p className="text-[12px] text-faint mt-10 leading-[1.5]">This browser saves your token until you sign out.</p>
          </form>
        </section>
        <MailArtwork />
      </main>
    </div>
  );
}

export default Login;
