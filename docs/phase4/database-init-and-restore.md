# Empty-database initialization and PostgreSQL 17 backup/restore (Track B, S16–S17)

All evidence below is from **disposable local clusters** (PostgreSQL 17.12 server binaries from the embedded-postgres npm package; PostgreSQL 17.11 client tools from the PyPI `postgresql-binaries` wheel). Nothing was run against Render or any real database. **No production recovery claim is made.** Provenance caveat [U]: the 17.11 client tools are a third-party binary distribution whose checksum was not independently verified; the owner should perform the drill with the vendor-supported `pg_dump`/`pg_restore` 17 on the real plan.

## 1. Empty-database initialization (S16) [T]
Brand-new empty cluster (only the `postgres` role), three separate sequences on separate databases:

| Sequence | What | Result |
|---|---|---|
| A | accepted migrations 0001–0029 (25 files) via the real runner `src/migrate.ts`, pg-boss schema created by the runner | 62 tables, 55 with FORCE RLS, 0 identity objects |
| C | A + proposed 0049, 0050, 0051 (+ their bootstrap role files) + **0052** | 78 tables, 70 FORCE RLS, 18 identity objects |
| B | all proposed migrations 0024–0052 in numeric order (an ordering test only: 0046 is an unrelated unreviewed proposal and is **not** recommended for application) | 106 tables, 96 FORCE RLS, 18 identity objects |

Script: `scripts/phase4-empty-db-init.sh <A|B|C> <db>` (refuses a non-local `ADMIN_URL`).

### Exact owner runbook (staging, in order; each step needs the owner's approval)
1. Create the empty database; create cluster roles from `scripts/setup-local-db.sql` equivalents with **owner-generated** passwords (wos_owner, app_user, wos_backup) and the signal roles via the bootstrap files `B001_bootstrap_roles_signal_ingest.sql`, `B002_bootstrap_roles_signal_reconciler.sql`.
2. Accepted migrations: `pnpm --filter @wos/db migrate` (the real runner; creates the pg-boss schema).
3. Proposed migrations in order **0049, 0050, 0051, 0052**, each as the owner with **`psql --single-transaction -v ON_ERROR_STOP=1 -f <file>`**.
   - *Finding:* applying without `--single-transaction` emitted `SET LOCAL` warnings (0049/0050) and is **not** the supported way; the proposed files rely on a surrounding transaction. The rehearsal script now enforces it.
4. Verify: table count (78 for A+0049–0052 sequence C), `scripts/phase4-fingerprint.sql` saved as the baseline, restricted-login checks.
5. Rollback of the proposed set: apply `.down.sql` files in reverse order (0052, 0051, 0050, 0049) — up/down/up is tested for 0052 on PG16.

## 2. PostgreSQL 17 → PostgreSQL 17 backup and restore (S17) [T]
Method: `pg_dump -Fc` (17.11) of the database `wos_p4_seq_b` run as the dedicated **BYPASSRLS `wos_backup` role** (important: every tenant table is FORCE RLS, so a dump by an ordinary role would silently omit rows), with synthetic rows seeded in organizations/sources/prospects/identity keys.

| Check | Result |
|---|---|
| Restore into a fresh database in the same cluster (roles already present) | no errors (`--exit-on-error`); fingerprint **identical** |
| Restore into a **second brand-new cluster without roles** | fails at the first owner statement (`role "wos_owner" does not exist`) — **expected: roles are cluster-level and are not in a database dump** |
| Same second cluster with only the cluster-level roles pre-created, then restore | no errors; fingerprint **identical** |
| Application compatibility on the restored DB (restricted `app_user`, RLS) | without tenant context: 0 rows; with tenant context: the seeded identity row; identity function callable |

Fingerprint (`scripts/phase4-fingerprint.sql`, 13 checks): tables, columns, constraints, indexes, policies, RLS flags, functions (md5 of definitions), function ACLs, table ACLs, column ACLs, triggers, extensions, row counts. Two documented normalizations: CHECK-constraint text is compared with redundant parentheses removed (PostgreSQL re-deparses them after a restore; semantics unchanged) and a NULL ACL is compared as the object's default ACL (pg_dump omits an owner-only ACL).

### Distinctions the owner must keep
- **Database-level backup (pg_dump)** ≠ **cluster roles/config**. Roles, passwords, `pg_hba`, parameters, extensions installed at cluster level, and replication slots are *not* restored by `pg_restore`; use the role bootstrap files + secret store (owner-managed) and, on Render, platform settings.
- Render's managed backups/point-in-time recovery are platform features whose behaviour on the owner's plan is **unproven here** [U] (plan details: Render pricing pages cite a 3-/7-day PITR window by tier; confirm for the owner's plan).
- pg-boss schema is part of the database dump; queue contents restored from a backup may redeliver leased work — leases expire and the Phase 3 fence prevents double commits [T].

### Limits [B]
No production restore was performed; no timing/size evidence for production data; third-party client binaries; extensions: only `plpgsql` is installed in the rehearsal database (if production adds extensions they must be added to the drill).
