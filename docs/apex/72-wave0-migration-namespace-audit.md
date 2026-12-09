# 72. Wave 0: migration namespace audit (nothing applied, nothing renumbered)

## Applied inventory (`packages/db/migrations`, same on `main` and Apex)
0001-0023, 0028, 0029. (0024-0027 and 0030-0031 are still proposals, so the applied sequence has gaps.) 25 files, 62 tables on a fresh database.

## Proposed inventory (`packages/db/proposed`, unapplied everywhere)
| Number(s) | Content | Present on |
|---|---|---|
| 0024-0027 | managed numbers, platform mail suppressions, others | main, Apex, rc1, ops/batch3 branches |
| 0030 | `ai_answer_checks_unmeasured` | main, Apex, rc1 |
| 0030 (second) | `audit_approval_fk_set_null` (PR #22 erasure) | `fix/erasure-findings` only |
| 0031, 0040-0048 | various reviewed-pending proposals (incl. 0048 custom packs) | main, Apex, rc1 |
| 0049 | `lead_signal_events` + `0049_bootstrap_roles` helper | Apex, rc1 |
| 0050 | `communication_ledger` | Apex, rc1 |
| 0051 | `signal_ingestion_foundation` + `0051_bootstrap_roles` helper | Apex, rc1 |
| 0052-0055 | identity resolution, intelligence evaluation, contact confirmation, erasure verified decisions | Apex, rc1 |
| 0056-0059 | discovery persistence, budget, continuous, autopilot | **Apex only** |
| 0050-0053 (second set) | `ai_receptionist`, `unified_inbox`, `crew_pwa`, `integration_scaffold` | `cursor/batch3-front-office-0f8a` (PR #16) only |

## Collision report
1. **0030 x2:** `ai_answer_checks_unmeasured` (main) vs `audit_approval_fk_set_null` (PR #22). Both unreviewed; PR #22 must take a different number or the first must move.
2. **0050-0053 x2:** Apex communication ledger / signal ingestion / identity / intelligence evaluation vs batch-3 front office (receptionist, inbox, crew, integrations). Hard collision on four numbers if both are adopted.
3. **0049 and 0051 each have two `.sql` files** by design: a bootstrap-roles helper (run once by an admin principal before the migration) shares the migration's number. This is non-unique naming, not a bug, but tooling that sorts by number prefix must treat the helper as a separate step. Document the pair rule before adoption.
4. **0056-0059** exist only on Apex; no other branch claims them.

## Dependency graph (what must precede what)
0049 (+bootstrap) -> 0050 -> 0051 (+bootstrap) -> 0052 -> 0053 -> 0054 -> 0055 -> 0056 -> 0057 -> 0058 -> 0059.
Discovery-dependent features (Autopilot, Results, Radar import, Lead intelligence, Revenue Intelligence attribution) need 0056-0059, which in turn assume the signal/identity chain 0049-0055 is adopted first. 0024-0031/0040-0048 are independent of this chain except where table names overlap (not exhaustively checked).

## Compatibility assessment
- Accepted-only staging (0001-0029) works for Command Center, onboarding, CRM, quotes/jobs/invoices, scheduling (doc 69).
- Apex's own tests and the staged rehearsal pass on accepted-only; the 0049+ chain was reported verified in doc 02 (2,129 tests on PG16; 84 DB tests on PG17.12); I did not re-run it in this wave.

## Recommended adoption sequence (for owner review; none executed)
1. Resolve collisions first: renumber PR #22's 0030 and decide batch-3's 0050-0053 range (D2). Do not renumber previously reviewed files silently.
2. Adopt 0049-0055 as one reviewed group (signals/identity/evaluation), with the bootstrap-helper rule.
3. Adopt 0056-0059 only after step 2, then enable discovery storage.
4. Re-run the full rollback test script per migration.

## Rollback implications
Every Apex proposal ships a `.down.sql`. 0049-0055 create roles and RLS-forced tables, so rollback after real data would drop first-party signal and identity records; take a backup before each adoption step. Role removal is an admin-principal action.
