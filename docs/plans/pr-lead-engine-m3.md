# PR (milestone 3): Territory Map + one-click campaigns

> No real PR was opened — no GitHub credentials in this environment. Paste into
> the PR when opening it. Branch suggestion: `lead-engine/m3-territory`.

## Summary

The "Demand Now" map: where to sell this week, computed from the business's own
signals and leads.

- **`computeTerritoryDemand`** — one cell per state/county;
  `demand = min(100, round(100 × pressure × season × fit))` where pressure is
  signal relevance×freshness, season is the pack's monthly multiplier (or 1
  when seasonality is off), and fit grows with lead density. Every factor is in
  the returned cell, so the UI explains the number.
- **Territory page** (`/orgs/[orgId]/scout/territory`) — dark ops-board style
  (ground `#0B1F17`, panels `#12291E`, ink `#F4FBF2`, lime `#B6F03C`), cells
  alpha-ramped by demand, counties labeled `Dallas County, TX`.
- **Campaigns** — select cells, name it, done. Per campaign: lead snapshot (≤20
  per cell), a **route list** for a windshield day, and a **mailer CSV** with
  the fixed allow-listed header
  `name,address,city,county,state,zip,score,stage,why_this_lead` (every field
  quoted; export audited `lead_engine.campaign.mailer`).
- API: `leadEngine.territoryDemand`, `campaigns`, `createCampaign`,
  `campaignDetail`, `campaignRoute`, `campaignMailerCsv`.

## Flags

`territory_map` (default OFF), requires `lead_engine`.

## Tests

`lead-engine-territory.test.ts` (7) — cell math, seasonality on/off, flag
required, campaign snapshot/route/mailer + audit, manager-only mutations,
unknown cell/campaign refused.

## Checklist

- [x] Flag-gated, default OFF
- [x] Campaign rows in proposed 0047 (RLS forced) — interim `memory_records`
- [x] Mailer CSV audited; no live sends anywhere in this slice
- [x] Named type sizes only (type-scale test green)
