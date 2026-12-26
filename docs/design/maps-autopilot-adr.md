# ADR: Lead autopilot for business map search

Status: proposed (draft PR). Date: 2026-12-26. Builds on docs/design/firecrawl-maps-adr.md. Budget decision from Darian: stay on Firecrawl's free plan (1,000 credits a month) for one or two small shops.

## Decision

A manager saves up to five searches on the Find customers page ("auto body shop Smyrna GA"). The worker (`runMapsAutopilotAllTenants`, every `WOS_MAPS_AUTOPILOT_SECONDS`, default 1 hour) runs one bounded pass per workspace with map search on:

1. Picks the one search that is most overdue (each runs at most once every 7 days) and calls Firecrawl.
2. Saves every new, open business as a customer and a lead deal. It skips listings already saved, existing customers (no extra deal) and anything the suppression authority blocks (fails closed). At most 20 a search.
3. Reads up to 3 new leads' websites with the research engine (direct fetch first; the Firecrawl render fallback only if `WOS_RESEARCH_FETCHER=firecrawl_fallback`) and adds a timeline note with up to 3 quotes and their URLs.

A manager can also press "Run now"; it is the same pass with the same limits.

## Budget (free plan)

- `WOS_FIRECRAWL_MONTHLY_CREDITS` per workspace per UTC month, default 450, counted from the workspace's own audit log (map searches at their reported cost, website renders at 1 credit a page). Checked before every paid call, for people and the autopilot alike.
- Typical use: 5 weekly searches is about 22 searches, about 220 credits a month per shop. Two shops fit in 1,000 with room for people's own searches.
- People's daily limit (`WOS_FIRECRAWL_MAPS_DAILY_SEARCHES`) counts only people's searches.

## Guardrails

- Off unless: the plan includes Scout, `lead_src_maps` is on, the autopilot is switched on with at least one search, the agents are not paused, and `WOS_FIRECRAWL_API_KEY` is set. `WOS_FIRECRAWL_API_KEY` is now forbidden on staging (staging-forbidden list).
- Saving the autopilot is manager only and audited. Every autopilot action is audited as the system actor `maps-autopilot`.
- It never contacts anyone. Contact details stay as provenance in notes; outreach still needs approval and permission.
- No migration: state lives in memory_records (`maps-autopilot`), like feature flags.

## Not done

- Scoring and ranking of autopilot leads (the Lead Engine's scoring runs on its own signals, not on these CRM leads yet).
- Outreach drafts for autopilot leads.
- Paging past the first 20 results of a search.
