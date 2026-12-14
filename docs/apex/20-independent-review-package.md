# Independent review package: Project Apex discovery / revenue / autopilot milestone

**Self-review is not independent acceptance.** This package lets someone else check the work. Nothing here has been independently verified.

- Repository: https://github.com/1DEEMOE/scout-os  (the branch is **local to the agent environment**; it is delivered to the owner as `nodwright-apex-b8146f7.bundle`, a git bundle, not pushed)
- Branch: `apex/wave-0-1`. **Code candidate: `b8146f7`.** Commits after it, if any, change documentation or evidence only (`git diff --stat b8146f7..HEAD` shows which).
- Base of this milestone: staging RC `0542eca`.

## Commit ancestry since 0542eca
- b8146f7 lint fix
- eb235c3 Daily summary reflects the real draft queue; a11y supporting checks; 24px checkboxes; doc: migration verification
- 2af8e76 Erasure test across 0056-0059 tables
- 4afc0e6 lint: unused import
- 7e95573 Integrated lifecycle test (3 industries, synthetic) with evidence output
- d958eff Mutation verification: 22 mutants, 6 initial survivors fixed with new tests; extract appendManualOutcome
- ba84892 Relaxed-mode override is loopback-only (test-only) with regression tests; sign-in limiter guarded, test budget raised
- e0ecef3 Export Ev and observations from discovery index (db test typecheck)
- 73af358 Rename test-send procedure so the comms-boundary AST guard stays clean
- 69811e4 Strategy observations: interpretable, floor-gated, caveated, change-nothing; shown on Results
- 7052070 Autopilot control center UI: five independent switches, approved categories, limits, draft review/approve/test-send, reasoned history; e2e + axe
- 2c108ae Autopilot: 0059 (proposed), controls/drafts/mock-send core, service, API, DB tests
- 786a687 Continuous discovery: 0058 schedules/runs/changes/source health, fenced idempotent runs, budget gates, change detection, daily summary, Autopilot page; hosted activation off
- 878726d Results page, spending usage, outcome recording and mistake-marking from each opportunity; policy version control; e2e with axe, desktop and mobile
- 43c2e28 Outcome model v2: append-only corrections, booked/invoiced/collected/refunded buckets, manual vs confirmed source, versioned attribution policy, limited-estimate profitability; 0056 amended (never applied outside disposable DBs: verified read-only on both Render databases)
- 8b2db4d Expose revenue report and outcome recording through scout router; API coverage updated
- dd530f4 Outcome tracking, conservative attribution and revenue report with sample-size gates (0056 kinds extended)
- 8a1fb52 owner-run import wired into the app: scout.importScan, upload panel with progress and rejection report, e2e with synthetic files
- 3cd16a3 configurable atomic research budgets (0057): per-workspace limits, reservations, settlement, audited overrides; replaces the hard-coded ceiling; e2e wait fix
- 8229da2 tests: include Radar routes in API coverage fixtures
- 726add9 competitive research (13 vendors, tagged by source quality); cost observability with measured/estimated/not-measured labelling and a dollar ceiling on research
- a7bcc59 Apex Wave 1B: research, gap intelligence and next step shown in the Radar; safeguards (suppression, permission) drive recommendations; e2e + screenshots
- 8efcfb7 Apex Wave 1B: evidence assessment, injection hardening with measured corpora, gap intelligence, next-best-action
- b6647e6 Apex Wave 1B: owner-run extract import (strict validation, territory/category/licence re-checks, idempotent, origin labelled) with DB tests
- a5a7c21 Apex Wave 1B: production research fetch layer (pinned validated destination, limits, gzip cap, spacing) with controlled HTTPS tests
- 10b6623 Apex Wave 1B: research queue with fencing tokens, lease expiry, cancel, capped retries; DB integration tests
- f56217e Apex Wave 1B: Opportunity Research Engine (SSRF guard, robots, injection resistance, provenance gate, budget)
- b059d68 Apex Wave 1B: integrated discovery pipeline, Live Opportunity Radar, owner actions
- 12cc3be Apex Wave 1B: discovery persistence proposal (0056) and SAM.gov contract reconciliation
- 7fcec3d Apex Wave 1B: scan conditions, acquisition strategy engine, SAM.gov connector
- ecf4fca Apex Wave 1A correction: current Overture schema, taxonomy registry, owner workflow
- 9833cf2 Apex Wave 0 research/plan docs and Wave 1a discovery core (additive, DB-free)


## Architecture (one workspace shown; every table carries tenant_id with forced RLS)
```mermaid
flowchart LR
  D[Owner description] --> S[Strategy proposal: reviewed rules + taxonomy-validated categories]
  S --> R{Owner review}
  R --> X[Owner-run extract: Overture, bounded box]
  X --> I[Import: strict schema, provenance, licence + release checks]
  I --> E[(discovered_entities + prospects; no CRM contact)]
  E --> Q[Research queue: reservation-gated budget, fenced tasks, SSRF-checked fetch]
  Q --> G[Gap intelligence: documented demand vs potential relevance vs unknown]
  G --> N[Next best action: recommends only]
  N --> P[Autopilot draft: evidence-required, immutable]
  P --> A{Human approval, 7-day expiry}
  A --> M[Send-time re-checks -> MOCK provider only]
  E --> O[(Append-only outcome events: manual vs payment_confirmed)]
  O --> V[Revenue report + attribution policy + strategy observations]
  C[Schedules / runs / fencing / changes / source health] -.-> E
```

## Boundaries
| Boundary | Where | Enforced by |
|---|---|---|
| Tenant isolation | every new table | FORCE RLS `tenant_id = app_current_tenant()`; per-test cross-tenant checks; mutation #18 |
| DB roles | `app_user` (runtime): column-limited UPDATE, no DELETE on evidence tables; owner role migrations only | grants in 0056-0059; triggers also bind the owner role for append-only/immutable drafts |
| Payment confirmation | `payment_confirmed` outcomes | trigger blocks app role; no reconciliation role exists yet |
| External providers | none live | `LIVE_SENDING_AVAILABLE=false`; `autopilot_mock_sends.provider CHECK ('mock')`; comms-boundary AST test |
| Communication authorization | draft, approve, send | permission + suppression (list + platform ledger hook, fails closed) + exclusion + dismissal each re-checked at send |
| Research security | `research.ts`, `research-fetch.ts` | public-IP-only resolution, https, redirect/size/time bounds, own-domain association; mutation #19 |
| Import security | `import.ts` | strict zod schema, release and licence checks, https-only URLs without credentials, out-of-area and category checks, no tenant/prospect ids accepted |
| Budget | 0057 `discovery_reserve_budget` | advisory-locked atomic reservations (monthly/daily/per-scan/per-business); mutants #13-14 |
| Worker fencing | `continuous.ts` | atomic lease claim + token checks at every write; mutants #10-12 |
| Hosted activation | `HOSTED_ACTIVATION=false`; scheduler unbuilt | docs/apex/15 |
| Test-only relaxed mode | staging gate | loopback-only; docs/apex/14 |

## Feature flags and defaults
All five Autopilot controls OFF; scheduled discovery OFF; `scout` plan feature gates every endpoint; `HOSTED_ACTIVATION=false`; `LIVE_SENDING_AVAILABLE=false`; staging gate and worker boundary unchanged.

## Reproduce the verification (Linux or WSL; Node 22, pnpm, PostgreSQL 16)
```
git clone nodwright-apex-b8146f7.bundle nodwright && cd nodwright && git checkout b8146f7
pnpm install --frozen-lockfile
# disposable DB (never a real one): see README / scripts/setup-local-db.sql
env -u NODE_ENV -u RENDER npx vitest run                     # full suite
npx tsc --noEmit -p packages/core && npx tsc --noEmit -p packages/db && npx tsc --noEmit -p apps/web
npx eslint .
sudo -u postgres psql -d wos_e2e -f apps/web/e2e/reset-discovery.sql   # only if the e2e DB held an older 0056
cd apps/web && npx next build && npx playwright test        # needs Chrome; seeds wos_e2e only (refuses any other DB)
python3 scripts/mutate.py                                    # mutation harness; restores files afterwards
```
Expected: see the final report for the counts recorded at this candidate. Evidence: `docs/apex/evidence/` (lifecycle JSON, migration checksums), `apps/web/test-results/evidence/` (screenshots, scripted accessibility report).

## Test evidence, known defects, owner decisions
See the final execution report and: 12-mutation-report.md, 13-migration-verification.md, 14-relaxed-mode-and-rate-limit.md, 22-accessibility-verification.md.

Known defects and gaps: hosted scheduler/worker unbuilt (15); no payment reconciliation role; salon/first-party outcomes cannot be recorded against first-party customers (outcome events attach to discovered businesses); no real-data discovery or research validation; competitive research preliminary; strategy observation thresholds (30 businesses, 5 outcomes, 2x) are unvalidated heuristics; sign-in-rate-limit test interference remains an open test-hygiene issue (sessions not reused); Playwright needs Chrome and a seeded disposable DB.

Operational requirements and rollback: docs/apex/15 and docs/apex/13 (each of 0056-0059 has a tested `.down.sql`; rollback of 0056 refuses while scans exist). Remaining owner decisions: scheduler design (option 1 or 2), reviewer appointment, real extraction run, hosted fetch authorization, communication policy, pricing after measured costs.
