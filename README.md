# Nodwright

Multi-tenant SaaS where small businesses hire AI employees (Lead Finder, Inbox, Pipeline, Billing, Analyst, Coordinator) that find opportunities and run operations with human approval gates.

**Customer-facing name:** Nodwright. Internal package names, env vars, and DB roles still use `@wos/*` / `WOS_*` / `wos_*` so existing installs and provider metadata stay intact. A trademark clearance search for "Nodwright" (classes 9 and 42) is still required before public use — see `docs/research/ip-flags.md`.

**Status:** Phases 0–8 built and verified on synthetic data; Phase 9 adversarial testing in progress. Not deployed. Integrations with Gmail, HubSpot, Stripe and the AI model are built but **not yet verified against live accounts**; see `docs/plans/readiness-report.md` and `docs/plans/live-integration-runbook.md`. Clean-room rules apply (no copying of Bops).

## Run it locally

Needs Node 22+, pnpm 10, and PostgreSQL 16.

Docker: `docs/LOCAL_DEV.md`. `docker compose up -d` starts Postgres 16 and Redis on `127.0.0.1` only. The Postgres superuser password comes from `POSTGRES_PASSWORD` in an untracked `.env` (copy `.env.example`). The first boot runs `scripts/setup-local-db.sql`.

`pnpm bootstrap` then writes the env file (generated secrets), applies migrations, and verifies the app role. Point it at the Compose superuser, and add `--demo` for synthetic demo accounts. `pnpm setup` is pnpm's builtin and is not this script.

```bash
pnpm bootstrap --db-url "postgres://postgres:<POSTGRES_PASSWORD>@127.0.0.1:5432/postgres"
```

Without `--db-url` it assumes `postgres:postgres@localhost:5432`. Re-running is safe. Without Docker, create roles once as a Postgres superuser: `psql -U postgres -f scripts/setup-local-db.sql` (local passwords only).

Then start the app: `pnpm --filter @wos/web dev` → http://localhost:3000, and the worker in a second terminal (export the same variables): `pnpm --filter @wos/web worker`.

<details><summary>Manual steps (what <code>pnpm bootstrap</code> does for you)</summary>

1. `cp .env.example apps/web/.env.local`, then set `BETTER_AUTH_SECRET`, `WOS_SECRETS_KEY`, and `DATABASE_URL_ADMIN` (include `POSTGRES_PASSWORD` when Postgres is the Compose container). For a demo without any external accounts, also set `WOS_MOCK_MODE=1`. Next.js reads `apps/web/.env.local`. The migrator and the worker do not; export the same variables in those shells.
2. `pnpm install`
3. `DATABASE_URL_OWNER=postgres://wos_owner:owner_dev_pw@127.0.0.1:5432/wos_dev pnpm db:migrate`

</details>

Demo seed (synthetic accounts only): from `apps/web`, `npx tsx e2e/demo-seed.ts`. Logins: `owner@e2e.test` / `sam@e2e.test`, password `e2e-password-12345`.

## Verified commands

`pnpm lint` · `pnpm typecheck` · `pnpm test` · `pnpm test:isolation` · `pnpm build` · `pnpm test:e2e` (browser tests; uses an installed Chrome, `CHROME_PATH` to override)

Tests use the `TEST_DATABASE_URL` / `TEST_DATABASE_URL_OWNER` / `TEST_DATABASE_URL_ADMIN` triple (a separate database). `TEST_DATABASE_URL_ADMIN` is required by the front-desk and routine-reconciler tests — without it those tests fail with connection errors; see `.env.example` for what the admin role is for. E2E uses `E2E_DATABASE_URL` and `E2E_OWNER_DATABASE_URL`. On machines with ≤4 GB RAM, build with `npx next build --webpack` (the default Turbopack build can be OOM-killed there; both produce a working app).

## Feature batch 1

Three workspace flags, each **off** until an owner turns it on in Settings. Nothing here is a new paid vendor. SQL for the long-term tables is proposed only (`packages/db/proposed/0031_feature_batch_1.sql`) and is not applied. What Darian configures, and the legal review to do before turning reviews on, is in `docs/plans/feature-batch-1.md`.

| Flag | What it does |
|---|---|
| `proof_of_work` | Zip claim packet: photo SHA-256 chain, time, GPS, uploader, auto glass (VIN, part, ADAS note) and roofing fields. A verify call re-hashes the packet. |
| `agent_booking` | Public `/api/agent-book/<token>/` service list, availability, booking request, OpenAPI, `llms.txt`, and a tool manifest. Bookings stay pending unless that workspace turns on auto-confirm. |
| `review_requests` | After a job is finished and paid, ask every customer (no sentiment filter), by SMS and email under the existing consent, STOP, quiet-hours, and unsubscribe rules. Reply drafts wait for a person. Google is not called. |

## Feature batch 2

Five more workspace flags, each **off** until an owner turns it on. Proposed SQL is `packages/db/proposed/0032_feature_batch_2.sql` and is not applied. What to configure is in `docs/plans/feature-batch-2.md`.

The public pricing page adds a comparison table. The competitor names are filled in. Prices, dates, and sources stay empty until `PRICING_COMPARE_JSON` has figures you have checked.

## How it works

- Agents **propose** actions; the platform decides. Tier 0–1 run; tier 2 (external), 3 (financial) and 4 (destructive) wait in Approvals. What a person approves is fingerprinted, so any change to the action voids the approval. Email/chat-origin data forces tier ≥ 2. The lead bot is capped at tier 3. Tier 4 needs a second confirmation from a different owner.
- Scout finds roofing opportunities from attested prospect lists + NOAA SPC storm reports. The worker syncs the current and previous SPC report days automatically every 6 hours (`WOS_STORM_SYNC_SECONDS`); manual CSV upload remains as a fallback. Consent and suppression are checked at send time.
- Each organization's data is isolated by Postgres row-level security. Tests discover every table and every API endpoint to prove it.
- Tasks run in a separate worker process via a Postgres-backed queue. Retries can't repeat a side effect: each step carries an idempotency key that the provider (or our records) can check.

## Layout

- `apps/web`: Next.js app (pages, API, auth), `worker.ts`, browser tests in `e2e/`
- `packages/db`: SQL migrations (RLS, grants), Drizzle schema, `withTenant` helpers
- `packages/core`: engine (tasks, policy, approvals, router), integrations, inbox/CRM/finance/memory/billing/Scout services
- `docs/`: research, design (ADRs, schema), plans (roadmap, acceptance evidence, readiness, runbook)
- `STATUS.md`: handoff status and release gate notes

## Working with agents

Rules live in `CLAUDE.md` / `.cursor/rules/`. Prompts in `prompts/`: milestone template, parallel delegation, drift guardrails.
