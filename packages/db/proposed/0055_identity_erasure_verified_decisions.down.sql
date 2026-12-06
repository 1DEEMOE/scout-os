-- Rollback of 0055: restore the original (0052) CHECK. Refuses if any REDACTED verified_match row exists, because the original check would be
-- violated by it (restoring it must never silently re-attach an erased subject, and must not delete audit rows). In that case rolling back means
-- the erased decisions would have to be kept un-erased or the whole 0052 layer dropped (0052 down removes the table).
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM identity_resolution_decisions WHERE redacted_at IS NOT NULL AND outcome = 'verified_match';
  IF n > 0 THEN RAISE EXCEPTION '0055 down refused: % redacted verified_match decision row(s) would violate the original check', n; END IF;
END $$;
ALTER TABLE identity_resolution_decisions DROP CONSTRAINT IF EXISTS identity_decisions_verified_refs_check;
ALTER TABLE identity_resolution_decisions ADD CONSTRAINT identity_resolution_decisions_check CHECK (outcome <> 'verified_match' OR (selected_prospect_id IS NOT NULL AND selected_key_id IS NOT NULL));
