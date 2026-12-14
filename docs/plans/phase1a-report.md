# Nodwright Phase 1A: Operational Integrity and Lead Intelligence Validation

Date: 2026-12-14. Engineering agent: Claude. Branches: PR #32 (`audit/phase0-release-integrity`, draft) and the stacked
branch `phase1a/operational-integrity` (draft PR against PR #32). Evidence: `docs/plans/phase1a-evidence/`,
`docs/plans/pr32-review-evidence/`.

**Status: not production-ready.** Six industries now complete the journey end to end on a fully migrated rehearsal
database with SYNTHETIC data. There, CRM execution reaches only the in-process mock provider, and calendar and payment
confirmation do not exist. Nothing has been demonstrated on the live deployment or with real data. No independent
accuracy result exists yet.

Within the authorized scope only: one worker suspended; no deploy, no live SQL, no worker resumed, no messages,
payments, paid sources or credential changes; no jobs replayed or deleted.

---

## 1. Worker containment and impact

| Item | Finding (evidence) |
|---|---|
| Services | `nodwright-web` srv-dc71cr67bikc73cjt8pg: live on `e10b252` (deploy dep-dcfkq1q9…), branch `integration/convergence-a`, unchanged. `nodwright-worker` srv-dc71cr67bikc73cjt8qg: was running **`a3e7189`** (deploy dep-dcfn1ti9…). Legacy `scout-os-*` untouched. |
| Resume history | 2026-12-10 18:12Z suspended → 12-11 03:06Z resumed → 12-12 20:08Z suspended → **12-14 04:30:15Z resumed**. A `f1a8fae` deploy was started and cancelled, then `a3e7189` was deployed via the API. Every action ran under the owner account `utrust1@proton.me` (Render events). I did not take any of these actions. |
| Configuration (names only) | Service-level env: `WOS_MOCK_MODE` (worker log: `mockMode: true`, model `mock`). `DATABASE_URL_ADMIN` not set, so the routine reconciler and storm sync stayed idle. No secrets read. |
| Activity since 12-14 resume | 4 log lines, all startup. The build logs `task run settled` for every task run; **none appear**. The web service logged **0 requests** since 04:30Z, so nothing was enqueued through the app. |
| Activity 12-11 → 12-12 | `mockMode: false`, 0 task runs logged. |
| Task counts by state | **Not captured.** The database's allow list is empty (closed) and opening it is a database configuration change outside this phase's authorization. The logs show zero executions. Pending jobs, if any, are untouched. |
| Mock-mode executions / simulated successes | **None found.** No task ran, so no simulated success could have been shown as real. |
| Containment | Suspended 2026-12-14 16:35:39Z; verified `suspended: suspended` plus a `service_suspended` event. Web unchanged. |
| Evidence | `phase1a-evidence/worker-logs-since-resume.json` |

## 2. Independent PR #32 review

A fresh agent with no access to this session reviewed every changed file. It is the same model family as me, which
limits independence; a human reviewer is still needed. Verdict: **REQUEST CHANGES**. It found 20 issues: 6 major,
12 minor, 2 nits. Full text: `pr32-review-evidence/independent-review.md`.

- **Confirmed correct:** 0046 is byte-identical to its rehearsed version (sha `5215d331…`, which equals the manifest).
  0069 is additive and idempotent, and refuses nothing that main's edited 0046 allowed. RLS on `audit_events` holds. No
  cross-tenant read was found.
- **Majors, all fixed on PR #32** (commit 5a5038d):
  - Readiness said "ready" when the leads table still refused the trade (F1).
  - A plan without Lead Finder still failed after the write (F2).
  - The default quickstart path dropped the area (F3).
  - Readiness didn't flip after 0068 (F4). This now has a finish action, proven on a disposable database: pending → "can now be set up for HVAC in Dallas County, TX" → ready.
  - The manual-save message falsely said details were saved (F5).
  - The e2e check I called re-tightened wasn't (F6). It's now strict on a legacy-only seeded org.
- **Minors, all addressed:** F7–F20, listed in the assessment's §15 corrections.
- **Verification:** full suite 3,387 passed / 0 failed; the affected e2e specs pass (13); the init rehearsal is 39/39
  with the new 0069.
- **Not done:** an e2e mutation run for F6 (each rebuild takes several minutes).
- **Release decision for PR #32: keep it as a draft.** It ships no live changes and may merge after a human reviewer
  signs off and CI is green on the new head. Applying its SQL needs the human SQL review in §3.

## 3. Migration dependency matrix

Full matrix: `docs/plans/phase1a-migration-dependency-matrix.md`.

- **Live:** the 25 baseline migrations only. **All 39 proposed steps are missing:** 0024–0027, 0030, 0031,
  0040–0048, B001, 0049, 0050, B002, 0051–0062, B003, 0063, 0064–0069.
- **Outside the manifest:**
  - The `wos_auth_login` role (created by the init script).
  - A `*_signal_worker` login role. **Nothing in the repo creates it.**
- **Rollback:** a real rollback on Render is PITR or a restore, not the down files, for the reasons listed in the matrix.
- **Release decision:** no live migration until a human reviews the SQL for all 39 steps plus the 0062 equivalent and
  the role SQL. Then apply them in a maintenance window following OMEGA's runbook Option B, with a fresh export first.

## 4. Six-industry journey evidence

`packages/core/scripts/audit-industry-journeys.ts` runs on a fully migrated rehearsal database. It uses SYNTHETIC metro
Atlanta fixtures with each trade's real signal kinds:

- storm reports in SPC format (auto glass, roofing, HVAC, general);
- building permits through the permits adapter (plumbing, general);
- the pest-pressure model (pest control, general);
- owner-attested past customers (all six).

Final run (`phase1a-evidence/journeys-final.json`):

| Check | Auto glass | Roofing | HVAC | Plumbing | Pest | General |
|---|---|---|---|---|---|---|
| Checks passed | 13/13 | 9/9 | 10/10 | 12/12 | 10/10 | 10/11¹ |
| First handoff attempt | refused² | refused² | refused² | refused² | refused² | refused² |
| Task created | yes | yes | yes | yes | yes | yes |
| Task approved (owner, 3 approvals) | yes | yes | yes | yes | yes | yes |
| Task executed | COMPLETED | COMPLETED | COMPLETED | COMPLETED | COMPLETED | COMPLETED |
| External provider confirmation | **none: MOCK CRM** | none | none | none | none | none |
| Manual booking entry | yes | yes | yes | yes | yes | yes |
| Confirmed calendar booking | **not available** | n/a | n/a | n/a | n/a | n/a |
| Manual revenue entry | yes ($450) | yes | yes | yes | yes | yes |
| Confirmed payment | **not available** | n/a | n/a | n/a | n/a | n/a |

¹ The general preset has an empty ideal-customer description (D-12).
² A workspace set up through onboarding has no Pipeline teammate, so the handoff is refused with a next step. After
"Add recommended teammates" it succeeds (D-3, fixed).

Three earlier runs are kept to preserve the failing evidence: `journeys-run1-before-fixes.json` (handoff `NO_AGENT`
in every trade, pest source pulled nothing) and `journeys-run2-…`.

## 5. Industry differentiation

`packages/core/test/lead-engine-industry-differentiation.test.ts` puts the same prospect and the same event in front of
every pack. It asserts what the engine does today, without tuning weights.

- **Differentiates (by which signal kinds a trade considers):**
  - 1.75 in. hail: auto glass and roofing rank it; HVAC, plumbing and pest control ignore it.
  - A permit: only plumbing and any-trade rank it.
  - Pest pressure: only pest control and any-trade rank it.
  - Large hail outranks small hail.
- **Gaps (pinned in tests, not hidden):**
  - **D-IND-1:** auto glass and roofing score hail and wind identically.
  - **D-IND-2:** one shared freshness curve for every trade (a 45-day-old hail event weighs the same for a windshield
    and a roof).
  - **D-IND-3:** the auto glass pack ignores tornado reports.
  - **D-IND-4:** each pack's seasonality is defined but only used by the territory map, never in lead scores.
- **Audit by dimension:**
  - **Ideal customer:** presets per trade (general's is empty).
  - **Sources:** storms (live NOAA not verified on production), permits/solar/broadband/SAM.gov (off by configuration),
    pest model and owner records (work).
  - **Geography:** radius when both sides have coordinates, else county; the scoring tiers are coarse.
  - **Freshness:** shared across trades.
  - **Qualification:** per-pack questions.
  - **Negative signals:** suppression, disqualification and exclusion (enforced).
  - **Next actions:** from the intelligence layer; classification is almost always "nurture" without first-party
    intent.
  - **Conversion feedback:** `lead_feedback` flag off.

## 6. Auto glass pilot (Ascend Auto Glass, metro Atlanta)

- **What's built:**
  - `opportunityCard`, the pilot's per-lead card, built only from stored facts.
  - `packages/core/scripts/pilot-auto-glass.ts`.
  - Verified metro Atlanta ZIPs: single-county ZIPs only, sources cited in code.
- **Card contents:** provenance, date discovered, relevance, verified buying intent, geographic fit, contact fields,
  confidence and completeness, next action, permission status and outcome history.
- **Card invariant:** never hot without a person-recorded first-party buying signal.
- **Pilot run** (`phase1a-evidence/auto-glass-pilot-cards.json`), one SYNTHETIC business per segment:
  - 10 leads from 11 businesses. The directory-only listing outside the area was excluded.
  - The fleet operator and dealership rank top (80); the property manager with no coordinates ranks last (45).
  - The suppressed contact shows "Do not contact".
  - The attested past customer carries a recorded permission.
  - Nothing is hot.

| Pilot finding | Severity |
|---|---|
| A recorded **first-party quote request does not change the ranking or class** (stays nurture, 8th). The engine reads intent from the first-party event path (proposed 0049), not from recorded outcomes. | **High** (D-1) |
| No business-type field, so fleet, dealer, rental and body-shop segments can't be stored or targeted | High (D-2) |
| Onboarding accepts one ZIP or county; a multi-county metro needs the profile page | Medium (D-10) |

## 7. Independent benchmark infrastructure

- **Built:**
  - `packages/core/src/eval/opportunity-benchmark.ts`:
    - blind packets: observable facts only, order unrelated to rank, any score field refused;
    - temporal and duplicate leakage guards;
    - labeller independence attestation;
    - majority labels, with ties counted as ambiguous;
    - the metrics you listed, with Wilson intervals: P@10, P@25, recall (only with a labelled pool), false-positive
      rate, duplicates, geography, contactability, evidence coverage, freshness, time to first qualified, cost per
      qualified (only with cost data), booking conversion, and revenue split into manual and confirmed.
  - `tools/blind-labeler/index.html`: a single-file labelling page that shows no scores and refuses leaky packets.
  - `packages/core/scripts/benchmark.ts`: export and score commands.
- **Verified:** 8 unit tests check the machinery. An export from the pilot workspace produced a clean blind packet.
  A smoke test with labels attributed to me was correctly reported as **not independent, insufficient sample
  (10 < 200), not claimable**.
- **Still required (cannot be fabricated):**
  - at least 200 real auto glass candidates from live sources or the owner's history, taken after a frozen cutoff;
  - 2 or more human labellers who did not build the system and have not seen the scoring rules or engine output;
  - booking and revenue outcomes for those candidates.

## 8. Feature readiness

Deployed build `e10b252` on the live schema, unless noted.

| Feature | Status |
|---|---|
| Gate, sign-in | Operational in rehearsal; owner sign-in on live still unconfirmed |
| Onboarding (roofing) | Fully operational |
| Onboarding (other trades) | Database dependency missing (0068; 0046/0069 for leads). Honest messaging and a finish action are on PR #32. |
| Lead Engine scan (roofing) | Partially operational (uploaded or DEMO storms; live NOAA fetch unverified) |
| Lead Engine (other trades) | Database dependency missing |
| Storm, permit and pest sources for county-only areas | **Broken on main/deployed** (pulled nothing); fixed on the Phase 1A branch |
| Reactivation | **Broken on main/deployed** (built from disqualified leads, labelled "past customers"); fixed on the Phase 1A branch. Also needs 0046. |
| CRM handoff | **Broken for onboarded workspaces on main/deployed** (`NO_AGENT`); fixed on Phase 1A (refuses with a next step). Execution needs the worker; external confirmation none (mock). |
| Booking and revenue | Manual entry only; no calendar or payment confirmation |
| Opportunity card / pilot report | Implemented on Phase 1A (script and core function; no UI page yet) |
| Benchmark | Infrastructure implemented; no independent data |
| Permits, solar, broadband, SAM.gov | Disabled by configuration |
| Sequences, estimates, chat widget, receptionist, benchmarks | In `main` only; database dependency missing (0064–0067); flags off |
| Email, SMS, payments, worker | Disabled (worker suspended) |

## 9. Prioritized defect register

| ID | Sev | Defect | Status |
|---|---|---|---|
| D-1 | High | A recorded quote request doesn't affect ranking or class | Open (Phase 1B) |
| D-2 | High | No business-type or segment field for B2B targeting | Open (Phase 1B) |
| D-3 | High | Handoff failed with NO_AGENT in every onboarded workspace | Fixed (Phase 1A, with a failing-first test) |
| D-4 | High | Reactivation counted disqualified leads as "past customers" and matched whole counties | Fixed (Phase 1A) |
| D-5 | High | State-scoped sources pulled nothing for county-only service areas | Fixed (Phase 1A) |
| D-6 | High | Readiness, plan, quickstart and finish defects (PR #32 F1–F5) | Fixed (PR #32) |
| D-7 | High | Owner sign-in on live unconfirmed | Open (owner) |
| D-8 | Medium | Industry differentiation gaps D-IND-1 to 4 | Open (product decision plus data) |
| D-9 | Medium | Worker resumed outside the change process; task counts not captured (database closed) | Contained; open for process |
| D-10 | Medium | Multi-county service area not possible in onboarding | Open |
| D-11 | Medium | Lead Finder setup can't finish in the UI without the "Add recommended teammates" detour | Mitigated by the message; consider adding the Pipeline teammate during onboarding (needs owner decision) |
| D-12 | Low | General preset has an empty ideal-customer description | Open (copy; owner decision) |
| D-13 | Low | Geographic-fit tiers coarse (0.4 mi and 2.2 mi both score 80) | Open |
| D-14 | Info | e2e mutation for the restored strict check not run | Open |

## 10. Recommended Phase 1B

1. **Human SQL review** of the 39 steps, then a reviewed maintenance-window cutover (OMEGA Option B) with a fresh
   export. Merge PR #32 and the Phase 1A PR after human review and green CI. Owner confirms live sign-in.
2. **First-party intent (D-1):** wire quote requests, inquiries and lead forms into the intelligence layer's verified
   first-party events, so a real buyer outranks a storm match, with tests for "never hot without it".
3. **Business type (D-2):** a segment field (fleet, dealer, rental, body shop, property manager) with import mapping
   and ICP filtering for the auto glass pilot.
4. **Real pilot data:** import Ascend Auto Glass's own past customers (owner-attested) and run live NOAA storms for
   Fulton, Cobb, DeKalb and Gwinnett. Sources stay free; nothing is sent.
5. **First independent benchmark:** export at least 200 candidates after a frozen cutoff and recruit 2 independent
   labellers with the blind labeler. Report only what §7 allows.
6. **Differentiation decisions (D-IND-1 to 4)** made from the benchmark's evidence, not before it.
