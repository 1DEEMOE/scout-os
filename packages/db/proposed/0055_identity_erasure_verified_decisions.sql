-- 0055 (PROPOSED, corrective, additive): identity erasure for subjects with a verified match.   Rollback: 0055_identity_erasure_verified_decisions.down.sql
-- Finding F-0052-1 (docs/phase5/findings-0052-redaction.md). 0052 is UNCHANGED and still the reviewed baseline; this migration only replaces one CHECK.
-- Depends on: 0052. Not applied to any database yet. Staging/production use needs independent acceptance like 0049-0054.
--
-- PROBLEM. identity_redact_subject scrubs a subject's references on its decision rows (selected_prospect_id / selected_key_id / candidate_refs /
-- ownership_context / opportunity_ref -> NULL or []) but keeps `outcome`. A 'verified_match' row therefore violated
--   CHECK (outcome <> 'verified_match' OR (selected_prospect_id IS NOT NULL AND selected_key_id IS NOT NULL))
-- and the whole erasure failed closed: a subject with a verified match could not be erased.
--
-- DECISION. Additive migration, not an edit of the proposed 0052: 0052 is already in independent review and unapplied; leaving it byte-identical
-- preserves the reviewed baseline and the history, and the change is one reviewable diff. (Editing 0052 in place would also have worked, because
-- nothing has applied it; the reviewer may prefer to fold this in before acceptance. Either route yields the same schema.)
--
-- THE CHECK IS NOT SIMPLY WEAKENED. It becomes two-sided on redacted_at:
--   * a LIVE row (redacted_at IS NULL) must satisfy exactly the old rule: a verified match always names its prospect and key;
--   * a REDACTED row (redacted_at IS NOT NULL) must be FULLY scrubbed: no prospect, no key, no candidates, no ownership context, no opportunity.
-- So an erased subject cannot be left half-erased or restored through a historical decision row, and a live verified row cannot lose its reference.
-- The existing guard trigger (identity_decisions_guard) still permits the change only from identity_redact_subject, as the function owner, one-way
-- (OLD.redacted_at IS NULL -> NOT NULL), with every other column (outcome, evidence class, rule version, timestamps) unchanged: the audit fact that a
-- verified decision was made survives; who it concerned does not.
-- Unchanged on purpose: owner-only execution, tenant filter, communication ledger and suppression (not touched), replay protection, other CHECKs.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE names text[]; n int;
BEGIN
  -- Find the ORIGINAL check by what it says, not by its auto-generated name. Fail closed unless exactly one matches (e.g. if 0052 was already revised).
  SELECT array_agg(conname::text) INTO names FROM pg_constraint
   WHERE conrelid = 'public.identity_resolution_decisions'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%verified_match%' AND pg_get_constraintdef(oid) LIKE '%selected_key_id IS NOT NULL%'
     AND pg_get_constraintdef(oid) NOT LIKE '%evidence_class%' AND pg_get_constraintdef(oid) NOT LIKE '%redacted_at%';
  n := coalesce(array_length(names, 1), 0);
  IF n <> 1 THEN RAISE EXCEPTION '0055 expected exactly one original verified_match check on identity_resolution_decisions, found %', n; END IF;
  EXECUTE format('ALTER TABLE public.identity_resolution_decisions DROP CONSTRAINT %I', names[1]);
END $$;

ALTER TABLE identity_resolution_decisions ADD CONSTRAINT identity_decisions_verified_refs_check CHECK (
  (redacted_at IS NULL AND (outcome <> 'verified_match' OR (selected_prospect_id IS NOT NULL AND selected_key_id IS NOT NULL)))
  OR
  (redacted_at IS NOT NULL AND selected_prospect_id IS NULL AND selected_key_id IS NULL AND candidate_refs = '[]'::jsonb AND ownership_context = '[]'::jsonb AND opportunity_ref IS NULL)
);
