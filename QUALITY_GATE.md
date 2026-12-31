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

---

# Quality gate — 9.5 hardening round, 2026-12-11

Run on this tree against PostgreSQL 15 (local), Node 22.21.1, Chromium (Playwright).

**Fixed at root cause — the watchlisted inbox flake is gone.** Concurrent
`runTask` calls on an approved send deadlocked: the winner's post-tool audit
insert holds the per-tenant audit-chain lock and needs a KEY SHARE on the
approval row (FK from 0002), while a loser's claim held that row FOR UPDATE and
waited for the chain lock. PG killed one side and the task could stick in
RETRY_SCHEDULED (or read as FAILED under load) after a successful send. Fix in
`executor.ts`: skip audits are written in their own transaction after the claim
releases the approval row, so no transaction touches the audit chain while
holding it. Verified: 40/40 stress runs of the concurrency test (previously
~13% failure), then the full suites below.

**Added.**

- Socrata dialect for the permits adapter (free/keyless open-data portals;
  probe → field resolution via env map or aliases → SoQL window query;
  lookalike URLs stay on the plain-feed path). 6 unit tests.
- Outcome-feedback loop behind `lead_feedback` (14th flag, default OFF):
  Laplace-smoothed per-kind conversion vs baseline, clamped 0.5×–1.5×,
  minimum 8 outcomes, every adjustment shows its sample size. 6 tests.
- Browser e2e for Territory Map (demand cells → campaign → route list, no
  predictive claims) and the Lead Engine onboarding wizard (4 steps to first
  scan), plus a seeded lead-engine org. Fixed 7 stale e2e assertions that
  predated Starter-includes-Scout and the Lead Finder nav rename.
- Load/perf: 2,000 prospects × 150 signals scan in 1.4s on Pro, stopping at
  exactly the 500-opportunity quota; Starter stops at exactly its 50-lead
  monthly cap; rescans create nothing. 2 tests.
- `leadIntake` cap is now enforced at the public lead form (declared but
  unwired before); honeypot bots never burn it. 1 test.
- FOUNDING_OFFER re-priced to the shipped plan ($49 Growth, 12 months).

| Check | Command | Result |
|---|---|---|
| Lint | `pnpm lint` | PASS, 0 errors |
| Typecheck (3 packages) | `pnpm typecheck` | PASS, 0 errors |
| Unit/integration | `pnpm test` | PASS, **1440/1440** (112 files, 4 skipped) |
| Tenant isolation | `pnpm test:isolation` | PASS, **83/83** (10 files) |
| Production build | `WOS_MOCK_MODE=1 pnpm build` | PASS, exit 0 |
| Browser e2e | `pnpm test:e2e` (Chromium, prod build + worker) | PASS, **57/57** (~10 min) |

## Not run (unchanged)
- The GitHub Actions workflow itself; real PRs (no GitHub credentials here).
- Anything against live Gmail, Stripe, Twilio, Postmark, Anthropic or NOAA.
- Applying migrations to staging or production, deploy, backup restore on real infrastructure.

---

# Quality gate — feature batch 4 ("the full demand loop"), 2026-12-12

Run on this tree against PostgreSQL 15 (local socket), Node 22.21.1. Changes: `docs/plans/feature-batch-4.md` — M6 follow-up sequences, M7 SMS warmup ramp, M8 estimates money loop, M9 chat widget + AI receptionist, M10 k-anonymous benchmarks, M11 self-serve signup, plus the M0 out-of-band receipt self-deadlock fix (fca5127). Seven flags/env gates, all default OFF; proposed 0049–0052 never applied.

| Check | Command | Result |
|---|---|---|
| Lint | `pnpm lint` | PASS, 0 errors |
| Typecheck (3 packages) | `pnpm typecheck` | PASS, 0 errors |
| Unit/integration | `npx vitest run` | PASS, **1509/1509** (122 files, 4 skipped — baseline-consistent) |
| Tenant isolation | `pnpm test:isolation` (now incl. 0049–0052) | PASS, **91/91** (14 files) |
| Production build | `WOS_MOCK_MODE=1 pnpm build` | PASS, exit 0 |
| Receipt-deadlock regression | wedge tests in `sequences.test.ts` / `commerce.test.ts` (consent revoked between card and approval) | PASS — block receipted in ~1.3s via lock-timeout fallback, no hang, no send |

## Not run (unchanged)
- Browser e2e (Playwright) on this tree — the batch is core-first; UI wiring is the next milestone.
- The GitHub Actions workflow itself; real PRs (no GitHub credentials here).
- Anything against live Gmail, Stripe, Twilio, Postmark, Anthropic or NOAA. The receptionist provider is a port with a mock; no paid provider wired.
- Applying migrations to staging or production, deploy, backup restore on real infrastructure.

---

# Quality gate — feature batch 5 ("Surface & Ship"), 2026-12-12

Run on this tree against PostgreSQL 15 (local socket), Node 22.21.1. Changes: `docs/plans/feature-batch-5.md` — M12 batch-4 tRPC routers (19 endpoints), M13 public lead-gen surfaces (public estimate page + decide API, chat-widget API with CORS, `/widget/<token>.js` embed script), M14 workspace UI (estimates, sequences, chat-widget settings, benchmarks, AI-receptionist card on the task page, nav wiring), M15 live receptionist provider (OpenAI-compatible, env-gated, https-only), M16 sequences platform runner + benchmark rollup scheduler in the worker, M17 SQL review manifest for proposed 0024–0052. Plus estimate-link integrity hardening (send-time token verification + draft-only rotation) and the approval-clock fix (`requestedAt` pinned at all nine insert sites).

| Check | Command | Result |
|---|---|---|
| Lint | `npx eslint .` | PASS, 0 errors |
| Typecheck (3 packages) | `pnpm -r typecheck` | PASS, 0 errors |
| Unit/integration | `npx vitest run` | PASS, **1573/1573** (4 skipped, baseline-consistent) |
| Tenant isolation | `pnpm test:isolation` | PASS, **91/91** (14 files) |
| All-endpoints isolation | `apps/web/test/all-endpoints-isolation.test.ts` (auto-discovers every router procedure) | PASS, **501 checks** incl. the 19 batch-4 endpoints |
| Production build | `pnpm build` (heap-capped 3 GB) | PASS, exit 0 — all batch-5 routes present |
| Sequences platform runner | `sequences.test.ts` platform-runner describe | PASS — cross-tenant due-run, flag-off skip (not error), disabled without admin URL |
| Live receptionist provider | `receptionist.test.ts` live-provider describe (injected fetch) | PASS — endpoint+prompt+key hygiene, off-when-incomplete/plaintext, code-level grounding over the live model, clean failure |

## Not run (unchanged)
- Browser e2e (Playwright) on this tree.
- Anything against live Gmail, Stripe, Twilio, Postmark, Anthropic, NOAA, or a live receptionist LLM endpoint — providers are tested with injected fakes only and are marked UNVERIFIED against live.
- The GitHub Actions workflow itself; real PRs (no GitHub credentials here).
- Applying migrations to staging or production. Proposed 0024–0052 await Darian's review (`docs/plans/sql-review-manifest-0024-0052.md`).

---

# Quality gate — feature batch 6 ("Intelligence Layer"), 2026-12-12

Run on this tree against PostgreSQL 15 (local socket), Node 22.21.1. Changes: `docs/plans/feature-batch-6.md` — M18 qualification model (§9/§12/§13: demand classes, weighted three-dimension score, temperatures with hard rules), M19 Next Best Action + facts/inference/unknowns research summaries (§19/§15), M20 outcomes ledger with §21 attribution origins + versioned ICP with read-only §22 suggestions (hooks: inbound lead ingest, estimate accept/decline, payment), M21 source-registry freshness/coverage + per-workspace channel status (§8/§17), M22 §18 autopilot (bounded pass, plan-version-bound approval cards, pause/flag/profile gates, 72h re-approach lockout) with boundary-rechecking first-touch fulfiller and a platform runner + worker tick.

| Check | Command | Result |
|---|---|---|
| Lint | `npx eslint .` | PASS, 0 errors |
| Typecheck (3 packages) | `pnpm -r typecheck` | PASS, 0 errors |
| Unit/integration | `npx vitest run` | PASS, **1643/1643** (4 skipped, baseline-consistent) |
| Tenant isolation | `pnpm test:isolation` | PASS, **91/91** (14 files) |
| All-endpoints isolation | `apps/web/test/all-endpoints-isolation.test.ts` | PASS, **521 checks** incl. outcomes/ICP/autopilot endpoints |
| Production build | `pnpm build` (heap-capped 2.5 GB) | PASS, exit 0 |
| Autopilot choke point | `lead-engine-autopilot.test.ts` | PASS — consent revoked between prep and approval ⇒ nothing sends; reject audited; pause/flag/profile gates verified; platform runner fan-out + disabled-without-admin-url |
| Attribution honesty | `lead-engine-outcomes.test.ts`, engine scan origin assertions | PASS — organic inbound never double-counted, estimate hooks earned-origin only, CRM-linked = assisted, directory imports = generated |
| ICP versioning | `lead-engine-outcomes.test.ts` §11/§22 describes | PASS — immutable versions, rationale + manager + flag required, suggestions carry evidence and never self-apply |

## Not run (unchanged)
- Browser e2e (Playwright) on this tree.
- Anything against live Gmail, Stripe, Twilio, Postmark, Anthropic, NOAA, or a live receptionist LLM endpoint — providers are tested with injected fakes only and are marked UNVERIFIED against live.
- Applying migrations to staging or production. Proposed 0024–0052 await Darian's review (`docs/plans/sql-review-manifest-0024-0052.md`); batch-6 interim stores (`out:*`, `icp:*`, `auto:*` in `memory_records`) are candidates for a future proposed migration.

# Quality gate — feature batch 7 ("Every trade, every platform"), 2026-12-12

Run on this tree against PostgreSQL 15 (local socket), Node 22.21.1. Changes: `docs/plans/feature-batch-7.md` — every-trade onboarding + qualification fix (prior session), M23 plumbing pack, M24 per-trade source relevance, M25 workspace-configured data feeds behind the new `lead_src_custom` flag (default OFF).

| Check | Command | Result |
|---|---|---|
| Lint | `npx eslint .` (all touched files) | PASS, 0 errors |
| Typecheck (3 packages) | `pnpm -r typecheck` | PASS, 0 errors |
| Unit/integration | `npx vitest run` | PASS, **1670/1670** (4 skipped, baseline-consistent) |
| Tenant isolation | `pnpm test:isolation` | PASS, **93/93** (15 files) |
| All-endpoints isolation | `apps/web/test/all-endpoints-isolation.test.ts` | PASS, **527 checks** incl. customFeeds/saveCustomFeed/deleteCustomFeed |
| Production build | `next build` (heap-capped 2.5 GB) | PASS, compile 38.4s |
| Feed safety | `lead-engine-custom-feeds.test.ts` | PASS — SSRF guard at save AND fetch (private/loopback refused even from a hand-edited store row), attestation required, caps enforced, bad rows refused with plain reasons, mock mode network-quiet |
| Per-trade relevance | `lead-engine-sources.test.ts` M24 block | PASS — all 8 packs map to the sources their kinds score; registry wording follows the workspace pack |

## Not run (unchanged)
- Browser e2e (Playwright) on this tree.
- Anything against live providers — feeds tested with injected fakes only; no live feed has been pulled.
- Applying migrations to staging or production. Proposed 0024–0053 await Darian's review; batch-7 interim store (`lead-custom-feed:*` in `memory_records`) is a candidate for a future proposed migration.

# Quality gate — feature batch 8 ("Outperform the market"), 2026-12-12

Run on this tree against PostgreSQL 15 (local socket), Node 22.21.1. Changes: `docs/plans/feature-batch-8.md` — M26 SAM.gov federal bid-demand source behind the new `lead_src_sam` flag (default OFF); `bid_notice` signal kind; `active_commercial` demand class gets its first honest assignment; signal-kind cap 8 → 10.

| Check | Command | Result |
|---|---|---|
| Lint | `npx eslint` (all touched files) | PASS, 0 errors |
| Typecheck (3 packages) | `pnpm -r typecheck` | PASS, 0 errors |
| Unit/integration | `npx vitest run` | PASS, **1675/1675** (4 skipped — pre-existing `backup-script.test.ts` env skips) |
| Tenant isolation | `pnpm test:isolation` | PASS, **93/93** (15 files) |
| All-endpoints isolation | `apps/web/test/all-endpoints-isolation.test.ts` | PASS, **527 checks** |
| Production build | `next build` (heap-capped 2.5 GB) | PASS, compile 27.0s |
| Bid-source honesty | `lead-engine-sam-gov.test.ts` | PASS — keyed + flag-gated; MM/dd/yyyy window, no-awards ptype, one bounded page; no PoP-state fallback; county honestly empty; bad rows refused with plain reasons; missing key is a CONFLICT naming `WOS_SAM_GOV_API_KEY`; mock mode network-quiet |
| §9 classification | `lead-engine-sam-gov.test.ts` + `qualify.test.ts` | PASS — `bid_notice` → `active_commercial`; engaged still outranks (direct_demand); county-only rule supreme (unverified); storm kinds unchanged |

## Not run (unchanged)
- Browser e2e (Playwright) on this tree.
- Anything against live providers — the SAM.gov API is tested with injected fakes only; no live request has been made; no API key has been obtained (operator action).
- Applying migrations to staging or production. Proposed 0024–0053 (incl. 0046's `bid_notice` + `sam_gov` kinds) await Darian's review.

## Integration re-verify (GitHub sync, 2026-12-12)

The batch 4–8 line was rebased onto `origin/main` (`a3e7189e`, incl. PR #27 auth/onboarding UX — 2 conflicts: `.gitignore`, `setup/wizard.tsx`, both resolved keeping both intents). Re-run on the merged tree: **1703/1703** unit+integration (4 pre-existing env skips), **93/93** tenant isolation, **529** endpoint-isolation checks, typecheck 0, production build PASS.

# Quality gate — main @ 30361b8 full re-verify + public landing page, 2026-12-29

Run on a fresh clone of `origin/main` (`30361b8`, PR #37) against PostgreSQL 19 (embedded, 127.0.0.1:5432), Node 22.14.0, with the CI environment replicated from `.github/workflows/ci.yml` (`WOS_MOCK_MODE=1`, `scripts/setup-local-db.sql` roles incl. `wos_backup`, admin URL with password, `TEST_PG_STOP_CMD`/`TEST_PG_START_CMD`). Server is PG 19 here vs CI's 17 — no behavioral differences surfaced.

| Check | Command | Result |
|---|---|---|
| Lint | `pnpm lint` | PASS, 0 errors |
| Typecheck (3 packages) | `pnpm -r typecheck` | PASS, 0 errors |
| Unit/integration | `pnpm test` | PASS, **3474/3474** (31 env-conditional skips, 275 files, 9.5 min) |
| Tenant isolation | `pnpm test:isolation` | PASS, **85/85** (11 files) |
| sql-for-review sync | `pnpm check:sql-review` | PASS, 20 files byte-identical |
| Production build | `pnpm build` | PASS (route table incl. `/robots.txt`, `/sitemap.xml`) |
| Browser e2e | `pnpm test:e2e` (Chromium 151, prod build) | PASS, **125/125** (13 skipped). Full-suite pass ran 123/125: `operations-audit` hit its 560 s timeout and `pages.spec` browser crashed on a screenshot — both resource exhaustion on a 4 GB box, both PASS on standalone rerun (7.3 min) |

Then, on the same tree plus the landing/indexability change below: lint PASS, web typecheck PASS, `type-scale` + `contrast` law tests 56/56, production build PASS, `npx vitest run apps/web` PASS, and `next start` screenshot verification of `/` and `/pricing` (1440 light, 1440 dark, 375 mobile): all 200, 0 console errors, 0 px horizontal overflow, `meta robots` = "index, follow", `/robots.txt` and `/sitemap.xml` serve 200.

Change in this pass: `/` is now a public landing page (signed-in visitors still redirect to `/orgs`); new `robots.ts` + `sitemap.ts` (public marketing routes only); `/pricing` and `/trust` opt back into indexing (the root layout stays `noindex` for everything else); legal drafts keep their draft noindex pending counsel. Copy discipline unchanged: shipped behavior only, no customer counts, no certifications, no results claims.

## Not run (unchanged)
- Anything against live Gmail, Stripe, Twilio, Postmark, Anthropic, NOAA, Firecrawl, Apify or SAM.gov.
- Applying migrations to staging or production. Proposed migrations continue to await Darian's review.
- External security audit; staging deploy per `docs/plans/staging-runbook.md`.


# Quality gate — fix and polish after the Phase 0 audit, 2026-12-30

Branch `fix/polish-clarity` from `main` `fd0d2b8`. Local run on Ubuntu, Node 22.24.0, pnpm 10.28.0, PostgreSQL **16** (local throwaway, `scripts/setup-local-db.sql`; CI uses 17), Google Chrome 159, `WOS_MOCK_MODE=1`, CI environment copied from `.github/workflows/ci.yml`. Heavy steps were run one at a time. This is the author's own run, not independent QA.

| Check | Command | Result |
|---|---|---|
| Lint | `pnpm lint` | PASS (also re-run on the final tree) |
| Typecheck | `pnpm typecheck` | PASS (also re-run on the final tree) |
| Unit/integration | `pnpm test` | PASS, **3478 passed**, 27 env-conditional skips, 276 files (8.6 min). Run before the last three UI fixes below; `npx vitest run apps/web` re-run on the final tree: 1047 passed, 11 skipped |
| Tenant isolation | `pnpm test:isolation` | PASS, **85/85** (11 files) |
| sql-for-review sync | `pnpm check:sql-review` | PASS, 20 files byte-identical |
| Production build | `WOS_MOCK_MODE=1 pnpm build` | PASS |
| Browser e2e, full | `pnpm --filter @wos/web test:e2e` | 120 passed, **2 failed**, 13 skipped (evidence-capture specs), 3 did not run (serial journeys after the failure), 37.7 min. Included `a11y-matrix`, `a11y-support` and `zoom-reflow`, all passed |
| Failure 1 | `convergence-b-journey` (auto-glass, 390 px) | Real regression: the phone Getting started card hid the non-next steps, so "Find customers looking for your services" was not clickable. Fixed (all steps stay visible on a phone, smaller). Re-run alone: **4/4 passed** |
| Failure 2 | `results.spec` | Real regression: the Money card's note (contains "Not shown") had moved into a closed expander ahead of the "Not shown" value. Fixed (note visible again). Re-run alone with `phone-composer`, `ai-off`, `onboarding`, `pack-hardening`: **13/13 passed** |
| Targeted re-runs on the final build | a11y-matrix, a11y-support, zoom-reflow, mobile, mobile-workflows, responsive-matrix, keyboard-journeys, radar, periods, feature-batch-1, tabbar, sidebar, overflow | **31/31 passed** |
| After the composer source-order fix | chat-first, phone-composer, ai-off, keyboard-journeys, a11y-matrix, round2-surfaces, routines, approvals | **30/30 passed** |
| Operations audit | `OPS_LABEL=after-polish npx playwright test e2e/operations-audit.spec.ts` | 244 states, all 200, **0 axe violations, 0 horizontal overflow**, CLS 0; load min 82 / median 132 / max 306 ms |
| Visual capture | `VISUAL_LABEL=after-polish npx playwright test e2e/visual-capture.spec.ts` | 30 signed-in pages, all 200, CLS 0, no horizontal scroll; LCP desktop 128–508 ms, phone 84–484 ms (lab, one run) |

Phone first-screen check (390×664, the two specs that guard it): ask box bottom 560 px (`phone-composer`) and 589 px (`ai-off`) against a tab bar at 595 px. On `main` they were 550 and 594.

A full e2e re-run after the last three fixes (Getting started on a phone, the Money note, composer suggestion order) was **not** done locally; the affected specs were re-run alone as listed. CI runs the full suite on the PR.

Own review pass (temporary local spec, not committed): Command Center, Lead Finder, Opportunities, Results and Settings, light and dark, 390 and 1440 px, populated and empty workspaces. Tabbing through `main` gave a visible focus indicator on every stop, no stop on a hidden element, no horizontal overflow, and focus order following the screen (the composer suggestions were the one mismatch and are fixed). Screenshots read by eye.

Evidence: `docs/plans/evidence/polish-after/` (after screenshots and JSON). Before screenshots are in PR #39 (`docs/plans/evidence/phase0-baseline/`).

## Not run
- A full e2e re-run on the final tree (see above).
- Real screen readers, real phones, real browsers other than Chrome; INP; field performance.
- Anything against Render, staging, a real database or a live provider.


# Quality gate — visual overhaul, 2026-12-31

Branch `design/visual-overhaul` from `main` `5377aa1`. Local run on Ubuntu, Node 22.24.0, pnpm 10.28.0, PostgreSQL **16** (local throwaway; CI uses 17), Chrome 159, `WOS_MOCK_MODE=1`, CI environment copied from `.github/workflows/ci.yml`, heavy steps one at a time. This is the author's own run, not independent QA.

| Check | Command | Result |
|---|---|---|
| Lint | `pnpm lint` | PASS (final tree) |
| Typecheck | `pnpm typecheck` | PASS (final tree) |
| Unit/integration | `pnpm test` | PASS, **3496 passed**, 27 env-conditional skips (277 files + 2 skipped). Web tests re-run on the final tree: 1066 passed, 11 skipped |
| Tenant isolation | `pnpm test:isolation` | PASS, **85/85** |
| sql-for-review sync | `pnpm check:sql-review` | PASS |
| Build | `WOS_MOCK_MODE=1 pnpm build` | PASS |
| Browser e2e, full run 1 | `pnpm --filter @wos/web test:e2e` | 119 passed, **6 failed**, 13 skipped. All six were mine: Results hero figures nested a div inside the definition list (axe: a11y-matrix, results.spec); the setup card was 186 px tall in the new left column (chat-first, limit 140); a visually hidden chart table read as clipped money (edge-cases A, B); the expander height animation left content briefly hidden from role queries, so a correction was not applied (integrated-journey, then results.spec saw its leftover money). Fixed; re-run alone: 2/2 and 12/12 |
| Browser e2e, full run 2 | same | **125 passed, 0 failed**, 13 skipped (evidence-capture specs), 33.1 min; included `a11y-matrix`, `a11y-support`, `zoom-reflow` |
| After run 2 | width chosen from the address; Settings side menu from 1280 px | 16 specs re-run (a11y-matrix, a11y-support, zoom-reflow, edge-cases, overflow, chat-first, phone-composer, ai-off, results, periods, radar, responsive-matrix, layout-stability, sidebar, integrated-journey, keyboard-journeys): **48/48**. Then feature-batch-1, verify, keyboard-journeys, overflow: 11 passed, 1 failed (`verify` "second owner rejects": clicks a routine's Pause button that `routines.spec` creates; failed again alone; **7/7 with `routines.spec` first**, as in the full suite. A pre-existing order dependency) |
| Operations audit | `OPS_LABEL=after-visual` | 244 states, all 200, **0 axe violations, 0 horizontal overflow**, CLS 0; load min 85 / median 115 / max 260 ms (PR #40: median 132, max 306) |
| Visual capture | `VISUAL_LABEL=after-visual` | 30 signed-in pages, all 200, CLS 0, no horizontal scroll; LCP desktop 108–436 ms, phone 84–176 ms; script 161–178 KB per page (PR #40: 160–177 KB) |
| Design metrics (own spec, not committed) | 8 screens × 390/1024/1440/1920 × light/dark × populated/empty, plus reduced motion | 0 overflow, CLS ≤ 0.001 everywhere (also with reduced motion) |

Visible words above the fold (dark, populated; words inside `main` whose first line starts above the fold), before → after:

| Screen | 390 px | 1440 px |
|---|---|---|
| Command Center | 99 → 107 | 128 → 162 |
| Lead Finder | 64 → 59 | 157 → 149 |
| Opportunities | 79 → 70 | 162 → 152 |
| Results | 70 → 51 | 200 → 242 |
| Settings | 77 → 67 | 124 → 126 |
| Approvals | 35 → 50 | 46 → 61 |
| Customers | 75 → 75 | 120 → 141 |
| Inbox | 25 → 38 | 36 → 49 |

On wide screens the wider layout brings more content above the fold (two columns on Command Center and Results), so the 1440 counts rise there even though the copy is shorter; the empty states add a title and one sentence. Page height at 1440: Command Center 1950 → 1484, Lead Finder 1937 → 1827, Opportunities 2044 → 2020, Results **3085 → 2288 (−26%; the −40% target is not met)**, Settings 5535 → 5739.

Own review pass (temporary spec, not committed): Command Center, Lead Finder, Opportunities, Results, Settings, Approvals, Customers and Inbox, light and dark, 390/1024/1440/1920 px, populated and empty, reduced motion on: 128 combinations, every keyboard stop had a visible focus indicator, none landed on a hidden element, no overflow. Screenshots read by eye.

Evidence: `docs/plans/evidence/visual-after/` (before/after screenshots and JSON).

## Not run
- A full e2e run after the last two layout changes (the affected specs were re-run as listed; CI runs the full suite).
- Real screen readers, real devices, browsers other than Chrome, INP and field performance.
- Anything against Render, staging, a real database or a live provider.
