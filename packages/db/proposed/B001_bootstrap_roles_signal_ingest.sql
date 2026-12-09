-- 0049 BOOTSTRAP (PROPOSED, NOT APPLIED): provisions the two NOLOGIN roles that migration 0049 grants to.
-- Run ONCE as the ADMINISTRATIVE principal (the principal that can CREATE ROLE, e.g. the one that ran scripts/render-db-roles.sql),
-- BEFORE 0049 runs as wos_owner. wos_owner is NOSUPERUSER NOCREATEROLE and cannot create roles. Idempotent: an existing role is
-- left alone only if it carries the marker; 0049 itself re-validates attributes, memberships and settings and refuses otherwise.
-- Logins for ingestion and the worker are provisioned SEPARATELY, after 0049 (see docs/plans/first-party-signal-events.md).
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['wos_signal_ingest', 'wos_signal_worker'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      IF coalesce(shobj_description((SELECT oid FROM pg_roles WHERE rolname = r), 'pg_authid'), '') <> 'created by migration 0049' THEN
        RAISE EXCEPTION 'role % already exists and was not created by the 0049 bootstrap; refusing to adopt it', r;
      END IF;
    ELSE
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', r);
      EXECUTE format('COMMENT ON ROLE %I IS %L', r, 'created by migration 0049');
    END IF;
  END LOOP;
END $$;
