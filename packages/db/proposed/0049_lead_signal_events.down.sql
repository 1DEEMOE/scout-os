-- Rollback for 0049_lead_signal_events.sql (PROPOSED).
-- DATA LOSS: every stored first-party signal event is deleted. Export first (SELECT ... FROM lead_signal_events).
-- Lead intelligence blocks stored on opportunities are untouched; they stop including first-party events on the
-- next evaluation. lead_signal_events_purge_log and its append-only guard function are KEPT on purpose (audit
-- history); re-applying the up migration accepts that table only if its shape and owner still match.
-- Roles: the up migration refuses to adopt a pre-existing role without its marker comment, so a role carrying the
-- marker was created by 0049. Its column grant on opportunities and its EXECUTE grant are revoked EXPLICITLY first.
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS lead_signal_events;
DROP FUNCTION IF EXISTS lead_signal_events_guard();
DROP FUNCTION IF EXISTS lead_signal_events_insert_check();
DROP FUNCTION IF EXISTS lead_signal_events_no_delete();
DROP FUNCTION IF EXISTS lead_signal_events_purge_rest();
DROP FUNCTION IF EXISTS lead_signal_consent_context_valid(jsonb);
DROP FUNCTION IF EXISTS lead_signal_text_clean(text);
DO $$
DECLARE r text; can_drop boolean := (SELECT rolsuper OR rolcreaterole FROM pg_roles WHERE rolname = current_user);
BEGIN
  FOREACH r IN ARRAY ARRAY['wos_signal_ingest', 'wos_signal_worker'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
       AND coalesce(shobj_description((SELECT oid FROM pg_roles WHERE rolname = r), 'pg_authid'), '') = 'created by migration 0049' THEN
      EXECUTE format('REVOKE SELECT (tenant_id, prospect_id, explanation) ON opportunities FROM %I', r);
      EXECUTE format('REVOKE ALL ON opportunities FROM %I', r);
      EXECUTE format('REVOKE EXECUTE ON FUNCTION app_current_tenant() FROM %I', r);
      -- The migration principal (wos_owner) cannot drop roles. Without CREATEROLE the marked roles are left in place, with
      -- every privilege revoked above; B001_bootstrap_roles_signal_ingest.down.sql (administrative principal) drops them.
      IF can_drop THEN
        EXECUTE format('DROP ROLE %I', r);
      ELSE
        RAISE NOTICE 'role % kept (migration principal cannot drop roles); revoked all its privileges; drop it with B001_bootstrap_roles_signal_ingest.down.sql', r;
      END IF;
    END IF;
  END LOOP;
END $$;
