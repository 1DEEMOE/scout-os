# Consolidated migration release package and runbook (S30)

**Nothing here has been applied to any real database. 0049–0054 are proposals pending independent acceptance.** 0049 is the accepted baseline text and is unchanged by Phase 5.

## Order and rollback
| Apply | File | Runs as | Rollback (reverse order) |
|---|---|---|---|
| 1 | `B001_bootstrap_roles_signal_ingest.sql` | cluster admin | `B001_bootstrap_roles_signal_ingest.down.sql` (last) |
| 2 | `0049_lead_signal_events.sql` | wos_owner | `0049_lead_signal_events.down.sql` |
| 3 | `0050_communication_ledger.sql` | wos_owner | `0050_*.down.sql` |
| 4 | `B002_bootstrap_roles_signal_reconciler.sql` | cluster admin | `B002_bootstrap_roles_signal_reconciler.down.sql` |
| 5 | `0051_signal_ingestion_foundation.sql` | wos_owner | `0051_signal_*.down.sql` |
| 6 | `0052_identity_resolution.sql` | wos_owner | `0052_*.down.sql` |
| 7 | `0053_intelligence_evaluation.sql` | wos_owner | `0053_*.down.sql` |
| 8 | `0054_contact_confirmation.sql` | wos_owner | `0054_*.down.sql` (first) |
`0046` is separate, unreviewed and not part of this package.

Always `psql -v ON_ERROR_STOP=1 --single-transaction -f <file>`. Roll back in exact reverse order. A down script that would destroy evidence tables refuses when they hold rows unless the documented override is used (see each `.down.sql` header). [V]

## Preconditions for the owner (not executed by me)
1. A verified, restorable backup (see `trusted-backup-restore.md`) taken immediately before.
2. `scripts/preflight-0049.sql` clean.
3. Independent acceptance of each file (D1 in `decision-register.md`).
4. Maintenance window; the app keeps working because every proposed object is additive and Phase 5 code returns `{ready:false}` when 0053 is absent. [T]

## Rehearsals executed (disposable servers only) [T]
Script: `scripts/phase5-release-rehearsal.sh <fresh|upgrade|updownup> wos_p4_<name>` (refuses non-local hosts).
| Rehearsal | Server | Result |
|---|---|---|
| fresh: accepted + 0049..0054 | PG17.12 (embedded build, distro psql 16 client) | OK, 83 tables, 75 RLS-forced |
| upgrade: accepted + 0049..0052 + 1 synthetic row, then 0053, 0054 | PG17.12 | OK, row preserved; fingerprint equals fresh except `row_counts` (expected: the extra row) |
| up/down/up of 0053+0054 | PG17.12 | OK; fingerprint identical to fresh (all 13 checks) |
| per-migration SQL suites (13 for 0053, 6 for 0054) | PG16 | pass |
Honest limit: the PG17 rehearsal used a PG16 client and the embedded PG17 server; a trusted PG17 client was not obtained (see backup doc). [U]

## Verification after an owner-run apply
`select count(*) from pg_class where relforcerowsecurity` must equal the rehearsal number for the same sequence (75 for 0049..0054 on the accepted base); run `scripts/phase4-fingerprint.sql` on a restored copy and diff.

## 0055 addendum (2026-12-06)
Chain is now 0049 -> 0050 -> 0051 -> 0052 -> 0053 -> 0054 -> 0055. Rollback order: 0055, 0054, 0053, 0052, 0051, 0050, 0049 (`packages/db/proposed/*.down.sql`). Rehearsal on a fresh PG17.12 cluster: fresh OK (83 tables, 75 RLS-forced); upgrade OK (fingerprint equals fresh except `row_counts`, expected); up/down/up OK (fingerprint identical to fresh, 13 checks). Still the author's rehearsal, not independent acceptance.
