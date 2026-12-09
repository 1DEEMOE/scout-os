-- Drops the 0051 bootstrap role ONLY if it carries the marker and owns/holds nothing (run after 0051_signal_ingestion_foundation.down.sql).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wos_signal_reconciler')
     AND coalesce(shobj_description((SELECT oid FROM pg_roles WHERE rolname = 'wos_signal_reconciler'), 'pg_authid'), '') = 'created by migration 0051' THEN
    DROP ROLE wos_signal_reconciler;
  END IF;
END $$;
