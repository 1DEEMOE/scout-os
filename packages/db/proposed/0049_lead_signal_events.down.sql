-- Rollback for 0049_lead_signal_events.sql (PROPOSED). Drops the table, its trigger functions and the ingest role.
-- DATA LOSS: every stored first-party signal event is deleted. Export first if any were recorded
-- (SELECT ... FROM lead_signal_events). Lead intelligence blocks stored on opportunities are untouched;
-- they simply stop including first-party events on the next evaluation.
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS lead_signal_events;
DROP FUNCTION IF EXISTS lead_signal_events_guard();
DROP FUNCTION IF EXISTS lead_signal_events_supersede_check();
DROP FUNCTION IF EXISTS lead_signal_events_no_delete();
REVOKE EXECUTE ON FUNCTION app_current_tenant() FROM wos_signal_ingest;
DROP ROLE IF EXISTS wos_signal_ingest;
