# ADR: Business map search through Firecrawl

Status: merged (#35). Date: 2026-12-26. **Superseded in part:** map listings are now gated by the source registry (`firecrawl_maps`, `needs_policy_review`) and the search runs through the shared listing-provider layer; see docs/plans/acquisition-audit-2026-12-26.md. The "Risks the owner accepted" section below no longer applies.

## Context

Dee wants Nodwright to find local businesses by type and place ("auto body shop Smyrna GA") the way the Firecrawl connector does in Claude. Firecrawl exposes this as an Alexandria provider (`firecrawl-maps`, capability `businesses/search`) over its REST API: `POST https://api.firecrawl.dev/v2/scrape` with an `alexandria` body. Listed price 10 credits per search (observed 2026-12-26).

The listings are map listings (they carry Google Maps place ids). Firecrawl does not state a license for them. Nodwright's discovery pipeline only stores places with a known license (Overture), so this does not go through that pipeline.

## Decision

`packages/core/src/demand/maps-search.ts`, on the Find customers page (`scout/find`):

1. Staff search by business type and place. The server calls Firecrawl, normalizes the listings (untrusted text cleaned, closed businesses dropped, non-web links refused) and keeps them server-side for 24 hours.
2. Staff pick listings and click "Save as lead". The server reads the listing from its own copy, asks the suppression authority (fails closed), and creates a customer and a lead deal in the existing CRM, once. The timeline note records where it came from, when, and that the license is unknown.

No migration is needed: it uses contacts, deals, memory_records and audit_events, which are live.

## Guardrails

- Off by default: workspace flag `lead_src_maps` and operator env `WOS_FIRECRAWL_API_KEY`. The key never reaches the browser, the audit log or the logs.
- Staff only (owner, admin, member). Each search is audited (Tier 1) and capped per workspace per UTC day: `WOS_FIRECRAWL_MAPS_DAILY_SEARCHES`, default 3, sized to the free plan's 1,000 credits a month. A failed search does not count.
- Only the search text and area are sent to Firecrawl.
- The listing phone is kept as provenance on the timeline, not as a contact channel. Nothing is contacted. Outreach rules (permission, do-not-contact) are unchanged.
- Firecrawl errors are typed: bad key, out of credits, paid plan required, rate limited, not found. A provider-terms requirement shows the link; Nodwright never accepts terms.

## Risks the owner accepted

- Map listing data rights are unknown and may conflict with the map platform's terms. Darian chose to proceed on 2026-12-26. Revisit before public launch.
- Listings can be stale or wrong. The UI says so.

## Not done

- No automatic or scheduled searches. A person runs each one.
- No paging past the first 20 results.
- The daily cap is per workspace; the Firecrawl plan is shared across workspaces, so the plan's own limit is the final stop.
