-- Rollback of 0060. Refuses while durable suppressions exist: dropping them would silently lift opt-outs. Records and events are derived and can be rebuilt from sources.
DO $$ BEGIN
  -- Fail closed: under FORCE RLS a non-administrative owner sees no tenant's rows, so the check below would pass vacuously.
  IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'rollback of 0060 must run as an administrative principal: this role cannot see every tenant, so the suppression check would be vacuous';
  END IF;
  IF to_regclass('public.demand_suppressions') IS NOT NULL AND EXISTS (SELECT 1 FROM demand_suppressions) THEN
    RAISE EXCEPTION 'demand_suppressions has rows; export them and remove them deliberately before rolling back 0060';
  END IF;
END $$;
DROP TABLE IF EXISTS demand_events, demand_suppressions, demand_records CASCADE;
DROP FUNCTION IF EXISTS demand_apply_suppression();
DROP FUNCTION IF EXISTS demand_record_guard();
DROP FUNCTION IF EXISTS demand_append_only();
DROP FUNCTION IF EXISTS demand_distance_miles(double precision, double precision, double precision, double precision);
