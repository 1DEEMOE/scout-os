# 49. Phase 4 baseline audit and reused architecture

Starting commit for Phase 4 work: `ddd2c50` (Batch G final report; Batch G engineering checkpoint named by the owner: `913819e`).
Branch `apex/design-transform`, baseline `39b3d90`. Nothing pushed, merged, deployed or migrated.

## 1. What existed before Phase 4 (audited against the repo, reconciled with doc 46)
| Area | State found | Decision |
|---|---|---|
| Sign-up, sign-in, workspace creation | Working (Better Auth, org creation, roles owner/admin/member/viewer) | Reused unchanged |
| Scout profile (`/scout/setup`) | Expert form: business profile, categories, radius | Kept; onboarding writes a reviewed plan, never silently edits it |
| Strategy engine and four packs (auto glass, commercial cleaning, landscaping, salon) | `reviewStrategy`, taxonomies, honest `needs_taxonomy`/disabled states | Reused as the only source of categories |
| Service area | Radius mode, ZIP lookup | Reused; city placement table added (approximate, labelled) |
| Discovery / Live Opportunity Radar | Scan results from stored scans; no live listing source | Reused; first value says plainly when no scan exists |
| Autopilot, permissions, suppression | Everything defaults off; Tier 2 approval | Untouched; onboarding cannot write to them (tested) |
| Setup reminders / checklist | Command Center setup card | Reused; no new reminder channel |
| Existing onboarding | None that turns plain English into a plan. Experts only | New module and page |

## 2. Reused architecture inventory
`reviewStrategy` and packs (categories, qualification, exclusions); `lookupZip`; `requireRole` (MANAGERS for writes, STAFF for reads); `inOrg` RLS transaction; `requireFeature(scout)`; `recordAudit`; `memory_records` org layer (existing no-migration config store, same pattern as caps); tRPC `scout` router; UI primitives (`Card`, `Badge`, `ErrorText`, `inputCls`, `buttonCls`), `ScoutTabs`, type-scale tokens (one new named token `--text-tab` came from Batch G, none added here).

## 3. New in Phase 4
`packages/core/src/discovery/acquisition-onboarding.ts` (pure: industries, capability matrix, area resolution, objectives, plan review), `acquisition-onboarding-service.ts` (draft/preview/activate, milestones from real tables), four tRPC procedures, `/scout/start` page and client, nav entry "Acquisition setup" (managers and members; viewers cannot open it).

## 4. Decisions and open design issues (stated, not hidden)
- Storage uses `memory_records` (no migration was authorized). Only answers are stored; the strategy is re-derived each time, so a pack update cannot leave a stale stored strategy, and a `needsReview` flag shows when it changed.
- Discovery tables ship as proposed migrations (0056 to 0059), not in the standard set. Milestones therefore show "Not recorded" where a table is absent instead of guessing.
- No geocoder: about 24 city centres are placeable; others are reported, never guessed.
- No live listing source exists, so confirming a plan yields a reviewed plan, not a scan.
