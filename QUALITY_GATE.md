# Quality gate — merged branch with 0020–0023 adopted

Run 2026-11-23 on this tree against a real PostgreSQL 16 (local, 127.0.0.1:5432), test DB migrated from `migrations/` (23 files).
Only checks that were executed are listed. Nothing here ran against a live provider, and no real database has had these migrations applied.

| Check | Command | Result |
|---|---|---|
| Typecheck (3 packages) | `pnpm -r typecheck` | PASS, 0 errors |
| Lint | `npx eslint .` | PASS, 0 errors |
| Core tests | `npx vitest run packages/core` (two batches) | PASS, 579/579 (56 files) |
| DB tests (backup script, pack-id drift, query shape) | `npx vitest run packages/db` | PASS, 28/28 (7 files) |
| Web tests (incl. endpoint isolation) | `npx vitest run apps` | PASS, 488/488 (20 files) |
| Tenant isolation (adopted tables seeded; proposed 0024/0026/0027) | `pnpm test:isolation` | PASS, 21/21 (4 files) |
| Event bus in audit-trail fallback (`WOS_DURABLE_EVENTS=0`) | `npx vitest run` on the 4 event tests | PASS, 43/43 |
| Guardrail evals | `pnpm --filter @wos/core evals` | PASS, 17/17 |
| Rollback round-trip (0009–0023, incl. the four adopted rollbacks) | `node scripts/test-rollbacks.mjs` | PASS, schema identical |
| Production build | `WOS_MOCK_MODE=1 pnpm build` | PASS |

Total unit/integration tests: 1095 (579 + 28 + 488).

## Not run
- Browser e2e (Playwright) on this tree.
- The GitHub Actions workflow itself.
- Anything against live Gmail, Stripe, Twilio, Postmark, Anthropic or NOAA.
- Applying migrations to staging or production, deploy, backup restore on real infrastructure.

## Test notes
- Tests share one database and must run one file at a time; do not run suites in parallel against `wos_test`.
- `query-shape` disables seq scans for its one query so the result does not depend on how many rows earlier tests left in `tasks`.

---

# Quality gate — hardening pass 2026-12-04

Run on this tree against PostgreSQL 17.12 (local, 127.0.0.1:5432), Node 22.21.1. Changes: `docs/security/audit-2026-12-04.md` (F-1 nonce CSP, F-2 X-Real-IP trust, F-3 env docs, F-4 Postgres 16→17).

| Check | Command | Result |
|---|---|---|
| Lint | `pnpm lint` | PASS, 0 errors |
| Typecheck (3 packages) | `pnpm typecheck` | PASS, 0 errors |
| Unit/integration | `pnpm test` | PASS, **1305/1305** (100 files, 4 skipped) |
| Tenant isolation | `pnpm test:isolation` | PASS, **75/75** |
| Production build | `WOS_MOCK_MODE=1 pnpm build` | PASS; middleware registered |
| Browser e2e | `pnpm test:e2e` (Chromium, prod build + worker) | PASS, **55/55** |
| CSP smoke | `curl` against `next start` | PASS: nonce CSP on HTML routes, nonce stamped on 17 framework scripts, rotates per request, API routes excluded |

## Not run (unchanged)
- The GitHub Actions workflow itself.
- Anything against live Gmail, Stripe, Twilio, Postmark, Anthropic or NOAA.
- Applying migrations to staging or production, deploy, backup restore on real infrastructure.

---

# Quality gate — feature batch 3 ("lead engine"), 2026-12-04

Run on this tree against PostgreSQL 17.12 (local, 127.0.0.1:5432), Node 22.20.0. Changes: `docs/plans/feature-batch-3.md` and `docs/research/crm-competitive-2026-12.md` (lead assignment/routing, contact duplicate review + reversible merge, stale-deal flags; three new flags default OFF; proposed 0045 never applied).

| Check | Command | Result |
|---|---|---|
| Lint | `pnpm lint` | PASS, 0 errors |
| Typecheck (3 packages) | `pnpm typecheck` | PASS, 0 errors |
| Unit/integration | `pnpm test` | PASS, **1333/1333** (1337 total, 4 skipped) |
| Tenant isolation | `pnpm test:isolation` | PASS, **77/77** (7 files, incl. proposed-0045) |
| Production build | `WOS_MOCK_MODE=1 pnpm build` | PASS; middleware registered |
| Browser e2e | `pnpm test:e2e` (Chromium, prod build + worker) | PASS, **55/55** (8.4m) |

## Not run (unchanged)
- The GitHub Actions workflow itself.
- Anything against live Gmail, Stripe, Twilio, Postmark, Anthropic or NOAA.
- Applying migrations to staging or production, deploy, backup restore on real infrastructure.

---

# Quality gate — Lead Engine (any industry), 2026-12-04

Run on this tree against PostgreSQL 17.12 (local), Node 22.21.1. Changes:
`docs/design/lead-engine.md`, `docs/plans/pr-lead-engine-m1.md` … `m5.md`,
`packages/core/src/lead-engine/`, proposed SQL `0046–0048` (never applied),
13 flags all default OFF, $49/$149/$299 pricing in `commercial-plans.ts`.

| Check | Command | Result |
|---|---|---|
| Lint | `pnpm lint` | PASS, 0 errors |
| Typecheck (3 packages) | `pnpm typecheck` | PASS, 0 errors |
| Unit/integration | `pnpm test` | PASS, **1425/1425** (110 files, 4 skipped) |
| Tenant isolation | `pnpm test:isolation` | PASS, **83/83** (10 files, incl. proposed-0046/0047/0048) |
| Production build | `WOS_MOCK_MODE=1 pnpm build` | PASS, exit 0 |

Note: one exactly-once concurrency test (`inbox.test.ts` "three concurrent runs
send once") failed once under full-suite parallel load, then passed on the
clean re-run and in isolation (31/31). Kept strict; watchlisted as a load flake.

## Not run (unchanged)
- The GitHub Actions workflow itself; real PRs (no GitHub credentials here).
- Anything against live Gmail, Stripe, Twilio, Postmark, Anthropic or NOAA.
- Applying migrations to staging or production, deploy, backup restore on real infrastructure.
- `pnpm test:e2e` (Playwright) — Lead Engine pages are covered by API-level
  tests; a browser pass is queued for the next session.
