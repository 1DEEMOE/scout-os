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

## Review-5 additions
- **Roles:** a role comment is only a claim. An existing marked role is adopted only if it is NOLOGIN/NOSUPERUSER/NOCREATEDB/NOCREATEROLE/NOREPLICATION/NOBYPASSRLS, has no per-role settings and is a member of no other role. Validated for fresh and adopted roles. Not checked: objects the role owns or grants it holds on other tables (it is created empty; deployment audit should confirm).
- **Purge log adoption:** shape/owner/constraint plus: plain table, no inheritance, no policies, no rules, row security off, no foreign triggers (all refused). Policy for grants: every table/column privilege held by anyone but the owner (PUBLIC included) is REVOKEd with CASCADE, then verified. Same verification runs for a freshly created table (covers hostile default privileges).
- **Chain retention/erasure:** a chain is retained and purged as a unit. retention_expiry skips an expired event until every event of its chain has expired (newest governs). Any other reason deletes the whole chain in the same transaction; each event gets its own purge-log row (same txid and reason). Tenant erasure cascades through the same logging trigger. The supersedes FK is DEFERRABLE INITIALLY DEFERRED so the unit can go in any order; insert_check still validates the target immediately. Consequence: subject erasure of one event erases its whole chain (intended: the chain is that lead's evidence). The purge executor under FORCE RLS must set `app.tenant_id` per tenant (the owner is not exempt).
- **Chain concurrency:** every writer of a chain (late link, supersession insert, purge) takes `pg_advisory_xact_lock` keyed on tenant + the chain's oldest event, then reads chain state. Link-vs-insert, insert-vs-link, link-vs-link and purge-vs-insert are proven with controlled two-transaction interleavings. Two writers already holding different chain rows can still deadlock; PostgreSQL aborts one (40P01) and nothing partial commits. The advisory key space is database-wide: a role able to call `pg_advisory_xact_lock` can stall a chain (no app role has SQL access beyond the grants above).
- **consent_context** is descriptive metadata, never authorization to contact. **lead_signal_text_clean** is a backstop, not PII detection; ingestion uses templates and opaque refs.
- The durable evaluation ledger stays a separate follow-on proposal.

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
