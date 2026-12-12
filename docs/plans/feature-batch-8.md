# Feature batch 8 — "Outperform the market" (2026-12-12)

Order: reverse-engineer the capability models of the major lead platforms
(Thumbtack Pro, Google Local Services Ads, Bark, ConstructConnect, SAM.gov,
Clay, Leadfeeder, Shovels) — from their PUBLIC, documented behaviour only —
and fold the strongest ideas into the Lead Engine. The lead generator is the
moat; it must be elite and top tier. Clean-room rules in force: ideas and
capability models only — never a competitor's code, UI, copy or trademarks;
no account signups; no ToS-violating scraping; no non-public artifacts.

## What the reverse-engineering found

| Platform | Demand model | What we took (idea only) |
| --- | --- | --- |
| SAM.gov | Buyers post public solicitations — demand stated by the buyer, dated, located, with a response deadline | M26 (this batch): a real bid-notice source |
| ConstructConnect | Commercial project pipeline from public filings | Same idea, trade-scale: covered by M26 at federal level; state/local equivalents fit the M25 custom-feed contract |
| Thumbtack / Bark | Buyer-stated job requests matched by type + service area | M28 (planned): buyer-intent intake routed to `direct_demand` |
| Clay | Watch target accounts; business-change triggers give a timely reason to reach out | M27 (planned): workspace account watchlist — watched entities boosted when source signals hit them |
| Leadfeeder | Company-level intent from first-party visits | Deferred: needs first-party analytics infrastructure we do not ship; honest non-goal for now |
| Google LSA | Search-driven, per-category, area-eligibility gated | Already covered in kind: our packs are per-trade with explicit service-area targets |
| Shovels | Permits + contractor records as API | Already shipped (permits source, M-series earlier); M25 custom feeds generalise it |

The deepest gap the matrix exposed: every signal we had was INFERRED
(storms, permits, models, past-customer timing). No source represented a
buyer actually stating demand. §9 defined `active_commercial` ("a buyer is
procuring in the open market") but nothing ever assigned it. M26 closes both.

## Milestones

### M26 — Federal bid-demand source: SAM.gov (this commit)
- `lead-engine/sources/sam-gov.ts` + new flag `lead_src_sam` (default OFF):
  the engine pulls public federal contract opportunities (solicitations,
  combined synopses, presolicitations, sources-sought — NOT awards: an award
  is demand already spent) from the SAM.gov Get Opportunities Public API v2.
- Honest adapter decisions:
  - One target per service-area state; place of performance comes only from
    the notice payload — never falls back to the query state (that would
    misattribute demand).
  - County is left empty: the API does not return it. Guessing is not
    analysis.
  - 30-day posted window, one bounded page (≤500) per state per sync; when
    `totalRecords` exceeds the page, the overflow is a recorded rejection
    note, not silently dropped. Free-tier rate limits (10 requests/day for
    an unregistered key) are stated in the source's limitations.
  - Bad rows refuse loudly with plain reasons: no notice id, duplicate
    notice id, missing place-of-performance state, unparseable posted date.
  - The API key is operator-obtained (`WOS_SAM_GOV_API_KEY`); workspaces
    never see it. Missing key → `disabledReason` names the env var and says
    the operator requests it. Sync without the key is a CONFLICT that names
    the env var.
  - Mock mode (`WOS_MOCK_MODE=1`) performs no network access — sync reports
    `quiet: true` with zero ingested.
- `qualify.ts` §9: `bid_notice` now classifies as `active_commercial`
  (classBase 75) — "A buyer posted a public solicitation in the area —
  commercial demand is active, though not directed at you." The county-only
  identity rule stays supreme: a directory-grade prospect with no exact
  location remains `unverified` even with a live solicitation. `engaged`
  still outranks everything (`direct_demand`).
- `bid_notice` added to the generic pack and `CUSTOM_PACK_KINDS` (signal-kind
  cap raised 8 → 10 in pack validation, custom-pack schema, and the router
  input) so any trade can opt into bid demand via a custom pack.
- Proposed 0046 (Darian review): `signal_observations.kind` CHECK gains
  `bid_notice`; `intelligence_sources.kind` CHECK gains `sam_gov`. Until
  applied, live ingestion of bid signals is refused loudly by the database,
  by design — covered by the proposed-0046 isolation test.
- Sources registry is now 8 (storms, permits, pest, solar, broadband,
  reactivation, sam_gov, custom_feed — order pinned by test).

## Honesty ledger

- SAM.gov coverage is FEDERAL only. State/local procurement portals fit the
  M25 custom-feed contract but are not built-in sources yet.
- One page per state per sync; multi-state workspaces consume the free key's
  10-requests/day budget fast. The limitation is declared on the source, and
  an entity-registered key (1,000/day) is the operator's upgrade path.
- A solicitation is market demand, not demand for THIS workspace: scores
  below `direct_demand`, never triggers §13 "hot" on its own (hot still
  requires direct_demand + intent + a permitted contact channel).
- No competitor code, endpoints, UI or copy was touched. SAM.gov is a US
  government public API with published terms; the capability mapping above
  is from public product descriptions only.
