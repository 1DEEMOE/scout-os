# 89 — Migration dependency review

Applied on main and branch (identical): 0001–0023, 0028, 0029 (61 public tables). Nothing in `packages/db/proposed` has been applied anywhere persistent.

## Method
(1) Static scan: tables created vs. referenced (FK, ALTER, INDEX, TRIGGER, POLICY) per file, in numeric order. (2) Disposable database `wos_conva` (local scratch, not any hosted DB): applied set then every proposed file in numeric order with `ON_ERROR_STOP`.

## Results
- No forward dependencies; every referenced table exists by the time its file runs (two scanner hits, "to"/"on", are comment text). 0027, 0043, 0046, 0056 external dependencies resolve against the applied set.
- Ordered apply: clean, 132 tables after all files — **provided the role-bootstrap files run first in position** (0049/0051 bootstrap_roles create `wos_signal_*` roles that 0051_signal_ingestion_foundation and 0054 grant to; without them: `role "wos_signal_reconciler" does not exist`). Bootstrap needs an owner-level operator step, not the app role.
- **Numbering collisions**: two files numbered 0049 (`bootstrap_roles`, `lead_signal_events`) and two numbered 0051 (`bootstrap_roles`, `signal_ingestion_foundation`). The runner must order them explicitly or they must be renumbered before any apply. Decision needed from owner/migration runner design; not changed here.
- RLS: 9 of 132 tables have RLS disabled: auth_verifications, users, auth_sessions, auth_accounts, webhook_events, rate_limits, platform_mail_suppressions, platform_mail_soft_bounces, lead_signal_events_purge_log. The first six are platform/auth tables (expected, existing); the last three need an explicit review of why they are global before apply. Flagged, not asserted safe.
- Gaps in numbering (0030–0039) are partially filled; applied 0028/0029 sit before proposed 0024–0027 numerically. Order of application is therefore NOT purely numeric across applied vs proposed; the applied set must stay first.

## Proposed apply order (for a later, separately authorized step)
applied 0001–0023,0028,0029 → 0024–0027 → 0030,0031 → 0040–0048 → bootstrap roles (operator) → 0049_lead_signal_events → 0050 → 0051_signal_ingestion → 0052–0060, with 0060 (`demand_suppressions`) revisited per doc 92 before any apply.
Down migrations exist for all but 0030. Preservation proof for removing/projecting redundant suppression storage is required first (doc 92).

## Isolation lesson (recorded because it invalidated one regression run)
The bootstrap files create **cluster-level roles** (`wos_signal_ingest`, `wos_signal_worker`, `wos_signal_reconciler`). My first disposable apply ran against the shared scratch cluster; dropping the scratch database did not remove those roles, and 160 DB tests asserting "no leaked roles" then failed. The roles were removed and the regression re-run. Future migration rehearsals must use a separate disposable cluster (or drop the roles in teardown); the role-leak tests did their job.
