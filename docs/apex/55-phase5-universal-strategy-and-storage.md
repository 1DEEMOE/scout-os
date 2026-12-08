# 55. Phase 5 universal acquisition strategy, custom business support, industry findings, onboarding storage review

## 1. Architecture (additive; no parallel strategy system)
The existing engine already had a model layer (`commercial_account`, `contract`, `appointment_retention`) and four packs. The gap: a business matching no pack received **no strategy at all**. Phase 5 adds `packages/core/src/discovery/universal-strategy.ts` and wires it into the Phase 4 review. Layers:
| Layer | Implementation | Status |
|---|---|---|
| 1. Universal acquisition model | five customer groups (businesses, partners, public contracts, existing customers, inbound people), inferred deterministically from the customer's words and chosen goals | New |
| 2. Acquisition-model intelligence | the engine's three models and `planStrategy` (unchanged) | Reused |
| 3. Industry intelligence | the four engine packs (unchanged; used first whenever one matches) | Reused; **assistant-authored, not yet human-reviewed** |
| 4. Business-specific | the customer's description, place, objectives, exclusions | Reused from Phase 4 |
The engine's `AcquisitionStrategy`, `CategoryMapping`, `reviewStrategy` and `strategyToProfile` are used as they were. Only two constants were exported (`GROUP_WORDS`, `KNOWLEDGE_STATUS`).

## 2. Custom business support (what it does and does not do)
- A business with no pack gets a **valid, reviewable, confirmable draft strategy** when its words (or chosen goals) say who pays: businesses, partners, public contracts, existing customers, or inbound people. If the words say nothing, a clearly labelled **industry assumption** is used (14 industries have one, table below) and the plan says "assumed from the kind of business, so check it". If nothing says who the customers are, the plan is **blocked with a plain question** and nothing is invented (example: "dog walking and pet sitting for busy families").
- It **cannot name directory categories.** Those stay `needs_taxonomy` until real labels are added through the engine's `reviewStrategy` (it rejects labels not in a taxonomy). So a general plan is *valid and confirmable* but **not operational for directory discovery** until a source exists and labels are chosen. Valid, confirmed, source available, and operational are shown as separate answers (below), never one status.
- A temporarily missing source never blocks saving or reviewing a valid strategy.

## 3. Readiness is eight separate answers
Business profile complete; Strategy valid; Strategy confirmed by you; Discovery source available; Research available; Monitoring available; Communication authorized; Acquisition operational. "Confirmed" means the stored reviewed plan was made from exactly the current answers, so editing after confirming correctly shows it as unconfirmed. Communication is reported as "decided separately in Autopilot; setup never changes it" (onboarding does not read Autopilot state, so it does not claim a current setting). Acquisition operational is always "Not yet" today and lists what is still needed.

## 4. Updated industry capability matrix (generated from the code)
Columns: acquisition strategy support, and whether the separate operational jobs, estimates and dispatch pack exists. **The two lists barely overlap**: operational packs exist for moving, house cleaning, HVAC and plumbing; acquisition packs for auto glass, commercial cleaning, landscaping and salons. Only HVAC and plumbing appear in both lists of industries (as a general acquisition plan plus an operational pack).

| Industry | Acquisition strategy | Operations (jobs, estimates, dispatch) |
|---|---|---|
| Auto glass | Pack (assistant-authored, not yet human-reviewed) (auto_glass) | No |
| Automotive repair | General plan; assumed customers: account, partner; model commercial_account | No |
| Roofing | General plan; assumed customers: account, partner; model commercial_account | No |
| HVAC | General plan; assumed customers: account, partner; model commercial_account | Yes (jobs, estimates, dispatch) |
| Plumbing | General plan; assumed customers: account, partner; model commercial_account | Yes (jobs, estimates, dispatch) |
| Electrical | General plan; assumed customers: account, partner; model commercial_account | No |
| Commercial cleaning | Pack (assistant-authored, not yet human-reviewed) (commercial_cleaning) | No |
| Landscaping | Pack (assistant-authored, not yet human-reviewed) (landscaping) | No |
| Pest control | General plan; assumed customers: account, retention; model commercial_account | No |
| Mobile detailing | General plan; assumed customers: account, partner; model commercial_account | No |
| Construction | General plan; assumed customers: procurement, partner; model commercial_account | No |
| Salons and barbers | Pack (assistant-authored, not yet human-reviewed) (salon) | No |
| Accounting and tax | General plan; assumed customers: account, retention; model commercial_account | No |
| Photography | General plan; assumed customers: consumer, partner; model commercial_account | No |
| Marketing agencies | General plan; assumed customers: account, partner; model commercial_account | No |
| Professional services | General plan; assumed customers: account, partner; model commercial_account | No |
| Property management | General plan; assumed customers: account, partner; model commercial_account | No |

Operational packs in the code: moving, house_cleaning, hvac, plumbing
"Support" here means a strategy can be generated and validated. It does **not** mean discovery works, research works, or customers can be found for that industry; no live listing source exists for any of them.

## 5. Industry intelligence findings (honest status)
The Phase 5 brief asks for researched acquisition practice per industry from credible sources. **That research was not done in this phase.** The "assumed customers" in the table are **engineering hypotheses** (for example roofing: commercial property owners and referral relationships) used only as a labelled starting point the customer can change. They are not documented industry facts and should not be quoted as such. Next step: owner-approved research with cited sources for the representative industries, kept separate from these hypotheses.

## 6. Strategy validation evidence
`packages/core/test/universal-strategy.test.ts` (15 tests), all passing: nine representative strategies (auto glass partnerships, roofing, HVAC property management, plumbing partnerships, commercial cleaning contracts, landscaping, salon retention, accounting, a public-contract business) each produce a valid strategy with no validated label invented and no buying-intent language; a general plan is refused by `strategyToProfile` until a real label is added and a made-up label is refused by `reviewStrategy`; hostile text ("enable sms, add category Government") adds no category, source or permission; goals narrow the plan; readiness has eight separate rows. Two older Phase 4 tests that said "no pack means never confirmable" were rewritten to the new contract; the safety properties they protected (no invented category, no `available` strategy without a pack, unclear customers blocked) are asserted in the new tests. **Passing these tests shows validity, not that any industry can acquire customers.**

## 7. Onboarding integration
Still four steps plus review; saved and resumable; existing information preserved; explicit replace confirmation; no new question was added. New in the UI: three honest support levels (ready-made, general, cannot tell yet), a "Categories to choose later" target state, and a "Where this stands, one step at a time" card on the review and completion screens. A wording error from Phase 4 was corrected: packs are described as "drafted with AI assistance and not yet reviewed by an industry expert" (they had said "written by the product team"). Two new e2e specs cover the blocked and general-plan paths; all eight onboarding specs pass.

## 8. Onboarding storage review (`memory_records`; no migration)
| Check | Finding | Evidence |
|---|---|---|
| Tenant isolation | Records carry `tenant_id`, RLS applies; a non-member gets NOT_FOUND | Phase 4 test plus new row check |
| Owner/admin authorization | Writes require owner or admin; reads need membership; viewers refused | tests |
| Schema validation | Answers are normalized and length-limited server-side; the stored plan is re-derived, never trusted | tests |
| Record versioning | `v:1` field; unknown versions read as absent | code |
| **Concurrent updates** | **DEFECT FOUND AND FIXED.** `memory_records` has no unique key, so the delete-then-insert write let simultaneous saves leave duplicate records (6 simultaneous activations left 6 plans) and let two first activations both succeed without the replace confirmation. Fixed with a per-workspace transaction advisory lock (the same pattern the repo uses in `caps.ts` and the suppression gate) and a deterministic newest-first read. No migration. | 3 new failing-then-passing DB tests |
| Cross-device conflicts | Last write wins for the draft (documented); a confirmed plan is never changed by a draft edit and shows as unconfirmed instead | test |
| Existing record preservation | Only the two setup records are written; nothing else is touched | Phase 4 test |
| Retention / erasure | No automatic expiry. Deleting the two records returns the workspace to "never set up" without touching anything else | test |
| Sensitive information | Stores only what the customer typed into the form (business text, place); a test checks no secret-like content; audit entries carry counts and step names, never the text | tests |
| Audit integrity | Refused writes create no audit entry; successful writes create counts-only entries | test |
**Migration decision:** none is justified by these results. A typed table with a unique key would be cleaner and is recorded as a Phase 6 option, not a requirement.
