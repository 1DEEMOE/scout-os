# 57. Phase 5 usability plan, independent review update, blockers, gates, Phase 6 plan

## 1. Real-user usability plan (nothing measured yet)
Scripted browser tests are not real users and are not reported as such. Plan: 5 moderated sessions of 30 minutes each, owners of small service businesses (at least one in each of auto glass, a home-service trade, and a professional service), on a phone and a laptop. Tasks: finish setup from a blank workspace; explain in their own words what Nodwright will and will not do; find who to contact first today; identify what is authorized to send. Record: completion, time, errors, wording they misread, whether they believed anything was "verified" that was not. Success is defined before the sessions: 4 of 5 complete setup unaided, and none believe a discovered business is a confirmed buyer.

## 2. Independent-review package update (addendum to doc 47)
Add: docs 54 to 58; commits `32e5237` and `0243a64`; the concurrency defect and fix; the universal strategy layer with its 15 tests; the wording correction on packs; the operations audit; and the synthetic-fixture discovery run, disclosed as synthetic. Reviewer questions to add: is a general plan clearly distinguished from a validated plan; does any text imply buying intent; is the advisory-lock approach acceptable versus a unique-keyed table. Independent review has **not** happened.

## 3. Remaining blockers
1. No real discovery run: needs the owner to approve the data download and run the commands in doc 54. 2. Radius (20 vs 50 miles) and categories need owner confirmation. 3. Industry acquisition research with cited sources not done. 4. Packs and "assumed customers" are assistant-authored and unreviewed by industry experts. 5. Operations pages not redesigned (doc 56 section 2). 6. Jobs and dispatch are gated to four industries; acquisition packs cover a different four. 7. Reviews are a stub; no payment, messaging or review provider connected. 8. Hosted staging not prepared (doc 54 section 6). 9. No usability sessions, no screen-reader testing, no field performance data. 10. AscendTaxes reference remains unavailable, so no alignment claim. 11. The pilot runbook (doc 21) is pinned to a stale commit.

## 4. Thirteen separate acceptance gates (status, not a single score)
| Gate | Status |
|---|---|
| Local engineering | Candidate regression result in doc 58 |
| Universal strategy support | Built and tested (valid, not operational) |
| Industry execution readiness | **Not met**: acquisition and operations packs do not overlap; no live source |
| Visual design | Not signed off; operations pages unchanged |
| Accessibility | Automated checks clean in lab; no WCAG claim; screen-reader testing not done |
| Financial correctness | Existing tests only; no independent re-derivation |
| Security | Tests pass in regression; no independent review |
| Independent review | Not started |
| Genuine discovery | **Not met**: only a synthetic fixture run |
| Hosted operations | Not met; nothing deployed |
| Commercial effectiveness | Not met; zero customers acquired or measured |
| Live communication | Not authorized; default off |
| Production | Not met |
Synthetic success is not reported as real success anywhere in this phase.

## 5. Phase 6 plan: public website (proposal only, not started)
Goal: one honest public site for Nodwright (not a template). Steps: owner-supplied positioning and approved claims; pages for product, industries (only those with real support), pricing (only if decided), trial, and legal; the free-trial offer from the existing product line; copy that states what is validated and what is not; accessibility and performance budgets set in advance; a consented analytics plan; deployment only on owner authorization. Prerequisites: the discovery pilot results and the usability sessions, so claims rest on evidence.
