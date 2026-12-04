-- Rollback for 0049_lead_signal_events.sql (PROPOSED).
-- DATA LOSS: every stored first-party signal event is deleted. Export first (SELECT ... FROM lead_signal_events).
-- Lead intelligence blocks stored on opportunities are untouched; they stop including first-party events on the
-- next evaluation. lead_signal_events_purge_log (and its append-only guard function) is KEPT on purpose: it is audit
-- history of earlier purges and must stay protected.
-- Roles: the up migration refuses to adopt a pre-existing role without its marker comment, so any role carrying the
-- marker was created by 0049 and is removed here; a role that pre-dated 0049 never reaches this migration state.
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS lead_signal_events;
DROP FUNCTION IF EXISTS lead_signal_events_guard();
DROP FUNCTION IF EXISTS lead_signal_events_insert_check();
DROP FUNCTION IF EXISTS lead_signal_events_no_delete();
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['wos_signal_ingest', 'wos_signal_worker'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
       AND coalesce(shobj_description((SELECT oid FROM pg_roles WHERE rolname = r), 'pg_authid'), '') = 'created by migration 0049' THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION app_current_tenant() FROM %I', r);
      EXECUTE format('REVOKE ALL ON opportunities FROM %I', r);
      EXECUTE format('DROP ROLE %I', r);
    END IF;
  END LOOP;
END $$;
