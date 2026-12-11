-- Rollback of B001_bootstrap_roles_signal_ingest.sql (PROPOSED). Run as the ADMINISTRATIVE principal AFTER 0049_lead_signal_events.down.sql.
-- Drops only roles carrying the 0049 marker. DROP ROLE also removes memberships held by or in the role (login principals
-- survive, minus the membership); it fails if any object or privilege still depends on the role, which enforces that the
-- migration rollback ran first. Revoke and drop the ingestion/worker logins separately.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['wos_signal_ingest', 'wos_signal_worker'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
       AND coalesce(shobj_description((SELECT oid FROM pg_roles WHERE rolname = r), 'pg_authid'), '') = 'created by migration 0049' THEN
      EXECUTE format('DROP ROLE %I', r);
    END IF;
  END LOOP;
END $$;
