-- 0051 BOOTSTRAP (PROPOSED, NOT APPLIED): provisions the NOLOGIN reconciliation role that migration 0051 grants to.
-- Run ONCE as the ADMINISTRATIVE principal (the principal that can CREATE ROLE) AFTER B001_bootstrap_roles_signal_ingest.sql and BEFORE 0051 runs as wos_owner.
-- Idempotent: an existing role is left alone only if it carries the marker. Login principals are provisioned separately and each is a member of
-- exactly one signal role. The reconciler login must never be given to request handlers, the ingestion endpoint or the event worker.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['wos_signal_reconciler'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      IF coalesce(shobj_description((SELECT oid FROM pg_roles WHERE rolname = r), 'pg_authid'), '') <> 'created by migration 0051' THEN
        RAISE EXCEPTION 'role % already exists and was not created by the 0051 bootstrap; refusing to adopt it', r;
      END IF;
    ELSE
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', r);
      EXECUTE format('COMMENT ON ROLE %I IS %L', r, 'created by migration 0051');
    END IF;
  END LOOP;
END $$;
