# 76. Project Demand Wave 1: architecture decisions, reuse, taxonomy, lifecycle, contracts

Status: DRAFT, authored by the implementing agent. **Not independently verified.** Branch `project-demand/wave-1`, local only. No merge, deploy, paid provider, persistent migration or live communication.

## 1. Exact development baseline
- Branch `project-demand/wave-1`, created from `4343892` (head of `apex/design-transform` after Wave 0; includes rc1 lineage but is **not** the protected release candidate `1145784`, which was not modified).
- GitHub `main` (`a3e7189`) has diverged (has the Render OOM fix #26 and onboarding #27; no discovery code). Integration with `main` is owner decision D1 and is **not done**. Anything here that depends on `main` content is unverified against it.
- Applied migrations 0001-0023, 0028, 0029 only. Proposed and unapplied: 0024-0027, 0030, 0031, 0040-0048, 0049-0059, and now 0060. Number 0060 is a placeholder; renumbering against `main` is decision D2.

## 2. Architecture decisions
| # | Decision | Reason |
|---|---|---|
| A1 | New pure module `packages/core/src/demand/` with no I/O, no network, no clock (time is a parameter), no AI call | Deterministic, testable, AI-off by construction |
| A2 | Tier follows from the **kind of evidence and the source**, never from business relevance | Directive section 5 and 9: relevance can never compensate for missing demand evidence |
| A3 | Procurement notices are tier B (identifiable organization, documented procurement); only a request for a service is tier A | Keeps "requesting customer" honest |
| A4 | External sources never record private individuals. Consumer demand exists only through a first-party, consent-based network (synthetic fixture only in Wave 1) | Organization-only rule; no real consumer collection authorized |
| A5 | Source policy is a code registry; plans can only name registry sources, and every use is checked per mode (`fixture` / `live`). No source is enabled for live use | A plan cannot bypass restrictions |
| A6 | Eligibility = hard gates (all must pass). Ranking = weighted dimensions, only for eligible records, capped per tier | Eligibility never traded for score |
| A7 | PostgreSQL built-in full-text search (generated `tsvector`, GIN) plus a plain-SQL haversine function. No extension, no external service | No unverified extension availability on the hosted plan; nothing added without approval |
| A8 | Every application safeguard is repeated as a constraint or trigger in proposed 0060 | A bug or a hand-written query cannot create unsupported direct demand |
| A9 | The in-memory `DemandIndex` is the executable contract for the SQL index. SQL ranking uses `ts_rank`, so scores differ; gates and filters are identical | Fixture measurements are about gates, not about ranking parity |
| A10 | AI may only propose extra synonyms, extra negative keywords and a **narrower** category set; everything else is ignored and the plan is revalidated | Deterministic validation is mandatory |

## 3. Reuse matrix (honest)
| Existing asset | Used in Wave 1? | How |
|---|---|---|
| `intelligence/icp.ts` `distanceMiles` | Yes (code) | Geo filter and matching distance |
| RLS pattern (`app_current_tenant()`, FORCE RLS, per-table policy loop) from 0011/0056 | Yes (SQL pattern) | 0060 |
| Append-only trigger pattern, narrow column grants, DO-block dependency guard, `.down.sql` | Yes (SQL pattern) | 0060 |
| Isolation-test pattern (`proposed-0048-isolation.test.ts`, `helpers.ts`) | Yes (test pattern) | `proposed-0060-isolation.test.ts` |
| Discovery adapters, Scout/Radar, Lead Engine packs, evaluation scoring, signal gateway, comms ledger, suppression store | **No** | Not integrated. Wave 1 is a parallel, self-contained core. Integration is future work and is blocked by D1/D2 |
| `lead-engine/packs` and `intelligence/icp` industry packs | **No** (own lexicon) | Lexicon in `demand/lexicon.ts` for 7 industries; custom industries use the supply parser. Convergence with packs is future work |
Consequence: Wave 1 proves the contracts and gates; it does **not** yet surface demand in the product UI and does not read existing CRM data.

## 4. Demand taxonomy
| Tier | Meaning | Evidence kinds | Direct demand? |
|---|---|---|---|
| A | Direct request | quote_request, inbound_inquiry, public_service_request | Yes, once verified |
| B | Verified commercial opportunity | procurement_notice | Yes, once verified |
| C | Emerging demand | commercial_expansion, new_business_record, construction_activity, environmental_event, contract_renewal_notice | **No** |
| D | Strategic relationship | business_listing | **No** |
| E | Market intelligence | aggregate_statistic | No, no bucket |
| F | Unverified candidate | unverified_text | No, no bucket |
Rules enforced in code and SQL: first-party kinds only from first-party sources; individuals only from first-party sources; a tier only rises on new evidence from an allowed source (`promoteTier`); C/D/E never rise by relevance, score or age. Results buckets: requesting customers, active commercial, emerging demand, potential business customers, referral partners.

## 5. Review of the proposed 17-state lifecycle
The directive proposed: Discovered, Verification pending, Verified, Relevant, Matched, Available, Reviewed, Accepted, Declined, Contact authorized, Quoted, Booked, Fulfilled, Expired, Withdrawn, Suppressed, Invalidated.
**Finding:** a single 17-state chain mixes five independent questions, which would need roughly the product of their values in states or lose information (for example "Contact authorized" cannot also say "expired"). **Decision:** replace it with five dimensions plus two sticky flags and derive everything else.
| Dimension | Values | Replaces |
|---|---|---|
| verification | unverified, pending, verified, rejected | Discovered, Verification pending, Verified |
| availability | open, expired, withdrawn, fulfilled, invalidated | Available, Expired, Withdrawn, Fulfilled, Invalidated |
| compatibility | unknown, compatible, incompatible | Relevant, Matched (matching is computed per supplier, not stored globally) |
| communication | not_permitted, unknown, permitted | Contact authorized |
| acquisition | none, reviewed, accepted, quoted, booked, completed | Reviewed, Accepted, Quoted, Booked |
| flags | declined, suppressed (sticky) | Declined, Suppressed |
Derived, never stored: `isActionable` (verified, open, compatible, not suppressed, not declined) and `canContact` (actionable **and** communication permitted).
Open point for the independent reviewer: "Relevant" and "Matched" depend on the supplier, so they are not stored on the record; confirm this is acceptable for the Radar, which currently stores per-tenant records.

## 6. Verification contracts (deterministic transitions, all tested)
- `begin_verification` only from unverified; `verify` only from pending and only if all 11 checks pass (otherwise rejected).
- `expire` only when an expiry date exists and has passed; a record with no expiry never expires on its own.
- `withdraw`/`fulfill` only while open. Reinstating a withdrawn record needs explicit source reinstatement, and re-verification; reopening an expired record needs a future expiry date and re-verification.
- `correct` always resets verification to pending, compatibility to unknown, communication to unknown (or not_permitted if suppressed). Invalidated and fulfilled records cannot be corrected.
- `invalidate` is terminal and forces rejected evidence and no contact.
- `suppress` is idempotent and permanent; it revokes communication; it survives correction, reinstatement and reopening, and a durable organization-level suppression marks later republished records.
- Acquisition moves one stage at a time, never on a suppressed or declined record, and quoting/booking need verified demand.
- Communication can be granted only on an actionable record. No code path in Wave 1 grants it; every result reports contact as unknown.

## 7. Natural-language search planner
`planSearch(request, {profile, mode, budget, centerFor})` -> `SearchPlan` (service and synonyms, location and radius, demand categories active/emerging/strategic mapped to tiers, per-tier freshness windows A14/B90/C90/D365, queries, negative keywords, registry sources and blocked sources with reasons, clamped budget, eligibility list, notes, executable flag). `validatePlan` rejects: budget over ceilings (6 sources, 200 requests, 200 results, 12 queries), radius over 100 miles, a source not usable in the plan's mode, tiers E/F, personal contact data anywhere (queries, synonyms, negative keywords, request), negative keywords that contradict the service, out-of-range freshness. `applyAiProposal` is described in A10. Consumer-individual requests block every external source. Custom industries work through the supply profile (`parseSupply`), which flags every inference for confirmation and never invents licenses.

## 8. Matching engine
Gates (all required): source policy for the mode, service compatible (phrase hit, or a shared **non-generic** word; trap and excluded terms fail), service area (unresolved location fails for tiers A and B), demand verified (A/B), open, not suppressed, not declined, not marked incompatible, mandatory qualifications held, customer type served, minimum job value, participation not forbidden. Ranking dimensions (eligible only): service 30%, intent 20%, geography 15%, reliability 15%, freshness 12%, commercial 8%, then capped by tier (A 100, B 95, C 60, D 40). Result ordering is tier first, then rank. Contact is reported separately and is never "permitted" in Wave 1.

## 9. Proprietary demand network foundation (synthetic only, proposed privacy architecture)
- `createSyntheticRequest` refuses non-synthetic input and input without recorded consent; consent lasts 1-90 days.
- Requester contact is a **sealed** record, never copied to the index or to a disclosure view before the requester accepts that exact provider.
- Matched providers see a redacted summary (contact details and street addresses removed), coarse location (about 7 miles), urgency, and consent expiry.
- Withdrawal and expiry stop all disclosure and clear accepted providers; the first withdrawal timestamp is kept.
- The index receives only the redacted, coarse view. The `nodwright_requests` source remains `not_approved`.
- Not designed yet (needs owner/legal decision D12): identity verification of requesters, spam and fraud handling, dispute handling, provider quality/limits, jurisdiction-specific consent text, data-subject access/erasure workflow, retention beyond consent expiry.
