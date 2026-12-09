# 0049 — accepted baseline and deployment preflight

Status: **proposal only.** Nothing here applies 0049, merges #26, deploys, or starts ingestion. Final decisions rest with Dee and the independent reviewer.

## A. Accepted baseline (preserve; do not redesign without evidence of a material defect)
- Commit `5c064d8` (parent `4640787`), branch `feat/first-party-intent`, PR #26. Reviewer verdict: engineering accepted at review level; production deployment NO-GO until the gates below pass; the reviewer ran no tests and inspected only the submission.
- Reported verification (local PostgreSQL 16.15, disposable databases): db suite 24 files / 122 tests; 7/7 mutations killed (M3 initially survived, fixed with a targeted test); concurrency/chainlock/purge-boundary/production repeated 3x; 0 scratch databases or test roles left.
- Guarantees to preserve: source/kind/verification matrix; per-integration idempotency; FORCE RLS; role validation in both directions; explicit column ACL revoke; hostile default privileges neutralised; purge-log adoption/ACL cleanup; chains retained and purged as a unit; chain advisory locks; tenant-scoped purge; reason-gated, tenant-context-checked, org-row-deleted tenant erasure; txid-bound expansion marker; admin bootstrap separated from the migration principal.
- Documented trust boundaries (not defects): the table owner and superusers can deliberately bypass the checks (marker forgeable by guessing `txid_current()`); `session_user` is always logged. `pg_trigger_depth()` is context, not authentication. `lead_signal_text_clean` is best-effort.

## B. Deployment preflight (read-only) — verified vs assumed
Run `scripts/preflight-0049.sql` (new; single `BEGIN READ ONLY` transaction, SELECT-only) against the target as the administrative principal, **before** (expect N/A rows for 0049 objects) and **after** the bootstrap/migration in a staging clone. FAIL rows are release blockers; REVIEW rows need a named human to confirm.

| Item | Check | Status |
|---|---|---|
| Render PostgreSQL version | row 10 (>= 16) | **Pending** (local 16.15 only) |
| Admin principal can CREATE ROLE | row 20 | **Pending**; `scripts/render-db-roles.sql` is still marked UNVERIFIED on Render |
| Migration principal not super/createrole/bypassrls; owns DB, schema objects, `app_current_tenant()` | rows 21-25 | Verified locally; **Pending** on Render |
| Who holds ADMIN OPTION on the signal roles | row 31 | **Pending** (reviewer P0). A member with ADMIN OPTION can grant itself the role even with INHERIT and SET off; 0049 deliberately tolerates the bootstrap principal's admin-only membership, so the identities must be named and accepted |
| Deployed ingestion/worker logins: one per role, none shared with app_user/migration | rows 32-34 | Pending |
| Effective function execute / SECURITY DEFINER / search_path | rows 50-52 | Locally: no SECURITY DEFINER in `public`; all seven 0049 functions owner `wos_owner`, search_path pinned. A NULL `proacl` means default PUBLIC execute (the check reports it explicitly): trigger functions cannot be invoked directly, the two helpers are pure IMMUTABLE. **Pending** on Render, and any non-0049 SECURITY DEFINER function is listed for review |
| Effective table/column privileges, FORCE RLS, triggers, policy | rows 40-45, 60 | Verified locally; Pending on Render |
| Default privileges touching app roles/PUBLIC | row 27 | Local dev DB shows `wos_owner r {app_user=arwd}` (REVIEW); 0049 revokes explicitly and this is tested |
| Roles that can bypass RLS | row 26 | Pending: list who can read every tenant |
| Scratch/test leftovers | row 70 | OK locally between runs |

### Sequence (when authorized; nothing here is authorization)
1. Fresh backup + restore test of the target (assumption: Render PITR/backup availability is **unverified**). Record backup id.
2. Run preflight (before). 3. Staging clone: bootstrap (admin) → `0049` (migration principal) → preflight (after) → exercise rollback. 4. Production: same order, in a maintenance window. 5. Provision ingestion/worker logins after 0049, one credential per service, stored as separate Render secrets. 6. Preflight (after) again; archive output.
Rollback: revoke logins → `0049_lead_signal_events.down.sql` (migration principal) → `B001_bootstrap_roles_signal_ingest.down.sql` (admin). The purge log table is intentionally kept. Retry whole transactions on 40P01/40001.

### Scratch-test cleanup safety (reviewer P1) — done
Sweeper now matches exact names (`^wos_scratch_0049_[0-9a-f]{8}$`, `^t0049_[a-z_]+$`, marker-checked `wos_signal_*`), drops a scratch DB only if older than 15 min, drops roles only when no scratch DB remains, and the production test serialises on a cluster advisory lock. Tests must never run against a hosted/shared cluster: they require superuser and clone `wos_test`. Residual risk: concurrent runs of the *other* disposable tests (purgeboundary, chainlock) are not serialised; the suite runs with `--no-file-parallelism`.
