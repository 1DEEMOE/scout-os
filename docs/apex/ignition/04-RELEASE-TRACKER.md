# Release tracker (single source of execution truth) — updated 2026-12-10

## Release candidate freeze record (Gate B)
| Field | Value |
|---|---|
| Candidate commit | `a85e8b4529560fb7f4d91a9fcbb2adae73e67cff` (supersedes `f42d5dd`; changed: provider-level mail guard, staging web boundary, staging NWS block). Later commits must be docs-only: `git diff --stat a85e8b4 HEAD -- . ":!docs"` empty. |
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
| A1 | P0 | Owner (or Claude on approval) | Awaiting owner | — | `nodwright-web` suspended; Render API shows `suspended` | 5 min | Approval not yet given | Owner replies "approve A1 and A2" |
| A2 | P0 | Owner (or Claude on approval) | Awaiting owner | — | `nodwright-worker` suspended | 5 min | Approval | same |
| B1 | P0 | Claude | Ready for acceptance | candidate frozen | Evidence below | 0 | — | Hand to reviewer |
| B2 | P0 | Owner → reviewer | Awaiting independent reviewer | B1 | Signed block in `01-REVIEWER-DIRECTIVE.md` | reviewer-dependent | Owner assigns reviewer | Owner sends directive + repo access |
| C1 | P0 | Owner | Awaiting owner | B2 | Render env set by owner; gate password, `DATABASE_URL`, SMTP, allow-list | 30 min | Reviewer | After acceptance |
| C2 | P0 | Claude | Not started | B2, C1, approval | Deployed exact SHA; `/api/healthz` 200; gate 401; DB schema verified | 1 h | Gates | Execute `03-DEPLOYMENT-AUTHORIZATION-REQUEST.md` |
| C3 | P0 | Claude | Not started | C2 | Worker boundary verified with real queue task | 1 h | C2 | — |
| D1 | P1 | Owner | Not started | C2 | Owner registers, configures both businesses; time measured | 1 h | C2 | — |
| E1 | P1 | Claude | Not started | owner key | `SAM_GOV_API_KEY` read in worker only; bounded retrieval; honest zero results | 3 h | Owner key + live-source authorization | Wire after approval |
| E2 | P1 | Owner | Awaiting owner | — | Census `2025_Gaz_zcta_national.zip` attached | 2 min | — | Owner attaches file |
| E3 | P1 | Claude | Not started | privacy review | Public Ascend Auto Glass request link verified | 2 h | Public-collection authorization | — |
| F1 | P2 | Owner | Not started | E3 | First genuine request, quote, booking, payment recorded | days | Demand | — |
| G1 | P2 | Claude | Not started | F1 | Production candidate and authorization | — | Gates D–F | — |
| H1 | P3 | Claude | Not started | feature truth audit | Marketing claims audit; no unverified claim | 2 h | — | Draft audit after staging |

Statuses never reach "Operational" without deployment evidence.

## Exact-candidate regression evidence (`a85e8b4`, 2026-12-10, author-run in the sandbox; not independent)
| Check | Result |
|---|---|
| Vitest (whole repo, one run) | 240 files passed, 2 skipped; 3,086 tests passed, 16 skipped; 0 failed |
| Playwright (whole suite, one run, production build) | 136 tests: 123 passed, 13 skipped, 0 failed (38.7 min) |
| TypeScript (`pnpm -r typecheck`) | exit 0 |
| ESLint (`eslint .`) | exit 0 |
| Production build | succeeded |
| Migration rehearsal (fresh, upgrade, rollback, reapply), auth privilege matrix | pass (run at `f42d5dd`; migration files unchanged since) |
| Staging gate against production build | pass at `f42d5dd`; gate and boundary logic re-tested by unit tests at `a85e8b4` |
Skips: Vitest skips are environment-dependent suites; Playwright skips are the 11 evidence-capture/measurement specs that run only when a label variable is set (screenshots, Batch D metrics, audits). None skips release behavior. No assertion was weakened and no timeout was raised for this run.
