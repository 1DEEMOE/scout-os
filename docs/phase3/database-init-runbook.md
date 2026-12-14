# Database initialization runbook (S16) — owner-operated; nothing here was run against Render

State [V, read-only via Render API]: `nodwright-db` PostgreSQL **17**, plan `0.1c-256mb`, 1 GB disk, no HA, no read replica, no pool, ipAllowList `0.0.0.0/0` [B], database has no tables.

## Evidence on PostgreSQL 17.12 (same minor as Render) [T, disposable local instance]
- Fresh database + all 25 files in `packages/db/migrations` + pg-boss queue setup: "migrations up to date (25 files)", 62 public tables (identical to the PG16 test database).
- Proposed 0049/0050/0051 and every Phase 3 test: 55/55 on PG17.12 and on PG16. One PG16-specific test expectation was fixed: PG17 adds the MAINTAIN privilege letter `m` to owner ACLs (`arwdDxtm`).
- Extensions needed: whatever the migrations create (they ran as `wos_owner` without superuser) [T]. Render's managed superuser limitations on `CREATE EXTENSION` for non-trusted extensions are [U]: list `grep -rn "CREATE EXTENSION" packages/db/migrations` in preflight.

## Sequence (each step needs an owner decision to execute)
1. Backup/snapshot of the empty database (proves the procedure) — see backup-restore.md.
2. Roles (admin credential, once): create `wos_owner` (migration owner, no BYPASSRLS), `app_user`; run `B001_bootstrap_roles_signal_ingest.sql`, then `B002_bootstrap_roles_signal_reconciler.sql` (only after 0049 and its migration, because 0049 refuses roles that already have members). [Render note U: Render gives one database user; separate roles require CREATEROLE rights — verify before purchase decisions.]
3. `DATABASE_URL_OWNER=<owner url> pnpm --filter @wos/db migrate`.
4. Proposed migrations ONLY after independent SQL review (0049 pending; 0050 proposed; 0051 proposed): apply in order 0049 → 0050 → 0051; never 0046 (HOLD).
5. Create login principals and join each to exactly ONE NOLOGIN role (after the migrations): ingest, worker, reconciler.
6. Preflight (read-only): server version 17.x; `SELECT rolname, rolbypassrls, rolsuper`; no stray members of `wos_signal_*`; `to_regclass` for expected tables; `app_user` cannot UPDATE registries.
7. Post-migration checks: re-run the Phase 3 DB suite against a restored copy (never production) with the same SQL; confirm counters/queue empty; `signal_endpoint_activate` for real numbers only by the owner, after OD approval.
8. Rollback: 0051 `.down.sql` then 0051 bootstrap `.down.sql` (drops the marked role only); 0049/0050 have their own down files; restore from step-1 backup if data was written.
9. Startup dependencies: web/worker need DATABASE_URL; ingestion additionally needs SIGNAL_INGEST_DATABASE_URL and three keyrings; absent -> capability off (flag unset) or 503 (flag on).
Do not apply any SQL to Render until the owner authorizes each step.
