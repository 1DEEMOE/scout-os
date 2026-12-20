# First genuine-discovery source — evaluation and bounded live-validation plan (2026-12-09)

**Recommendation: SAM.gov Contract Opportunities (public API), for B2B / commercial-services owners.** It is already in the registry as `sam_gov` (tier B, status `needs_owner_key`). Nothing was called live; no key exists.

## Evaluation (facts from open.gsa.gov and sam.gov terms, retrieved 2026-12-09)
| Criterion | SAM.gov Opportunities | Assessment |
|---|---|---|
| Industry relevance | NAICS-coded solicitations: janitorial (561720), roofing (238160), landscaping (561730), electrical/HVAC/plumbing trades, facilities support (561210) | Strong for commercial cleaning, roofing, HVAC, plumbing, electrical, landscaping. **Weak/none** for consumer-facing trades (auto glass consumers, salons, tax prep). |
| Geographic coverage | Place-of-performance state/ZIP on each notice; US-wide federal only | Good for federal buildings near the owner; says nothing about private demand. |
| Demand quality | A posted solicitation is a buyer asking for bids, with notice id, type, response deadline and official link | **Genuine, verifiable demand** (Tier B) — unlike directory listings. Sources-sought and pre-solicitations are weaker signals and must be labeled as such. |
| Access requirements | Free SAM.gov account (Login.gov) and personal API key; `api_key` parameter on `api.sam.gov/opportunities/v2/search` | Owner must create the key; Claude must not. |
| Rate limits | Personal key with no role: **10 requests/day** (docs); some third-party reports of ~40/day for new accounts; 1,000/day with a role or system account | Fine for a bounded validation; too tight for production — needs a SAM.gov role/system account (a separate owner action). |
| Licensing / terms | Federal public data; SAM.gov terms forbid bots/scraping with a login and require use of public API versions to display data; no commercial-use restriction found, but no explicit license text found either | Use only the official public API; **legal/terms review still required** before enabling (registry status `needs_policy_review` equivalent). |
| Cost | Free | $0 provider cost. |
| Freshness | Notices appear as posted; API supports postedFrom/postedTo; date window limited to one year per query | Daily polling is enough. |
| Verification capability | Notice id, solicitation number, agency, active/archived flag, deadline, official URL — all checkable against sam.gov | Strong. Point-of-contact fields are agency staff, not consumers. |

Why not others first: Overture/FMCSA are directories (never confirmed demand); NWS/NCEI are weather signals (market conditions, not buyers); marketplaces and forums are not approved. For **Ascend Auto Glass**, the first genuine channel is first-party quote requests (step 5), not SAM.gov.

## Honest limits to show owners
SAM.gov covers federal buyers only. It must be presented as "federal bids near you", never as "all customers looking for you". Synthetic and live results stay visibly separate (already enforced: live mode refuses fixture sources).

## Bounded live-validation plan (requires owner authorization — not started)
1. **Owner actions:** create a SAM.gov account, generate a Public API Key (Account Details), store it as a secret in the local environment only (never in chat or the repo).
2. **Scope:** ≤ 8 API calls in one day (limit is 10): NAICS 561720, place of performance GA, postedFrom 30 days ago, types `o` (solicitation) and `k` (combined synopsis/solicitation) only.
3. **Handling:** raw responses saved to a local, git-ignored folder; no contact data stored beyond what the registry policy allows; no outreach sent.
4. **Pass criteria:** (a) every returned notice has id, deadline, official URL; (b) 5 randomly chosen notices match what sam.gov shows (manual check by the owner); (c) 0 expired notices shown as open; (d) the engine labels each result "federal bid" with its tier and source, and no result is labeled synthetic; (e) suppression resolver consulted on every result.
5. **Fail criteria / stop:** any 403/429 beyond the quota, terms ambiguity, or a mismatch in (b) stops the run; nothing is enabled.
6. **After a pass:** owner decides whether to enable `sam_gov` (status → enabled) and whether to pursue a role/system account for 1,000 calls/day.
