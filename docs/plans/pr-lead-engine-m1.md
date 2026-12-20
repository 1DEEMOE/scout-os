# PR (milestone 1): Lead Engine core — packs, sources, scoring, provenance

> No real PR was opened — this environment has no GitHub credentials. Paste this
> body into the PR when opening it. Branch suggestion: `lead-engine/m1-core`.

## Summary

Turns the storm-only Lead Finder into a universal Lead Engine core:

- **Industry Pack schema** with module-load validation; built-in **roofing**,
  **auto glass**, and **generic local-services** packs.
- **`SignalSource` interface** + registry; the existing NWS/SPC storm sync is
  ported to a `storms` engine source without changing its behavior.
- **`ingestEngineSignals`** — tenant-safe ingest, `external_ref` dedupe, audits
  `lead_engine.source.sync`.
- **`scoreEngineMatch`** — pack relevance + freshness + geographic fit +
  reliability + engagement; stores `scoreBreakdown` and a human **"Why this
  lead?"** explanation on every opportunity.
- **Engine config** in `memory_records` (`lead-engine:config`), pack + enabled
  sources + seasonality switch.
- **`runEngineScan` / `runEngineScanTx`** — brake order: plan cap
  (`takeEngineAllowance "leads"`) → quota → profile-gate; re-opens disqualified
  opportunities on reactivation signals; refuses while agents are paused
  (CONFLICT).

## Flags

`lead_engine` (default OFF). Nothing runs without it; `requireFlag` error copy
tells the operator where to turn it on.

## SQL

`packages/db/proposed/0046_lead_engine_packs.sql` (+ `.down.sql`) — widens
kind/vertical CHECKs. **Not applied**; Darian reviews all SQL.

## Tests

`packages/core/test/lead-engine.test.ts` (14) — pack validation, scan scoring,
provenance text, pause enforcement, reactivation, config round-trip.
Proposed-0046 isolation test rolls back in a transaction.

## Checklist

- [x] Flag-gated, default OFF
- [x] No secrets, no PII in logs
- [x] Proposed SQL only, with rollback test
- [x] Existing SPC storm flow regression-covered
- [x] Global pause switch stops the engine
