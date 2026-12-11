-- Rollback of proposed 0053 (Phase 5 evaluation ledger). Destroys evaluation history; take a backup first.
DROP TRIGGER IF EXISTS identity_decisions_request_eval ON identity_resolution_decisions;
DROP FUNCTION IF EXISTS identity_decisions_request_eval();
DROP FUNCTION IF EXISTS intelligence_redact_subject(uuid, uuid, text);
DROP FUNCTION IF EXISTS intelligence_eval_finish(uuid, uuid, uuid, text, text, integer);
DROP FUNCTION IF EXISTS intelligence_eval_commit(uuid, uuid, uuid, bigint, bigint, timestamptz, text, smallint, text, text, text, jsonb, jsonb, text);
DROP FUNCTION IF EXISTS intelligence_eval_snapshot(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS intelligence_eval_claim(text, integer, integer);
DROP FUNCTION IF EXISTS intelligence_request_eval(uuid, uuid, text);
DROP FUNCTION IF EXISTS intelligence_lease_tenant(uuid, uuid, uuid);
DROP TABLE IF EXISTS intelligence_eval_queue;
DROP TABLE IF EXISTS intelligence_evaluations;
DROP TABLE IF EXISTS intelligence_prospect_attributes;
DROP FUNCTION IF EXISTS intelligence_evaluations_no_truncate();
DROP FUNCTION IF EXISTS intelligence_evaluations_guard();
DROP FUNCTION IF EXISTS intelligence_attrs_guard();
