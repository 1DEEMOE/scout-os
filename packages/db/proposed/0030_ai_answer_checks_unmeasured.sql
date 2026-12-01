-- PROPOSED. Not applied. Darian reviews this personally before any database sees it.
-- Do not move this file into migrations/ in the pre-launch PR.
--
-- The app already refuses to insert a visibility score when a check could not
-- be measured (it skips the row). This change lets a later build store that
-- outcome as status = 'unmeasured' with a null score, so the history shows
-- the gap without a fake number. score stays NOT NULL for status = 'measured'.
--
-- Rollback sketch (not a shipped down file): drop the two CHECKs, drop status,
-- and set score NOT NULL again only after every unmeasured row is removed.

ALTER TABLE ai_answer_checks ALTER COLUMN score DROP NOT NULL;
ALTER TABLE ai_answer_checks ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'measured';
ALTER TABLE ai_answer_checks DROP CONSTRAINT IF EXISTS ai_answer_checks_status_check;
ALTER TABLE ai_answer_checks ADD CONSTRAINT ai_answer_checks_status_check CHECK (status IN ('measured', 'unmeasured'));
ALTER TABLE ai_answer_checks DROP CONSTRAINT IF EXISTS ai_answer_checks_score_status_check;
ALTER TABLE ai_answer_checks ADD CONSTRAINT ai_answer_checks_score_status_check CHECK (
  (status = 'measured' AND score IS NOT NULL) OR (status = 'unmeasured' AND score IS NULL)
);
