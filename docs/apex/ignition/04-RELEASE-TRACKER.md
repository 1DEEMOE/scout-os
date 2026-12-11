# Release tracker (single source of execution truth) — updated 2026-12-10

## Release candidate freeze record (Gate B)
| Field | Value |
|---|---|
| Candidate commit | **`2a7e1764c599e618ff311c3a816e7d9ceeeea124`** (CORRECTED CANDIDATE; supersedes `a85e8b4529560fb7f4d91a9fcbb2adae73e67cff` after the preliminary static review: worker activation on `WOS_DEPLOY_ENV`, shared forbidden list incl. `SAM_GOV_API_KEY`, gate lockout/TLS/strong password/private headers, mail allow-list validation + STARTTLS + timeouts + audit, approval bound to policy digest). Later commits must be docs-only: `git diff --stat 2a7e176 HEAD -- . ":!docs" ":!apps/web/tsconfig.tsbuildinfo"` empty. FROZEN: only independent-review findings or demonstrated release-critical defects may change it. |
| Branch | `integration/convergence-a` (not merged to `main`) |
| Migration manifest | `packages/db/proposed/MANIFEST.json`; 33 unreviewed steps (0024–0063, B001–B003) |
| Build | `pnpm --filter @wos/web build` (Next 16.4.5, Node 22, pnpm 10.28.0); React 19.3.1; Drizzle 0.45.4; pg-boss 12.38.0; better-auth 1.7.16; Playwright 1.64.1 |
| Enabled (staging) | Sign-up (controlled), email verification (allow-listed SMTP), CRM, quote capture, jobs, practice acquisition plans (owner-approved, manual run), Live Opportunity Engine on synthetic data |
| Disabled (staging) | Live sources, hosted scheduling, public quote link, payments, SMS, Gmail, AI keys, outbound customer contact, external weather fetch |
| Known limitations | ZIP coverage ~46 ZIPs until Census file supplied; SAM.gov key wiring pending; no live data yet; 2 e2e specs historically timing-sensitive (fixed, see Sprint report) |
| Required environment | See `02-OWNER-ACTIONS-AND-STAGING-CONFIG.md` |

## Tasks
| ID | Pri | Owner | Status | Depends on | Acceptance / evidence | Effort left | Blocking | Next action |
|---|---|---|---|---|---|---|---|---|
| A1 | P0 | Claude on approval | **DONE 2026-12-10 18:12Z** | — | Render API: `nodwright-web` `suspended` (by user) | 0 | — | — |
| A2 | P0 | Claude on approval | **DONE 2026-12-10 18:12Z** | — | Render API: `nodwright-worker` `suspended`; legacy `scout-os-*` untouched | 0 | — | — |
| B0 | P0 | Claude | **DONE** | static review | P0 worker / access / mail and P1 approval findings resolved in `2a7e176` with focused tests (evidence below) | 0 | — | — |
| B1 | P0 | Claude | Ready for INDEPENDENT RUNTIME acceptance | candidate frozen | Evidence below (author-run only) | 0 | — | Hand to reviewer |
| B2 | P0 | Owner → reviewer | Awaiting independent reviewer | B1 | Signed block in `01-REVIEWER-DIRECTIVE.md` | reviewer-dependent | Owner assigns reviewer | Owner sends directive + repo access |
| C1 | P0 | Owner | Awaiting owner | B2 | Render env set by owner; gate password, `DATABASE_URL`, SMTP, allow-list | 30 min | Reviewer | After acceptance |
| C2 | P0 | Claude | Not started | B2, C1, approval | Deployed exact SHA; `/api/healthz` 200; gate 401; DB schema verified | 1 h | Gates | Execute `03-DEPLOYMENT-AUTHORIZATION-REQUEST.md` |
| C3 | P3 | Claude | **Deferred (out of first release)** | separate review | Worker stays suspended; needs restricted `*_signal_worker` login | — | — | Only on a separate request |
| D1 | P1 | Owner | Not started | C2 | Owner registers, configures both businesses; time measured | 1 h | C2 | — |
| E1 | P1 | Claude | Not started | owner key | `SAM_GOV_API_KEY` read in worker only; bounded retrieval; honest zero results | 3 h | Owner key + live-source authorization | Wire after approval |
| E2 | P1 | Owner | Awaiting owner | — | Census `2025_Gaz_zcta_national.zip` attached | 2 min | — | Owner attaches file |
| E3 | P1 | Claude | Not started | privacy review | Public Ascend Auto Glass request link verified | 2 h | Public-collection authorization | — |
| F1 | P2 | Owner | Not started | E3 | First genuine request, quote, booking, payment recorded | days | Demand | — |
| G1 | P2 | Claude | Not started | F1 | Production candidate and authorization | — | Gates D–F | — |
| H1 | P3 | Claude | Not started | feature truth audit | Marketing claims audit; no unverified claim | 2 h | — | Draft audit after staging |

Statuses never reach "Operational" without deployment evidence.

## Exact-candidate regression evidence (`2a7e176`, 2026-12-10, author-run in the sandbox; NOT independent)
| Check | Result |
|---|---|
| Vitest (whole repo, one run) | 241 files passed, 2 skipped; 3,122 tests passed, 16 skipped; 0 failed |
| Playwright (whole suite, one run, production build) | 136 tests: 123 passed, 13 skipped, 0 failed (38.7 min) |
| TypeScript (`pnpm -r typecheck`) | exit 0 |
| ESLint (`eslint .`) | exit 0 |
| Production build | succeeded (exit 0) |
| Staging gate against the production build | verified: 401 without credentials (POST sign-up, trpc, robots included); 403 without `x-forwarded-proto: https`; 5 wrong credentials then 429 + `Retry-After: 900` even with the right password; `noindex`, `no-store`, HSTS on every outcome |
| Focused P0/P1 tests | worker boundary (deploy-env activation, drift, SAM key), gate (lockout, TLS, entropy, headers, boundary), mail (allow-list syntax, real SMTP client vs local stub: 550, dropped connection, 421, 451, hang timeout, zero connections for blocked recipients, STARTTLS refusal, source audit), acquisition (digest binding, legacy approval refused, practice-only assertion) |
| Migrations | no migration or database file changed since `f42d5dd`; the rehearsals run at `f42d5dd` still apply (`git diff f42d5dd 2a7e176 -- packages/db` empty) |
Skips: Vitest skips are environment-dependent suites; Playwright skips are evidence-capture/measurement specs that run only when a label variable is set. No assertion was weakened; two existing middleware tests were updated for the new HTTPS and cache-header behavior, and fixtures gained `APP_ORIGIN`.
Independent runtime acceptance: **NOT YET PERFORMED.** Nothing in this tracker is independent evidence.

## Update 2026-12-10 (final freeze and execution order)
- Candidate `2a7e176` FROZEN. No code changes since. Docs-only commits: review runner, init script, walkthrough, authorization, pilot plan.
- Independent runtime acceptance: blocked by the reviewing environment, not by a product defect. Routes: (1) any Debian/Ubuntu machine or free GitHub Codespace running `review/run-review.sh`; (2) GitHub-hosted CI on a pull request (needs owner permission: the repository is PUBLIC, so a PR is public content).
- Review runner proven from a fresh clone of the published branch: quick tier PASS (13 checks). Full tier result recorded below when finished.
- Findings that affect deployment (not code defects): (a) 0062 cannot run on Render's managed PostgreSQL (needs superuser/BYPASSRLS); reviewer decision requested; (b) `DATABASE_URL_AUTH` is required after 0063 (added to the walkthrough); (c) `nodwright-db` allows connections from `0.0.0.0/0` (restrict after initialization); (d) repository is public (reviewer prompt corrected); (e) my sandbox cannot reach the database, so initialization runs on the owner's computer via `init/init-staging-db.sh` (rehearsed on a local mimic of Render's roles: found and fixed two defects; staging-shaped web sign-up through the restricted roles verified).
- Review runner full tier, from a fresh clone (author-run, NOT independent): all checks PASS at docs-only descendants of `2a7e176` (full Vitest 3,120 passed / 16 skipped / 0 failed; tenant isolation; production build; staging gate on the production build 401/401/401/403/429 + headers; migration rehearsal; auth-privilege rehearsal 3,110 passed with 2 environment-bound tests scoped out). First runs failed three times because of runner defects (trust-auth disposable cluster, outage test stopping a system service, leaked forbidden env vars in the gate check, stale port); all fixed in the runner only; no product code changed.

## Update 2026-12-11 (GitHub-hosted CI, draft PR #29, not merged; independent infrastructure, still NOT the independent human reviewer's acceptance)
- Draft PR https://github.com/1DEEMOE/scout-os/pull/29 (branch `ci/nodwright-candidate-evidence`). Product code identical to the frozen candidate `2a7e176`; the only non-docs differences are CI/test harness: two env fixes in `.github/workflows/ci.yml` (outage test stops the service container; e2e uses the runner's loopback PostgreSQL because the strict disposable-database guard refuses non-loopback servers; guard unchanged) and one e2e assertion race fix (`quote-capture-journey.spec.ts` waited on text matched by the button's own label).
- Result at head `ci/nodwright-candidate-evidence`: typecheck, lint, build, test (unit + tenant isolation, PostgreSQL 17 service) and e2e all SUCCESS; e2e 123 passed, 13 skipped, 0 failed.
- Earlier runs on #28 (closed, not merged) and #29 failed for harness reasons only, as recorded above; no product defect was found by CI.
- 0062: no step skipped; `init/0062-empty-database-equivalent.sql` applies the same REVOKE behind a row-visibility-independent emptiness check. Reviewer decision required.
