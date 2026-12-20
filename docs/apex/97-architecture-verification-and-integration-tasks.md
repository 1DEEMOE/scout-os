# 97 — One coherent implementation per capability, and the remaining integration tasks (A+7)

Method: module inventory, the capability map (doc 91), grep of production callers, and the A+ test runs. "Wired" = reachable from a web router or worker today. Nothing was removed or moved.

| Capability | One implementation | Verified how | Gap / precise integration task |
|---|---|---|---|
| Auth & sessions | `apps/web/src/server/auth.ts` + `org/` | auth tests (including the verification-mail path fixed in A+1) | none. Open: B-DB-1 (auth tables readable by `app_user`; doc 94; owner approval needed) |
| Workspace / tenancy | `org/`, RLS `app_current_tenant()` | RLS exemption test; tenant-isolation tests on every proposed table | none |
| Business profile | `onboarding/service.ts` (`saveBasics`, `quickstartBusiness`) | existing tests | **I1** persist the *confirmed* supply profile (see below) so Demand search reads the same profile |
| Industry config | `industries/` (+ `elite`) and `onboarding/presets` | pack tests | `demand/lexicon` is a second service vocabulary; **I2** derive lexicon synonyms from the chosen industry pack, do not fork |
| Onboarding | `onboarding/` + `GettingStarted` card (main) + wave-1 Command Center | e2e specs updated in A+1 | **I3** one parser: `demand/supply.parseSupply` is the second "what do you do" parser next to `quickstart`; make quickstart call it and show "what we read" for confirmation |
| Client Search Engine | `demand/` (planner, index, matcher, results) | functional proofs, 5k test, SQL validation (doc 82), perf (doc 96) | **not wired**: no router. **I4** add `demand` tRPC router: `plan` → `runAuthorizedSearch` over the tenant's index (SQL repository per doc 80); results contract already has explanations and honest empty states |
| Lead Finder | `intelligence/finder-service` + `lead-engine/` | existing tests | **I5** make Lead Finder candidates enter the same `demand` index as `evidenceKind` records instead of a parallel ranking |
| Live Opportunity Engine | `lead-engine/` | existing tests | the second matcher problem: **I6** LOE consumes `demand.matchRecord` eligibility gates (suppression, expiry, compatibility), not its own |
| Discovery / research | `discovery/` | existing tests | **I7** call `requireSuppressionClear(…, "research", …)` in `runResearchTask` before fetching; cancel with a recorded reason when blocked |
| Demand matching | `demand/match.ts` | gates tested | wired through I4 |
| CRM | `crm/` | existing tests | **I8** the opportunity → CRM conversion path (added with I4) calls `requireSuppressionClear(…, "crm_convert", …)`; a blocked record never becomes a deal |
| First-party signals | `signals/` + `speed/missed-call` | existing tests | **I9** map each first-party event to a `demand` record (tier A, consented) via `toIngest`; today they are separate paths |
| Suppression | communication ledger (0050) via `compliance/ledger-adapter` + `demand/suppression` resolver | doc 95 and tests on disposable databases | backfill + freeze are proposed, not applied; **I10** production keyring wiring (`setContactKeyring`) before adoption |
| Communication authorization | `compliance/authorization`, `gateway`, `suppression-gate` | comms boundary tests restored (A+1) | **I11** `communicate` guard in the send path calls `requireSuppressionClear` *and* the consent gate; consent alone never suffices |
| Acquisition Autopilot | `discovery/autopilot*` | existing tests | **I12** `acquisition-matrix` strategy output feeds the autopilot planner (today data only) |
| Revenue Intelligence | `finance/`, `reports/`, `billing/` | existing tests | none |

## Duplicates still present (documented, none introduced by this convergence)
Two source registries (`demand/sources`, lead-engine 0047), two supply/service parsers (I3), two matchers (I6), four historic suppression stores (now one authority, frozen legacy). Each has an integration task above; none was merged silently.

## Capability-loss check
Conflict resolutions kept every customer-facing action from both branches (doc 93 table). No route, tRPC procedure or migration was deleted; the only deletions are the retired per-industry accent files (owner veto still open) and dead imports.
