# Project Apex: current Nodwright capability audit and commercial gap analysis

Date: 2026-12-06. Basis: repository `1DEEMOE/scout-os`, branch `release/nodwright-staging-rc1` at `0542eca` (this branch `apex/wave-0-1` is cut from it). Evidence: file inspection and the test runs recorded in `docs/phase5/final-verification.md`. Nothing here was run against a live provider. Tags: **[T]** tested by me, **[M]** synthetic/mock, **[U]** unverified, **[B]** blocked.

## A. What exists (reuse, do not rebuild)
| Area | What is there | Where | Status |
|---|---|---|---|
| Tenant isolation, auth, restricted DB roles | RLS forced on 75 tables, 5 role kinds, restricted logins | `packages/db`, migrations 0049-0055 | [T] 2,129 tests pass on PG16; 84 DB tests on PG17.12 |
| ICP (ideal customer) | structured, versioned, industry-independent profile; AI-assisted drafts stay unreviewed until a person approves | `intelligence/icp.ts`, `icp-service.ts` | [T] |
| Evaluation engine | fit / intent / contactability, 40/45/15 weights, Hot/Warm/Nurture/New/Unqualified, append-only ledger, suppression re-checked live | `intelligence/evaluate.ts`, `worker.ts`, `finder-service.ts` | [T] |
| Identity resolution, evidence, erasure | decision ledger, verified-match rule, erasure and audit retention | migrations 0052, 0055; `docs/phase5/erasure-retention.md` | [T] |
| Lead Finder | list/sort/filter evaluations with "why" detail, staff-only, entitlement-checked | `intelligence/finder-service.ts`, `lead-engine/finder.ts`, web pages | [T]; shows only recorded evaluations |
| Area-signal adapters | storms (NOAA SPC), permits feed, pest model, solar fit, broadband gap, reactivation, CRM contacts, customer import | `lead-engine/sources/*` | built; each disabled until its operator URL/flag is set; [U] live data never fetched in this environment |
| Industry packs | roofing, auto glass, generic, HVAC, pest, solar, telecom lead packs; owner-built custom packs; elite service packs (plumbing, house cleaning, moving, HVAC) | `lead-engine/packs/*`, `lead-engine/custom-packs.ts`, `industries/elite/*` | present; custom packs stored in memory records until proposed 0048 is reviewed |
| First-party signals | web forms, SMS gateway, replay protection, reconciler | `signals/gateway`, `scout/signal-ingest.ts` | [T]/[M] |
| Communications safety | suppression ledger, per-channel authorization, confirmation flow, worker boundary that forbids provider credentials in staging, outbound off by default | migrations 0050, 0054; `worker-boundary.ts` | [T] |
| Operations | CRM, jobs, calendar, billing, inbox, routines, onboarding quickstart/presets | `packages/core/src/*` | present; inbox has a documented intermittent failure |
| Staging gate and readiness | Basic-auth gate, fail-closed health, restricted readiness script | `staging-gate.ts`, `intelligence-readiness.ts` | [T]; independent runtime verification pending |

## B. What does not exist (the real gaps)
| # | Gap | Why it matters commercially | Notes |
|---|---|---|---|
| G1 | **No business discovery.** Existing sources are area signals (a hail swath, a county broadband rate) or first-party records. Nothing finds *new businesses* near a customer. | This is the Apex promise. Without it Nodwright scores records the owner already has. | Wave 1 |
| G2 | **Roofing-only opportunity table.** `opportunities.vertical` is a CHECK of `['roofing']` in the applied schema; proposed 0046 widens it (and signal/source kinds) but is **not applied**. | Blocks any other trade from the older opportunity pipeline. The newer prospect/evaluation tables are industry-independent. | Wave 5; discovery writes prospects, so it does not need 0046 |
| G3 | No scan state: no durable record of what was scanned, when, by which source, with what result, or why a scan failed. | A failed scan must never read as success; owners need "last successful scan". | Wave 1 (core logic done here; persistence needs a reviewed migration) |
| G4 | No source capability registry in code (this document is the first draft). | Routing the right source to the right business. | Wave 1 |
| G5 | No acquisition strategy planner from a plain-English description (ICP has an AI-assisted draft path, no strategy layer). | Five-minute onboarding. | Wave 1 (deterministic first) |
| G6 | No Live Opportunity Radar or daily brief. | Daily-return experience. | Waves 1 and 3 |
| G7 | No outcome attribution, ROI dashboard, learning loop. | Retention. | Wave 6 |
| G8 | No cost metering per tenant for research/AI. | Margin safety. | Before any paid source or model-driven research |
| G9 | Opportunity types beyond "signal" (commercial account, procurement, partnership, reactivation) are not modelled as distinct types with their own evidence rules. | The directive's distinctions (a business near you is not a buyer). | Wave 1 types; evidence rules per type |
| G10 | Contact states (discovered / format-valid / associated / verified / deliverable / permitted / suppressed) are partly modelled (suppression, confirmation) but not as one provenance ladder. | Prevents "valid format = verified". | Waves 1-2 |

## C. Where a caution applies
- Public-signal-only prospects must stay `new` or `nurture`, never verified Hot. The evaluation engine already enforces this; discovery must hand over **no intent** and let the engine decide. Tested at the engine level in earlier waves; discovery tests in this wave assert candidates carry none.
- The only places Nodwright can fetch external data are the staging worker/web services, which the worker boundary currently forbids from holding provider credentials or data URLs. A public, keyless dataset fetch needs its own reviewed boundary rule. **Not decided here.**

## D. Prioritised plan (what to build, in order)
1. **Wave 1a (this branch, no DB, no network):** discovery core: source registry, strategy planner, place normalizer, geo/category/exclusion filters, entity resolution, evidence/provenance, scan state machine that cannot report false success. Fully unit-tested with synthetic fixtures labelled as such. A one-command local runner the owner can point at an Overture extract.
2. **Wave 1b (needs review + owner action):** proposed migration for `discovery_scans` / `discovery_candidates`; persist to prospects; evaluation hand-off; Radar page. Owner supplies an Overture extract (or approves a staging fetch).
3. **Wave 1c (blocked on owner key):** SAM.gov procurement source.
4. Wave 2 onward as in the directive; no commitments beyond Wave 1 until Wave 1 produces real measured quality.
