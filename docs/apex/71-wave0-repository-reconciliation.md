# 71. Wave 0: repository reconciliation (read-only; no feature code)

Date: 2026-12-09. Method: `git` on fetched GitHub refs plus the GitHub REST API (GraphQL is blocked here). No merge, cherry-pick, rebase or approval-bound action was taken.

## Baseline facts
- Requested baseline `a3e7189` resolves to full SHA `a3e7189e13c6eb4414b31290035739bff7b75427` = GitHub `main` today: "Easier setup and friendlier onboarding (auth UX, guided setup, real customers) (#27)". Before it: #26 "Fix Render build out-of-memory and lighten deploys".
- **`main` has moved past the work in this repository's Apex branches.** Merge-base of `apex/design-transform` and `main` is `16491ac` (#21). `main` has 2 PRs (#26, #27, 122 files) that Apex lacks; Apex has 135 commits that `main` lacks.
- A dry-run merge (`git merge-tree`, nothing written) conflicts in at least: `orgs/[orgId]/layout.tsx`, `nav.tsx`, `page.tsx`, `sales/page.tsx`, `sales/contacts/[contactId]/page.tsx`, `settings/page.tsx`, `settings/invite-form.tsx`, `packages/core/src/org/service.ts`. Integrating is a real conflict-resolution task and a merge decision for the owner.
- `main` contains **no** discovery code (0 files under `packages/core/src/discovery/`); it has the ported lead engine (#20, flags off).
- **Correction to an earlier report:** my previous push of `apex/design-transform` went to a local mirror remote, not GitHub. It is now pushed to GitHub at `3cf6bd4`. `main` was not touched.

## Open and closed PRs that matter (GitHub, 2026-12-09)
Open: #25 lead-intelligence-wiring -> core; #24 lead-intelligence-core -> temperature; #23 lead-temperature -> main; #22 erasure findings + proposed 0030 -> main; #19 ops command center (flag); #16 batch 3 front office (flag-gated, default off).
Closed (merged or superseded): #27, #26, #21, #20, #18, #15 and earlier.
The Apex lineage (`release/nodwright-staging-rc1` -> `apex/wave-0-1` -> `apex/design-transform`) has no PR.

## Reconciliation matrix
| Capability | Requested baseline `main@a3e7189` | Other authorized branches | Reusable implementation | Conflicts | Recommended action |
|---|---|---|---|---|---|
| Discovery source adapters | None | `apex/design-transform`: `discovery/{scan,places,sam-gov,import,inspect}.ts` | Yes | None in code; `main` lacks the tree | Keep one architecture (Apex); integrate later by owner-approved merge |
| Overture Maps integration | None | Apex: `places.ts` + doc 05 | Yes (schema-compat doc exists) | None | Reuse; live use still needs source approval |
| Acquisition strategy generation | None | Apex: `strategy-engine.ts`, `universal-strategy.ts`, `acquisition-onboarding*.ts` | Yes | Business profile supports roofing vertical only | Reuse |
| Opportunity Radar | None | Apex: `radar*.ts` + web pages | Yes | Needs 0056-0059 for storage | Reuse; storage-off state already honest |
| Business Research Engine | None | Apex: `research*.ts` (fetch trust, enqueue) | Yes | SSRF/policy tests exist | Reuse |
| Opportunity Gap Intelligence | None | Apex: `gap.ts` | Yes (hypothesis labelling not re-audited) | None | Reuse; audit against doc 71 rules (Wave 2) |
| Next Best Action | None | Apex: `nba.ts` | Yes | None | Reuse |
| Continuous discovery | None | Apex: `continuous*.ts`, proposed 0058 | Yes | Worker is suspended; hosted activation unauthorized | Reuse; stay disabled |
| Acquisition Autopilot | None | Apex: `autopilot*.ts`, proposed 0059 | Yes | Draft-only; sending off | Reuse |
| Revenue Intelligence | None | Apex: `outcomes.ts`, `outcome-service.ts`, `period-report.ts`, `metric-registry.ts` | Yes | Needs discovery tables for attribution | Reuse |
| First-party signal ingestion | Partial (8 signal files) | rc1/Apex: 60-65 signal files, proposed 0049/0051 | Yes | Hosted use needs reviewed 0049-0055 | Reuse |
| Entity resolution | None for discovery | Apex: `resolve.ts`; identity resolution (0052) for CRM | Yes | Two resolvers exist (discovery vs CRM identity); I did not check for shared code | Keep separate; document boundary |
| Onboarding | #27 improves auth/guided setup on `main` | Apex: acquisition onboarding | Both | Merge conflicts in nav/layout/page/settings/org service | Owner-approved integration with human conflict review |
| Lead temperature / intelligence | Not on `main` | PRs #23-#25 (feat/lead-*) and rc1 (`intelligence/evaluate.ts`) | Yes | Two scoring lineages (temperature 1-10 vs fit/intent/contactability 40/45/15) | Do not create a third; decision D3 |
| Proposed migrations 0049-0059 | None | Apex and rc1 | Yes | Number collisions: see doc 72 | Keep unapplied; owner review |
| Build-OOM fix | #26 on `main` | Apex has a different cap in `next.config.ts` | Partial | May duplicate or conflict | Compare before first hosted build |

## What this changes for the hosted staging
`apex/design-transform` is still the right branch for the private staging (it has the gate, honest-off states and discovery code), but `main` now has a Render build-OOM fix (#26) and onboarding fixes (#27) that the staging branch lacks. I have not changed anything. Decision D1 below asks how to proceed.
