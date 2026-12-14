# Nodwright — Phase 0: Release Integrity and Product Verification

Date: 2026-12-14. Author: Claude (engineering agent). Branch: `audit/phase0-release-integrity` → draft PR #32.
Status: **NOT production-ready.** The complete customer journey is demonstrated for 4 of 6 industries, on a fully
migrated rehearsal database, using DEMO data and mock providers only. It is not demonstrated on the live
deployment, with real data, for any industry.

Nothing in this phase was deployed. No live SQL ran, no worker was started, no message was sent, no paid source was enabled.

---

## 1. Verified state (evidence, 2026-12-14 ~10:40 ET)

| Item | Verified value | How |
|---|---|---|
| `main` | `071b2f3` (merge of PR #31) | `git ls-remote` |
| CI on `main` | PR #31 head `0c706e6`: typecheck, lint, build, test, **e2e all green**. The merge commit itself has no e2e run (CI runs e2e on PRs). | GitHub check-runs |
| Web deployed | `nodwright-web` live on **`e10b252`** (release candidate), branch `integration/convergence-a`, autoDeploy off, deploy `dep-dcfkq1q9…` | Render API |
| Web env (service-level keys) | `APP_ORIGIN, BETTER_AUTH_URL, WOS_DEPLOY_ENV=staging, WOS_MOCK_MODE=0, WOS_REQUIRE_EMAIL_VERIFICATION=0, WOS_STAGING_GATE=on, WOS_STAGING_GATE_PASSWORD` (+ env group `nodwright-shared`, not readable here) | Render API (names only) |
| Worker | **Running**, not suspended. Resumed 2026-12-14 04:30 UTC, then an API deploy of **`a3e7189`** (old `main`). Logs: `mockMode: true`, task + routine workers, reconciler and storm sync idle. I did not resume it. | Render API + logs |
| Database | `nodwright-db` PG 17, **IP allow list empty (closed)**. Schema = baseline 25 migrations (0001–0023, 0028, 0029); no proposed step applied; 1 user, 2 orgs (per OMEGA's export of 2026-12-14 01:11Z). I could not query it directly (closed allow list, by design). | Render API; OMEGA handoff |
| Owner sign-in on live | **Unconfirmed.** Health check is green, but health stays green when sign-in is broken (OMEGA rehearsal). | — |

## 2. `e10b252` (deployed) vs `071b2f3` (main)

146 files, +12,423 / −248 (non-docs). Product code added by main: Lead Engine packs and sources (permits, pest,
solar, broadband, reactivation, SAM.gov, custom feeds), commerce/estimates, follow-up sequences, chat widget +
AI receptionist drafts, benchmarks, territory map extensions, plan/pricing changes (founding offer re-priced to
$49). Database: main's proposed 0049–0053 were renumbered 0064–0068; 0046 had been edited in place.
**Main has not been deployed anywhere.** Every main-only feature is behind a flag that defaults off and most need
proposed tables.

## 3. Migration 0046 (edited in place) — FIXED on branch

- Finding: main edited proposed `0046_lead_engine_packs.sql` after it had been rehearsed (it gained `bid_notice`,
  `custom_feed`, `sam_gov`, `plumbing`). Production never applied 0046, so production is not affected. Any database
  that applied the original 0046 (rehearsal copies, OMEGA's r1, dev databases) would be missing those four values,
  and the manifest checksum would no longer match what it applied.
- Fix (forward-only): 0046 restored byte-for-byte to its rehearsed text (sha `5215d331…`, equal to the
  `e10b252` manifest). The widening moved to new **proposed `0069_lead_engine_kinds_reconcile.sql`**:
  idempotent, additive, no data change, with a down file.
- Evidence: `packages/db/test/proposed-0069-reconcile.test.ts` proves the final constraints are identical whether
  0069 runs after the original 0046, re-runs (the edited-0046 state), or runs where 0046 never ran; the manifest
  0046 sha equals the file. Existing 0046 isolation test now applies 0046+0069. Manifest: 64 steps (25 applied, 39 proposed).

## 4. Migration 0068 and non-roofing onboarding — FIXED on branch

Reproduced on the deployed schema shape (baseline, `business_profiles.vertical` CHECK = roofing only):

| Path | Before | After |
|---|---|---|
| Non-roofing trade, valid ZIP | Basics "succeeded"; profile silently not saved (logged as "pre-0053", a stale number); the service area was dropped; later screens said "Set up your business profile first" with no reason. | Basics succeed; `leadFinder.status = pending_database_update` with: "Lead Finder for hvac needs a database update (proposed migration 0068)… Your business details are saved." Wizard shows it with the service area on file. |
| Manual profile save (Scout setup) for a non-roofing trade | Raw database error 23514 → 500 | `CONFLICT` with the same actionable message |
| Missing ZIP / county | Business name, time zone and step were written, **then** the request failed (half-advanced onboarding) | Validated before any write; nothing changes |
| Roofing, valid ZIP | ready | ready (unchanged) |

Readiness is read from the deployed constraints. **Correction (independent review F4):** it does not flip to `ready`
by itself; after 0068 the owner gets "Finish Lead Finder setup" (see §15). The previous test accepted **either** outcome ("profile === null || reviewed"); it is replaced by
deterministic tests that branch on the actual schema and a test that proves the suite runs the pre-0068 branch.

## 5. Rehearsal on an isolated copy of the schema

- **Deployed schema shape** (baseline 25 migrations, no data): the whole unit/integration suite and the e2e suite
  run against exactly this shape. Local: **3,376 passed, 0 failed, 16 skipped**; lint and typecheck clean.
- **Fully migrated** (baseline + all 39 proposed steps) on a local mimic of Render's roles (admin with CREATEROLE,
  not superuser, no BYPASSRLS): `init-staging-db.sh … --0062=empty-db` applied **39/39**; all 12 privilege checks
  PASS (app_user cannot read auth tables; wos_auth_login cannot read tenant tables; no RLS without FORCE; 141 tables).
- Not done: a rehearsal against a restored copy of the **live data** (OMEGA's export lives on another machine;
  PG16 vs PG17 limitation noted there). The test harness's database reset cannot run on a fully migrated schema
  (an append-only audit table refuses TRUNCATE by design), so the full suite was not run post-migration; the
  journey script below was used instead.

## 6. Customer journey by industry (fully migrated rehearsal DB, DEMO data, mock providers)

`packages/core/scripts/audit-journey.ts` calls the same core functions the app uses, per industry, with a fresh
workspace each time.

| Step | Roofing | Auto glass | HVAC | General | Plumbing | Pest control |
|---|---|---|---|---|---|---|
| Account creation | ✓¹ | ✓¹ | ✓¹ | ✓¹ | ✓¹ | ✓¹ |
| Business setup | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Service area | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Ideal customer (preset profile, reviewed) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Source configuration | DEMO | DEMO | DEMO | DEMO | DEMO | DEMO |
| First scan | ✓ 6 leads | ✓ 6 | ✓ 6 | ✓ 6 | **✗ 0 leads** | **✗ 0 leads** |
| Ranking (descending) | ✓ | ✓ | ✓ | ✓ | — | — |
| Evidence inspection (labelled DEMO) | ✓ | ✓ | ✓ | ✓ | — | — |
| Authorized next action (engaged → qualified, pack questions) | ✓ | ✓ | ✓ | ✓ | — | — |
| CRM conversion (handoff task) | ✓² | ✓² | ✓² | ✓² | — | — |
| Booking (recorded outcome) | ✓³ | ✓³ | ✓³ | ✓³ | — | — |
| Revenue attribution (outcome linked to the lead) | ✓ | ✓ | ✓ | ✓ | — | — |

¹ User row created directly; the real sign-up form is covered by e2e against the web app, not on live.
² Task created and approval-gated; execution requires the worker (unit test proves it completes after approval).
³ Manual outcome entry; no calendar integration exercised.

Plumbing and pest control score permits, past-customer timing and pest pressure, and the DEMO sample contains none
of those. The 0 is honest, but it was a dead end; the result now explains why and what to do next (fixed).
**Roofing, auto glass, HVAC and general produce identical scores (89, 80, 74, 74, 66, 63)** because the DEMO
storm data is the same and the strongest report hits each pack's top tier. The DEMO cannot demonstrate
industry-specific ranking.

Before/after evidence from the same database: handoff deals were named `Roofing: <name>` for every trade
(auto glass, HVAC, general); now `Auto glass: …`, `HVAC: …`, `Any local service: …` (fixed, regression assertion).

## 7. Feature status (deployed build `e10b252` on the live schema, unless noted)

| Feature | Status | Basis |
|---|---|---|
| Staging gate, TLS, sign-in/out | Fully operational (rehearsal); owner sign-in on live unconfirmed | OMEGA auth matrix; e2e |
| Onboarding — roofing | Fully operational | e2e, journey |
| Onboarding — other trades | Database dependency missing (0068) | §4 |
| Lead Engine scan — roofing | Partially operational: works with uploaded/DEMO storm data; live NOAA fetch on production not verified | e2e on baseline schema |
| Lead Engine — auto glass, HVAC, general, plumbing, pest | Database dependency missing (0046/0069, 0068) | constraint + journey |
| Permits, solar, broadband, SAM.gov sources | Disabled by configuration (feed URL / API key unset) | `isAvailable()` |
| Pest pressure, reactivation sources | Database dependency missing (0046 signal kinds) | constraints |
| Territory map, lead feedback | Disabled by configuration (flags off); work for roofing on the baseline schema | e2e |
| Opportunity lifecycle (engage/qualify/disqualify) | Fully operational | unit + journey |
| CRM handoff | Partially operational: needs the worker; the live worker is an **older build in mock mode** | Render logs |
| Booking / revenue outcomes | Fully operational as manual entries (stored in baseline tables); no automatic booking or payment link | journey |
| Morning briefing / routines | Partially operational (worker-dependent; reconciler idle without DATABASE_URL_ADMIN) | worker logs |
| AI chat | Not verified on live (AI key presence unknown; AI-off state is tested) | — |
| Email/SMS sending, payments | Disabled by configuration (by decision) | env |
| Sequences, estimates/commerce, chat widget, AI receptionist, benchmarks | Unimplemented in the deployed build; in `main`: database dependency missing (0064–0067) + flags off | diff |
| Discovery / Autopilot, Demand index | Database dependency missing (0056–0060); hosted activation off | manifest |
| DEMO sample data | Simulated or demonstration only (labelled) | — |

## 8. Live Opportunity Engine audit

| Dimension | Finding |
|---|---|
| Discovery coverage | Production can only use NOAA SPC storms (roofing) and the owner's own imports. Other sources are unconfigured or need migrations. |
| Data freshness | Storm lookback window configurable (default 30 days); permits/solar/broadband unconfigured. Live NOAA fetch not exercised in this phase. |
| Duplicate prevention | Signals carry `external_ref`; prospects dedupe on import; unit tests cover idempotent scans. Not measured on real data. |
| Geographic accuracy | County match plus radius in miles. The ZIP table is a curated metro list; unknown ZIPs require county + state (no fabrication). Not measured on real data. |
| Buying-intent accuracy | Scores are explicitly "heuristic, not a probability". Public storm evidence alone never yields Hot (synthetic benchmark E1, e2e "0 Hot"). |
| Contactability | Consent and suppression rules gate outreach; "No recorded consent" is shown. |
| Evidence provenance | Each lead lists source, event time and DEMO flag; "not evidence of damage" disclaimers present. |
| Suppression enforcement | Synthetic benchmark E2 = 100%; 0062 freeze plus its empty-DB equivalent verified (INSERT revoked). |
| Ranking quality | Not measured on real outcomes. The DEMO yields identical rankings across storm trades (§6). |
| Revenue attribution | Outcome ledger links booking/revenue to the lead and origin; manual entry only. |
| Feedback learning | `lead_feedback` flag off; ICP suggestions exist; no measured effect. |
| Cost per qualified opportunity | Not measurable: no paid sources active, no real qualified opportunities yet. |

## 9. Evaluation datasets — honest position

An existing frozen holdout (Project Demand matcher, Set C; 7 records per industry, single author) reports micro
precision 0.87 / recall 0.87 (13 TP, 2 FP, 2 FN). Auto glass: P 0.50, R 0.67 (FP: one educational article, one
wrong-term usage). Roofing and HVAC: P 1.0, R 1.0 on 3 positives each. Plumbing has **no** set. Samples this small
give confidence intervals too wide to support quality claims, and the set evaluates the Demand matcher, not the
Lead Engine's storm/permit ranking.

I did **not** create new "held-out" datasets. Having read the engine, any labels I wrote would be tuned to it
rather than independent. Proposed protocol (next phase): per industry, at least 100 real historical records from
the owner's own jobs plus public signals for the same period, labelled by someone who has not seen the scoring
rules. Freeze them with a content hash before the first run, run once, and report precision, recall and false
positives with Wilson intervals. The metrics code already exists (`packages/core/src/demand/eval/metrics.ts`).

## 10. Customer experience (desktop + mobile)

Mobile layout is covered by e2e at 390×664 and 390×844 (tab bar, composer, no sideways scroll, 24 px targets,
AA contrast in light and dark), all passing. I could not view the live site (sandbox blocks the host). Findings:

1. **Terminology**: the same product appears as "Growth" (tab), "Live Opportunity Engine" (page title), "Lead Finder"
   (section, plan feature), "Lead Engine" (flag), "Scout" (URLs, roles). Pick one customer-facing name.
2. **Dead ends (fixed)**: non-roofing onboarding before 0068; plumbing and pest DEMO with 0 leads.
3. **Silent failure (fixed)**: the service area was dropped when the profile could not be saved.
4. **Misleading claim risk**: "Opportunities" for storm-matched past customers. The engine labels them heuristic,
   but marketing copy must not call them buying intent.
5. **Empty states**: deals and outcomes need the worker; with the worker on an old mock-mode build, a handoff can
   look complete without having touched a real CRM.

## 11. Defect register (prioritized)

| ID | Sev | Defect | Status |
|---|---|---|---|
| D1 | High | Worker runs `a3e7189` in mock mode while web runs `e10b252` with mock off (version and mode skew). Tasks queued by web are executed by an older, mock worker. | **Open: owner decision** (worker was resumed outside this session) |
| D2 | High | Non-roofing onboarding silently lost the profile and service area pre-0068; no actionable message | Fixed (c8e1050) |
| D3 | High | Manual non-roofing profile save → raw 23514 / 500 | Fixed (c8e1050) |
| D4 | High | Proposed 0046 edited in place after rehearsal (checksum drift; missing values on databases that applied it) | Fixed: 0046 restored + 0069 (c8e1050) |
| D5 | Medium | Basics wrote name/time zone/step before validating the service area | Fixed (c8e1050) |
| D6 | Medium | CRM handoff deal hard-coded "Roofing:" for every trade | Fixed (700c805) |
| D7 | Medium | Plumbing/pest DEMO first scan = 0 leads with no explanation | Fixed (700c805) |
| D8 | Medium | Onboarding test accepted either outcome (could not fail) | Fixed: deterministic tests (c8e1050) |
| D9 | Medium | Two e2e assertions broadened during the PR #31 merge | Fixed: re-tightened; property asserted at source (7946e09) |
| D10 | Medium | DEMO cannot show industry-specific ranking (identical scores across storm trades) | Open: product decision (per-trade DEMO data, labelled) |
| D11 | Medium | Five names for one product | Open: product decision |
| D12 | Medium | Owner sign-in on live not confirmed; health check cannot detect broken sign-in | Open: owner check; add an auth smoke check to verification |
| D13 | Low | `serviceAreaSummary` was always null | Fixed (c8e1050) |
| D14 | Low | Test harness `resetDb` cannot run on a fully migrated schema | Open: add a migrated-schema CI job |
| D15 | Info | Migrations 0064–0069 unreviewed | Open: independent SQL review |

## 12. Commits and results (branch `audit/phase0-release-integrity`)

- `c8e1050` onboarding readiness, 0046 restore, 0069, deterministic tests, init script → 39 steps
- `700c805` trade-labelled handoff, first-scan note, journey audit script
- `514ba29` lint fix · `7946e09` re-tightened e2e assertions
- Local: lint 0 errors, typecheck clean, vitest 3,376 passed / 0 failed / 16 skipped; init rehearsal 39/39 with all
  privilege checks passing; journey 4/6 industries end-to-end. GitHub CI on PR #32: see the PR.

## 13. Remaining blockers to production

1. D1 worker skew (owner decision: suspend, or deploy the same build as web with a matching mode).
2. Owner confirms live sign-in (D12).
3. Independent review of migrations 0045–0069, then a reviewed cutover (OMEGA runbook Option B) in a maintenance
   window. Without it, only roofing has a working Lead Engine.
4. An email provider before any public sign-up (public mode refuses to run with verification off).
5. A complete journey on the **live** deployment with the owner's real data (AscendTaxes, Ascend Auto Glass).
   Auto glass needs 0046/0069 + 0068.
6. Real evaluation data (§9) before any accuracy claim in marketing.

## 14. Recommended next phase

**Phase 1 — Real-data pilot for one trade (auto glass, for Ascend Auto Glass):** review and apply 0045–0069 in a
maintenance window, then align the worker with web. Run the journey on live with the owner's own past customers and
storm data, and build the first independent holdout for auto glass from real jobs. Fix only what that pilot shows,
and decide the product name and per-trade DEMO data. Keep sources, sending and payments off until the pilot's
outcome data exists.

## 15. Corrections after the independent review (2026-12-14)

An independent reviewer (a fresh agent with no access to this session; same model family, which is a limit on
independence) requested changes. Their review is preserved in `docs/plans/pr32-review-evidence/independent-review.md`.
Claims in this document that were wrong, and what changed:

| Claim above | What was actually true | Fix |
|---|---|---|
| §4 / D5: "validated before any write; nothing changes" | A plan without Lead Finder still failed after the write (F2) | Plan and trade problems no longer fail basics; readiness reports `needs_plan` |
| §4: readiness is correct | `ready` even when the leads table refused the trade (F1); quickstart was not covered (F3) | Readiness checks both CHECKs; quickstart records the area; banner on /welcome |
| §4: "flips to ready by itself once 0068 is applied" | False (F4) | `finishLeadFinderSetup` (explicit manager action); transition proven on a disposable DB (`pr32-review-evidence/onboarding-transition-0068.json`) |
| §4: manual save message "Your business details are saved" | Nothing was saved on that path (F5) | Two messages; manual save says "Nothing on this form was saved"; no migration ids in customer copy (F12) |
| D9: e2e assertion "re-tightened" | Only the comment changed (F6) | Strict check restored on a legacy-only seeded org: every row must read "Not yet evaluated" |
| §6: non-roofing handoff label has a regression assertion | Only roofing was asserted (F8) | Unit tests for HVAC, auto glass and missing-pack labels; roofing keeps its "Roofing" prefix (F15) |

Also fixed: schema-qualified catalog reads (F7), 0069 refuses without 0046 and its down file documents its limit
(F9), explicit tenant predicate (F10), typed recovery instead of message matching (F11), script guard and
parameterized SQL (F13), `lock_timeout` in 0069 (F16), per-process cache of constraint checks (F17), build artifact
untracked (F18), README table and stale "0053" references (F19), type escapes (F20).
