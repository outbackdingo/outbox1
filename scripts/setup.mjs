#!/usr/bin/env node
// One-command setup for Orangepost: `npm run setup`.
//
// Idempotent. Every step checks first, so re-running it also works as a doctor.
// Node >= 18, built-ins only. Cloudflare work goes through `npx wrangler`.
//
// Flags:
//   --domain <d>    sending domain, e.g. mail.example.com (asked if missing)
//   --account <id>  Cloudflare account id (only needed with several accounts)
//   --yes           never prompt; fail if something is missing
//   --skip-deploy   do everything except build, migrate and deploy
//   --dry-run       print what would change, run only read-only commands
//   --local         local dev bootstrap only (.dev.vars + local D1 migrations)

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, copyFileSync, unlinkSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WRANGLER_JSONC = join(ROOT, "wrangler.jsonc");
const LOCAL_FILE = join(ROOT, ".outbox.local.json");
const DB_NAME = "outbox";
const QUEUES = ["outbox-events", "outbox-webhooks", "outbox-events-dlq", "outbox-webhooks-dlq"];
const EVENTS_QUEUE = "outbox-events";
// Fallback if the Cloudflare event catalogue can't be fetched.
const FALLBACK_EVENTS = [
  "message.delivered",
  "message.deferred",
  "message.bounced",
  "message.failed",
  "message.rejected",
  "message.complained",
];

// ---------------------------------------------------------------- args

const args = parseArgs(process.argv.slice(2));
const DRY = args["dry-run"] === true;
const YES = args.yes === true;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const [k, inline] = a.slice(2).split("=");
    if (["domain", "account"].includes(k)) out[k] = inline ?? argv[++i];
    else out[k] = true;
  }
  return out;
}

// ---------------------------------------------------------------- output

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const dim = c(2), bold = c(1), green = c(32), red = c(31), yellow = c(33), cyan = c(36);
const ok = (m) => console.log(`  ${green("✓")} ${m}`);
const info = (m) => console.log(`  ${cyan("→")} ${m}`);
const warn = (m) => console.log(`  ${yellow("!")} ${m}`);
const bad = (m) => console.log(`  ${red("✗")} ${m}`);
const note = (m) => console.log(`    ${dim(m)}`);
const would = (m) => console.log(`  ${yellow("·")} ${dim("dry-run, would:")} ${m}`);

let stepNo = 0;
let stepTotal = 7;
function step(title) {
  stepNo++;
  console.log(`\n${bold(`[${stepNo}/${stepTotal}]`)} ${bold(title)}`);
}

class SetupError extends Error {}
function fail(msg, hint) {
  const e = new SetupError(msg);
  e.hint = hint;
  throw e;
}

// ---------------------------------------------------------------- process helpers

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

/** Run a command and capture output. Never inherits stdio. */
function capture(cmd, cmdArgs, opts = {}) {
  const r = spawnSync(cmd, cmdArgs, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", WRANGLER_SEND_METRICS: "false" },
    maxBuffer: 32 * 1024 * 1024,
    ...opts,
  });
  return {
    code: r.status ?? 1,
    stdout: stripAnsi(r.stdout ?? ""),
    stderr: stripAnsi(r.stderr ?? ""),
    all: stripAnsi((r.stdout ?? "") + (r.stderr ?? "")),
  };
}

const wr = (a) => capture("npx", ["--yes", "wrangler", ...a]);
const shown = (a) => `npx wrangler ${a.join(" ")}`;

/** Run with the terminal attached (login, build, migrations). */
function inherit(cmd, cmdArgs) {
  const r = spawnSync(cmd, cmdArgs, { cwd: ROOT, stdio: "inherit" });
  return r.status ?? 1;
}

/** Last non-empty useful line of wrangler output, for error messages. */
function tail(out) {
  const lines = out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^[⛅─]/.test(l) && !l.includes("Logs were written"));
  return lines.slice(-4).join("\n      ");
}

function extractJson(text) {
  const open = Math.min(...["{", "["].map((ch) => (text.indexOf(ch) === -1 ? Infinity : text.indexOf(ch))));
  if (!Number.isFinite(open)) return null;
  const close = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  try {
    return JSON.parse(text.slice(open, close + 1));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- prompts

async function ask(question, def) {
  if (YES || !process.stdin.isTTY) return def ?? "";
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const suffix = def ? ` ${dim(`(${def})`)}` : "";
  const answer = await new Promise((res) => rl.question(`  ? ${question}${suffix} `, res));
  rl.close();
  return answer.trim() || def || "";
}

// ---------------------------------------------------------------- local config

function readLocal() {
  try {
    return JSON.parse(readFileSync(LOCAL_FILE, "utf8"));
  } catch {
    return {};
  }
}

function writeLocal(data) {
  writeFileSync(LOCAL_FILE, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
}

const newToken = () => randomBytes(32).toString("base64url");

// ---------------------------------------------------------------- local dev bootstrap

async function setupLocal() {
  stepTotal = 2;
  step("Local dev variables (.dev.vars)");
  const dst = join(ROOT, ".dev.vars");
  const src = join(ROOT, ".dev.vars.example");
  if (existsSync(dst)) {
    ok(".dev.vars already exists, leaving it alone");
  } else if (DRY) {
    would("copy .dev.vars.example to .dev.vars with a random ADMIN_TOKEN");
  } else {
    copyFileSync(src, dst);
    const token = newToken();
    const body = readFileSync(dst, "utf8");
    const next = /^ADMIN_TOKEN=.*$/m.test(body)
      ? body.replace(/^ADMIN_TOKEN=.*$/m, `ADMIN_TOKEN=${token}`)
      : `${body.trimEnd()}\nADMIN_TOKEN=${token}\n`;
    writeFileSync(dst, next, { mode: 0o600 });
    ok("created .dev.vars with a random ADMIN_TOKEN");
    note(`ADMIN_TOKEN=${token}`);
  }

  step("Local database migrations");
  if (DRY) {
    would("npm run db:migrate:local");
  } else {
    info("npm run db:migrate:local");
    if (inherit("npm", ["run", "db:migrate:local"]) !== 0) fail("Local migrations failed.", "Run `npm install` first, then try again.");
    ok("local D1 is up to date");
  }
  console.log(`\n${green("Done.")} Start the dev server with ${bold("npm run dev")} and sign in with the ADMIN_TOKEN from .dev.vars.\n`);
}

// ---------------------------------------------------------------- Cloudflare API

let auth = null; // { headers }
function getAuth() {
  if (auth) return auth;
  const r = wr(["auth", "token", "--json"]);
  const j = extractJson(r.stdout);
  if (!j?.token && !j?.key) fail("Couldn't read a Cloudflare credential from wrangler.", "Run `npx wrangler login` and try again.");
  auth = {
    headers: j.type === "api_key" || j.key
      ? { "X-Auth-Email": j.email, "X-Auth-Key": j.key ?? j.token }
      : { Authorization: `Bearer ${j.token}` },
  };
  return auth;
}

async function cf(path) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, { headers: getAuth().headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) {
    const msg = (body.errors ?? []).map((e) => e.message).join("; ") || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return body.result;
}

let zoneCache; // undefined = not looked up, null = not found
async function findZone(domain) {
  if (zoneCache !== undefined) return zoneCache;
  const labels = domain.split(".");
  for (let i = 0; i <= labels.length - 2; i++) {
    const name = labels.slice(i).join(".");
    try {
      const zones = await cf(`/zones?name=${encodeURIComponent(name)}`);
      if (zones?.length) {
        zoneCache = { id: zones[0].id, name: zones[0].name, accountId: zones[0].account?.id };
        return zoneCache;
      }
    } catch (e) {
      zoneCache = null;
      zoneError = e.message;
      return null;
    }
  }
  zoneCache = null;
  return null;
}
let zoneError = "";

// ---------------------------------------------------------------- steps

async function stepLogin() {
  step("Cloudflare login");
  let r = wr(["whoami", "--json"]);
  let who = r.code === 0 ? extractJson(r.stdout) : null;
  if (!who?.loggedIn) {
    if (DRY) {
      bad("not logged in to Cloudflare");
      fail("Not logged in.", "Run `npx wrangler login`, then re-run setup.");
    }
    if (YES || !process.stdin.isTTY) fail("Not logged in to Cloudflare.", "Run `npx wrangler login` (or set CLOUDFLARE_API_TOKEN), then re-run setup.");
    info("not logged in, opening the browser: npx wrangler login");
    if (inherit("npx", ["--yes", "wrangler", "login"]) !== 0) fail("Login failed.", "Run `npx wrangler login` and try again.");
    r = wr(["whoami", "--json"]);
    who = extractJson(r.stdout);
    if (!who?.loggedIn) fail("Still not logged in after `wrangler login`.");
  }
  const accounts = who.accounts ?? [];
  let account = accounts[0];
  if (accounts.length > 1) {
    const wanted = args.account ?? process.env.CLOUDFLARE_ACCOUNT_ID;
    account = accounts.find((a) => a.id === wanted || a.name === wanted);
    if (!account) {
      if (YES || !process.stdin.isTTY) {
        fail("This login has several Cloudflare accounts.", `Pick one with --account <id>:\n      ${accounts.map((a) => `${a.id}  ${a.name}`).join("\n      ")}`);
      }
      accounts.forEach((a, i) => console.log(`    ${i + 1}. ${a.name} ${dim(a.id)}`));
      const n = Number(await ask("Which account?", "1"));
      account = accounts[n - 1] ?? accounts[0];
    }
  }
  if (account) process.env.CLOUDFLARE_ACCOUNT_ID = account.id;
  ok(`logged in as ${who.email ?? who.authType}${account ? ` (${account.name})` : ""}`);
  return account;
}

async function stepDomain(saved) {
  step("Sending domain");
  let domain = (args.domain ?? saved.domain ?? "").toLowerCase().trim();
  if (!domain) {
    if (YES || !process.stdin.isTTY) fail("No sending domain given.", "Pass --domain mail.example.com");
    console.log(dim("    A domain or subdomain on Cloudflare, e.g. mail.example.com"));
    domain = (await ask("Sending domain?")).toLowerCase();
  }
  if (!/^(?!-)([a-z0-9-]+\.)+[a-z]{2,}$/.test(domain)) fail(`"${domain}" doesn't look like a domain.`, "Use something like mail.example.com");

  const zone = await findZone(domain);
  if (zone) ok(`zone ${zone.name} found ${dim(zone.id)}`);
  else {
    warn(`couldn't find a Cloudflare zone for ${domain}${zoneError ? ` (${zoneError})` : ""}`);
    note("Add the domain to Cloudflare first, or use a subdomain of a zone on this account.");
  }

  const list = wr(["email", "sending", "list"]);
  if (list.code !== 0) {
    fail("Couldn't list Email Sending domains.", `${tail(list.all)}\n      Email Sending needs the Workers Paid plan. Check it at dash.cloudflare.com > Billing.`);
  }
  const enabled = parseTableRows(list.stdout).some((row) => row[1] === domain && /^(yes|true)$/i.test(row[2]));
  if (enabled) {
    ok(`Email Sending already enabled for ${domain}`);
  } else if (DRY) {
    would(shown(["email", "sending", "enable", domain]));
  } else {
    info(shown(["email", "sending", "enable", domain]));
    const en = wr(["email", "sending", "enable", domain]);
    if (en.code !== 0) {
      fail(`Couldn't enable Email Sending for ${domain}.`, `${tail(en.all)}\n      Sending to arbitrary recipients needs the Workers Paid plan ($5/mo).\n      You can also onboard it by hand: dashboard > Compute & AI > Email Service > Email Sending.`);
    }
    ok(`enabled Email Sending for ${domain}`);
  }

  await checkDns(domain, zone);
  return { domain, zone };
}

/** Parse a box-drawing table into rows of cells (header row skipped). */
function parseTableRows(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.includes("│")) continue;
    const cells = line.split("│").slice(1, -1).map((s) => s.trim());
    if (cells.length < 2) continue;
    rows.push(cells);
  }
  return rows.slice(1);
}

async function checkDns(domain, zone) {
  const r = wr(["email", "sending", "dns", "get", domain]);
  if (r.code !== 0) {
    warn(`couldn't read DNS records: ${tail(r.all)}`);
    return;
  }
  const records = [];
  let cur = null;
  for (const raw of r.stdout.split("\n")) {
    const line = raw.trim();
    const head = line.match(/^(\w+) record:$/);
    if (head) {
      cur = { type: head[1] };
      records.push(cur);
    } else if (cur) {
      const kv = line.match(/^(Name|Content|Priority|TTL):\s*(.*)$/);
      if (kv) cur[kv[1].toLowerCase()] = kv[2];
    }
  }
  if (!records.length) {
    warn("no DNS records reported yet; Cloudflare may still be provisioning them");
    return;
  }
  if (!zone) {
    note(`${records.length} DNS records expected (MX, SPF, DKIM, DMARC). Run \`npx wrangler email sending dns get ${domain}\` to see them.`);
    return;
  }
  const missing = [];
  try {
    const seen = new Map();
    for (const rec of records) {
      const key = `${rec.type} ${rec.name}`;
      if (!seen.has(key)) {
        seen.set(key, await cf(`/zones/${zone.id}/dns_records?type=${rec.type}&name=${encodeURIComponent(rec.name)}`));
      }
      if (!seen.get(key).length) missing.push(key);
    }
  } catch (e) {
    warn(`couldn't verify DNS records (${e.message}); check with \`npx wrangler email sending dns get ${domain}\``);
    return;
  }
  const uniqueMissing = [...new Set(missing)];
  if (!uniqueMissing.length) ok(`DNS records present (MX, SPF, DKIM, DMARC)`);
  else {
    warn(`${uniqueMissing.length} DNS record set(s) missing in the zone:`);
    for (const m of uniqueMissing) note(m);
    note("Cloudflare usually adds these within a minute or two on its own zones. Re-run setup to check again, or add them from:");
    note(`npx wrangler email sending dns get ${domain}`);
  }
}

async function stepD1() {
  step("D1 database");
  const list = wr(["d1", "list", "--json"]);
  if (list.code !== 0) fail("Couldn't list D1 databases.", tail(list.all));
  const dbs = extractJson(list.stdout) ?? [];
  let db = dbs.find((d) => d.name === DB_NAME);
  if (db) ok(`database "${DB_NAME}" exists ${dim(db.uuid)}`);
  else if (DRY) {
    would(shown(["d1", "create", DB_NAME]));
    db = { uuid: "<new-database-id>" };
  } else {
    info(shown(["d1", "create", DB_NAME]));
    const cr = wr(["d1", "create", DB_NAME]);
    if (cr.code !== 0) fail(`Couldn't create the "${DB_NAME}" database.`, tail(cr.all));
    const id = cr.all.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
    if (id) db = { uuid: id };
    else {
      const again = extractJson(wr(["d1", "list", "--json"]).stdout) ?? [];
      db = again.find((d) => d.name === DB_NAME);
    }
    if (!db) fail("Created the database but couldn't read its id.", "Run `npx wrangler d1 list` and paste the id into wrangler.jsonc.");
    ok(`created database "${DB_NAME}" ${dim(db.uuid)}`);
  }

  const text = readFileSync(WRANGLER_JSONC, "utf8");
  const m = text.match(/("database_id"\s*:\s*")([^"]*)(")/);
  if (!m) fail("Couldn't find database_id in wrangler.jsonc.", `Set it by hand to ${db.uuid}.`);
  if (m[2] === db.uuid) ok("wrangler.jsonc already points at it");
  else if (DRY) would(`set database_id in wrangler.jsonc to ${db.uuid}`);
  else {
    writeFileSync(WRANGLER_JSONC, text.replace(/("database_id"\s*:\s*")[^"]*(")/, `$1${db.uuid}$2`));
    ok("wrote database_id into wrangler.jsonc");
  }
  return db.uuid;
}

async function stepQueues() {
  step("Queues");
  const list = wr(["queues", "list"]);
  if (list.code !== 0) fail("Couldn't list queues.", tail(list.all));
  // Names are single tokens; exact set membership avoids "outbox-events" matching "outbox-events-dlq".
  const existing = new Set(list.stdout.split(/[\s│|]+/).filter(Boolean));
  const created = new Set();
  for (const q of QUEUES) {
    if (existing.has(q)) {
      ok(`${q} already exists`);
    } else if (DRY) {
      would(shown(["queues", "create", q]));
    } else {
      info(shown(["queues", "create", q]));
      const r = wr(["queues", "create", q]);
      if (r.code !== 0 && !/already exists/i.test(r.all)) fail(`Couldn't create queue ${q}.`, `${tail(r.all)}\n      Queues need the Workers Paid plan.`);
      created.add(q);
      ok(`created ${q}`);
    }
  }
  return { existing, created };
}

async function stepSubscription(domain, zone, queueState) {
  step("Delivery-event subscription");
  const events = await eventNames();
  const eventsQueueKnown = queueState.existing.has(EVENTS_QUEUE) || queueState.created.has(EVENTS_QUEUE);

  const dashboardSteps = () => {
    warn("couldn't do this automatically. In the dashboard:");
    note(`Queues > ${EVENTS_QUEUE} > Subscriptions > Subscribe to events`);
    note(`Source: Email Sending, domain: ${domain}, events: ${events.join(", ")}`);
  };

  if (!zone) {
    dashboardSteps();
    return { subscribed: false, manual: true };
  }

  if (eventsQueueKnown) {
    const list = wr(["queues", "subscription", "list", EVENTS_QUEUE, "--json"]);
    if (list.code === 0) {
      const subs = extractJson(list.stdout);
      const arr = Array.isArray(subs) ? subs : subs?.result ?? subs?.subscriptions ?? [];
      const has = arr.some((s) => {
        const blob = JSON.stringify(s);
        return blob.includes("email.sending") && blob.includes(`"${domain}"`);
      });
      if (has) {
        ok(`${EVENTS_QUEUE} already subscribed to ${domain}`);
        return { subscribed: true };
      }
    } else {
      warn(`couldn't list subscriptions: ${tail(list.all)}`);
    }
  } else if (DRY) {
    note(`${EVENTS_QUEUE} doesn't exist yet, so there are no subscriptions to check`);
  }

  const create = [
    "queues", "subscription", "create", EVENTS_QUEUE,
    "--source", "email.sending",
    "--zone-id", zone.id,
    "--domain", domain,
    "--events", events.join(","),
  ];
  if (DRY) {
    would(shown(create));
    return { subscribed: false };
  }
  info(shown(create));
  const r = wr(create);
  if (r.code !== 0) {
    warn(tail(r.all));
    dashboardSteps();
    return { subscribed: false, manual: true };
  }
  ok(`subscribed ${EVENTS_QUEUE} to ${events.length} delivery events for ${domain}`);
  return { subscribed: true };
}

/** Event names come from Cloudflare's own catalogue so they stay correct as it changes. */
async function eventNames() {
  try {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    if (!accountId) return FALLBACK_EVENTS;
    const groups = await cf(`/accounts/${accountId}/event_subscriptions/sources`);
    for (const g of groups) {
      for (const s of g.sources ?? []) {
        if (s.type === "email.sending" && s.events?.length) return s.events.map((e) => e.name);
      }
    }
  } catch {
    /* fall through */
  }
  return FALLBACK_EVENTS;
}

async function stepDeploy({ domain, zoneId, databaseId, saved }) {
  step("Build, migrate and deploy");
  let token = saved.adminToken;
  if (token) ok("reusing the admin token from .outbox.local.json");
  else {
    token = newToken();
    info("generated a new admin token");
  }

  if (args["skip-deploy"]) {
    warn("--skip-deploy: not building or deploying");
    return { token, url: saved.url };
  }
  if (DRY) {
    would("npm run build:dashboard");
    would(shown(["d1", "migrations", "apply", "DB", "--remote"]));
    would(shown(["deploy", "--secrets-file", "<tmp file with ADMIN_TOKEN>"]));
    return { token, url: saved.url };
  }

  info("npm run build:dashboard");
  if (inherit("npm", ["run", "build:dashboard"]) !== 0) fail("Dashboard build failed.", "Run `npm install`, then `npm run build:dashboard` to see the error.");
  ok("dashboard built");

  info(shown(["d1", "migrations", "apply", "DB", "--remote"]));
  if (inherit("npx", ["--yes", "wrangler", "d1", "migrations", "apply", "DB", "--remote"]) !== 0) fail("Migrations failed.", "Check the error above, then re-run `npm run setup`.");
  ok("migrations applied");

  // Save progress before deploying so a failed deploy doesn't lose the token.
  writeLocal({ ...saved, domain, adminToken: token, databaseId, zoneId });

  const dir = mkdtempSync(join(tmpdir(), "outbox-secrets-"));
  const file = join(dir, "secrets.json");
  let url = saved.url;
  try {
    writeFileSync(file, JSON.stringify({ ADMIN_TOKEN: token }), { mode: 0o600 });
    info(shown(["deploy", "--secrets-file", "<tmp>"]));
    const d = wr(["deploy", "--secrets-file", file]);
    process.stdout.write(d.all.split("\n").filter((l) => l.trim()).map((l) => `    ${dim(l)}\n`).join(""));
    if (d.code !== 0) {
      fail("Deploy failed.", `${tail(d.all)}\n      Fix the error and re-run \`npm run setup\`; finished steps are skipped.`);
    }
    url = d.all.match(/https:\/\/[a-z0-9.-]+\.workers\.dev\b/i)?.[0] ?? url;
    ok(url ? `deployed to ${url}` : "deployed");
    if (!url) warn("couldn't read the Worker URL from the deploy output; see your Workers dashboard");
  } finally {
    try { unlinkSync(file); } catch {}
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  return { token, url };
}

/**
 * Register the domain in the deployed Orangepost so it shows up under Domains right away.
 * Idempotent (409 "already exists" is fine) and never fatal: a failure only warns.
 */
async function registerDomain(url, token, domain) {
  if (DRY) {
    would(`POST ${url ?? "<worker-url>"}/domains {"name":"${domain}"} with the admin token`);
    return;
  }
  if (!url || args["skip-deploy"]) return;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`${url.replace(/\/$/, "")}/domains`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: domain }),
      });
      if (res.status === 201) return ok(`registered ${domain} in Orangepost`);
      const body = await res.json().catch(() => ({}));
      if (res.status === 409 || /already exists/i.test(body?.message ?? "")) return ok(`${domain} is already registered in Orangepost`);
      if (res.status >= 500 && attempt < 3) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      return warn(`couldn't register ${domain} in Orangepost (HTTP ${res.status}${body?.message ? `: ${body.message}` : ""}). Add it under Domains in the dashboard.`);
    } catch (e) {
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      warn(`couldn't register ${domain} in Orangepost (${e?.message ?? e}). Add it under Domains in the dashboard.`);
    }
  }
}

// ---------------------------------------------------------------- main

async function main() {
  console.log(`${bold("Orangepost setup")}${DRY ? yellow("  (dry run: read-only commands only)") : ""}`);
  if (args.local) return setupLocal();

  const saved = readLocal();
  await stepLogin();
  const { domain, zone } = await stepDomain(saved);
  const databaseId = await stepD1();
  const queueState = await stepQueues();
  const sub = await stepSubscription(domain, zone, queueState);
  const { token, url } = await stepDeploy({ domain, zoneId: zone?.id, databaseId, saved });

  step("Save and finish");
  if (DRY) {
    would("write .outbox.local.json {domain, url, adminToken, databaseId, zoneId}");
    await registerDomain(url, token, domain);
    console.log(`\n${yellow("Dry run finished.")} Nothing was created, changed or deployed.\n`);
    return;
  }
  writeLocal({ domain, url, adminToken: token, databaseId, zoneId: zone?.id ?? null });
  ok("saved .outbox.local.json (gitignored)");
  await registerDomain(url, token, domain);

  const base = url ?? "https://outbox.<your-subdomain>.workers.dev";
  const line = "─".repeat(64);
  console.log(`\n${green(line)}\n${bold("  Orangepost is ready")}\n${green(line)}`);
  console.log(`  Dashboard    ${base}`);
  console.log(`  Admin token  ${token}`);
  console.log(dim("               saved in .outbox.local.json; this is your dashboard login"));
  console.log(`  Domain       ${domain}${sub.subscribed ? "" : yellow("   (delivery events not subscribed yet, see step 5)")}`);
  if (args["skip-deploy"]) console.log(yellow("  Not deployed (--skip-deploy)."));
  console.log(`\n  Send a test email (the admin token works as an API key):\n`);
  console.log(`  curl -X POST ${base}/emails \\
    -H "Authorization: Bearer ${token}" \\
    -H "Content-Type: application/json" \\
    -d '{"from":"Orangepost <hello@${domain}>","to":["you@example.com"],"subject":"Hello from Orangepost","html":"<p>It works.</p>"}'`);
  console.log(`\n  Then create a scoped API key in the dashboard for your app.\n  Re-run ${bold("npm run setup")} any time to check everything is still in place.\n`);
}

main().catch((e) => {
  console.log("");
  if (e instanceof SetupError) {
    bad(e.message);
    if (e.hint) console.log(`      ${e.hint}`);
  } else {
    bad(e?.message ?? String(e));
  }
  process.exit(1);
});
