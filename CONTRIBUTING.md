# Contributing

Thanks for helping. Orangepost is a Cloudflare Worker (Hono, D1, Queues) plus a React dashboard built with Vite.

## Setup

Node 22.6 or newer is required.

```bash
git clone https://github.com/0xpratzyy/orangepost && cd orangepost
npm install
npm run setup:local   # writes .dev.vars with a random ADMIN_TOKEN and applies migrations to the local D1
```

## Dev servers

```bash
npm run dev             # builds the dashboard, then wrangler dev on http://localhost:8787
npm run dev:dashboard   # Vite with hot reload on http://localhost:5173, proxying API calls to :8787
```

Run both for dashboard work: open the Vite URL and sign in with the `ADMIN_TOKEN` from `.dev.vars`. Under `wrangler dev` the `send_email` binding is a simulator, so nothing is delivered and no delivery events arrive. Use `@example.com` addresses for test data.

If you add a Worker route prefix, add it to `assets.run_worker_first` in `wrangler.jsonc`, to the proxy list in `dashboard/vite.config.ts`, and to `MANAGEMENT_PREFIXES` in `src/worker/index.ts` if it needs authentication.

## Tests and typecheck

```bash
npm test             # node:test, run with --experimental-strip-types
npm run typecheck    # Worker and dashboard
```

Tests are `*.test.ts` files next to the code in `src/worker/lib/` and `dashboard/src/components/editor/`. Keep tested logic pure (no D1, no `Env`) and use `node:test` with `node:assert`. Before opening a PR, run `npm run typecheck`, `npm test` and `npx wrangler deploy --dry-run --outdir dist-worker`.

## Website and artwork

The static site lives in `site/`. Run `npx wrangler dev --config site/wrangler.jsonc` for a local preview. The site and dashboard have separate asset roots. Keep the envelope mark and browser icons in `site/assets/` and `dashboard/public/` in sync, including both root `favicon.ico` files.

The README banner and social card use [editable artwork](docs/brand/README.md). Use example data for screenshots. Check the sidebar, address fields and message previews before publishing.

## Migrations

Migrations are in `migrations/` and numbered (`0001_init.sql` and up). Once a migration has been applied anywhere, never edit it. Add a new file with the next number instead.

```bash
npm run db:migrate:local   # apply to the local D1
npm run db:migrate         # apply to the remote D1 (npm run deploy does this before deploying)
```

New code must work against the schema as migrated, since `npm run deploy` migrates first and then deploys.

## Pull requests

- Keep a change focused, and add or update tests for logic changes.
- Run `npm test` and `npm run typecheck` before pushing.
- Do not commit `.dev.vars`, `.outbox.local.json` or real email addresses.
- Add a line to `CHANGELOG.md` under Unreleased.
- Report security issues privately, see [SECURITY.md](./SECURITY.md).
