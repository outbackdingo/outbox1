# Changelog

## Unreleased

- Added a visual automation builder with four starting points, custom events, branches, delays, event waits, dry runs and execution history. Apply D1 migration `0017_automations.sql` when upgrading.
- Added an optional ChatGPT side panel for workflows, email drafts, audience segments, deliverability and workspace questions.
- Added light and dark walkthroughs of Automations and the assistant to the website.

- Renamed to Orangepost. The Worker, D1 database, queues, `ob_` key prefix and migrations keep the `outbox` name, so existing deployments upgrade in place.
- Updated the dashboard, sign-in page, onboarding, favicons and email preferences with the Orangepost envelope mark and orange palette.
- Added a README quick start, light and dark screenshots, cost estimates, issue forms and a pull request template.
- Added a standalone landing page with a dashboard tour, simulated API demo, pricing calculator, inbox footer and social preview.
- Broadcasts: gradual warmup ramp, send windows, pacing, a circuit breaker, per-recipient retries and launch preflight checks.
- Broadcasts can target several segments (`segment_ids`); a contact in more than one gets it once.
- Safety: auto-pause on bounce and complaint thresholds, a hard stop, account and domain health levels, `HARD_SUSPEND`.
- Domains: warmup schedules, health and per-domain tracking settings.
- Unsubscribe: `List-Unsubscribe` and `List-Unsubscribe-Post` headers, a hosted preference page with topics.
- Audience: contacts, segments (including dynamic filter segments), topics, contact properties, CSV import and export, suppressions. Typo checks accept provider country domains (outlook.dk, hotmail.co.uk).
- Templates with versions, and a visual email editor with image upload stored in D1 (`/assets`, `/a/:file`).
- Inbound email through Cloudflare Email Routing: `email()` handler, `GET /emails/receiving`, `email.received` webhook event.
- Request logs (`GET /logs`, kept 30 days) and usage (`GET /usage`).
- Optional daily digest and pause alert emails.
- Webhooks: event history, replay and signing-secret rotation.
- Dashboard: onboarding flow, Settings, Logs, Usage, Received mail, command palette.
- Dashboard: light and dark themes (sidebar toggle, or System / Light / Dark in Settings, General). Dark stays the default.
- Broadcast composer in two steps: Write (subject, preview text, body) then Send (audience, sender, timing, safety, advanced).
- Broadcasts waiting for a send window or the next ramp day show a live countdown ("Starts in 14h 32m") instead of "Sending".
- Simpler sidebar: Suppressions moved under Audience, Settings at the bottom.
- Overview: the stat row is now a set of tabs driving one large chart (volume, or a daily rate with the previous period and the healthy limit). Reputation moved up beside recent emails.
- Attachment fetching hardened: https only, public hosts, redirect checks, size and time limits.
- Migrations 0011 to 0014 (send reliability, request logs, inbound, assets). Run `npm run deploy`, which migrates before deploying.
- Domain onboarding from the dashboard (optional): connect a Cloudflare API token (`CF_API_TOKEN` secret or Settings, Advanced) and Add domain enables Email Sending, checks DNS, subscribes the `outbox-events` queue to `message.*` events and registers the domain, step by step and safe to retry. New `POST /domains/onboard`; `POST /domains` is unchanged. Without a token it shows `npm run setup -- --domain <name>`.
- `npm run setup` registers the domain in the deployed Orangepost Worker. The test email form uses the first onboarded domain when nothing has been sent yet, and shows the From it will use.
- Tooling: `npm test`, `engines.node >= 22.6`, CONTRIBUTING and SECURITY docs.

## 0.1.0

- Initial release: Resend-compatible send, batch, scheduling, delivery tracking, signed webhooks, API keys and dashboard on Cloudflare Workers, D1 and Queues.
