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

## Review-6 additions
- **Role membership** is checked in both directions (roles the signal role belongs to, and roles that belong to it). Consequence: a deployment that attached login principals to `wos_signal_*` must revoke those memberships before re-applying over kept roles. The down script drops both roles; PostgreSQL removes their memberships with them (tested: no orphan rows, the member logins survive).
- **Purge-log column privileges** are revoked explicitly per column and grantee (PUBLIC, named roles, grant options via CASCADE), then table and column ACLs are verified owner-only. Evidence note: the previous SQL (table-level `REVOKE ALL` for every grantee found in either ACL) also removed a column-only grant in the PostgreSQL 16 test; the explicit column revoke is added for clarity and robustness, and the catalog assertions prove the result.
- **Purge is tenant-scoped.** The DELETE policy is `tenant_id = app_current_tenant()` and FORCE RLS applies to the owner. Ordinary purges delete only the tenant named by `app.tenant_id`; with no tenant set nothing is visible or deletable. Tested with a real non-superuser login assuming the non-superuser, non-BYPASSRLS table owner.
- **Tenant erasure is separate and reason-gated:** deleting the organization row (in that tenant's own context) cascades through the logging trigger (referential-integrity actions do not apply the owner's FORCE RLS). Reason `tenant_erasure` is accepted only for that cascade and the cascade accepts no other reason; a direct DELETE of events cannot use it. Intentionally privileged exception: the organization cascade itself.

| Reason | Meaning |
|---|---|
| retention_expiry | An event is deleted only when every event of its supersession chain has expired; the newest governs. Per tenant. |
| legal_hold_release | A hold ended: same eligibility as retention_expiry (only fully expired chains); nothing unexpired becomes deletable. Per tenant. |
| subject_erasure | The event and its whole chain (one lead's evidence) are erased regardless of expiry. Per tenant. |
| owner_correction | Same chain-as-a-unit deletion, for administrative correction. Per tenant. |
| tenant_erasure | Organization delete cascades every event of the tenant; each event is logged. |
Every deleted event is logged individually (same txid and reason; purged_by is the authenticated login, ran_as the role in effect).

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

## Review 7 — production-equivalent execution, trigger context, operational lifecycle

Status: **proposal only. 0049 has not been applied to any real database, merged or deployed. No ingestion exists.**

### Principals (verified in `proposed-0049-production.test.ts`, disposable database)
| Principal | Attributes | Role in the lifecycle |
|---|---|---|
| `wos_owner` (migration login, `DATABASE_URL_OWNER`) | LOGIN, NOSUPERUSER, NOCREATEROLE, NOCREATEDB, NOBYPASSRLS | Owns the database, schema objects and `app_current_tenant()`. Runs `0049_lead_signal_events.sql` / `.down.sql`. **Cannot create or drop roles.** |
| administrative principal (the user that ran `scripts/render-db-roles.sql`; CREATEROLE) | CREATEROLE | Runs `B001_bootstrap_roles_signal_ingest.sql` first, later provisions logins. Never runs the migration. |
| `wos_signal_ingest`, `wos_signal_worker` | NOLOGIN, all elevated attributes off, marker comment `created by migration 0049` | Created by the bootstrap. Privileges granted only by 0049. |
| ingestion login, worker login | LOGIN, member of exactly one signal role | Provisioned by the administrative principal **after** 0049. Never given to request handlers. |

### Order of operations
1. Admin: `B001_bootstrap_roles_signal_ingest.sql` (idempotent; refuses a pre-existing unmarked role).
2. Migration principal: `0049_lead_signal_events.sql`. Without step 1 it stops with *"run B001_bootstrap_roles_signal_ingest.sql as the administrative principal first"* and applies nothing.
3. Admin: `CREATE ROLE <login> LOGIN PASSWORD … IN ROLE wos_signal_ingest|wos_signal_worker` (one credential per service; never reuse `app_user`, `wos_owner` or each other).
4. Rollback: revoke memberships/drop logins → `0049_lead_signal_events.down.sql` as `wos_owner` (drops table and functions; keeps roles, with every privilege revoked, because it cannot drop them) → admin `B001_bootstrap_roles_signal_ingest.down.sql` (drops the roles, memberships go with them; logins survive).
5. Reapply: revoke deployed login memberships first (adoption refuses roles that members can inherit or `SET ROLE` to; an ADMIN-only membership, which PostgreSQL 16 gives a CREATEROLE creator, is tolerated), then run step 2 again; compatible roles and the kept purge log are adopted and foreign ACLs on them removed. Re-grant logins afterwards.
6. Credential revocation: `REVOKE <role> FROM <login>` (immediate for new sessions) and `ALTER ROLE <login> NOLOGIN`; terminate live sessions with `pg_terminate_backend`.
7. Requires PostgreSQL 16+ (explicit check in the migration).

### Deadlock retry
Chain locks (advisory) and row locks can interleave; PostgreSQL aborts one transaction with SQLSTATE `40P01` (or `40001`) and nothing from it is committed. Callers (ingestion, link worker, purge job) must retry the **whole transaction**, bounded (e.g. 3–5 attempts) with jittered backoff.

### Trigger context: what is and is not guaranteed
`pg_trigger_depth()` is **not authentication of the initiating trigger**. It only says a delete happens inside another trigger. A nested delete is accepted only if (a) the transaction-bound marker `app.signal_chain_expansion` equals `txid_current()` (set by this migration's own AFTER trigger), or (b) reason `tenant_erasure`, `app.tenant_id` equals the event's tenant, and the organization row is already gone. A direct delete with `tenant_erasure`, an unrelated trigger's side-effect delete, a stale or wrong-txid marker, or a wrong reason on an organization cascade are all refused (tests: trigger-context test).

| Guarantee | Application principals (`app_user`, ingest, worker logins) | Trusted admin principals (`wos_owner`, superuser) |
|---|---|---|
| No DELETE/UPDATE-beyond-grant, no purge-log access | Enforced by privileges (tested for all three) | Not applicable |
| Purge reason cannot be mislabeled by accident or via other triggers | n/a (no DELETE) | Enforced by the checks above |
| Purge log records authenticated `session_user` | n/a | Enforced; `current_user` also logged |
| Cannot forge the chain-expansion marker | Cannot (no DELETE, cannot `SET ROLE wos_owner`) | **Can**: a principal running SQL as the owner can set the marker to a guessed `txid_current()` in its own transaction. Accepted: the owner is trusted and the log still records who did it. Not claimed otherwise. |
| Tenant isolation | FORCE RLS | FORCE RLS applies to the owner; superuser bypasses it by design |

### Failed chain expansion
A failure while expanding a chain rolls back the whole statement: all members remain, no purge-log rows are written, the marker is transaction-local and not left behind, and the next purge works (tested with an injected failure).
