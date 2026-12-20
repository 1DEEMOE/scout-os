# Independent review package — proposed migrations 0049–0055

**Status: SUBMITTED FOR INDEPENDENT REVIEW. This document is the author's own account. It is NOT independent acceptance, and nothing in it should be read as one.** No reviewer has accepted 0049–0055. Production remains NO-GO.

- Branch: `release/nodwright-staging-rc1` (staging branch only; never merged to `main`)
- Source commit: see "Exact commit" at the end (filled in at push time; the commit SHA reported to the owner is authoritative)
- Accepted baseline (unchanged): migrations 0001–0023, 0028, 0029. Accepted 0049 is **not** modified.

## 1. Dependency chain

`0049 (+bootstrap)` → `0050` → `0051 (+bootstrap)` → `0052` → `0053` → `0054` → `0055` (new corrective).
They need only tables from the accepted set (organizations, prospects, business_profiles, communication_permissions, intelligence_sources). Fresh build = 83 tables, 75 with forced RLS. Rollback order is the reverse: 0055, 0054, 0053, then 0052…0049.

## 2. What changed since the last submission (F-0052-1)

`identity_redact_subject` (0052) failed for any subject that had a `verified_match` decision. Root cause: the table CHECK `outcome <> 'verified_match' OR (selected_prospect_id IS NOT NULL AND selected_key_id IS NOT NULL)` forbids the NULLs that erasure must write.

Decision: **additive corrective migration 0055**, not an edit to 0052. Reasons: 0052 is the reviewed baseline and editing it would invalidate that review and rewrite history; 0055 is small, reversible and reviewable on its own.

0055 replaces the check (located by definition; aborts unless exactly one match) with a two-sided check:
- live rows (`redacted_at IS NULL`) keep the original rule exactly;
- redacted rows (`redacted_at IS NOT NULL`) must be fully scrubbed (selected ids NULL, `candidate_refs` and `ownership_context` empty, `opportunity_ref` NULL).

The constraint is not weakened for live data; a half-scrubbed redacted row is still rejected. 0055 down refuses if redacted verified_match rows exist, otherwise restores the original check. 0052 is byte-for-byte unchanged.

## 3. Privileged functions (33 SECURITY DEFINER, all owned by `wos_owner`)

Queried from the catalog of a fresh build:
comm_record_authenticated_evidence, contact_confirmation_audit_guard, contact_confirmation_confirm, contact_confirmation_issue, identity_candidate_opportunities, identity_candidates, identity_decisions_request_eval, identity_duplicate_candidates, identity_event_facts, identity_key_end, identity_key_register, identity_key_upsert, identity_lease_tenant, identity_redact_subject, identity_resolve_commit, identity_review_decide, intelligence_eval_claim, intelligence_eval_commit, intelligence_eval_finish, intelligence_eval_snapshot, intelligence_lease_tenant, intelligence_redact_subject, intelligence_request_eval, signal_count, signal_processing_claim, signal_processing_finish, signal_reconciliation_covers, signal_reconciliation_decide, signal_reconciliation_record, signal_reconciliation_uncovered_tenants, signal_register_form_event, signal_replay_claim, signal_resolve_endpoint.

Reviewer focus: the two erasure functions (`identity_redact_subject`, `intelligence_redact_subject`) and the lease/claim functions that set tenant context.

## 4. Restricted principals

`wos_signal_ingest`, `wos_signal_worker`, `wos_signal_reconciler` (NOLOGIN group roles, no BYPASSRLS); `app_user` (runtime, no BYPASSRLS); `wos_owner` (migrations and function owner, no BYPASSRLS). `wos_backup` is the only BYPASSRLS role and is used for backup only. Tests create real login roles (not `SET ROLE`) for ingest/worker/reconciler/no-access and run through them. The migrations refuse to adopt a role that already has inheriting members (observed live during rehearsal).

## 5. Properties to verify, and where they are tested

| Property | Mechanism | Tests |
|---|---|---|
| Tenant isolation / RLS | forced RLS on 75 tables; tenant GUC set only by lease functions | `p4-identity-sql`, `p5-security-closure`, isolation suites |
| Identity resolution | `identity_resolve_commit` (12 args), verified vs unverified keys | `p4-identity-sql`, `p5-identity-erasure` |
| Identity erasure | `identity_redact_subject` owner-only, audited, one-way, atomic | `p5-identity-erasure` (matrix, authorization, cross-tenant, atomicity, 0055 down/up) |
| Suppression integrity | per-channel suppression compare fixed in `finder-service`; suppressed contacts survive erasure | `p5-finder-service`, `p5-identity-erasure` |
| Replay protection | `signal_replay_claim` | `p3-*`, `p5-security-closure` |
| Evaluation ledger integrity | append-only ledgers; claim/commit/finish functions | `p5-evaluation-sql` |
| Append-only logs | `identity_redaction_log`, `lead_signal_events_purge_log` | `p5-identity-erasure` |
| Backup/restore | trusted PG17 client restore drill | see executed-tests section |

## 6. Known limitations (stated plainly)

1. **No independent acceptance exists for 0049–0055.**
2. Inbox intermittent test failure is **unresolved** (see `inbox-flake-evidence.md`). One failure was seen once in a full PG17 core run; it did not reproduce in 28/28 stressed runs. No security, concurrency or data-integrity defect has been identified.
3. Render web services probably cannot enforce inbound IP rules on the current plan (docs require Scale/Enterprise; plan not visible via API). Staging relies on an application-level gate instead.
4. Blueprint auto-sync behaviour on a dashboard-changed branch is not verified.
5. Merging this branch to `main` would make the relaxed-mode guard return 503 unless `WOS_ALLOW_PUBLIC_RELAXED_MODE=yes` or the gate is on. Not merged.
6. Hosted build under 512 MB memory is unverified.
7. Synthetic demonstration data is not genuine lead discovery.

## 7. Executed tests (this commit; results recorded honestly)

See `final-verification.md` for the run log and exact counts (PG16 full suite 2129 tests; PG17 phase 3-5 suites 84 tests; mutation phase 5 73/75 killed with 2 equivalent, phase 4 51/55 killed with the rest equivalent, none survived). Review findings F01-F05 are closed in the new section at the end of that file, with `erasure-retention.md` and `worker-capability-inventory.md` as the supporting analyses.
