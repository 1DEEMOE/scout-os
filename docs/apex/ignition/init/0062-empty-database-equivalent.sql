-- Equivalent of packages/db/proposed/0062_demand_suppressions_freeze.sql for a database that provably holds NO legacy suppression rows, run by wos_owner
-- (Render's managed PostgreSQL gives the owner neither SUPERUSER nor BYPASSRLS, which the real 0062 requires to verify every tenant's rows under FORCE RLS).
-- It applies EXACTLY the enforcement of 0062 (REVOKE INSERT ON demand_suppressions FROM app_user): the legacy store is frozen, not weakened.
-- Only the completeness check differs, and it does not depend on row visibility: a heap with zero pages cannot contain a row for any tenant,
-- so RLS cannot hide anything. A non-empty (or ever-written and unvacuumed) heap makes this REFUSE, and the real 0062 must be run by an administrative principal instead.
DO $$
DECLARE pages bigint; n bigint;
BEGIN
  IF to_regclass('public.suppression_legacy_map') IS NULL THEN RAISE EXCEPTION '0062-equivalent requires 0061 (suppression_legacy_map)'; END IF;
  SELECT pg_relation_size('public.demand_suppressions'::regclass) INTO pages;
  IF pages <> 0 THEN RAISE EXCEPTION '0062-equivalent refused: demand_suppressions has % bytes of heap, so it may hold rows; run the real 0062 as an administrative principal', pages; END IF;
  SELECT count(*) INTO n FROM pg_trigger WHERE tgrelid = 'public.demand_records'::regclass AND tgname = 'demand_apply_suppression' AND NOT tgisinternal;
  IF n <> 1 THEN RAISE EXCEPTION '0062-equivalent refused: the demand_apply_suppression trigger must remain in place (found %)', n; END IF;
END $$;
REVOKE INSERT ON demand_suppressions FROM app_user;
