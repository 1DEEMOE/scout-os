# 75. Project Demand: Wave 0 (reconciliation, architecture map, taxonomy, decisions)

Date: 2026-12-09. Builds on docs 71-74 (same repo state). Read-only; no code, merges, migrations or deployments. Classifications come from file presence and earlier verified docs; I did not re-run behavior in this wave unless stated.

## 1. Reference points in the directive vs. the actual repository
| Directive says | Actual (verified with git) |
|---|---|
| Release candidate `114578490028ccc70d30e727e02c10227902b61e` | Real commit: "Staging RC: 0055 erasure correction, staging gate, strict synthetic removal, review package". It is an ancestor of the `release/nodwright-staging-rc1` branch head `0542eca` (one later commit, "Close independent static review findings F01-F05"). **The reviewed RC is `1145784`, not the branch head.** |
| Release branch `release/nodwright-staging-rc1` | Exists on GitHub at `0542eca`. Untouched by me. `apex/design-transform` descends from it. |
| Reported main baseline `16491ac` | Stale. It is the merge-base only. GitHub `main` is `a3e7189` (doc 71). |
| Proposed migrations 0049-0055 | Present as proposals on rc1 and Apex; Apex adds 0056-0059 (doc 72). |
| Isolated development branch from an approved baseline | `apex/design-transform` is the working branch. Baseline approval is open (D1). RC `1145784` has not been modified. |

## 2. Capability reconciliation (directive classes)
| Capability | Class | Evidence |
|---|---|---|
| Lead Finder / Lead Engine / Scout | Existing but disabled (flag-gated; operational in tests) | `intelligence/finder-service.ts`, `lead-engine/*`, `scout/` |
| First-party signal ingestion | Existing but disabled; needs proposed 0049/0051 for hosted use | `signals/gateway`, `signals/verification/contracts.ts` |
| Opportunity scoring (fit/intent/contactability) | Existing and operational in tests | `intelligence/evaluate.ts`; separate temperature lineage in `lead-engine/temperature.ts` (D3) |
| Industry packs / ICP | Existing and operational | `lead-engine/packs`, `intelligence/icp*.ts` |
| Discovery adapters | Existing but incomplete: Overture places (fixture only), SAM.gov (needs owner key) | `discovery/places.ts`, `sam-gov.ts` |
| Entity resolution | Existing (discovery `resolve.ts`; CRM `identity/resolver.ts`) | boundary between the two not audited |
| Acquisition strategies | Existing; business profile covers roofing vertical only | `discovery/strategy-engine.ts`, `universal-strategy.ts` |
| Research infrastructure (SSRF-bounded) | Existing but disabled: storage tables unapplied | `discovery/research-*.ts`, proposed 0056 |
| CRM conversion from discovery | Requires integration (depends on discovery storage) | `discovery/import*.ts` |
| Communication ledger / authorization | Proposed (0050); adapter code exists | `compliance/ledger-*.ts` |
| Suppression enforcement | Existing | `compliance/` |
| Contact confirmation | Proposed (0054) | |
| Identity erasure | Proposed (0055) | |
| Feature flags | Existing and operational | `flags.ts` |
| Worker infrastructure | Existing but disabled (hosted worker suspended) | |
| Revenue attribution | Existing but incomplete: needs discovery tables | `discovery/outcomes*.ts` |
| Public customer request intake | Partial: staff-created front-desk links and booking exist; no consumer "demand network" | `front-desk/`, `agent-booking/` (depth not audited) |
| Demand search index | **Missing** (no full-text index in migrations or proposals) | grep of `packages/db` |
| Natural-language search planner | **Missing** (`discovery/plan.ts` plans sources, not NL queries) | |
| Opportunity verification state machine (17 states) | **Missing** | |
| Demand-to-supply matching engine | **Missing** | |
| Marketplace (providers, quotes, fulfillment tracking) | **Missing**; blocked by privacy/consent design and owner decisions | |

## 3. Fifteen logical engines mapped onto existing modules (no new services)
1 Universal Business Intelligence -> extend `acquisition-onboarding` into a supply profile. 2 Demand Intelligence -> `taxonomy.ts` + new demand taxonomy. 3 Autonomous Demand Discovery -> `scan.ts` + source adapters. 4 Buying Signal -> `signals/` (reuse verification contracts). 5 Commercial Search Index -> **new** table(s) in Postgres (see 5). 6 Entity Resolution -> `resolve.ts`. 7 Opportunity Verification -> **new** state machine over radar records. 8 Business Research -> `research-*.ts`. 9 Matching -> **new** pure functions (hard gates then ranking). 10 Ranking -> `intelligence/evaluate.ts` dimensions. 11 Acquisition -> `autopilot*.ts` (draft-only). 12 Demand Network -> **new, last** (Wave 5). 13 Monitoring -> `continuous*.ts`. 14 Revenue -> `outcomes*.ts`. 15 Learning -> `observations.ts`.

## 4. Demand taxonomy (directive tiers) and rules
A direct request; B verified commercial opportunity; C emerging demand; D strategic relationship; E market intelligence (aggregate); F unverified candidate. Rules to enforce in code and tests: a record can only move up a tier with new evidence recorded; C/D/E never display as "requests"; the Radar and dashboard never sum tiers into one total; hot/actionable status requires tier A or B plus eligibility gates (service, geography, freshness, suppression, source policy, permission).
Existing evaluation labels (Hot/Warm/Nurture/New/Unqualified) are a different axis (priority) and must not be reused as demand tiers.

## 5. Search index decision (proposal, no code yet)
Start with plain PostgreSQL: `tsvector` full-text with GIN, structured filters, and distance filtering over stored coordinates. No new infrastructure. Semantic/vector search and trigram matching would need extensions, which I have **not verified** are available on the Render database plan; that is a later owner-approved architecture decision. Index rows carry the fields in directive section 10, plus source policy version and retention deadline, with FORCE RLS like the other discovery tables (new proposed migration, unapplied).

## 6. Demand source coverage (status only; nothing enabled)
| Source | Demand tier it can support | Status |
|---|---|---|
| SAM.gov opportunities | A/B (procurement) | adapter exists; needs owner key and policy review (doc 07) |
| Local/state procurement portals | A/B | not enumerated; per-portal terms review needed |
| Public community requests (forums, Nextdoor-type) | A | **not approved**; platform terms generally restrict scraping; treat as unavailable until a source-specific review says otherwise |
| Approved marketplaces (Angi/Thumbtack/Bark) | A | licensing/API access not verified; do not assume |
| FMCSA, SBA FOIA, Overture | D | doc 73 / doc 01 |
| NWS, NCEI, Census, IRS | C/E | doc 73 |
| First-party website forms, inbound calls, inquiries | A | existing signal gateway; hosted use needs proposed migrations |
| Public consumer posts about needing glass/roofing/tax help | A | cannot be used: would collect private individuals (organization-only rule). A consumer-request network must be first-party and consent-based. |

## 7. Constraint conflict worth flagging
The directive wants direct-demand discovery from "public requests for service" while the earlier brief forbids collecting private individuals from external datasets. I apply the stricter rule: external demand is limited to organization-issued notices (procurement, commercial announcements). Individual consumer demand comes only from the first-party request network, with its own consent design, and nothing in the protected staging.

## 8. New owner decisions (add to doc 74)
| ID | Decision | Recommendation | Can proceed without it |
|---|---|---|---|
| D12 | Public consumer request network: legal, consent and privacy review before any real request is accepted | Design and fixtures only (synthetic requests); no public route; separate staging | Wave 1-4 |
| D13 | Search index technology | Postgres full-text first | Yes |
| D14 | Extensions (vector/trigram) on the hosted database | Verify availability, then decide | Yes |
| D15 | Marketplace API access (Angi, Thumbtack, Bark) | Do not pursue until counsel and API terms are reviewed | Yes |
| D16 | Which baseline hosts Project Demand (rc1 head `0542eca` vs Apex vs rebased on `main`) | Stay on `apex/design-transform` (D1) | Yes |

## 9. Wave 1 scope (next increment, local only, synthetic fixtures)
Supply profile from plain-language description (deterministic parser first, AI optional); demand taxonomy module with tier-promotion rules; search planner producing validated structured plans; source-adapter interface additions; demand index proposed migration plus an in-memory implementation behind the same interface for tests; opportunity state machine with transition tests; evidence verification gates. Tests include fabricated-intent, expiry, tier-promotion and organization-only negative cases. Nothing is applied to any database or exposed on staging.
