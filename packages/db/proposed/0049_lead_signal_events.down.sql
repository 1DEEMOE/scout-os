-- Rollback for 0049_lead_signal_events.sql (PROPOSED). Drops the table and its three trigger functions only.
-- DATA LOSS: every stored first-party signal event is deleted. Export first if any were recorded
-- (SELECT ... FROM lead_signal_events). Lead intelligence blocks stored on opportunities are untouched;
-- they simply stop including first-party events on the next evaluation.
-- The wos_signal_ingest role is deliberately NOT dropped: roles are cluster-wide, the up migration cannot tell
-- whether it created the role or found an existing one, and the role holds no privilege on any other object
-- except EXECUTE on app_current_tenant(), which is revoked below. Drop the role by hand if it is truly unwanted.
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS lead_signal_events;
DROP FUNCTION IF EXISTS lead_signal_events_guard();
DROP FUNCTION IF EXISTS lead_signal_events_supersede_check();
DROP FUNCTION IF EXISTS lead_signal_events_no_delete();
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wos_signal_ingest') THEN
    REVOKE EXECUTE ON FUNCTION app_current_tenant() FROM wos_signal_ingest;
  END IF;
END $$;
