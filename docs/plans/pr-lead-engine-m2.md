# PR (milestone 2): Signal adapters + pest/solar/telecom/HVAC packs

> No real PR was opened — no GitHub credentials in this environment. Paste into
> the PR when opening it. Branch suggestion: `lead-engine/m2-sources`.

## Summary

Four new signal sources and four new packs. Every adapter ships behind its own
flag (default OFF), uses free/public data only, and **stays disabled with a
documented env var** when it needs an operator-supplied feed URL.

- **permits** (`lead_src_permits`) — county/city permit feed via
  `WOS_PERMITS_FEED_URL`; refs are `permit:` + sha256(permitId|address|issuedAt),
  so re-syncs are free no-ops.
- **pest** (`lead_src_pest`) — built-in seasonal pest-pressure model (no
  network); monthly refs `pest:YYYY-MM:STATE`.
- **solar** (`lead_src_solar`) — solar-fit feed via `WOS_SOLAR_DATA_URL`.
- **broadband** (`lead_src_broadband`) — broadband-gap feed via
  `WOS_BROADBAND_DATA_URL`.
- **reactivation** (`lead_src_reactivation`) — builds real signals from the
  business's own dormant (disqualified) opportunities, grouped by state/county,
  monthly refs; no network, no external data.

All operator fetches go through `fetchOperatorUrl` (SSRF: https only, no
credentials, no private/loopback hosts, redirect re-checks) and are refused in
`WOS_MOCK_MODE=1` without a test override.

New packs: **pest control**, **solar**, **telecom/broadband**, **HVAC** — full
signal kinds, season curves, qualification questions, stages, SMS templates,
and plain-language limitations.

## SQL

`0047_lead_engine_sources.sql` (+ `.down.sql`, rollback isolation test):
`lead_engine_configs`, `lead_engine_usage` (month CHECK `YYYY-MM`),
`lead_campaigns` — RLS forced, tenant policies, grants, no DELETE. Not applied.

## Tests

`lead-engine-sources.test.ts` (16) — registry, flag gates, every normalizer,
SSRF guard, mock-mode refusal, sync-trim at cap.

## Checklist

- [x] One flag per adapter, all default OFF
- [x] No paid APIs; key/URL-required adapters disabled until configured
- [x] SSRF-checked fetches; no fetches in mock mode
- [x] Dedupe-safe external refs
