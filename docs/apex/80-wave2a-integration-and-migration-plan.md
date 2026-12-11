# 80 — Wave 2A: integration plan, reuse matrix, migration review

Status: **proposed** (plan and review only; nothing in this document is integrated, applied or merged). Branch `project-demand/wave-1` @ 3bb0a47 plus Wave 2A working changes (see doc 81 for code changes, doc 82 for SQL validation).

## 1. Repository reconciliation (verified, not assumed)

| Fact | Evidence |
|---|---|
| Wave 1 is committed and pushed | `3bb0a47` on `gh/project-demand/wave-1` |
| `gh/main` is `a3e7189`. Its applied migration set (`packages/db/migrations`) is **identical to this branch's: 0001–0023, 0028, 0029** | `git ls-tree gh/main packages/db/migrations` vs `ls packages/db/migrations`; main includes #26 (Render OOM fix) and #27 (onboarding) |
| This branch diverges from main by ~1,400 files (merge-base `16491ac`) | `git diff --stat gh/main...HEAD` |
| `packages/db/proposed/` holds 0024–0027, 0030, 0031, 0040–0060 | listing in §4 |
| The protected release candidate `release/nodwright-staging-rc1` (1145784) is untouched | not checked out, not modified |
| `origin` is a local mirror and is not used; `gh` is GitHub | remotes |

Consequence: the **applied migration sets match, so no database divergence exists today.** The divergence is ~1,400 files of code, docs and tests, which is not reviewable as one PR. Merge strategy is owner decision D1 (doc 79). Main also carries a `packages/db/proposed/` directory.

## 2. The rule: Project Demand is evidence, not a lead system

Project Demand does one thing the existing system does not: it finds and keeps *evidence that a specific party wants a specific service*, with provenance, tier, lifecycle and permission state. It does **not** own leads, contacts, outreach, pipeline or revenue. Every one of those already exists and stays the owner of its data:

| Concern | Existing owner (inspected) | What Demand does with it |
|---|---|---|
| Durable prospects/entities, research tasks, checkpoints | `discovery/*` and 0056 (`discovered_entities`, `discovery_research_tasks`, `discovery_checkpoints`) | An *accepted* demand match becomes/updates a `discovered_entity` carrying a pointer to the demand record id. Demand never writes a second prospect table. |
| Radar view (what the owner sees today) | `discovery/radar.ts` (`RadarItem`, `RadarState`, `loadRadar`, owner/research states) | Demand matches are rendered as Radar items by an adapter; no parallel results page long-term. (Wave 2C UI work, not 2A.) |
| Import and validation of scans | `discovery/import.ts` (`validateImport`), `import-service.ts` (`importScan`, 365-day retention) | Same validation rules apply to anything Demand hands over; the import path stays the single door into discovered entities. |
| Public procurement | `discovery/sam-gov.ts` (`buildSamRequest`, `parseSamResponse`, `evaluateNotice`, host allow-list `api.sam.gov`) | `SamOpportunity` → `IngestInput` (`procurement_notice`, tier B) by a pure adapter. Verdict `actionable`/`early_signal` map to open; `closed/expired/ineligible` never ingest as open. No second SAM client. |
| Planning, radius, strategy | `discovery/plan.ts` (`DiscoveryProfile`, `planStrategy`, `withinRadius`), `strategy-engine.ts`, `places.ts` | Demand's `parseSupply` output must be convertible to a `DiscoveryProfile`; geography reuses `withinRadius`/`distanceMiles` (already shared via `intelligence/icp`). |
| Scheduling, budgets, autopilot | `continuous*.ts`, `budget-service.ts`, `autopilot*.ts` | A Demand run is one more *job kind* under the existing continuous schedule and budget reservation. No new scheduler, no new budget. |
| Outcomes and revenue | `outcome-service.ts` (`recordOutcomeEvent`, attribution policy, `getRevenueReport`) | Acquisition-stage changes call `recordOutcomeEvent` with the entity id. Demand keeps stage only as a display mirror. |
| First-party signals | `signals/` gateway and verification contracts (`buildFormEvent`, `buildVerifiedEvent`, 0049/0051 `lead_signal_events`) | A verified, consented form/front-desk event becomes a tier-A `quote_request` through an adapter. Consent scope (`respond_to_request`) is copied, never widened. |
| Lead packs and finder | `lead-engine/` (packs, finder, intelligence, outreach) | Demand uses packs as a *vocabulary and ICP* input (the 8 built-in industries already overlap with `LEXICON`); it does not call the finder. Overlap is a Wave 2C reconciliation task. |
| CRM and appointments | `crm/`, `front-desk/`, `agent-booking/`, 0027 | Unchanged. Acquisition `booked/completed` are driven by those systems' events. |
| Compliance and suppression | `compliance/`, 0025, 0042, 0050 | Demand's durable organization suppression (0060 `demand_suppressions`) must be fed from, and feed, the existing suppression ledger; **two independent suppression lists would be a defect** (Wave 2C item, decision D13). |

### Not built in Wave 2A (to avoid a competing system)
No Demand-owned lead table, contact table, outreach, scheduler, budget or revenue ledger exists or is proposed.

## 3. Integration sequence (for later waves; none authorized yet)
1. Adapters only (pure functions, unit-testable, no I/O): SAM → ingest, signal event → ingest, accepted match → import payload. *(2C)*
2. Radar rendering of demand matches. *(2C)*
3. Job kind under continuous schedule + budget. *(2C)*
4. Outcome events for acquisition stages. *(2C)*
5. Suppression unification. *(needs D13)*

## 4. Migration inventory and dependency review

Applied on main: 0001–0029. Proposed on this branch (all **unapplied** to any persistent database):

| File | Declared dependency | Review note |
|---|---|---|
| 0024 managed_numbers, 0025 platform_mail_suppressions, 0026 jobs, 0027 crm_pipeline | none stated | Need a dependency header; assumed base only. Not verified against 0028/0029. |
| 0030 ai_answer_checks_unmeasured, 0031 feature_batch_1 | none stated | Same. |
| 0040–0048 (payment fraud … lead_engine_custom_packs) | none stated | 0045–0048 are a lead-engine chain by name; order by number. |
| **0049 ×2** `bootstrap_roles` and `lead_signal_events` | lead_signal_events needs PostgreSQL ≥ 16 | **Number collision.** `bootstrap_roles` is a role bootstrap; it must run first. |
| 0050 communication_ledger | refers to 0049 behaviour | Depends on lead signal events being present. |
| **0051 ×2** `bootstrap_roles` and `signal_ingestion_foundation` | foundation "depends on 0049 (lead_signal_events, wos_signal_ingest…)" | **Number collision.** Same pattern as 0049. |
| 0052 identity_resolution, 0053 intelligence_evaluation | 0049 | |
| 0054 contact_confirmation | 0049–0052 | |
| 0055 identity_erasure_verified_decisions | 0052 | |
| 0056 discovery_persistence | applied 0011 only | Root of the discovery chain. |
| 0057 discovery_budget | 0056 | |
| 0058 discovery_continuous | 0056 (+0057) | |
| 0059 discovery_autopilot | 0056 | |
| **0060 demand_index (provisional number)** | applied 0001 only (`organizations`, `app_current_tenant()`) | Verified on a disposable copy of the base schema (doc 82). Does **not** depend on 0056; linking demand records to discovered entities is a later, separate additive migration. |

### Findings
1. **Two number collisions (0049, 0051).** Each pair is a roles-bootstrap file and a feature file. They cannot both be applied under a one-file-per-number runner.
2. **The applied series has a hole.** 0028 and 0029 are applied while 0024–0027 are still proposals, and 0032–0039 are unused. If 0024–0027 are ever applied they land *after* an applied 0028. Whether the migration runner tolerates out-of-order numbers was not verified in Wave 2A (decision D2).
3. **0060 is independent.** It can be reviewed, renumbered or applied without any other proposal.
4. Several early proposals state no dependency. A header should be added to each when it is next touched.

### Proposed order if every proposal is eventually accepted
`0049a bootstrap_roles → 0049b lead_signal_events → 0050 → 0051a bootstrap_roles (only if not a duplicate of 0049a) → 0051b signal_ingestion_foundation → 0052 → 0053 → 0054 → 0055`, with the discovery chain `0056 → 0057 → 0058 → 0059` and demand `0060` independent of both. A concrete renumbering (for example `0049a/0049b` → two consecutive numbers) is **not performed**: file names are referenced by isolation tests and docs, and the final numbers depend on what main contains at merge time (decision D2). 0060 keeps its provisional number until D2 is decided.

## 5. Decisions this document needs from the owner
D1 merge strategy for a 1,400-file divergence; D2 final numbering and whether the two `bootstrap_roles` files are duplicates; D13 one suppression ledger.
