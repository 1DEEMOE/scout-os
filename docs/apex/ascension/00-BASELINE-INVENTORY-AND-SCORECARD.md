# Project Ascension, Wave 0: baseline, capability inventory, maturity scorecard

Baseline verified: branch `integration/convergence-a`, commit `d65cb79`, clean working tree, matches the directive's reported baseline. Date 2026-12-10.
Evidence classes used below (never combined): **Author-tested** (my own tests), **Synthetic**, **Independently reviewed**, **Staging**, **Live operational**, **Commercially validated**. So far only the first two exist.

## 1. Maturity rubric (applied exactly as the directive's section 69)
A score rises only when the capability is demonstrably operational at that level. Code, tests, documents, dashboards, adapters and synthetic passes do not raise it. Rows below give the ceiling each evidence class can reach.
| Evidence available | Highest honest score |
|---|---|
| Design only, or synthetic-only | 0–2 |
| Components exist, integrations or operational evidence missing | 3–4 |
| Integrated, verified in controlled (author-tested, synthetic) environments | 5–6 |
| Operational in an approved environment, meaningful evidence, known limits | 7 |
| Reliable, repeatable, measured across real-world workflows | 8 |
| Independently reviewed, production-grade, commercially valuable | 9 |

## 2. Capability inventory (from reading the repository, not from memory)
Status words: Operational / Partial / Synthetic-only / Disconnected / Disabled / Blocked / Unimplemented.
| Capability | Status | Evidence in the repo | Gap |
|---|---|---|---|
| Business profile → search profile | Operational (synthetic) | `demand/profile-bridge.ts`, tests, browser journeys for 4 industries | Not run by real owners |
| Strategy engine | Partial | `discovery/strategy-engine.ts`, `universal-strategy.ts`, `demand/acquisition-matrix.ts` (per-industry demand/limits) | Strategies are advice, not executable versioned plans |
| Strategy → Autopilot execution | **Disconnected** | `demand/acquisition-path.ts` is a read-only status card | No plan object, no approvals/expiry/budget/cancellation wiring |
| Autopilot | Partial, **Disabled** hosted | `discovery/autopilot*.ts`, `continuous.ts` (`HOSTED_ACTIVATION = false`) | Works on discovered businesses, not on first-party requests; never ran hosted |
| Monitoring | Partial / Disabled | leases, attempts, auto-pause exist | Hosted off; change detection limited (UNAVAILABLE_CHANGES listed) |
| Live Opportunity Engine search | Operational (synthetic) | `demand/service.ts`, `index-store.ts`, `sql-repository.ts`, planner, waterfall | Live mode refuses fixture sources; no live source enabled |
| Source registry | Operational (documentation level) | `demand/sources.ts`: 6 fixture sources, SAM.gov `needs_owner_key`, Overture/FMCSA/NWS/NCEI `needs_policy_review`, Census CBP `needs_owner_key`, forums/marketplaces `not_approved` | Permissions for most live sources unverified |
| SAM.gov adapter | Implemented, **Blocked** | `demand/adapters/sam-adapter.ts`, `safe-http.ts` | No key, never retrieved a live record |
| Other live adapters | Unimplemented | none for Overture, FMCSA, NWS, NCEI, Census | needs policy review |
| Source-quality evaluation | Partial | `demand/eval/*` datasets and runner, a baseline and two blind first runs | Datasets are authored by the same team; not independently reviewed |
| Industry coverage matrix | Partial | `demand/acquisition-matrix.ts` | Count and per-industry source economics need re-audit against the 21 industries in the directive |
| Geography | Partial | 47-ZIP table + a few placed cities | Not nationwide. Nationwide ZCTA centroids were attempted, see section 5 |
| First-party quote capture | Operational (practice) | `demand/quote-capture.ts`, UI, browser journey | Staff-entered only; real collection disabled; staff attestation, not customer confirmation |
| Customer Acquisition Network entry points | Synthetic-only | `demand/network.ts` (contracts and fixtures) | No public link, embed, QR, referral link |
| Opportunity research | Operational with guards | `discovery/research*.ts`, suppression guard, SSRF protection | Unproven on live pages; suppression authority unapplied |
| Next Best Action | Partial | `discovery/nba.ts` | Not tied to first-party requests |
| Outcomes and revenue attribution | Partial | `discovery/outcomes.ts` (policy, window, min sample 30, money split booked/invoiced/collected) | Keyed to discovered entities; completed quote-jobs do not feed it |
| Learning loop | Partial | `intelligence/shadow.ts`, min-sample rates | No versioned model, holdout, drift, rollback |
| Suppression | Operational in code, **Blocked** live | 0050 proposed, fail-closed guards | Migration unapplied, no independent review |
| Migrations | Prepared | `MIGRATION-ACCEPTANCE-PACK.md`, manifest 58 steps, rehearsals | No independent review; none applied |
| Observability, DR, load tests | Partial/Unimplemented | structured logs exist; no restore drill evidence in this branch | Must be built and measured in a real environment |
| Test stability | Partial | 117/136 browser tests pass in one full run, 3 intermittent | Needs the instability work in Wave 0 |

## 3. Scorecard (initial, honest)
| Capability | Directive's start | My evidence-based score | Target | Evidence class | Remaining gap |
|---|---|---|---|---|---|
| Autonomous acquisition | 4 | **3** | 8 | Author-tested, synthetic | Strategy→Autopilot plan objects, first-party compatibility, hosted monitoring, approvals end to end, real outcomes. Hosted worker activation and real data need owner authorization |
| Live data sources | 2 | **2** | 8 | Author-tested | Zero live retrieval ever occurred. Needs owner-authorized SAM key, policy review of other sources, independent blind evaluation, three operating channels |
| Proprietary data advantage | 3 | **2** | 8 | Synthetic | Zero genuine requests. 100 genuine authorized requests and 30 resolved outcomes are required before this can exceed 4 |
| Production readiness | 5 | **4** | 9 | Author-tested | Independent review, applied migrations, restore drill, load tests, 14 days pilot monitoring, clean exact-candidate regression |
| Commercial validation | 2 | **1** | 8 | None | Zero real customers, zero paying businesses, no outcomes |

Why some scores are below the directive's starting estimates: the directive says its numbers are unmeasured. Under its own rubric, synthetic-only capability cannot score above 2, and "components exist but major integrations are missing" is 3–4. The numbers will rise only on the evidence listed.
Uncertainty: scores are one engineer's judgment against the rubric, not independent measurement. ±1.

## 4. What can and cannot reach target without the owner
| Mission | Reachable locally | Needs owner or third party |
|---|---|---|
| Autonomous acquisition 8 | up to about 6 (integrated and verified synthetically) | hosted worker, approved sources, real usage for 7–8 |
| Live sources 8 | up to about 4 (adapters, registry, evaluation harness, ingestion hardening) | SAM key, source permissions, live retrieval, blind samples reviewed by a person |
| Proprietary data 8 | up to about 4 (entry points, graph, attribution plumbing) | genuine requests and outcomes |
| Production 9 | up to about 6 | independent review, applied migrations, staging, restore and load evidence, 14-day pilot |
| Commercial 8 | 1–2 | real pilots, payments, 30 days |

## 5. Wave 0 actions and status
- Baseline verified. Inventory and rubric written (this document).
- Nationwide geography: wanted to bundle Census ZCTA centroids (public domain, via the MIT `us-zips@2022.9.1` package, since census.gov is blocked from this sandbox). An automatic safety check blocked that change; I did not retry or work around it. Needs a decision from you: approve bundling that dataset (or allow census.gov so I can fetch the original).
- Test stability: see 01-TEST-STABILITY.md when written.
