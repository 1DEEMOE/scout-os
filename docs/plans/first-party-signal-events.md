# First-party signal events (proposed migration 0049) — design notes

Status: PROPOSAL ONLY. Not applied to any real database. Not approved.

## Roles and privilege audit
| Role | Can do | Cannot do |
|---|---|---|
| `app_user` | INSERT unverified, unlinked `web_form` events (RLS + column grants) | UPDATE, DELETE, set received_at, verification, prospect link, supersession, retention, processing columns |
| `wos_signal_ingest` | INSERT only (incl. verification, prospect link, supersession) | UPDATE, DELETE |
| `wos_signal_worker` | UPDATE `processing_status, processing_error, prospect_id, prospect_link_basis`; SELECT `opportunities(tenant_id, prospect_id, explanation)` | stamp its own timestamps (trigger does), edit evidence, delete |
| table owner | purge (DELETE) only with `app.signal_purge_reason` in fixed list; all purges logged | silent purge; TRUNCATE (blocked) |
The test `proposed-0049-contracts` audits exact grants via pg_attribute/relacl/proacl.

## Purge actor model
`app.signal_purge_actor` (user-settable) is NOT identity and is not trusted. The log records the authenticated DB principal (`session_user`, `current_user`), client address, backend pid, txid. "DB principal" = who connected; "initiating actor" (human/service request) must be recorded by the erasure executor in its own audit trail, keyed by txid. The purge reason is asserted, not authenticated.

## HMAC rotation
`contact_key_hmac` + `contact_key_version`. Rotate by adding a new version; lookups try all active versions; retire an old version only after the retention window of rows using it has passed or rows are re-keyed by the owner. Keys never live in the DB.

## Evaluation record assessment
No existing evaluation ledger. `opportunities.explanation.intelligence` is overwritten per evaluation. Interim guard: a worker may mark an event `processed` only if the linked opportunity's `evaluatedAt >= received_at`. Recommended follow-on (separate migration, not in 0049): append-only `lead_intelligence_evaluations` (evaluation id, tenant, prospect, timestamp, scoring contract version, processed-event watermark, result reference).

## Remaining limitations
- Role separation needs separate deployment credentials per role; unproven until deployment verification.
- Owner can disable triggers (needs owner credential + DDL audit).
- DB cannot verify contact-match or scoring correctness, only that an evaluation timestamp exists.
- Free-text summaries are pattern-filtered only; ingestion must build summaries from templates and evidence_ref must be opaque.
- Chain-race detection test is probabilistic.
- Passing tests are not production readiness.
