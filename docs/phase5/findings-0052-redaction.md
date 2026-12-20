# Finding F-0052-1: identity erasure fails for subjects with a verified match (proposed 0052)

Status: OPEN, for the independent reviewer. 0052 was NOT modified. Found 2026-12-06 while testing demo-data removal. Reproducible.

## What happens
`identity_redact_subject(tenant, prospect, reason)` sets `selected_prospect_id = NULL` (and `selected_key_id = NULL`) on the subject's `identity_resolution_decisions` rows but leaves `outcome = 'verified_match'`.
The table check `CHECK (outcome <> 'verified_match' OR (selected_prospect_id IS NOT NULL AND selected_key_id IS NOT NULL))` then rejects the UPDATE:

    ERROR: new row for relation "identity_resolution_decisions" violates check constraint "identity_resolution_decisions_check"

## Impact
- Erasure FAILS CLOSED (nothing is half-erased; the transaction aborts). A subject who has any `verified_match` decision cannot be erased through the audited path.
- That is a privacy-rights gap for production (a data-subject erasure request would error). It does not affect staging with synthetic data.
- `intelligence_redact_subject` is not affected.
- Existing tests miss it: `p4-identity-sql.test.ts` (around lines 200, 248, 352) erase a subject whose decisions are not `verified_match`.
- Not a security hole (no data leaks, no guard weakened). It is an availability defect of a privacy function.

## Reproduction (local, disposable DB, rolled back)
Seed a prospect with a confirmed contact key and a verified, provider-timed event, let the identity worker resolve it (outcome `verified_match`, evidence_class `verified`), then as the table owner: `SELECT identity_redact_subject(<tenant>, <prospect>, 'x')`. Result: the error above. A prospect with no verified decision redacts fine (returns 0 rows or n).

## Proposed fix (for the reviewer to accept, change or reject; needs a new regression test)
Relax only the one check, for redacted rows, keeping every other constraint:

    ALTER TABLE identity_resolution_decisions DROP CONSTRAINT identity_resolution_decisions_check;
    ALTER TABLE identity_resolution_decisions ADD CONSTRAINT identity_resolution_decisions_verified_ref_check
      CHECK (redacted_at IS NOT NULL OR outcome <> 'verified_match' OR (selected_prospect_id IS NOT NULL AND selected_key_id IS NOT NULL));

(In the real fix this belongs inside the 0052 CREATE TABLE, with the constraint name checked, because 0052 is not yet accepted.) Regression test: erase a subject that has a verified_match decision and assert n >= 1, redacted_at is set, selected ids are NULL, the audit row remains.

## Workaround in use
`scripts/staging-remove-synthetic.mjs` attempts the audited identity redaction, tolerates exactly this error, and reports the affected rows. Those rows keep only the UUID of a deleted SYNTHETIC prospect (no personal data).

## Process note
My earlier focused security review of 0050-0054 reported "no new defect". This finding shows that review did not exercise erasure for verified subjects. It also reinforces that the review of record must be independent, not mine.

## Resolution (2026-12-06): corrected by additive migration 0055 — PENDING INDEPENDENT ACCEPTANCE
Root cause: CHECK `outcome <> 'verified_match' OR (selected_prospect_id IS NOT NULL AND selected_key_id IS NOT NULL)` forbade the NULLs erasure must write.
Fix: `0055_identity_erasure_verified_decisions.sql` replaces it with a two-sided CHECK: live rows keep the original rule; redacted rows must be fully scrubbed. 0052 is unchanged. Not a weakening for live data. Down migration refuses if redacted verified_match rows exist.
Evidence: `packages/db/test/p5-identity-erasure.test.ts` (verified/unverified/ambiguous/conflicting/unmatched subjects, historical relationships, suppression and replay kept, repeated erasure, unauthorized and cross-tenant attempts, rollback, one-way, control customer preserved) run through real restricted login roles; mutants P53–P57 all killed. This is the author's evidence, not independent acceptance.
