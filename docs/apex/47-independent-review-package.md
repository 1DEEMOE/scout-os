# 47 — Independent-review package (Apex, Batch G closure)

Prepared by the implementer. **This package is not a review.** It lists what a reviewer needs; self-review is not
independent verification.

## 1. Commits
- Baseline: `39b3d90`. Branch `apex/design-transform`. Nothing pushed, merged or deployed.
- Candidate (code): see §9 for the exact commit the regression ran on. Later commits are documentation only unless §9 says otherwise.
- Change inventory (baseline → candidate): about 40 commits; 55 files in `apps/web/src`, 12 in `packages/core/src`,
  42 e2e files, 7 web tests, 3+1 db/core tests, 7 perf scripts, 1 ESLint config, and evidence/docs. **No schema or
  migration files changed.** No persistent migration was applied.
- Core files touched (all in `packages/core/src`): discovery autopilot service, continuous, metric registry, outcome
  service and outcomes, period report, radar service and radar, money formatting, jobs service, index exports.

## 2. Architecture preservation map
Preserved: App Router structure and routes, tRPC routers, RLS tenant isolation, append-only outcome triggers, approval
and permission gates, test-provider-only sending, metric registry as the single source of definitions. Changes are
additive or refinements: presentation, ordering of a list query, memoised revenue lookup, aggregate counts for Radar,
new specs and documents.

## 3. Financial reporting policy and metric registry
Policy: one timestamp per recorded event (no second financial timestamp); period = the day the event was recorded
(UTC unless the workspace sets a zone); corrections counted when recorded; recorded ≠ forecast; assisted ≠ incremental;
zero is not "unavailable". See doc 38 and `packages/core/src/discovery/metric-registry.ts`; `metric-registry.test.ts`
guards definitions.

## 4. Fixture safeguards
Doc 38 §7.1: loopback host, exact DB name, marker file, tagged rows only, row cap, transaction-local bypass, no
application reference to the guard (static test), killed-connection test. Residual risk noted there.

## 5. Security boundaries
Doc 44 §1.

## 6. Test commands and results
Commands (from repo root unless stated):
- `env -u NODE_ENV -u RENDER npx vitest run`
- `cd apps/web && npx tsc --noEmit`
- `npx eslint .`
- `cd apps/web && npx next build && npx playwright test --workers=1`
- Evidence capture specs run only with labels (`FINAL_LABEL`, `AUDIT_LABEL`) and `WOS_EVIDENCE_DIR=docs/apex/evidence`.

Results for the candidate: §9.

## 7. Performance methodology and results
Doc 39 and doc 44 §2. Laboratory only; 5 runs per condition; one 2-vCPU machine; no throttling.

## 8. Visual, accessibility, journey, multi-industry evidence
- Visual: `evidence/final/g-final/` (110 files), doc 43.
- Accessibility: docs 22, 41, 44 §3; screen-reader verification outstanding.
- Journey: doc 42, `evidence/integrated-journey/`.
- Multi-industry: doc 42, `evidence/multi-industry/`. Wording support is not capability.

## Known defects and limitations
- No live discovery source; research not connected to live fetching in hosted use.
- Screen-reader testing not done. No WCAG conformance claim.
- Duplicate Radar empty-state message; long Results and phone record pages.
- Revenue and period reports are O(events); database-side aggregation proposed, not built.
- Only four industries have strategy packs.
- Expired-approval and long-history cases tested with small fixtures only.
- AscendTaxes reference capture BLOCKED; no alignment claim.

## Rollback considerations
All Batch G changes are code and documents on one branch; reverting to `39b3d90` restores the previous behaviour. No
data migration was performed, so there is nothing to roll back in any database. Fixture cleanup removes only tagged rows.

## Owner decisions needed
1. Authorise an independent reviewer and scope.
2. Choose and license the first live discovery source and hosted environment.
3. Decide on live communication policy/provider (currently not authorised).
4. Arrange the screen-reader session.
5. Provide AscendTaxes reference access, or retire that item.
6. Approve push/merge (not done) and any production step (unauthorized).

## 9. Exact-candidate regression record
(Filled in below from the run logs.)
