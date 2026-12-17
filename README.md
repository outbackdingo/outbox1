<p align="center">
  <img src="docs/brand/hero.png" width="100%" alt="Orangepost — Your email. Your infrastructure.">
</p>

<p align="center">
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/0xpratzyy/orangepost"><img src="https://deploy.workers.cloudflare.com/button" height="32" alt="Deploy to Cloudflare"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#send-an-email">Send an email</a> ·
  <a href="#dashboard">Dashboard</a> ·
  <a href="#automations">Automations</a> ·
  <a href="#chatgpt-side-panel">ChatGPT</a> ·
  <a href="#api-reference">API reference</a> ·
  <a href="#differences-from-resend">Resend compatibility</a> ·
  <a href="./CONTRIBUTING.md">Contribute</a>
</p>

**Orangepost** is an open-source email API and dashboard that runs in your Cloudflare account. Send receipts and password resets from your app, schedule newsletters, and build follow-ups that respond to what each contact does.

Already using the Resend SDK? Set `RESEND_BASE_URL` to your Worker URL and use an Orangepost API key. See the [SDK example](#using-the-resend-sdk) and [compatibility notes](#differences-from-resend).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview.png">
  <img src="docs/screenshots/overview-light.png" width="100%" alt="Orangepost dashboard with a delivery chart, recent emails and sender reputation, using example data">
</picture>

## Quick start

Use Node.js 22.6 or newer and a domain on Cloudflare DNS. For delivery to arbitrary recipients, use the Workers Paid plan. The Free plan sends only to verified destinations.

```bash
git clone https://github.com/0xpratzyy/orangepost
cd orangepost
npm ci
npm run setup
```

Enter your sending domain when prompted. Setup enables Email Sending, creates the D1 database and queues, subscribes to delivery events, and deploys your Worker. Open the dashboard URL it prints and sign in with the generated admin token. Keep the token and `.outbox.local.json` private.

**Trying it locally?** After installing dependencies, use these commands in place of `npm run setup`. The local simulator accepts messages without sending mail or generating delivery events.

```bash
npm run setup:local
npm run dev
```

Open [localhost:8787](http://localhost:8787) and sign in with the local `ADMIN_TOKEN` from `.dev.vars`. See [Contributing](./CONTRIBUTING.md) for dashboard development and tests.

<details>
<summary>Setup options and manual deployment</summary>

Run `npm run setup -- --dry-run` to preview setup. The script also accepts `--domain`, `--account`, `--yes`, `--skip-deploy` and `--local`.

### Deploy to Cloudflare button

1. Click the button. Cloudflare copies the repo to your GitHub or GitLab account, creates the D1 database and queues, and deploys.
2. Keep the default queue names (`outbox-events`, `outbox-webhooks`). Set `ADMIN_TOKEN` to the output of `openssl rand -hex 32` (32 characters minimum; a placeholder is refused on a public URL).
3. Check that the deploy command is `npm run deploy` (Worker, Settings, Build).
4. Onboard your sending domain: Cloudflare dashboard, Email Service, Email Sending, add the domain. Or run `npx wrangler email sending enable mail.example.com`. Or connect a Cloudflare API token (see [Onboarding a domain from the dashboard](#onboarding-a-domain-from-the-dashboard)) and use Domains, Add domain, which does steps 4 and 5 for you.
5. Subscribe to delivery events: Queues, `outbox-events`, Subscriptions, source Email Sending, your domain, all `message.*` events. Once per sending domain. Without this nothing is marked delivered or bounced.
6. Open the `*.workers.dev` URL, sign in with the token and follow the onboarding flow and the Setup page, which checks each step and sends a test email.

If the button fails with `Authentication error [code: 10000]` on a D1 or queue step, the Workers Builds API token needs D1 Edit and Queues Edit. If the new repo only has a README or the Worker shows "Hello World", use `npm run setup` instead.

</details>

### Deploying and upgrading

```bash
npm run deploy   # builds the dashboard, applies remote D1 migrations, then wrangler deploy
```

Migrations run before the new code goes live, in that order, so the schema is always ready for the Worker. When upgrading an existing deployment, pull the new version and run `npm run deploy`. If you deploy some other way, run `npm run db:migrate` first. Never deploy new code against an unmigrated database.

The Worker, D1 database and queues keep the project's original name, `outbox`, so existing deployments upgrade in place. Only the product name changed.

## Send an email

Create a sending key under **API keys**. Set `ORANGEPOST_API_KEY` in your environment, then substitute your Worker URL, a verified sender and a recipient in the example below.

```bash
curl -X POST https://orangepost.example.com/emails \
  -H "Authorization: Bearer $ORANGEPOST_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "from": "Orangepost <hello@mail.example.com>",
    "to": ["customer@example.net"],
    "subject": "Your receipt",
    "html": "<p>Thanks for your order.</p>"
  }'
```

### Using the Resend SDK

Replace `https://orangepost.example.com` with the Worker URL printed by setup. Use an Orangepost API key (`ob_...`). The dashboard Setup page shows the same snippets with your URL filled in.

```bash
npm i resend
export RESEND_BASE_URL=https://orangepost.example.com
```

### Migrating an existing app with an AI agent

This repo ships a reusable Agent Skill at [`skills/migrate-to-orangepost/SKILL.md`](./skills/migrate-to-orangepost/SKILL.md) (compatible with Claude Code, Codex, Cursor, and Antigravity) that audits your existing email sends by risk, sets up subdomain isolation, migrates one low-stakes email type at a time, and keeps critical login/auth emails safe until your Cloudflare domain is warmed up:

```bash
npx skills add 0xpratzyy/orangepost
```

```ts
import { Resend } from "resend";

const resend = new Resend(process.env.ORANGEPOST_API_KEY); // ob_...

const { data, error } = await resend.emails.send({
  from: "Orangepost <hello@mail.example.com>",
  to: ["customer@example.net"],
  subject: "Your receipt",
  html: "<p>Thanks for your order.</p>",
});
```

Python works the same way: `pip install resend`, set `resend.api_key` and export `RESEND_BASE_URL`.

## Dashboard

| [Write a broadcast](docs/screenshots/composer-send.png) | [Manage your audience](docs/screenshots/audience.png) |
| --- | --- |
| [![Broadcast composer](docs/screenshots/composer-send.png)](docs/screenshots/composer-send.png) | [![Contact list and segments](docs/screenshots/audience.png)](docs/screenshots/audience.png) |
| Preview merge tags, review checks and pick a send window. | Import a CSV, build segments and manage subscriptions. |

[Sign in](docs/screenshots/login.png) · [Light dashboard](docs/screenshots/overview-light.png) · [Dark dashboard](docs/screenshots/overview.png)

## Automations

[Explore the builder in light and dark mode](https://orangepost.xyz/?view=automations#features)

[![Activation workflow with a three-day wait and two branches](site/assets/automations-light.webp)](https://orangepost.xyz/?view=automations#features)

Start with **Automations → New automation → Activation check-in**. A `user.created` event starts a three-day wait for `project.created` from the same contact. One branch updates the contact. The other sends a reminder when time runs out.

1. Set the sender on each email step. Use **Test → Dry run** to check both the received and timeout paths. Simulations skip external calls, contact changes and mail delivery.
2. Save and enable the workflow when ready. **Run live** executes the saved workflow with real side effects. **Send live event** runs all matching workflows and can wake waiting contacts.
3. Open **Runs** to inspect the steps a contact took or cancel a pending run. Edits apply to new runs. Pausing stops new runs and wake-ups. Deadlines keep counting, and events during the pause are not replayed.

Built-in triggers cover contact creation, updates and segment additions, plus email delivery, opens, clicks, bounces and incoming mail. Use **Events** to define a custom payload schema. For example, your server can start the recipe with this request once it is enabled.

```bash
curl "$RESEND_BASE_URL/events/send" \
  -H "Authorization: Bearer $ORANGEPOST_FULL_ACCESS_KEY" \
  -H "Content-Type: application/json" \
  -d '{"event":"user.created","email":"alex@example.com","payload":{"plan":"free"}}'
```

Send `project.created` with the same email to take the activation branch. Every event submission can start a new run, so deduplicate retries in your app. The Worker checks delays and timeouts once per minute. Existing installs need [the usual upgrade](#deploying-and-upgrading) to apply D1 migration `0017_automations.sql`.

## ChatGPT side panel

[![Orangepost automations list with the tool-calling ChatGPT chat side panel](site/assets/assistant.webp)](https://orangepost.xyz/?view=assistant#features)

Open **ChatGPT** from the sidebar or press **⌘J / Ctrl+J** on any page (including the Broadcast Composer and Visual Automation Builder). It is a persistent chat agent grounded in your live workspace and the exact page or item you are viewing, backed by 24 read/write tools:

- **Inspect live data:** 1–90 day delivery stats, emails and event timelines, contacts, segments (with filter previews), broadcasts, templates, automations, run logs, domains and suppressions.
- **Build & edit directly (draft-safe):** create or update automations, run dry-run simulations, draft broadcasts and templates, create dynamic segments, register custom events and upsert contacts. ChatGPT never sends live outbound mail automatically — new broadcasts stay drafts and new automations start disabled for your review.
- **Sign in with ChatGPT or API key:** click **Continue with ChatGPT** (OAuth 2.0 + PKCE using your ChatGPT Plus/Pro plan and live account model catalog), or set `npx wrangler secret put OPENAI_API_KEY` / save an API key in panel settings. Automations work without AI.
- **Data sharing:** chatting sends your messages, active page context (when enabled) and workspace metadata to OpenAI (domain names, template subjects, segment names, event schemas, automation definitions with webhook secrets scrubbed, and recent health stats). Dashboard credentials stay workspace-scoped in D1.

## Why Orangepost

- **One Cloudflare Worker.** D1 stores your messages, contacts and templates. Queues handle delivery events and webhook retries. Cloudflare Email Service sends and signs the mail.
- **Gradual sending.** Set a daily ramp and a send window. Pause automatically when bounces or complaints cross your limits.
- **MIT licensed.** Orangepost has no subscription fee. You pay Cloudflare for your account and usage.
- **Cloudflare policy note.** [Cloudflare Email Service](https://developers.cloudflare.com/email-service/) is intended for transactional email (not promotional marketing or cold outreach) — follow Cloudflare's acceptable use guidelines and keep hard bounces `<2%` and complaints `<0.1%`.

### Estimated monthly cost

| Monthly emails | Workers Paid | Sending | Total |
| ---: | ---: | ---: | ---: |
| 10,000 | $5.00 | $2.45 | **$7.45** |
| 50,000 | $5.00 | $16.45 | **$21.45** |
| 100,000 | $5.00 | $33.95 | **$38.95** |

These examples include the [Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) account fee once and assume the full [Email Sending](https://developers.cloudflare.com/email-service/platform/pricing/) allowance of 3,000 messages is available. Additional messages cost $0.35 per 1,000. Other usage charges can apply.

## Features

**Transactional**
- `POST /emails` and `POST /emails/batch` (up to 100, strict or permissive validation via `x-batch-validation`), Resend request and response shapes.
- `Idempotency-Key` (a replay returns the original; same key with a different payload returns 409).
- Scheduled sends (`scheduled_at` as ISO 8601 or `"in 10 minutes"`), reschedule with `PATCH`, cancel with `POST /emails/:id/cancel`.
- Attachments as base64 `content` or a remote `path`. Remote URLs must be https and public (private, loopback and link-local hosts are refused, redirects are re-checked, 10 s timeout). Limits: 25 MB per fetched file, 40 MB per email after base64. Inline images via `content_id`. Not supported in batch.
- `tags` and custom `headers`, `cc`, `bcc`, one `reply_to`, `template` with variables.
- Open and click tracking, optional (`TRACK_OPENS`, `TRACK_CLICKS`, or per domain).
- Delivery events from Cloudflare update status: delivered, delayed, bounced, complained, failed, suppressed.

**Webhooks**
- Resend-style payloads with Svix-compatible signatures (`svix-id`, `svix-timestamp`, `svix-signature`), retries with backoff through a queue, a delivery log, event history, replay of any event and signing-secret rotation.

**Domains**
- Domain list with DNS check, per-domain open and click tracking, and warmup: new domains start at 300 a day and grow 1.25x per healthy day up to 10,000, editable per domain.
- Account and domain health levels from bounce and complaint rates. At Suspended, broadcasts are blocked; with `HARD_SUSPEND=true` transactional mail is blocked too.

**Broadcasts**
- Compose in the dashboard or API against a segment, with a topic if you want opt-out per topic.
- Gradual warmup ramp: a starting volume and a growth factor, or a custom per-day schedule, with a day gap and a projection chart.
- Send window (start, end, timezone), pacing between sends, scheduled or immediate start, test sends, preflight checks (postal address, unsubscribe link, public URL, suppressions, typos).
- Safety: auto-pause on bounce or complaint thresholds (conservative, balanced, aggressive or custom), a hard stop at a high bounce rate, and a circuit breaker that pauses a broadcast for a while when sends keep failing for every recipient. Per-recipient retries with backoff.
- One-click unsubscribe: `List-Unsubscribe` and `List-Unsubscribe-Post` headers, a footer link, and a hosted preference page for topics. The page title, description and logo are settings.

**Audience**
- Contacts (global), segments, topics (opt-in or opt-out) and contact properties.
- Dynamic segments: a segment with a filter (email, name, property, created date, status, topic) matches live instead of holding a fixed list.
- CSV import with validation and retry, CSV export, suppressions (with batch add and remove).
- `/audiences` is a legacy alias over segments and contacts.

**Templates and editor**
- Templates with draft and published versions, restore, duplicate and preview with variables.
- A visual email editor. Images are uploaded to D1 (PNG, JPEG, GIF or WebP, up to 1.5 MB) and served from `/a/:file`.

**Inbound**
- Mail routed through Cloudflare Email Routing is stored and fires `email.received`. Read it with `GET /emails/receiving`.

**Operations**
- Request logs (`GET /logs`, `GET /logs/:id`), kept 30 days.
- Usage (`GET /usage`): 30 days of sent, delivered, bounced, complained and request counts, plus the current month.
- Optional daily digest email to your admin address (off by default).
- Alert email when a broadcast is paused.
- Dashboard: Overview, Emails, Broadcasts, Automations, Templates, Audience (with suppressions), Domains, Webhooks, API keys, Logs, Usage, Settings, Setup, a first-run onboarding flow, and light and dark themes. Most product choices (send window, pacing, warmup, safety preset, pause rules, postal address, preference page, digest) are dashboard Settings with sensible defaults.
- API keys are `full_access` or `sending_access` (optionally scoped to one domain), stored hashed.


## API reference

Every endpoint takes `Authorization: Bearer <api key or ADMIN_TOKEN>`. `sending_access` keys may call only `POST /emails` and `POST /emails/batch`; everything else needs `full_access`. Errors use Resend's shape: `{ "statusCode": 422, "name": "validation_error", "message": "..." }`. List endpoints take `limit`, `after` and `before`.

Compat: `R` matches a Resend endpoint, `X` is an Orangepost extension.

<details>
<summary><b>Emails</b></summary>

| Method and path | | Purpose |
|---|---|---|
| `POST /emails` | R | Send or schedule |
| `POST /emails/batch` | R | Send up to 100, no attachments |
| `GET /emails` | R | List (also `status`, `q`, `domain`, `broadcast_id`, `api_key_id`, `from`, `to`) |
| `GET /emails/metrics` | R | Aggregate metrics |
| `GET /emails/:id` | R | Retrieve |
| `PATCH /emails/:id` | R | Reschedule (`scheduled_at`) |
| `POST /emails/:id/cancel` | R | Cancel a scheduled email |
| `GET /emails/:id/events` | X | Event timeline |
| `GET /emails/:id/attachments`, `/:attachmentId` | R | Always 404, see differences below |
| `GET /emails/receiving` | R | List received emails |
| `GET /emails/receiving/:id` | R | Retrieve a received email |

</details>

<details>
<summary><b>Broadcasts</b></summary>

| Method and path | | Purpose |
|---|---|---|
| `POST /broadcasts` | R | Create |
| `GET /broadcasts` | R | List |
| `GET /broadcasts/:id` | R | Retrieve |
| `PATCH /broadcasts/:id` | R | Update |
| `DELETE /broadcasts/:id` | R | Delete a draft or scheduled broadcast |
| `POST /broadcasts/:id/send` | R | Send or schedule |
| `GET /broadcasts/:id/recipients` | X | Recipients with status, opens, clicks |
| `GET /broadcasts/:id/clicked-links` | X | Clicked links |
| `GET /broadcasts/:id/events` | X | Pause, resume and ramp events |
| `GET /broadcasts/:id/ramp` | X | Ramp plan and progress |
| `GET /broadcasts/:id/eligibility` | X | Contacts, unsubscribed, suppressed and who would receive it |
| `POST /broadcasts/ramp-preview` | X | Project a ramp before saving |
| `POST /broadcasts/:id/launch` | X | Preflight, then launch a draft or scheduled broadcast now |
| `POST /broadcasts/:id/preflight` | X | Run launch checks |
| `POST /broadcasts/:id/test` | X | Send a test copy |
| `POST /broadcasts/:id/send-now` | X | Move a scheduled broadcast to now (120 s buffer) |
| `POST /broadcasts/:id/pause`, `/resume`, `/cancel`, `/duplicate` | X | Lifecycle |

</details>

<details>
<summary><b>Audience</b></summary>

| Method and path | | Purpose |
|---|---|---|
| `POST /contacts`, `GET /contacts`, `GET /contacts/:id`, `PATCH /contacts/:id`, `DELETE /contacts/:id` | R | Contacts |
| `GET /contacts/stats` | X | Counts |
| `GET /contacts/:id/segments`, `POST` and `DELETE /contacts/:id/segments/:segmentId` | R | Segment membership |
| `GET /contacts/:id/topics`, `PATCH /contacts/:id/topics` | R | Topic subscriptions |
| `POST /contacts/imports/validate`, `POST /contacts/imports`, `GET /contacts/imports`, `GET /contacts/imports/:id`, `POST /contacts/imports/:id/retry` | X | CSV import |
| `POST /segments`, `GET /segments`, `GET /segments/:id`, `PATCH /segments/:id`, `DELETE /segments/:id` | R | Segments, static or filter-based |
| `GET /segments/:id/contacts` | X | Members of a segment |
| `POST /segments/preview` | X | Count and sample for a filter |
| `POST /topics`, `GET /topics`, `GET /topics/:id`, `PATCH /topics/:id`, `DELETE /topics/:id` | R | Topics |
| `POST /contact-properties`, `GET /contact-properties`, `GET /contact-properties/:id`, `PATCH /contact-properties/:id`, `DELETE /contact-properties/:id` | R | Contact properties |
| `POST /suppressions`, `GET /suppressions`, `GET /suppressions/:id`, `DELETE /suppressions/:id` | R | Suppressions |
| `POST /suppressions/batch/add`, `POST /suppressions/batch/remove`, `GET /suppressions/stats` | R, R, X | Batch changes and counts |
| `/audiences`, `/audiences/:id`, `/audiences/:id/contacts[/:contact]` | R | Legacy alias over segments and contacts |

</details>

<details>
<summary><b>Templates</b></summary>

| Method and path | | Purpose |
|---|---|---|
| `POST /templates`, `GET /templates`, `GET /templates/:id`, `PATCH /templates/:id`, `DELETE /templates/:id` | R | CRUD |
| `POST /templates/:id/publish`, `POST /templates/:id/duplicate` | R | Publish, duplicate |
| `GET /templates/:id/versions`, `GET /templates/:id/versions/:vid`, `POST /templates/:id/versions/:vid/restore` | X | Version history |
| `POST /templates/:id/preview` | X | Render with variables |
| `POST /assets`, `GET /assets`, `DELETE /assets/:id` | X | Editor image uploads |
| `GET /a/:file` | X | Public image URL (no auth) |

</details>

<details>
<summary><b>Automations, events and AI tools</b></summary>

These endpoints require a full-access key. Keep it on your server.

| Method and path | | Purpose |
|---|---|---|
| `GET /automations`, `POST /automations` | X | List workflows or create one with steps and connections |
| `GET /automations/:id`, `PATCH /automations/:id`, `DELETE /automations/:id` | X | Inspect, edit, enable, pause or delete |
| `POST /automations/:id/duplicate`, `POST /automations/:id/test` | X | Duplicate or test. Tests default to `dry_run: true` |
| `GET /automations/:id/runs`, `GET /automations/:id/runs/:runId` | X | Execution history and step trace |
| `POST /automations/:id/runs/:runId/cancel` | X | Cancel a run |
| `GET /events`, `POST /events`, `GET /events/:name`, `PATCH /events/:name`, `DELETE /events/:name` | X | List triggers and manage custom event schemas |
| `POST /events/send`, `GET /events/logs` | X | Dispatch a live custom event or inspect recent events |
| `GET /chatgpt/status`, `POST /chatgpt/config`, `POST /chatgpt/oauth/start`, `POST /chatgpt/oauth/complete`, `POST /chatgpt/disconnect` | X | Manage Sign in with ChatGPT (OAuth + PKCE), live account models, and OpenAI API key settings |
| `POST /chatgpt/chat` | X | Multi-turn ChatGPT agent chat with live page context and 24 draft-safe Orangepost tools |
| `POST /chatgpt/apps/:appId/run` | X | Run a single structured AI helper (e.g. visual canvas workflow generator) |
| `POST /chatgpt/mcp` | X | Experimental JSON-RPC tools for bearer-authenticated MCP clients. The `send_event` tool triggers live workflows |

</details>

<details>
<summary><b>Webhooks, keys, domains</b></summary>

| Method and path | | Purpose |
|---|---|---|
| `POST /webhooks`, `GET /webhooks`, `GET /webhooks/:id`, `PATCH /webhooks/:id`, `DELETE /webhooks/:id` | R | Endpoints |
| `POST /webhooks/:id/signing-secret/rotate` | R | Rotate the `whsec_` secret |
| `GET /webhooks/:id/events`, `/events/:eid`, `/events/:eid/attempts` | R | Event history |
| `POST /webhooks/:id/events/:eid/replay` | R | Replay an event |
| `GET /webhooks/:id/deliveries` | X | Recent delivery attempts |
| `POST /api-keys`, `GET /api-keys`, `PATCH /api-keys/:id`, `DELETE /api-keys/:id` | R | API keys |
| `GET /domains`, `POST /domains`, `GET /domains/:id`, `PATCH /domains/:id`, `DELETE /domains/:id` | R | Domains |
| `POST /domains/:id/verify` | R | Re-check DNS |
| `POST /domains/onboard` | X | With a Cloudflare token connected: enable Email Sending, check DNS, subscribe delivery events, register the domain. Body `{name, step?}`. Idempotent |
| `GET /domains/:id/warmup`, `PATCH /domains/:id/warmup` | X | Warmup schedule |

</details>

<details>
<summary><b>Operations and settings</b></summary>

| Method and path | | Purpose |
|---|---|---|
| `GET /logs`, `GET /logs/:id` | R | Request logs, 30 days |
| `GET /usage` | X | Daily and monthly usage |
| `GET /stats`, `GET /stats/audience`, `GET /stats/health` | X | Dashboard numbers |
| `GET /stats/setup`, `POST /stats/setup/test-email` | X | Setup checks and a test email |
| `GET /settings`, `PATCH /settings` | X | Product settings |
| `GET /settings/preference-page/preview`, `POST /settings/test-alert` | X | Preview, test the alert email |
| `GET /health` | X | Liveness, no auth |
| `GET /t/o/:id`, `GET /t/c/:id` | X | Open pixel and click redirect, no auth |
| `GET` and `POST /u/:token`, `GET` and `POST /u/:token/preferences` | X | Hosted unsubscribe and preferences, no auth |

</details>

### Differences from Resend

- Sent-attachment retrieval (`GET /emails/:id/attachments`) returns 404. Attachment contents are not stored.
- `POST /domains` records the domain and checks DNS. It does not create the domain in Cloudflare, and its response is the same with or without a Cloudflare token. To also enable Email Sending and subscribe delivery events, use `POST /domains/onboard` (needs a connected token), `npm run setup -- --domain <name>`, or the Cloudflare dashboard.
- Only one `reply_to` address is accepted, because Cloudflare Email Service sends a single Reply-To.
- `tags` are stored and returned by Orangepost but are not forwarded to Cloudflare.
- `audiences` is a legacy alias. Contacts are global and segments replace audiences.
- Scheduled emails keep their payload in D1 until sent, so keep their attachments small (a D1 row maxes out at 2 MB).
- Cloudflare limits apply: 50 recipients per message (to, cc, bcc), 32 attachments, and an overall size limit. See the [limits page](https://developers.cloudflare.com/email-service/platform/limits/).

## Webhook events

Create an endpoint in the dashboard or `POST /webhooks` with `endpoint` and `events`. The response has a `signing_secret` (`whsec_...`). Verify deliveries with the [`svix`](https://www.npmjs.com/package/svix) package or any Resend verification helper:

```ts
import { Webhook } from "svix";
const event = new Webhook(process.env.ORANGEPOST_WEBHOOK_SECRET).verify(rawBody, headers);
```

| Group | Events |
|---|---|
| Email | `email.scheduled`, `email.sent`, `email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.complained`, `email.failed`, `email.suppressed`, `email.opened`, `email.clicked`, `email.canceled`, `email.received` |
| Contact | `contact.created`, `contact.updated`, `contact.deleted`, `contact.topics.updated` |
| Suppression | `suppression.added`, `suppression.removed` |
| Topic | `topic.created`, `topic.updated`, `topic.deleted` |
| Domain | `domain.created`, `domain.updated`, `domain.deleted` |
| Broadcast | `broadcast.started`, `broadcast.paused`, `broadcast.resumed`, `broadcast.completed`, `broadcast.canceled`, `broadcast.aborted`, `broadcast.batch_completed` |

## Configuration

Set variables in `wrangler.jsonc` under `vars` (or `.dev.vars` locally). `ADMIN_TOKEN` is a secret: `wrangler secret put ADMIN_TOKEN`.

| Name | Default | Meaning |
|---|---|---|
| `ADMIN_TOKEN` | none, required | Dashboard sign-in and a full-access API token. 32 characters minimum. |
| `UNSUB_SECRET` | generated once, stored in D1 | Signs unsubscribe links. Never rotate it, or old links stop working. |
| `PUBLIC_URL` | empty, learned from the first request | https URL of the Worker, used in tracking, unsubscribe and image links. Broadcasts will not launch without a usable one. |
| `TRACK_OPENS` | `false` | Add an open-tracking pixel to HTML emails. |
| `TRACK_CLICKS` | `false` | Rewrite links through signed `/t/c/` redirects. |
| `ADMIN_EMAIL` | empty | Where pause alerts and the digest go. The Settings value overrides it. |
| `UNSUBSCRIBE_MAILTO` | empty | Optional second `List-Unsubscribe` value. Set it only if you read that mailbox. |
| `HARD_SUSPEND` | `false` | `true` makes a Suspended health level block transactional mail too. |
| `CF_API_TOKEN` | none, optional secret | Cloudflare API token that lets the dashboard onboard sending domains. Wins over a token pasted in Settings, Advanced. See below. |

### Onboarding a domain from the dashboard

Optional. By default Add domain only registers a domain (DNS checks, warmup, health), and you onboard it in Cloudflare with `npm run setup -- --domain mail.example.com`. Give Orangepost a Cloudflare API token and Add domain does it for you: it finds the zone, turns on Email Sending, reads the DNS records, subscribes the `outbox-events` queue to the domain's `message.*` events, and registers the domain, with a live checklist. Every step checks first, so Retry is safe.

Set the token as the `CF_API_TOKEN` secret (`npx wrangler secret put CF_API_TOKEN`), or paste it in Settings, Advanced, Cloudflare connection. The secret wins if both exist. The token is write-only: Orangepost keeps it in your own D1 database and the API only returns its last four characters. Create it at [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens) with these permissions, scoped to your account and zone:

- Account Settings: Read (to list accounts)
- Zone: Read and DNS: Read
- Email Sending: Write
- Queues: Write

Skip it and nothing changes: Add domain shows the setup command instead. `npm run setup` also registers the domain in the deployed Orangepost when it finishes.

Bindings: `DB` (D1), `EMAIL` (Email Service send), `WEBHOOK_QUEUE` and `EVENTS_QUEUE` (Queues), `ASSETS` (dashboard). `MEDIA` is an optional R2 bucket: without it a CSV import is stored in D1 and limited to 1.5 MB; with it, up to 20 MB. Imports are capped at 50,000 rows.

Everything else lives in dashboard Settings: postal address and whether it is required, sender name, preference page, default send window, pacing, warmup schedule, day gap, delivery mode, auto-pause rules, safety preset, and the daily digest. To restrict which addresses the Worker can send from, add `allowed_sender_addresses` to the `send_email` binding ([docs](https://developers.cloudflare.com/email-service/configuration/send-bindings/)).

## Inbound email

1. In the Cloudflare dashboard, enable Email Routing for your domain (Email, Email Routing).
2. Create a custom address (for example `support@example.com`) or a catch-all.
3. Set the action to Send to a Worker and pick `outbox`.
4. Mail to that address is parsed and stored. Read it with `GET /emails/receiving` or in the dashboard, and subscribe a webhook to `email.received`.

Bodies are truncated at 400 KB (HTML) and 200 KB (text). Attachment sizes are recorded, but their bytes are not kept.

## How it works

```
your app --POST /emails--> Orangepost Worker --env.EMAIL.send()--> Cloudflare Email Service --> inbox
                              |  ^                                      |
                              v  | D1                                   | event subscription
                   cron, every minute                                   v
                   (scheduled sends,                        Queue: outbox-events
                    broadcast batches,                                  |
                    imports, health)  <------- queue consumer <---------+
                                                    | status update, fan-out
                                                    v
                                         Queue: outbox-webhooks --signed POST--> your endpoint

Email Routing --email() handler--> Orangepost Worker --> D1 + email.received webhook
```

## Limits and roadmap

Current limitations and setup requirements

- Domain onboarding from the dashboard needs an optional Cloudflare API token. Without one, use `npm run setup` or the Cloudflare dashboard.
- No React Email rendering. Templates are HTML with variables, or built in the visual editor.
- Dynamic segment property filters compare values as text, so numbers and dates in properties are not compared numerically.
- Sent attachments are not stored, so they cannot be retrieved later.
- Overnight send windows (end before start) are not supported.
- Cloudflare is the only provider. Pluggable providers (for example Amazon SES for very high volume) are an idea, not a plan.
- Delivery events only arrive in production. Local dev simulates sends.

## Development

The [contribution guide](./CONTRIBUTING.md) covers setup, migrations and testing.

```bash
npm run setup:local
npm run dev              # Worker plus built dashboard on :8787
npm run dev:dashboard    # Vite with hot reload on :5173, proxying the API to :8787
npm test                 # needs Node 22.6 or newer
npm run typecheck
```

## License

[MIT](./LICENSE)
