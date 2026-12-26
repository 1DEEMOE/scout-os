# Acquisition audit, Apify design and roadmap (2026-12-26)

Directive: "Nodwright / Scout OS — Elite Autonomous Lead Generation Engineering Directive" (Dec 2026). This document covers Phase 0 (baseline), Phase 1 (architecture audit), Phase 2 (REA decision), Phase 3 (Apify design) and the P0/P1 changes in branch `feat/governed-listing-providers`. Nothing here was deployed, merged, run against a paid API, or applied to a database.

Evidence labels: **[code]** read in the repository at the commit below; **[render]** read from Render (names and states only); **[web]** public documentation read on 2026-12-26; **[test]** shown by a test in this branch; **[U]** unverified.

## 1. Baseline (Phase 0)

| Item | State |
|---|---|
| Repository | `1DEEMOE/scout-os`, `main` at `7aba721` (merge of #36, merged by the owner's account). Work branch `feat/governed-listing-providers` from it. No uncommitted user work in this workspace. |
| Open PRs | #16, #19, #22, #23, #24, #25: older feature PRs, unchanged, not part of this work. |
| CI on `main` | #36 head passed lint, typecheck, build, test and e2e. |
| Local tests | Full suite on local Postgres 16 earlier today: all pass except two that also fail on the base commit locally (`outage-protection` #4, `backup-script` bad credentials). CI uses Postgres 17 and passes them. |
| Render [render] | `nodwright-web` and `nodwright-worker` both **suspended by a user**; auto-deploy **off** on both. Env names on web: `APP_ORIGIN, BETTER_AUTH_URL, WOS_DEPLOY_ENV, WOS_MOCK_MODE, WOS_REQUIRE_EMAIL_VERIFICATION, WOS_STAGING_GATE, WOS_STAGING_GATE_PASSWORD`; on the worker: `WOS_MOCK_MODE`. Database URLs likely come from a linked environment group, which this tool cannot list. |
| Credentials not available | No Firecrawl, Apify, SAM.gov or other source key is set on either service. No Apify connector is connected to this session. REA is installed only on the owner's machine. |
| Database | Live schema has migrations through `packages/db/migrations` only. 39 proposed steps in `packages/db/proposed/MANIFEST.json` are not applied (release cutover pending). Nothing in this work needs a migration. |

## 2. Capability classification (Phase 1)

| Capability | Where | Class | Evidence |
|---|---|---|---|
| Source policy registry (`checkSourceUse`) | `demand/sources.ts` | IMPLEMENTED, UNVERIFIED in live | [code] No source has status `enabled`; live mode refuses everything. |
| Source intelligence registry v2 | `demand/source-intel.ts` | IMPLEMENTED (advisory) | [code] Informs selection and economics; enforcement stays in `sources.ts`. |
| Client search ("Find customers") | `demand/service.ts` | SYNTHETIC ONLY | [code] Live sources none enabled; labelled synthetic demonstration otherwise. |
| SAM.gov procurement | `demand/adapters/sam-adapter.ts`, `lead-engine/sources/sam-gov.ts` | BLOCKED BY EXTERNAL DEPENDENCY | [code][render] Needs `WOS_SAM_GOV_API_KEY` (not set) and registry status `enabled`. |
| Lead Engine signal sources (storms, permits, pest, solar, broadband, reactivation, custom) | `lead-engine/sources/` | DISABLED in production | [code][render] All skip network in mock mode; `WOS_MOCK_MODE` is set on both services; feed URLs not set. |
| Lead intelligence (ICP fit / intent / contactability, hot–warm–nurture–unqualified) | `lead-engine/intelligence.ts`, `qualify.ts` | IMPLEMENTED, UNVERIFIED | [code] Pure and tested; runs on Lead Engine prospects, not on map-search leads. |
| Overture discovery scans, research tasks, budgets, autopilot, continuous | `discovery/` | DISCONNECTED | [code] Persistence needs proposed 0056/0057/0058; the Dec 15 deploy failed on missing tables. Research tasks are queued but nothing runs them. |
| Website research engine + Firecrawl fallback | `discovery/research*.ts` | IMPLEMENTED, UNVERIFIED | [code][test] Runs only from the map-search autopilot pass. |
| Business map search (Firecrawl) and lead autopilot | `demand/maps-search.ts`, `demand/maps-autopilot.ts` | IMPLEMENTED, UNVERIFIED; before this branch a **SECURITY OR COMPLIANCE RISK** (see §4) | [code][test] |
| Suppression authority (communication ledger) | `demand/suppression.ts`, `authorized-search.ts` | IMPLEMENTED, UNVERIFIED in live | [code] Fails closed; needs the 0050 ledger and keyring for full effect. |
| Outreach first-touch gate | `lead-engine/outreach.ts` | IMPLEMENTED | [code] Never sends; approval cards only. |
| Learning from outcomes | `lead_feedback` flag, `discovery/outcomes.ts` | SYNTHETIC ONLY | [code] No real outcome data exists. |

## 3. Audit questions

1. **Can a new customer configure an ICP and discover genuine live opportunities?** Not today. Every live source is disabled or unapproved, the services are suspended, and mock mode is on. Map search could, once approved and keyed.
2. **Sources enabled in production:** none.
3. **Synthetic portions:** the Find-customers results (labelled), demand fixtures, outcome learning.
4. **Discovered business → qualified opportunity:** in the Lead Engine, scan → prospect → intelligence scoring → classification. Map-search leads skip this: they become a CRM contact and a lead deal with no score (gap R3 below).
5. **First-party vs public:** yes in Demand (tiers A–E and source kinds); map leads are recorded as map listings in their timeline note, and are tier D in the registry.
6. **Geography:** Lead Engine and Discovery use service areas and radius; map search relies on the search text (and optional point/radius for Firecrawl).
7. **Duplicates:** Discovery uses `dedupeKey` (name + phone/ZIP/geo); map search keys on the Maps feature id; CRM reuse is by exact business name. Cross-system duplicates are not reconciled (gap R4).
8. **Can it explain a ranking?** Lead Engine yes; map leads have no ranking yet.
9. **Evidence and freshness visible?** Lead Engine and Demand yes; map leads show provenance and retrieval time in the note.
10. **Suppression throughout?** Checked at save (`crm_convert`) and at outreach; fails closed.
11. **Provider failure:** typed errors, audited, no invented results; the page says why.
12. **Can a run exceed budget?** Per-run: no for Apify (`maxTotalChargeUsd` on the run). Monthly: checked before each paid call from the audit log, serialized per workspace by an advisory lock. Not atomic across workspaces; the account-wide plan limit is the final stop (gap R6).
13. **Autonomous jobs only after authorization?** The map autopilot needs the plan, the flag, a manager's saved searches, the pause switch off, the operator key, and now the source registry.
14. **Same opportunity via different sources?** Yes, possible (gap R4).
15. **Learning claims backed by real outcomes?** No.

## 4. Defects found and fixed in this branch

| # | Finding | Fix |
|---|---|---|
| F1 | Map search and the autopilot did not consult the source registry, so data with unreviewed rights could be fetched and stored. Violates "the source registry is the authorization authority". | Registered `firecrawl_maps` and `apify_google_places` as tier-D identifying sources, status `needs_policy_review`, storage and contact not allowed. Search, save and the autopilot all call `checkSourceUse` and refuse with the registry's reason. Owner chose this on 2026-12-26, replacing the earlier "use it anyway" decision. |
| F2 | Map search ignored `WOS_MOCK_MODE`, unlike every other source. With a key set on a mock-mode service it would have made live paid calls. | `listingGate` refuses in mock mode, first. |
| F3 | A second provider would have meant a second search path. | One `ListingProvider` layer (`searchListings`, `listingGate`, `budgetReason`) used by people's searches and the autopilot; the operator picks the provider (`WOS_LISTING_PROVIDER`). |

## 5. REA decision (Phase 2)

REA was not used. Nodwright's full source is in the repository, so source reading, tests and instrumentation answer every question above. REA runs only on the owner's machine, and the project rules forbid using it on competitors' artifacts. No competitor product was observed in this phase; the competitive matrix is left for a later phase and is not claimed here.

## 6. Apify integration design (Phase 3)

**Allowed Actor (one):** `compass/crawler-google-places` [web]. "From $1.50 per 1,000 scraped places" plus platform usage; add-ons (contacts, lead enrichment, social profiles, reviews, images, detail pages) cost more and are always off. The Actor page itself advises respecting personal-data limits and Google's Terms of Use.

**Not added, on purpose:**
- `apify/website-content-crawler`: would duplicate the existing research engine and its Firecrawl fallback.
- `apify/web-search`, `apify/web-fetch`: no approved use yet. Revisit for procurement discovery under the registry.

**Run lifecycle** (`demand/apify-places.ts`, Apify REST v2 [web]):
1. `POST /v2/acts/compass~crawler-google-places/runs?maxTotalChargeUsd=…&maxItems=…&timeout=180&waitForFinish=60` with an input built entirely by Nodwright.
2. Poll `GET /v2/actor-runs/{id}?waitForFinish=60` until terminal or a 4-minute deadline.
3. Still running → `POST /v2/actor-runs/{id}/abort`, error `run_timeout`.
4. Succeeded → `GET /v2/datasets/{id}/items?clean=true&limit=N&fields=…` (one page, at most 20).
5. Cost from `usageTotalUsd`; unknown cost is recorded as the run ceiling.

**Input allowlist:** search text, optional location, at most 20 places, English, closed places skipped, every paid and personal-data add-on off. Tenants cannot pass Actor input.

**Normalization:** the published example output fields (`title, placeId, fid, categories, categoryName, address, location.lat/lng, phone, phoneUnformatted, website, totalScore, reviewsCount, permanentlyClosed, temporarilyClosed, url`) [web][U]. Keys hash the Maps feature id, so a business found through Firecrawl or Apify gets the same key and is saved once [test].

**Budget:** per run `WOS_APIFY_MAX_RUN_USD` (default $0.25, hard ceiling $5); per workspace per UTC month `WOS_APIFY_MONTHLY_USD` (default $2), checked before every run by adding the run ceiling to what was spent.

**Security:** the token goes only in the Authorization header [test]; `WOS_APIFY_TOKEN` is on the staging-forbidden list.

**Licensing status:** not established. Both map providers stay `needs_policy_review`. To enable one: a terms review recorded in ip-flags #14, one approved bounded run recorded and compared with the published fields, then a one-line status change in `sources.ts`.

## 7. Roadmap (next, in order)

| # | Change | Code affected | Priority | Depends on | Risk | Acceptance |
|---|---|---|---|---|---|---|
| R1 | Release cutover (SQL review, rehearsal, deploy `main`, resume services) | ops | P0 | owner review | high | healthz 200; no missing tables; rollback rehearsed |
| R2 | Terms review for map listings; decide registry status | `sources.ts`, ip-flags #14 | P0 | owner or counsel | legal | written decision; one recorded run per provider |
| R3 | Score map leads with the existing intelligence (tier D fit only, intent stays 0 without evidence) | `lead-engine/intelligence.ts` consumers, `maps-*` | P2 | R1 | medium | every map lead shows fit, intent, missing evidence; none rises above nurture without intent evidence |
| R4 | Cross-source entity resolution (Maps key ↔ Overture `dedupeKey` ↔ CRM name) with reversible merges | `discovery/resolve.ts`, `maps-search.ts` | P2 | R1 | medium | duplicate-rate test set |
| R5 | Evaluation baseline: labelled set for Smyrna/Atlanta auto glass prospects; precision/recall before and after | `demand/eval/` | P2 | R2 | low | numbers with sample size |
| R6 | Account-wide spend ledger with atomic reservations (use proposed 0057 `discovery_reserve_budget`) | `discovery/budget.ts` | P3 | R1 | medium | concurrent-pass test never exceeds cap |
| R7 | Competitive capability matrix from public documentation | `docs/research/` | P3 | none | low | sourced matrix |

## 8. Security and compliance notes

- Map listings identify businesses; they are never buying intent (registry tier D, `demandClass: identifying`).
- Listing phones stay provenance, not contact channels; outreach still needs approval, permission and the suppression check.
- Unresolved: map-platform terms (ip-flags #14), Firecrawl and Apify data retention, TCPA/CAN-SPAM review by counsel before any outreach automation.
- Budget enforcement is per workspace and not atomic across workspaces (R6).

## 9. Readiness

**SYNTHETIC TESTED.** The listing providers, registry gate and Apify adapter are covered by unit and database tests with synthetic records shaped like the published Actor output. No live Apify or Firecrawl run, no staging validation, no live pilot. Services are suspended and the sources are not approved.
