-- Rollback of proposed 0054. Destroys challenge and audit history; verified relationships already recorded in identity_contact_keys are NOT removed.
DROP FUNCTION IF EXISTS contact_confirmation_confirm(uuid, text);
DROP FUNCTION IF EXISTS contact_confirmation_issue(uuid, text, text, smallint, text, integer);
DROP TABLE IF EXISTS contact_confirmation_audit;
DROP TABLE IF EXISTS contact_confirmation_challenges;
DROP FUNCTION IF EXISTS contact_confirmation_audit_guard();
