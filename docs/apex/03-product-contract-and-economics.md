# Project Apex: Live Opportunity Engine product contract, cost hypothesis, acceptance gates

Date: 2026-12-06. Status: **proposal**. Every number below is a hypothesis to be replaced by measurement.

## 1. Contract (what the engine promises, and does not)
Promises: (1) discovers businesses that fit the owner's reviewed profile and territory, from approved sources only; (2) shows why each one was found, with source, release date, licence and confidence; (3) separates *fit* from *intent* from *permission*; (4) states unknowns as unknown; (5) reports scan failures as failures; (6) never sends anything without the existing authorization controls.
Does not promise: that any discovered business wants to buy; contact accuracy; real-time monitoring (monthly datasets are monthly); revenue; coverage in any industry not yet validated at readiness Level 3.

Opportunity types and the evidence each needs (extends the existing classes; none can create verified intent):
| Type | Minimum evidence | Intent allowed |
|---|---|---|
| general_prospect | business exists in an approved dataset, inside territory | none |
| potential_commercial_account | above + category matches a stated target customer category | none |
| procurement_opportunity | a posted notice with deadline and place | recorded as *public notice*, not verified intent |
| verified_inbound | first-party signal already verified by the existing gateway | yes (existing rules) |
| reactivation, partnership, referral | authorized customer records / owner-entered | per existing rules |

## 2. Contact provenance ladder (shared by all types)
`discovered` -> `format_valid` -> `associated_with_business` -> `identity_verified` -> `deliverability_confirmed` -> `permission_established`; `suppressed` overrides all. Wave 1 produces at most `discovered`. Nothing in discovery sets a later state.

## 3. Unit economics hypothesis (PRP / UNV)
Assumptions (not measured): Overture extract processing runs on existing compute; no paid data; model-based research limited to bounded summaries.
- Discovery scan from a local extract: cost ~ compute only; negligible per scan once the extract is on disk. **UNV**
- Model research per prospect (Wave 2): assume ~$0.01-0.05 per bounded summary; 200 prospects/mo ≈ $2-10/tenant. **UNV: price per token not rechecked this session.**
- Payment processing ~2.9% + $0.30 at $49 ≈ $1.72.
- If per-tenant variable cost lands ≈ $8-12 and price is $49-99, gross margin is ≈ 75-90%, consistent with the 75-85% hypothesis. **This is arithmetic on assumed inputs, not evidence.** Fixed costs (database, worker, support) are excluded and must be measured from the actual Render plans.
- Price test points from the market: marketplaces ~$15-160/lead; LSA ~$233 per paying customer; Jobber $49-529; HighLevel $97-497; data tools $15K+/yr. A $49-199 tier sits below every paid acquisition alternative found. Free tier must stay metered (scan count, researched-prospect count).

## 4. Acceptance gates for Wave 1 (measurable)
| Gate | Target | How measured |
|---|---|---|
| A1 No fabricated data | 0 fields not present in the source record | unit test: every output field traces to an input field; mutation tests |
| A2 No false success | failed/partial scans never `succeeded` | state-machine tests |
| A3 Geography | 100% of emitted candidates inside the stated radius/area | property tests; later, reviewed sample ≥90% |
| A4 No intent from public data | 0 candidates carry intent | test + engine hand-off check |
| A5 Dedupe | < 5% duplicates in reviewed sample; 0 exact-key duplicates | tests now; sample review on real extract |
| A6 Top-25 relevance | ≥ 80% relevant in owner review | **needs a real extract and the owner's review; not measurable from synthetic data** |
| A7 Licensing | every candidate carries source, release, licence | tests |
| A8 Two business types | profiles for two unlike businesses produce different plans and different candidates | tests with synthetic data; real proof needs A6 |

## 5. Blockers and decisions needed from the owner
1. Provide an Overture Places extract for a real territory (or approve a reviewed staging fetch). Without it, no real businesses can be discovered. [B]
2. SAM.gov account/key for procurement scans. [B]
3. Approve migration design for scan persistence before anything is applied to any real database. [B]
4. Independent acceptance of the staging release candidate is still pending and unaffected.
