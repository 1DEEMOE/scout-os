# 42 — Batch G integrated journey, industry vocabulary and multi-industry acceptance (G6)

Everything here is SYNTHETIC. No genuine business was discovered, no message reached anyone, no payment is real. Evidence: `docs/apex/evidence/integrated-journey/journey.json` and screenshots; `docs/apex/evidence/multi-industry/strategy-probe.json`.

## 1. Integrated acquisition journey (`e2e/integrated-journey.spec.ts`)
One synthetic business (Metro Auto Sales (synthetic)) taken from profile to recorded revenue in the Intel workspace of the disposable e2e database. Each stage is labelled with how it was driven.

| Stage | Driver | Result |
|---|---|---|
| Business profile | ENGINE-SEEDED | Written by the seed through the real strategy engine (`proposeStrategy → reviewStrategy → strategyToProfile`). Typing a description into the onboarding form was not part of this run. |
| Acquisition strategy | ENGINE-SEEDED | Reviewed by a named person in the seed; scans carry its summary. |
| Opportunity discovery | BLOCKED | No live source. "Start a scan" is disabled and says it needs the hosted data connection. The businesses came from synthetic place rows. **No genuine opportunity was discovered.** |
| Opportunity review | UI | Opened from the Radar list. |
| Business research | ENGINE-SEEDED | Real research engine over a fake synthetic page, stored by the seed. Requesting research in the UI only queues it; nothing fetches live websites. |
| Supporting evidence | UI | Source, match reason and unknowns visible. |
| Recommended action | UI | Shown with "nothing is sent" and its blockers. |
| Draft preparation, first attempt | UI | **Failed closed (intended):** "A public email address was found, but finding it is not permission to contact." |
| Communication permission | UI | Recorded by a person in Contact rules with a basis and evidence. |
| Draft preparation | UI | Prepared from the business's own published words by the labelled template writer (no AI). |
| Approval | UI | Exact text approved; the page says approving does not send. |
| Simulated execution | UI | Handed to the labelled test provider. Live sending does not exist in this release. |
| Recorded outcome | UI | Contact, reply, customer, booked $2,750 and paid $2,750 typed in by a person. |
| Revenue Intelligence | UI | Net collected rose by exactly the $2,750 recorded; labelled recorded by hand, assisted not incremental, costs "Not measured". |
| Strategy observations | UI | Says it learns nothing automatically and mentions a group only when at least 30 businesses and 5 outcomes back it. One customer is far too few. |
| Correction | UI | Payment and booking marked as mistakes; total returned to its earlier value and the history is kept. |

Consistency checks that passed: the same business name, recipient and amounts appear in the record, the draft, the activity list and Results; the Results total moved by exactly the recorded amount and back.
Stages needing manual steps, synthetic data or unavailable providers: discovery (provider), research (provider and live fetch), permission (manual, by design), outcome entry (manual by design; no payment or CRM integration records it), and all live sending (not available).

### Defects found by the journey
- **Autopilot business selector could offer the superseded copy of a business.** Two scans of the same business tie on `created_at` when written in one transaction, so `DISTINCT ON … ORDER BY created_at DESC` could pick the older copy (which has no research). Ordering now also uses the scan start time, then id. In real use scans run at different times, so this was a determinism gap rather than a customer-visible failure.
- Earlier in G5 (found by the mobile run, not this one): Radar's no-match notice had disappeared since G2 and was restored.

## 2. Industry vocabulary
`vocabFor` chooses wording only from the business's own description; it never changes scoring, evidence or permissions, and defaults to neutral. Rules now exist for: auto glass, automotive repair (new), HVAC (new), plumbing (new), commercial cleaning, landscaping, salons, professional services, roofing; anything else (including custom businesses) gets the neutral "customer" wording. Every rule's relevance note says the match does not show a current need (asserted in `vocab.test.ts`).
**Wording is not capability.** HVAC, plumbing, automotive repair, roofing and professional services have vocabulary but **no strategy pack** (see §3).

## 3. Multi-industry acceptance (`e2e/industry-probe.ts`, real strategy engine, 10 descriptions)
| Description | Engine result |
|---|---|
| Auto glass | Recognised. Model: commercial account. 7 categories (fleets, dealerships, rental, transportation, repair/collision partners, vehicle maintenance, public procurement). |
| Commercial cleaning | Recognised. Model: contract. 3 categories (property managers and offices, medical and dental offices, public janitorial solicitations). |
| Salon | Recognised. Model: appointment retention. 4 segments (lapsed/due-for-rebooking clients, inbound inquiries, referrals, event and wellness partners). |
| Landscaping | Recognised (contract model, 2 categories). |
| Automotive repair, roofing, HVAC, plumbing, professional services, custom furniture | **Not recognised.** The engine asks "What does your business do and who pays you?" and proposes nothing. |

Implemented / partial / unavailable, by model:
- **Auto glass (commercial accounts, fleets, partnerships):** discovery of fleets, dealerships, rental and transport businesses by directory category is implemented (on synthetic data; a real extract is needed). Research on a business's own site is built but not connected to live fetching; the strategy's own source list still marks it "not built / Wave 2" (understates what exists; wording should be updated). Verified inbound inquiries are supported. Federal procurement needs the owner's own SAM.gov key (unavailable). State and municipal bid boards: not built.
- **Commercial cleaning (property relationships, contracts, recurring service):** discovery of offices and property managers by category is implemented; federal solicitations need an owner key; renewal and rebid reminders from existing customers need authorized owner data (partial, not exercised here). No contract-lifecycle or bid-tracking feature exists.
- **Salons (retention, rebooking, referral):** the strategy models it, but the retention and referral segments depend on first-party customer records the owner must supply with consent. Directory discovery applies only to partner businesses. Rebooking and referral workflows beyond recorded outcomes ("They paid again", "They told me how they found me") are partially supported; nothing automatically finds a lapsed client without owner data. Salons are not a good fit for the discovery engine's public-business model, and Phase 4 onboarding must say so.
- **All other trades, including custom businesses:** the universal architecture (profile, review, scan, research, draft, approval, outcome, Results) works for any business whose customers can be described by directory categories, but the plain-English strategy proposal cannot yet produce those categories, so a custom business cannot self-onboard without an added pack.

### What Phase 4 onboarding must communicate
1. Which industries have a proposal today (4) and that others will be asked clarifying questions and may get no automatic proposal.
2. Discovery uses public directory data and, for now, a synthetic or imported file; live scanning is not connected.
3. A public email or phone number found on a website is not permission to contact; nothing is sent without recorded permission and a person's approval, and live sending does not exist yet.
4. Retention and referral models need the owner's own client records and consent.
5. No claim that revenue is attributable to the product: results are recorded by hand and shown as assisted, not incremental.
