# 44 — Batch G closure: security, performance, accessibility

Each section points at executable evidence. Final pass/fail for the candidate is in doc 45 (regression at the exact
commit); nothing here reuses an older run as proof of the final candidate. Self-review is not independent verification.

## 1. Security closure (§13)

| Control | Where it is enforced / tested | Notes |
|---|---|---|
| Authentication, sign-in rate limit | `apps/web/test/auth.test.ts`, `signin-rate-limit-config.test.ts`, `oauth-state.test.ts` | |
| Tenant isolation (data) | `apps/web/test/all-endpoints-isolation.test.ts`, `packages/core/test/elite-tenant.test.ts`, Postgres RLS; e2e `workspaces.spec.ts` (no figures or businesses cross workspaces, back/forward, foreign org id) | |
| Role-based access | restricted-page captures and `autopilot-fixture` viewer path; "This page isn't available to you" for viewer on Autopilot drafts and Results | viewer sees nothing changed, nothing mutated |
| Workspace switching | `workspaces.spec.ts` | |
| Financial permissions | `finance-router.test.ts`, `payment-guard.test.ts`; docs/apex/38 | outcomes append-only; corrections via "mark as a mistake" |
| Opportunity / research access | discovery tests in `packages/core/test/discovery-*.test.ts`; Radar spec | research reads only the business's own public pages |
| Communication permission | `comms-authorization.test.ts`, `comms-commercial-authorization.test.ts`, `comms-flag-bypass.test.ts`; draft prepare and approve re-check permission and suppression and fail closed | public contact is not permission |
| Suppression / stop | `comms-stop-concurrency.test.ts`, `stop-durability.test.ts` | do-not-contact blocks at draft, approval and send |
| Approval expiration | autopilot service; mobile spec shows "approval is older than 7 days, so it was not sent"; expired approvals are now also shown neutrally (this batch) | |
| Draft integrity | approval binds to the exact text; text cannot change after approval | tested in autopilot specs |
| Budget enforcement | daily limits and research spend caps (Results "Research spending") | |
| Idempotency / concurrency | `event-claim.test.ts`, `comms-stop-concurrency.test.ts`, `durable-breaker.test.ts` | |
| Append-only outcomes | database triggers; doc 38 | transaction-local, test-only bypass |
| Fixture isolation | `fixture-guard.test.ts`, `disposable-guard.ts`; doc 38 §7.1: loopback host + exact DB name + marker file required; tagged rows only; row cap; no app source references the guard | includes new test: a connection killed mid-transaction (`pg_terminate_backend`) leaves all rows and protection still on |
| Test-provider restriction | sending goes only to a labelled test provider; live sending does not exist in this release | "Nothing reached the business" is stated on every surface |
| Researched-count mutation results | `packages/db/test/discovery-radar.test.ts` ("researched count") compares the fast count to the slow per-business count in empty, unresearched, researched, partial, failed, outdated, repeated, dismissed, pagination and filter cases; doc 39 | mutation runs recorded in doc 12 |

Residual risk (unchanged): a loopback tunnel to a database named `wos_e2e` whose users are all `.test`; a per-run database
would remove it. No destructive behaviour was tested against any persistent database.

Not established: independent penetration test; hosted-environment security; live-provider behaviour.

## 2. Performance closure (§02, §03) — laboratory, not field

Method: production build, `next start`, loopback, no throttling, local PostgreSQL 16, headless Chrome 153,
5 runs per condition, medians; 2 vCPU machine (`evidence/perf/after/browser-*.json`).

### JavaScript emitted versus loaded
- **Emitted** (whole build): 47 chunks, 1,018 KB raw, 333 KB gzip, largest chunk 72 KB gzip. This is *not* what any
  journey downloads.
- **Loaded per route, cold** (browser-measured, 1,000-business workspace, desktop):

| Route | JS loaded cold (KB) | Warm repeat (KB) |
|---|---|---|
| Command Center | 175.8 | 0 (cached) |
| Engine overview / Opportunities list / Workspace list | 161.2 | 0 |
| Radar list, record, research view, search | 179.2 | 0 |
| Autopilot | 177.0 | 0 |
| Results (all history, month, year to date) | 172.8 | 0 |

Raw-versus-gzip split per route was not separately recorded; the figures are browser transfer measurements. Client-side
navigation, workspace switching and period changes are in the JSON (period change at 10,000 businesses: 712 → 763 ms, no
improvement because it renders the whole revenue report).

### Revenue optimisation statement
- **Implemented and tested:** memoised `effective()` in revenue reporting, proven identical to the previous output;
  researched-count aggregation, proven against the slow reference.
- **Deferred (proposal only):** database-side aggregation of revenue events. Revenue and period reports remain
  O(events). No schema change was made.
- **Not measured:** field performance, slow networks, low-end devices, CPU throttling.

Scale points (lab): Command Center LCP 10,000 businesses 736 → 572 ms; 1,000 businesses change within noise.

## 3. Accessibility closure (§14)
Evidence: doc 41, `evidence/a11y-matrix`, `keyboard`, `zoom-reflow`, `reduced-motion`, `responsive-matrix`.
- Automated axe matrix, keyboard journeys, 200%/400% zoom reflow, reduced motion, 320 px reflow, focus management
  after approve, back-to-list and notices — all spec-asserted. The axe matrix and component audit were re-run on the
  final UI; see doc 45 for exact-commit results.
- Fixed in this batch: bottom-tab label clipping, fixed bar covering content at 400% zoom, lost focus after actions.
- **Outstanding:** screen-reader verification (owner-assisted). No WCAG conformance claim is made.
- Known limits: skip link measures 40×24 (focus-only); title tooltips for truncated workspace names do not help touch
  users; long keyboard distance to main content on dense pages (skip link exists).
