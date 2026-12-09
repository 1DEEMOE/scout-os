# 78. Wave 2 preparation: lawful sources of explicit demand and a bounded live-source validation plan

Status: PLAN ONLY. **Nothing here has been executed or authorized.** No key was created, no source contacted by the product, no data purchased, no account opened. Verification method: standard web searches reading search excerpts of official pages (2026-12-09); full terms of use were **not** read for any source, so every "usage rights" cell below is open.

## 1. Where explicit commercial demand can lawfully come from (ranked by value)
Ranking rule from the directive: actual requests for service over directories. Directories and registries (tier D) are not on this list as demand sources.

| # | Source | Demand it carries | Industries (relevant to the 8 proofs) | Geography | Update frequency | Commercial usage rights | Retrieval method | Expected cost | Approvals needed | Limitations |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | **First-party channels the owner already controls** (Ascend Auto Glass quote form, calls, messages; business-customer inquiries) | Tier A: direct, authorized, consented requests | Auto glass; fleet maintenance if offered | Wherever the owner operates | Real time | Highest: the owner's own data with consent | Existing signal gateway and verification contracts; hosted use needs proposed 0049/0051 applied (not applied) | $0 | Apply proposed migrations to a scratch database first; consent wording review; owner approval to enable the first-party source | Low volume; depends on traffic; the demand network (non-owner requesters) is a separate, legally gated project (D12) |
| 2 | **SAM.gov Opportunities** (federal solicitations) | Tier B: open solicitations with deadlines | Janitorial, landscaping/grounds, roofing, HVAC maintenance, vehicle maintenance, accounting services | National, filterable by place of performance | Continuous posting | Not verified. SAM.gov data is described by secondary sources as public; read the official terms before any storage or display | Official API `https://api.sam.gov/opportunities/v2/search`; requires a free personal API key from a SAM.gov account; request limits depend on account role; one secondary source says as low as 10/day for a personal key (not confirmed on the official page); a daily public extract is mentioned by third parties (unverified) | $0 (key is free) | Owner creates the SAM.gov account and key (decision D5); policy review to change `sam_gov` from `needs_owner_key` | Very small daily quota; federal demand rarely matches small local residential trades; notices carry contact names (must be dropped); description text sits behind secondary URLs per a third-party guide (unverified) |
| 3 | **Georgia Procurement Registry (GPR)** (state, county, municipal and K-12 bids) | Tier B: open bids | Same as above, local scale | Georgia, searchable by entity | Continuous | Not verified. Official pages say it is free and publicly accessible | Web search interface; email notifications by NIGP code require Team Georgia Marketplace registration; **no API or automated-retrieval terms found** | $0 | Owner decision on registering (creates an account); written terms review for any automated retrieval; do not scrape without it | Possible that only manual or notification-based retrieval is permitted; NIGP codes must be mapped to services |
| 4 | **Atlanta-area local portals** (City of Atlanta, Cobb, Gwinnett, Fulton, school districts, transit, hospitals/authorities) | Tier B | Same | Metro | Continuous | Not verified | Not enumerated; several use third-party bid platforms whose terms may restrict automated access (unverified) | $0 to unknown | Per-portal review before any retrieval | Fragmented; each portal is its own legal and technical question |
| 5 | **Municipal open-data permit feeds** | Tier C only (construction activity, not a request) | Roofing, HVAC, landscaping, cleaning (new buildings) | Per city | Varies | Not verified | Open-data APIs where offered | $0 | Per-portal review | Permit is not a request for a service; must never display as direct demand |
| 6 | **Commercial bid aggregators / lead marketplaces** (paid) | Tier B/A depending on product | All | Varies | Varies | Contractual | Paid API or feed | Unknown; a purchase | Owner purchase decision (not authorized) | Licensing may forbid storage or display; do only after free sources are measured |
| 7 | **Consumer marketplaces and public forums** | Would be tier A | Home services | n/a | n/a | Platform terms restrict | None approved | n/a | **Not approved**: collects private individuals (organization-only rule) and terms restrict scraping | Stay `not_approved` |

Honest expectation: for the two target businesses the public-procurement route is likely to produce **few** matching notices. Explicit demand for a local auto glass shop is mostly consumer and insurance driven (sources 1 and 7, and OEM/insurer networks which are business relationships, not data feeds). Explicit demand for a tax and bookkeeping practice serving individuals and small businesses is mostly referral and inbound. Wave 2 must be allowed to conclude "insufficient public explicit demand", which is a valid and useful result.

## 2. Bounded live-source validation plan (Ascend Auto Glass and AscendTaxes). NOT EXECUTED.
**Do not start without written owner authorization of each item in section 2.6.**

### 2.1 Questions to answer
1. How many explicit, open, in-area, in-service notices exist per 30 days for each business, from sources 2 and 3?
2. Of the notices the system presents, what fraction would a human reviewer agree are real, open, in area and in service (precision), and what fraction of reviewer-found notices did the system miss (recall)?
3. How many notices are actionable by a business of this size (qualifications, bonding, set-asides, scale)?
4. Does retrieval stay inside the source's limits and the budget, with zero personal data stored?

### 2.2 Bounds
- One source at a time: first SAM.gov (needs the key), then GPR only if its terms permit the retrieval method.
- Window: notices posted in the last 30 days; run at most once per day for 14 days (14 runs); read-only; the request budget is set below the account's daily quota with a stop at 80% of it.
- Storage: a **scratch** database only, using proposed 0060 applied to that scratch database (not the hosted database, not production). Retention 14 days, then purge.
- No outreach of any kind. Contact is not requested, not drafted, not stored. Point-of-contact fields are dropped at ingestion.
- Runs from a local or owner-controlled environment; the hosted worker stays suspended.

### 2.3 Ascend Auto Glass
Supply profile typed by the owner, confirmed by the owner (services, area, radius, qualifications actually held, minimum job value, customer types). Search categories: active only first. Expected check: fleet or government vehicle glass notices in the Atlanta area. Ground truth: the owner (or a reviewer the owner names) labels every presented notice and independently searches the source for missed ones.

### 2.4 AscendTaxes (isolation is the main constraint)
- **No taxpayer information is accessed, uploaded, queried or used as an example.** The supply profile is typed by the owner as a service description only. No client list, no client documents, no CRM export.
- Queries are about the business's services (tax preparation, bookkeeping, accounting services notices) and public notices only. The index already rejects taxpayer identifiers (tested); the validation must keep that guard and add a pre-run check that no input file comes from the practice's systems.
- Expect very few public notices; report that as the finding rather than widening the search to individuals.

### 2.5 Measurements and stop conditions
Report per source and business: notices retrieved; passed each gate (counts by failed gate); presented; reviewer-labeled precision and recall on a sample of at least 50 presented plus the reviewer's independent search; staleness (days from posting to presentation); request count against quota; run time; storage rows; any record rejected for personal data; any policy violation. **Stop immediately** on: a terms violation or rate-limit refusal, any personal data stored, any contact detail retained, a quota above 80%, or any result shown as direct demand without verified evidence. No claim of commercial effectiveness until a reviewed pilot measures outcomes; precision on a labeled sample is not revenue.

### 2.6 Approvals needed before execution (all outstanding)
1. Owner creates the SAM.gov account and key and decides where it is stored (D5). I will not create it.
2. Source policy review: read the SAM.gov (and later GPR) terms; record the result; only then change the source status in the registry (a code change with tests).
3. Apply proposed 0060 (and any dependency) to a scratch database the owner designates.
4. Written decision on integration with `main` (D1) and migration numbering (D2), because a live run should use the integrated code path.
5. For GPR: explicit decision on registering on Team Georgia Marketplace and on whether automated retrieval is permitted.
6. Independent review of Wave 1 (not yet done) before any live run.
Cost: $0 for keys and portals; owner time for labeling. No data purchase is proposed.

## 3. Sources consulted (2026-12-09)
- SAM.gov Get Opportunities Public API documentation: https://open.gsa.gov/api/get-opportunities-public-api/
- Georgia Procurement Registry and Team Georgia Marketplace pages: https://doas.ga.gov/state-purchasing/team-georgia-marketplace/about, https://doas.ga.gov/state-purchasing/bids-and-contracts, https://pur.doas.ga.gov/gpm/MyWebHelp/content/georgia_procurement_manual/chapter_4/42/421.htm
- Third-party descriptions of SAM.gov limits and extracts (secondary, not authoritative): Apify actor pages and developer guides found by search.
