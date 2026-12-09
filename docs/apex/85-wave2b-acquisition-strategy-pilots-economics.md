# 85 — Wave 2B: pilots, first-party demand, economics, bounded live plan, Wave 2C readiness

Status: everything here is **proposed** except where it points at tested code (source registry, matrix, waterfall, adapters, suppression: docs 83 and 84). No live source was contacted, no account created, nothing bought, no message sent, no real consumer or taxpayer data touched.

## 1. Ascend Auto Glass pilot strategy (Roswell, GA, 25 miles)  (deliverable 14)

Planner output for `auto_glass` (code, tested): the direct-demand source that can eventually run is **SAM.gov** (blocked today: needs an owner-created key and enabling). State and local bids sit behind the Georgia registry and BidNet, which have no permitted machine interface (doc 84). Reported **separately**, never merged:

| Category | What counts | Source today | Honest expectation |
|---|---|---|---|
| Verified direct demand | an organization states it wants glass or vehicle-glass repair, with deadline and issuer | SAM.gov notices; first-party forms and calls | may be **zero**; federal glass-specific notices in a 25-mile radius are rare |
| Active procurement | open fleet-maintenance or vehicle-repair solicitations that include glass work | SAM.gov (NAICS 811122 glass replacement, 811111 and 811198 repair; confirm codes against the Census NAICS list) | a handful per year is plausible, unmeasured |
| Strategic customers | fleets and dealerships near Roswell that *could* buy | FMCSA census file, Overture places | these are **identifiers**; **fleet ownership alone does not establish windshield demand** |
| Referral partners | collision shops, dealerships, insurance agents, fleet managers | Overture places, first-party contacts | relationship work, not leads |
| Emerging demand | hail or storm alerts, new fleet contracts | NWS alerts (area level) | timing signal for the owner's *own* customers; not a customer |

Operating model: (1) turn on first-party capture first (quote form, missed-call recovery, referral submissions: these are real demand and need no external source); (2) run SAM as a **daily scheduled pull** within its 10-request budget; (3) build the referral list as a strategic list with its own label; (4) never tell the owner a fleet "needs glass".

## 2. AscendTaxes pilot strategy  (deliverable 15)

Allowed signals: organization-issued requests for tax or accounting services (rare but real in public procurement; NAICS 541213 tax preparation, 541211 CPAs, 541219 other accounting), small-business professional-service opportunities, bookkeeping and payroll referral relationships, business-formation intelligence (Georgia bulk corporations data is paid and agreement-bound: **blocked**), and permitted aggregate demand (Census County Business Patterns, free key). **Forbidden and enforced in code:** taxpayer information, returns, financial documents, production databases and backups; the index already rejects records that contain taxpayer-style identifiers (`demand_no_taxpayer_data`). Individual tax circumstances are never inferred from any signal. Realistic strategy: referral relationships and first-party inquiries; public solicitations only occasionally; market sizing from aggregates. Expect low external direct-demand volume.

## 3. First-party demand acquisition architecture  (deliverable 16)

Channel C reuses what exists: `signals/` (`buildFormEvent`, `buildVerifiedEvent`, `lead_signal_events`), `front-desk/` (calls, missed calls), `crm/leadform`, referral submissions, and `outcome-service.recordOutcomeEvent`. Every first-party item enters the demand index as `quote_request` or `inbound_inquiry` (tier A), is attributed to its channel, and **every reply is gated by `resolveSuppression(..., "communicate")` and then the consent gate**. Channel D (proprietary network) is **synthetic only**.

| Mechanism | Fits existing | Needs before real use |
|---|---|---|
| Embeddable request widget / request page | `leadform`, `buildFormEvent` | privacy notice, consent text, abuse controls, launch approval |
| Referral links | `signals/` attribution | referrer consent, no payment for leads without legal review |
| Local landing pages / organic search | web app | content, owner review, SEO is slow and unmeasured |
| Partner integrations (owner-connected Thumbtack, Angi, Google LSA) | owner-connected import into `lead_signal_events` | the owner's own accounts and OAuth; partner terms |
| Approved ads | none | budget approval; landing page; not authorized |
| Native request network (D) | `nodwright_requests` (not approved) | privacy, legal, security, launch approvals; **no real consumer collection** |

## 4. Source economics  (deliverable 17)

Documented prices only. Where a price is not documented the cell says so; no conversion rates, close rates or profit are estimated or implied.

| Source | Cost per search | Cost per retrieved record | Cost per verified opportunity | Limits |
|---|---|---|---|---|
| SAM.gov API | $0 | $0 | $0 plus human verification time | about 10 requests/day (non-federal personal key; confirm) |
| Georgia registry, BidNet | n/a | n/a | n/a | no machine access |
| Overture, FMCSA census, NWS, Census CBP | $0 | $0 | not applicable (identifying or aggregate) | engineering and storage only |
| Exa (auto search, 10 results) | $0.007 | $0.0007 | **cost per search ÷ P(hit is a currently open, relevant request)**, unmeasured | up to 25 QPS |
| Brave (search) | $0.005 | ≈ $0.0005 per result | same formula | storage needs a separate plan |
| Georgia corporations bulk | $1,000 one-time, or $100 setup + $500/month | per-record cost depends on use | n/a | agreement required |

`cost per verified relevant opportunity = (searches × price) ÷ (verified relevant opportunities found)`. Illustration of the formula only, **hypothetical yields, not estimates**: at Exa's $0.007 per search, 100 searches cost $0.70; if they yielded 5 verified relevant opportunities that would be $0.14 each, if 1 it would be $0.70, if 0 the cost is unbounded and the correct report is "zero". Infrastructure and human verification are the real costs and are not priced here because no staffing or hosting figure was given.

## 5. Independent evaluation package  (deliverable 13)

Delivered: (a) **Set C frozen**: a SHA-256 of its content is asserted by a test, so any edit fails the build and Set C can no longer be called blind (its first and only untuned result, P 0.867 / R 0.867 on 35 records, is stored in `eval/blind-c-first-run.json`); Sets A and B stay labelled as tuned. (b) Metrics for a labeller who is not the author: precision, recall, P@10, P@25, direct-demand classification accuracy, geographic accuracy, duplicate rate and evidence completeness, each with n and a Wilson 95% interval (`eval/metrics.ts`, tested). (c) `independenceClaim` refuses to say "independent" unless the labeller differs from the author, attested no access to the code or Sets A–C, and the attestation is dated. (d) The relabeling template (`data/set-d-relabel-template.json`, no labels) and instructions in doc 86. **No independent evaluation has happened, so no independent validation is claimed.** Existing numbers remain synthetic and written by one author.

## 6. Bounded live-source execution plan  (deliverable 12 — proposed; NOT executed)

Goal: find, if one exists, one genuine active opportunity through an approved external source. A target, not a promise; **if none qualifies, the report is zero** and a directory listing is never substituted.

Authorization needed from the owner before any step: (1) the owner creates a SAM.gov public API key under their own login (no account is created by Claude); (2) written approval to enable `sam_gov` for ONE run and to contact `api.sam.gov` only; (3) confirmation of the terms on storing notice text.

Run (one execution, hard limits): window = last 30 days; ≤ 6 requests (inside the 10/day allowance); notice types `o` and `k`; NAICS from the pilot profile (Ascend Auto Glass: 811122, 811111, 811198; one NAICS per request); state GA; all requests through `guardedFetch` with host `api.sam.gov`; raw responses saved unmodified to an evidence folder with retrieval time; key redacted from every log. Afterwards: run the adapter, then a **person other than the author** verifies each candidate at sam.gov (issuer, publication date, still open, service and place fit, requirements, contact permission) and records a cite-able original-evidence record. Stop conditions: any non-200 other than documented 404, any host mismatch, budget reached. Pass criterion for the proof: one record that the independent verifier confirms as active, relevant, in radius, with a next action. Otherwise: report zero opportunities, with the notices seen and why each was skipped.

## 7. Proprietary demand network strategy  (part of deliverable 16)

Synthetic only. Sequence once approvals exist: request pages for owners' own audiences first (that is Channel C); then referral links; then a shared local request flow with explicit consumer notice and per-request owner matching; a public marketplace is the last step and is not authorized. The cold-start problem is real: a network needs requesters before it needs providers, and nothing here solves it by itself.

## 8. Wave 2C flagship-integration readiness  (deliverable 23)

Ready (tested): the demand index and matcher, planner, source registry and waterfall, guarded adapters with one real connector wrapped, the single suppression resolver, evaluation metrics.
Blocking before a **Client Search Engine** (owner types what they need, gets ranked, evidenced opportunities, no competing CRM or second Radar): (1) integrate batches 0–7 (doc 83) so the engine can live inside the real app; (2) adopt 0060 only after the D13 schema decision; (3) wire `resolveSuppression` at the six touchpoints; (4) one owner-created SAM key and the live proof (section 6) so the first real adapter is validated against a recorded real response (the connector's `[U]` items remain open until then); (5) an independent Set D run. Rules for 2C: reuse `discovery/radar.ts` as the surface (no duplicate Radar), convert opportunities through `crm/service.ts` (no parallel CRM), and have the engine show "no active demand found" plus separate strategic prospects when that is the truth.
