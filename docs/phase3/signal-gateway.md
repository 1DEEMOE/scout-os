# Signal gateway architecture (S4–S14)

## Restricted principals [T: packages/db/test/proposed-0051-ingestion.test.ts, p3-*.test.ts, real logins]
| Principal | Login env | Can | Cannot |
|---|---|---|---|
| ordinary app (`app_user`) | DATABASE_URL | insert UNVERIFIED web_form events; read tenant-scoped signal/queue/counter rows; `signal_register_form_event`; `signal_reconciliation_covers` | write any registry; touch provenance/queue columns; read endpoint registry |
| authenticated event ingestion (`wos_signal_ingest`) | SIGNAL_INGEST_DATABASE_URL | resolve endpoint, claim replay id, insert events/provenance/pending state, count | read/enumerate endpoints, set status/attempts, update anything |
| event processing (`wos_signal_worker`) | SIGNAL_WORKER_DATABASE_URL | claim/finish leased work (token+expiry fenced) | insert events, read other tenants (RLS) |
| reconciliation (`wos_signal_reconciler`) | SIGNAL_RECONCILER_DATABASE_URL | record runs/decisions, resolve endpoint at a time, coverage | read events; send anything |
| communication dispatch | existing app gateway (Phase 2) | unchanged | — |
| migration owner (`wos_owner`) | DATABASE_URL_OWNER | DDL, endpoint activate/deactivate, erasure/purge under explicit settings | never used at runtime |
All NOLOGIN roles; each login is a member of exactly one; no PUBLIC execute; fixed search_path; RLS FORCE on every new table. A missing URL turns the capability OFF; nothing falls back to DATABASE_URL.

## Keys (S5)
Three separate master keyrings: `WOS_SIGNAL_KEYRING_CONTACT|REPLAY|ENDPOINT`, JSON `{"active":N,"keys":{"N":"<base64>=32+ bytes"}}`. Missing/malformed/reused material fails closed. Derivation adds purpose, tenant, channel/account scope (Phase 1 HKDF). Writes use the active version; lookups try every held version (active first). Rotation: add version, flip `active`, keep old until re-key. Webhook/relay keys are not loaded (unused). Production values must come from a secret store (OD-03); synthetic keys only in tests. No key or raw contact in logs/rows [T].

## Gateway (S6/S7) — six independent dimensions
Authenticity (library-verified signature) / tenant (endpoint registry; URL token only cross-checked) / contact (versioned HMAC candidate, never identity) / occurrence time (Twilio has none: server receipt, never fresh intent) / intent (inbound_message, unsubscribe: not requests; no content analysis) / authorization (not evaluated). Acknowledge only after durable acceptance. [T] valid, bad signature, missing token, wrong URL, wrong account, wrong destination, malformed, duplicate, conflicting duplicate, replay after event deletion, key rotation, cross-tenant, endpoint reassignment, STOP, atomic acceptance failure, route ordering (STOP before ingestion; 503 on failed acceptance; misconfigured fails closed).

## Time provenance (S8) [T]
Table `signal_event_provenance`: DB check ties `fresh_intent_eligible` to an authoritative provenance and a provider time; trigger requires provider time = event occurrence; append-only. Server receipt/unknown/untrusted can never be fresh. 0049 could not persist provenance, hence 0051.

## Endpoint ownership (S9) [T]
Owner-written intervals with generations; overlap refused across key versions; `signal_resolve_endpoint(provider, account, hmacs, at)` returns ok/unknown/inactive/ambiguous/no_owner_at_time. Time-less lookup = current owner only; historical/reconciliation events resolve at their authoritative time, never the new owner. Same provider account, different numbers independent. Concurrent activation: exactly one wins. Append-only, no TRUNCATE.

## Replay (S10) [T]
Ledger keyed (tenant, source, endpoint generation, HMAC id) independent of events (no FK): event deletion/erasure does not reopen replay; first_seen never refreshed; conflicting body counted; 8 concurrent duplicates -> exactly 1 new. Deletes only under `app.signal_replay_purge` (owner). **Retention is NOT finalized**: needs OD-06 owner/counsel approval; open questions: tombstone expiry vs provider replay window, subject erasure, tenant erasure (executor must set `app.signal_replay_purge` / `app.signal_endpoint_erasure`), key rotation (old-version ids remain matchable only while versions are held), endpoint reassignment (generation isolation). A replay never becomes fresh intent.

## Web forms (S11) [T]
Server-resolved tenant/channel, existing token+rate limit+size limit+honeypot preserved; every trust/tenant/time/score field rejected (not ignored); contact normalized and keyed; evidence = server submission id; UNVERIFIED, possible-intent at most, never verified fresh intent; atomic with the lead transaction; fails closed without keys. Flag `WOS_SIGNAL_FORMS=on`. Verified through the real `app_user`.

## Durable processing (S12) [T]
pending/leased/completed/parked; attempts; lease expiry; stable failure codes; immutable evaluation time; terminal states; token + unexpired-lease fenced completion (stale/expired/reassigned token refused); concurrent claims never overlap; rollback leaves lease until expiry; auto-park at 5 attempts. Core loop: handler errors -> transient retry with fixed code, lost lease counted not retried. No identity worker, no invented prospects.

## STOP/dispatch reconciliation (S13) [T, mocked provider]
Recovery barrier: a hold is released only when the database holds a COMPLETE run, recorded by the reconciler principal, covering the outage window, finished after it; global hold needs every tenant with an endpoint covered. With `WOS_REQUIRE_VERIFIED_HOLD_RELEASE=on` the caller-attested path is refused. The reconciler lists inbound STOPs, resolves ownership at the message time, records missing suppressions idempotently, refuses incomplete listings, treats unattributable messages as uncertain (run incomplete). Uncertain outbound deliveries get provider-evidence decisions; never auto-retried. Non-STOP inbound recovery is NOT performed (contact activity only) [U].
**Honest limits [B]:** the database enforces who records a run and time/consistency; it cannot prove the provider listing was complete or the reconciler honest (session_user + digest make a false run attributable). The recovery barrier makes recovery PROVABLE after the database returns; it does **not** make a STOP durable during a total DB outage when both pools share one PostgreSQL server (Phase 2 limitation unchanged). Independent durability needs a separate store/service (OD-16: recommended separate small ingestion service + its own database, est. +$7–$25/mo on Render starter tiers [A, verify pricing]). Until then affected automated production outreach stays disabled.

## Visibility (S14) [T]
`signalOpsSnapshot`: real counters (accepted/duplicate/conflict/verification/attribution failures), queue depth, parked reasons, oldest pending age, reconciliation lag, dispatch-hold state; stable codes only; tenant-scoped; reports `available:false` when the schema is absent. Unattributed counts are operator-only. No UI added (nothing decorative).
