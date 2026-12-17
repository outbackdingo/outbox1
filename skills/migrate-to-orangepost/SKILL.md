---
name: migrate-to-orangepost
description: Safely migrate an app's transactional emails, newsletters, and lifecycle sends from Resend, Postmark, SES, SendGrid, Mailgun, or Nodemailer to Orangepost (open-source Resend-compatible email API on Cloudflare). Use whenever a user wants to switch their codebase to Orangepost or Cloudflare Email Sending, audit existing outbound email sends, plan subdomain reputation isolation, or roll out a staged email migration without risking login/auth deliverability.
---

# Migrate Outbound Email to Orangepost

Carefully migrate a codebase's outbound email from its current provider (Resend, Postmark, Amazon SES, SendGrid, Mailgun, Nodemailer, SMTP, etc.) to **Orangepost** — an open-source, Resend-compatible email API and dashboard running on Cloudflare Workers, D1, Queues, and Cloudflare Email Service.

**First rule:** Never rewrite email code blindly. Always complete **Step 1 (Prerequisites)** and **Step 2 (Codebase Audit)**, present the migration plan grouped by email purpose and risk, and wait for user confirmation before changing any application code.

---

## Step 1: Verify Prerequisites

Before editing code, confirm these with the user:

1. **Cloudflare Workers Paid plan ($5/mo)** with Cloudflare Email Sending enabled on the account.
2. **Orangepost deployed** on their Cloudflare account (`npm run setup` or Deploy to Cloudflare) and reachable at their Worker URL (e.g. `https://mail.example.com` or `https://outbox.<account>.workers.dev`).
3. **Sender subdomain(s) onboarded & verified** in Orangepost (**Domains → Add domain** or `npm run setup -- --domain ...`), with DNS records (SPF, DKIM, DMARC, bounce MX) and the `outbox-events` queue subscription active so delivery/bounce tracking works.
4. **Orangepost API key** created under **API keys** (`ob_...`, scoped to sending or full access as needed).

Do not write migration code until these are confirmed.

---

## Step 2: Recommend Subdomain Reputation Isolation

Most apps should isolate sending domains so bounces or spam complaints on marketing mail never degrade transactional inbox placement:

| Traffic type | Suggested subdomain | Orangepost feature |
|---|---|---|
| Transactional (receipts, invites, alerts) | `mail.<domain>` or `tx.<domain>` | `POST /emails` (or Resend SDK) |
| Product updates & opt-in newsletters | `updates.<domain>` or `newsletter.<domain>` | **Broadcasts** with gradual warmup & RFC 8058 one-click unsubscribe |
| Lifecycle / recovery nudges | `e.<domain>` or `hello.<domain>` | **Automations** (`POST /events/send`) |

Each subdomain is onboarded separately in Cloudflare / Orangepost. Ask which subdomains the user wants before hardcoding any sender config.

---

## Step 3: Audit Existing Email Sends (By Purpose, Not Just File)

Search the codebase for all outbound email call sites:

- Provider SDKs & clients: `resend`, `postmark`, `@aws-sdk/client-ses`, `ses`, `@sendgrid/mail`, `mailgun`, `nodemailer`, `postmarkapp`, `smtp`, `mail(`
- Env/config vars: `RESEND_API_KEY`, `POSTMARK_`, `SENDGRID_`, `MAILGUN_`, `AWS_SES`, `SMTP_`

Group every finding by **email purpose and business risk**, not by file path:

1. **Lowest stakes (migrate first):** internal admin alerts, webhook failure notices, non-critical notifications.
2. **Medium stakes (migrate second):** welcomes, digests, product updates, non-critical lifecycle emails.
3. **High stakes (migrate after proven deliverability):** payment receipts, invoices, team invites.
4. **Critical auth (HOLD — do not migrate on day 1):** magic-link login, OTP/2FA codes, password resets.

Present this grouped table to the user and propose the exact order before editing anything.

---

## Step 4: Choose the Integration Pattern

### Path A — Migrating from Resend (Zero-Rewrite Path)
Orangepost is wire-compatible with the official `resend` SDK (`emails.send`, `batch.send`, `templates`, `segments`, `contacts`, `broadcasts`, `idempotencyKey`, attachments, scheduled sends).

- Set `RESEND_BASE_URL=https://<your-orangepost-worker>` in the app's environment.
- Swap `RESEND_API_KEY` to an Orangepost API key (`ob_...`).
- Verify `reply_to` passes at most **one** address (Cloudflare Email Service accepts a single `Reply-To`).
- If keeping auth emails on Resend during warmup (Step 6), instantiate two clients (`resendAuth` without `RESEND_BASE_URL`, `orangepost` pointing at `ORANGEPOST_URL`) instead of switching the global env var immediately.

### Path B — Migrating from Postmark / SES / SendGrid / Mailgun / SMTP
Do **not** scatter raw `fetch()` calls across the codebase. Add **one** focused helper (e.g. `sendViaOrangepost()`):

- Calls `POST ${ORANGEPOST_URL}/emails` with `Authorization: Bearer ${ORANGEPOST_API_KEY}` and `Content-Type: application/json`.
- Reads default `from` from an env/config var (never hardcode addresses).
- Supports `from`, `to` (string or string[]), `subject`, `html` / `text`, optional `cc`, `bcc`, single `reply_to`, `headers`, `tags`, `attachments`, and `Idempotency-Key` header on retried jobs.
- Enforces explicit request timeouts (e.g. `AbortSignal.timeout(15_000)` / 5s connect, 15s total) so a stalled upstream never hangs a user request.
- Checks HTTP status cleanly (`res.ok` + JSON `id`); on failure, logs and alerts through the app's existing error channel (Sentry, structured logger, Slack/Telegram alert — match what the project already uses).

### Bulk / Newsletter Sends → Use Orangepost Broadcasts (Not a `for` Loop)
Never migrate a 500+ recipient newsletter into a synchronous loop of single `/emails` calls:

- Sync subscribers into Orangepost **Contacts / Segments** (`POST /contacts`, dynamic segments, or CSV import).
- Send campaigns via Orangepost **Broadcasts** with a **gradual warmup ramp** (e.g. `50 → 150 → 400 → rest`), automatic pause on complaints or `>2%` bounces, and automatic hosted one-click unsubscribe (`/u/:token`, RFC 8058 headers) + suppression enforcement.
- For event-driven drips (onboarding, trial nudges, abandoned checkout), emit `POST /events/send` and configure visual branching **Automations** in Orangepost.

---

## Step 5: Staged Rollout — One Low-Stakes Email First

1. Migrate **only** the lowest-stakes email type from the audit.
2. Trigger a real test send to an address the user controls.
3. Verify end-to-end in the Orangepost dashboard:
   - **Emails**: status transitions to `delivered` (confirms queue event subscription is working).
   - **Inbox headers**: SPF, DKIM, and DMARC all pass.
   - **Webhooks** (if used): signed delivery event arrives with `200 OK`.
4. Only after confirming clean delivery, propose migrating the next email type.

---

## Step 6: Hold Auth / Login Emails Until Warmed Up

**Explicitly stop the user from migrating magic-link login, OTP, or password-reset emails immediately.**

- Fresh subdomains on Cloudflare Email Service (public beta) have no established sender reputation yet.
- Auth emails landing in spam immediately lock users out of the product.
- Keep login/reset emails on the existing proven provider until lower-stakes traffic shows clean, sustained deliverability in Orangepost (**Overview / Domains** 7-day health: near-0% hard bounces, 0% complaints, consistent inbox placement).

---

## Step 7: Commit Boundaries

After each verified email type migration, suggest a small, focused git commit (e.g. `feat(email): route admin alerts through Orangepost`). Never bundle an entire provider swap into one untested commit.

---

## Key Caveats to Surface Honestly

- **Cloudflare Email Service is transactional-only:** Cloudflare's official policy specifies transactional email only (not promotional marketing blasts or cold outreach) and enforces strict health thresholds (`>95%` delivery, `<2%` hard bounces, `<0.1%` complaints). Keep marketing newsletters on a dedicated marketing ESP unless within Cloudflare's acceptable use terms.
- **Cloudflare Email Service is in public beta:** pricing ($5/mo Workers Paid + 3,000 included + $0.35 / 1k emails) and SLAs can evolve.
- **Single `reply_to` address:** Cloudflare Email Service accepts only one `Reply-To` address per email; Orangepost rejects arrays with >1 entry.
- **Suppressions are strict:** hard bounces and spam complaints are automatically suppressed to protect domain reputation — use dry-run/test addresses thoughtfully and never send to unverified scraped lists.
- **Event subscriptions matter:** if `outbox-events` isn't subscribed to `email.sending` for a domain, emails still send, but delivery/bounce statuses and warmup safety pauses won't update. Always verify on the Orangepost **Setup** page.
