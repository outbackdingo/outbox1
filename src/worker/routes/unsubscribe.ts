import { Hono, type Context } from "hono";
import type { AppEnv, Env } from "../env";
import {
  PREVIEW_EMAIL,
  isInertToken,
  maskEmail,
  resubscribeContact,
  setTopicSubscriptions,
  unsubscribeContact,
  verifyUnsubToken,
  type UnsubPayload,
} from "../lib/unsubscribe";
import { loadSettings, resolveSenderName } from "./settings";

// Hosted unsubscribe / preference page (FEATURE_PLAN §4.3, DESIGN_SPEC §5.16). Mounted at /u, PUBLIC.
//   GET  /u/preview?token=   the page with sample data (dashboard iframes; token signed for preview@outbox.local)
//   GET  /u/:token           the page (never changes anything: link scanners prefetch GETs)
//   POST /u/:token           RFC 8058 one-click → 200, empty body
//   POST /u/:token/preferences  form post → 303 back to the GET
export const unsubscribePage = new Hono<AppEnv>();

type View = "default" | "unsubscribed" | "invalid";
type Notice = "saved" | "resubscribed" | null;

interface TopicRow {
  id: string;
  name: string;
  description: string | null;
  default_subscription: "opt_in" | "opt_out";
  visibility: "public" | "private";
  subscription: "opt_in" | "opt_out" | null;
}

interface PageModel {
  view: View;
  notice: Notice;
  test: boolean;
  token: string | null;
  maskedEmail: string;
  topics: TopicRow[];
  /** Resubscribe button on the Unsubscribed view (hidden when there is no contact to resubscribe). */
  canResubscribe: boolean;
  sender: string;
  postal: string | null;
  title: string;
  description: string | null;
  logoUrl: string | null;
  /** Form target override (preview mode posts back to the preview). */
  action: string | null;
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const CHECK_SVG = `<svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="#1c0b00" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// ~3.5 KB. Light: #fafafa / #111. Dark: dashboard tokens. One accent (#ff8f3f) for the primary fill and the
// checked state in both schemes; danger only for errors. No shadows, no underlines on buttons, no boxes in boxes.
const CSS = `
:root{color-scheme:light dark;--bg:#fafafa;--fg:#111113;--fg2:#3a3a40;--muted:#5d5d66;--line:rgba(0,0,0,.09);--line2:rgba(0,0,0,.18);--hover:rgba(0,0,0,.03);--accent:#ff8f3f;--accent-h:#f07a26;--ink:#1c0b00;--danger:#b93535;--focus:#c2560a}
@media (prefers-color-scheme:dark){:root{--bg:#0f0f11;--fg:#ededef;--fg2:#c2c2c8;--muted:#8d8d96;--line:rgba(255,255,255,.07);--line2:rgba(255,255,255,.16);--hover:rgba(255,255,255,.035);--accent-h:#ffa463;--danger:#ef7b7b;--focus:#ff8f3f}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 "Geist",ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:440px;padding:64px 24px 48px;margin:0 0 0 max(0px,calc(50% - 300px))}
.logo{display:block;height:32px;width:auto;max-width:160px;margin:0 0 32px;object-fit:contain}
h1{font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.01em;margin:0}
.sub{margin:4px 0 0;color:var(--muted);font-size:14px}
.desc{margin:16px 0 0;color:var(--fg2)}
.note{margin:0 0 24px;padding:2px 0 2px 12px;border-left:2px solid var(--line2);color:var(--muted);font-size:13px}
.ok{display:flex;align-items:center;gap:8px;margin:0 0 24px;font-size:13px;font-weight:500}
.ok i{display:inline-grid;place-items:center;width:18px;height:18px;border-radius:50%;background:var(--accent)}
form{margin:28px 0 0}
fieldset{border:0;margin:0;padding:0;min-width:0}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.row{display:grid;grid-template-columns:18px 1fr;gap:12px;align-items:start;padding:14px 0;border-top:1px solid var(--line);cursor:pointer}
.all{margin-top:20px;border-bottom:1px solid var(--line)}
.n{display:block;font-size:14px;font-weight:500}
.d{display:block;margin-top:2px;font-size:13px;color:var(--muted)}
input[type=checkbox]{appearance:none;-webkit-appearance:none;width:18px;height:18px;margin:1px 0 0;border:1.5px solid var(--line2);border-radius:5px;background:transparent;display:grid;place-items:center;cursor:pointer}
input[type=checkbox]:checked{background:var(--accent);border-color:var(--accent)}
input[type=checkbox]:checked::after{content:"";width:9px;height:5px;border:solid var(--ink);border-width:0 0 2px 2px;transform:translateY(-1px) rotate(-45deg)}
input:focus-visible,.btn:focus-visible,a:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.actions{display:flex;gap:8px;margin-top:24px}
.btn{appearance:none;font:inherit;font-size:14px;font-weight:500;height:36px;padding:0 16px;border-radius:8px;cursor:pointer;border:1px solid transparent;transition:background .15s,transform .1s}
.btn:active{transform:translateY(1px)}
.primary{background:var(--accent);color:var(--ink)}
.primary:hover{background:var(--accent-h)}
.secondary{background:transparent;color:var(--fg);border-color:var(--line2)}
.secondary:hover{background:var(--hover)}
footer{margin-top:56px;font-size:12px;color:var(--muted)}
@media (prefers-reduced-motion:reduce){.btn{transition:none}}
`.replace(/\n/g, "");

function renderPage(m: PageModel): string {
  const parts: string[] = [];
  if (m.logoUrl) parts.push(`<img class="logo" src="${esc(m.logoUrl)}" alt="${esc(m.sender)}">`);
  if (m.test && m.view !== "invalid") parts.push(`<p class="note" role="note">This is a test link from a test send. Nothing will change.</p>`);
  if (m.notice && m.view === "default") {
    const msg = m.notice === "saved" ? "Preferences saved." : "You're resubscribed.";
    parts.push(`<p class="ok" role="status"><i>${CHECK_SVG}</i>${msg}</p>`);
  }
  const action = esc(m.action ?? `/u/${m.token}/preferences`);

  if (m.view === "invalid") {
    parts.push(
      `<h1>This link doesn't work</h1>`,
      `<p class="sub">It may be incomplete. Copy the full link from the email, or reply to the email to unsubscribe.</p>`,
    );
  } else if (m.view === "unsubscribed") {
    parts.push(
      `<h1>You're unsubscribed</h1>`,
      `<p class="sub">You won't get broadcasts from ${esc(m.sender)}. Transactional email (receipts, sign-in codes) still arrives.</p>`,
    );
    if (m.canResubscribe)
      parts.push(`<form method="post" action="${action}"><div class="actions"><button class="btn secondary" type="submit" name="action" value="resubscribe">Resubscribe</button></div></form>`);
  } else {
    parts.push(`<h1>${esc(m.title)}</h1>`, `<p class="sub">for ${esc(m.maskedEmail)}</p>`);
    if (m.description) parts.push(`<p class="desc">${esc(m.description)}</p>`);
    if (m.topics.length) {
      const rows = m.topics
        .map((t) => {
          const checked = (t.subscription ?? t.default_subscription) === "opt_in";
          const id = `t-${esc(t.id)}`;
          return (
            `<label class="row" for="${id}"><input type="checkbox" id="${id}" name="topic" value="${esc(t.id)}"${checked ? " checked" : ""}>` +
            `<span><span class="n">${esc(t.name)}</span>${t.description ? `<span class="d">${esc(t.description)}</span>` : ""}</span></label>`
          );
        })
        .join("");
      parts.push(
        `<form method="post" action="${action}">`,
        `<fieldset><legend class="vh">Topics you get email about</legend>${rows}</fieldset>`,
        `<input type="hidden" name="shown" value="${esc(m.topics.map((t) => t.id).join(","))}">`,
        `<label class="row all" for="all"><input type="checkbox" id="all" name="all" value="1">` +
          `<span><span class="n">Unsubscribe from all broadcasts</span><span class="d">Transactional email (receipts, sign-in codes) still arrives.</span></span></label>`,
        `<div class="actions"><button class="btn primary" type="submit" name="action" value="save">Save</button></div>`,
        `</form>`,
      );
    } else {
      parts.push(
        `<p class="desc">You get updates from ${esc(m.sender)}.</p>`,
        `<form method="post" action="${action}"><div class="actions"><button class="btn primary" type="submit" name="action" value="unsubscribe">Unsubscribe</button></div></form>`,
      );
    }
  }

  const postal = m.postal ? m.postal.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(", ") : "";
  parts.push(`<footer>Sent by ${esc(m.sender)}${postal ? ` · ${esc(postal)}` : ""}</footer>`);

  const docTitle = m.view === "invalid" ? "Link not valid" : m.view === "unsubscribed" ? "Unsubscribed" : m.title;
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">` +
    `<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">` +
    `<title>${esc(docTitle)}</title><style>${CSS}</style></head><body><main>${parts.join("")}</main></body></html>`
  );
}

const SECURITY_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; form-action 'self'; frame-ancestors 'self'; base-uri 'none'",
};

function html(c: Context<AppEnv>, body: string, status: 200 | 400 = 200) {
  return c.html(body, status, SECURITY_HEADERS);
}

function empty(c: Context<AppEnv>, status: 200 | 400) {
  const headers = { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" };
  return status === 200 ? c.body(null, 200, headers) : c.body("Invalid link", 400, headers);
}

async function loadTopics(env: Env, contactId: string | null, tokenTopic: string | undefined): Promise<TopicRow[]> {
  try {
    const { results } = await env.DB.prepare(
      `SELECT t.id, t.name, t.description, t.default_subscription, t.visibility, ct.subscription
       FROM topics t LEFT JOIN contact_topics ct ON ct.topic_id = t.id AND ct.contact_id = ?
       WHERE t.visibility = 'public' OR ct.subscription = 'opt_in' OR t.id = ?
       ORDER BY t.created_at ASC, t.id ASC LIMIT 100`,
    )
      .bind(contactId ?? "", tokenTopic ?? "")
      .all<TopicRow>();
    return results;
  } catch {
    return []; // topics table not migrated yet
  }
}

const findContact = (env: Env, email: string) =>
  env.DB.prepare("SELECT id, unsubscribed FROM contacts WHERE email = ?").bind(email).first<{ id: string; unsubscribed: number }>();

async function baseModel(env: Env): Promise<Omit<PageModel, "view" | "notice" | "test" | "token" | "maskedEmail" | "topics" | "canResubscribe" | "action">> {
  const s = await loadSettings(env);
  return {
    sender: await resolveSenderName(env, s),
    postal: s.postal_address ?? null,
    title: s.pref_title || "Email preferences",
    description: s.pref_description ?? null,
    logoUrl: s.pref_logo_url && s.pref_logo_url.startsWith("https://") ? s.pref_logo_url : null,
  };
}

const noticeFrom = (q: (k: string) => string | undefined): Notice =>
  q("saved") === "1" || q("s") === "saved" ? "saved" : q("s") === "resubscribed" ? "resubscribed" : null;

async function invalidPage(c: Context<AppEnv>) {
  const base = await baseModel(c.env);
  return html(c, renderPage({ ...base, view: "invalid", notice: null, test: false, token: null, maskedEmail: "", topics: [], canResubscribe: false, action: null }), 400);
}

/**
 * Preview mode: sample recipient and public topics, rendered from the saved settings only. Text never comes from the
 * URL (anyone holding a preview token could otherwise put their own copy on the owner's domain).
 */
async function renderPreviewPage(c: Context<AppEnv>, token: string) {
  const q = (k: string) => c.req.query(k);
  const base = await baseModel(c.env);
  const state = q("state");
  if (state === "invalid") return html(c, renderPage({ ...base, view: "invalid", notice: null, test: false, token: null, maskedEmail: "", topics: [], canResubscribe: false, action: null }));
  const model: PageModel = {
    ...base,
    view: state === "unsubscribed" ? "unsubscribed" : "default",
    notice: state === "saved" ? "saved" : state === "resubscribed" ? "resubscribed" : noticeFrom(q),
    test: false,
    token,
    maskedEmail: maskEmail("reader@example.com"),
    topics: await loadTopics(c.env, null, undefined),
    canResubscribe: true,
    action: `/u/${token}/preferences`,
  };
  return html(c, renderPage(model));
}

unsubscribePage.get("/preview", async (c) => {
  const token = c.req.query("token") ?? "";
  const p = await verifyUnsubToken(c.env, token);
  if (!p || p.e !== PREVIEW_EMAIL) return invalidPage(c);
  return renderPreviewPage(c, token);
});

unsubscribePage.get("/:token", async (c) => {
  const token = c.req.param("token");
  const p = await verifyUnsubToken(c.env, token);
  if (!p) return invalidPage(c);
  if (p.e === PREVIEW_EMAIL) return renderPreviewPage(c, token);

  const q = (k: string) => c.req.query(k);
  const base = await baseModel(c.env);
  const contact = await findContact(c.env, p.e);
  const test = isInertToken(p);
  const forced = test ? q("s") : undefined; // test tokens show the outcome without changing anything

  let view: View = "default";
  if (forced === "unsubscribed") view = "unsubscribed";
  else if (!test && (!contact || contact.unsubscribed === 1)) view = "unsubscribed"; // deleted contacts never error

  const model: PageModel = {
    ...base,
    view,
    notice: noticeFrom(q),
    test,
    token,
    maskedEmail: maskEmail(p.e),
    topics: view === "default" ? await loadTopics(c.env, contact?.id ?? null, p.t) : [],
    canResubscribe: test || !!contact,
    action: null,
  };
  return html(c, renderPage(model));
});

/** RFC 8058 one-click: the mail client POSTs `List-Unsubscribe=One-Click`. 200 with an empty body, always. */
unsubscribePage.post("/:token", async (c) => {
  const p = await verifyUnsubToken(c.env, c.req.param("token"));
  if (!p) return empty(c, 400);
  if (!isInertToken(p)) await unsubscribeContact(c.env, p.e, { topicId: p.t ?? null, broadcastId: p.b ?? null });
  return empty(c, 200);
});

unsubscribePage.get("/:token/preferences", (c) => c.redirect(`/u/${c.req.param("token")}`, 303));

unsubscribePage.post("/:token/preferences", async (c) => {
  const token = c.req.param("token");
  const p = await verifyUnsubToken(c.env, token);
  if (!p) return invalidPage(c);

  let body: Record<string, string | File | (string | File)[]> = {};
  try {
    body = await c.req.parseBody({ all: true });
  } catch {
    /* empty or non-form body: treat as Save with nothing checked */
  }
  const str = (v: unknown) => (typeof v === "string" ? v : Array.isArray(v) && typeof v[0] === "string" ? v[0] : "");
  const list = (v: unknown) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).filter((x): x is string => typeof x === "string");
  const action = str(body.action) || "save";
  const all = str(body.all) === "1";
  const kind: "resubscribe" | "unsubscribe" | "save" = action === "resubscribe" ? "resubscribe" : action === "unsubscribe" || all ? "unsubscribe" : "save";

  const home = p.e === PREVIEW_EMAIL ? `/u/preview?token=${encodeURIComponent(token)}&` : `/u/${token}?`;
  if (isInertToken(p)) {
    const s = kind === "resubscribe" ? "state=resubscribed" : kind === "unsubscribe" ? "state=unsubscribed" : "state=saved";
    // Preview reads `state`, test tokens read `s`.
    return c.redirect(p.e === PREVIEW_EMAIL ? `${home}${s}` : `${home}${s.replace("state=", "s=")}`, 303);
  }

  const contact = await findContact(c.env, p.e);
  if (!contact) return c.redirect(`/u/${token}`, 303);

  if (kind === "resubscribe") {
    await resubscribeContact(c.env, p.e);
    return c.redirect(`${home}s=resubscribed`, 303);
  }
  if (kind === "unsubscribe") {
    await unsubscribeContact(c.env, p.e, { broadcastId: p.b ?? null });
    return c.redirect(`/u/${token}`, 303);
  }

  await savePreferences(c.env, p, contact.id, list(body.topic), str(body.shown));
  return c.redirect(`${home}saved=1`, 303);
});

async function savePreferences(env: Env, p: UnsubPayload, contactId: string, checked: string[], shownRaw: string) {
  const shown = new Set(shownRaw.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 100));
  if (!shown.size) return;
  const on = new Set(checked);
  const current = await loadTopics(env, contactId, p.t);
  const changes = current
    .filter((t) => shown.has(t.id))
    .map((t) => ({ id: t.id, subscription: (on.has(t.id) ? "opt_in" : "opt_out") as "opt_in" | "opt_out", was: t.subscription ?? t.default_subscription }))
    .filter((t) => t.subscription !== t.was)
    .map(({ id, subscription }) => ({ id, subscription }));
  const changed = await setTopicSubscriptions(env, contactId, changes);
  if (p.b && p.t && changed.some((t) => t.id === p.t && t.subscription === "opt_out")) {
    await env.DB.prepare("UPDATE broadcasts SET unsubscribed_count = unsubscribed_count + 1 WHERE id = ?").bind(p.b).run();
  }
}
