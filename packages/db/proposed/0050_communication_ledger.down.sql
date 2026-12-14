-- Rollback for 0050_communication_ledger.sql (PROPOSED). DATA LOSS: every ledger entry is deleted. Export first.
-- The legacy stores (memory_records, suppression_list) are never modified by 0050, so the application keeps working from them.
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS communication_ledger;
DROP FUNCTION IF EXISTS communication_ledger_guard();
DROP FUNCTION IF EXISTS comm_record_authenticated_evidence(uuid, text, text, text, text, text, smallint, text, text, text);
DROP FUNCTION IF EXISTS comm_effective_state(uuid, text, text[], text);
DROP FUNCTION IF EXISTS comm_covers_purpose(text, text);
DROP FUNCTION IF EXISTS comm_ledger_caller_is_owner();
DROP FUNCTION IF EXISTS comm_ledger_text_clean(text);
