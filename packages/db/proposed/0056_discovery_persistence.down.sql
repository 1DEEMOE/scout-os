-- Rollback of 0056. Refuses when sources of the new kinds exist: removing them would CASCADE-DELETE their prospects. Remove or migrate those first (an audited decision, not a side effect).
-- The check cannot be an EXISTS query: tenant tables FORCE row-level security, so the owner running this sees no rows. Re-adding the CHECK validates every row regardless of RLS, so the constraint is the guard.
DO $$ BEGIN
  ALTER TABLE intelligence_sources DROP CONSTRAINT intelligence_sources_kind_check;
  ALTER TABLE intelligence_sources ADD CONSTRAINT intelligence_sources_kind_check
    CHECK (kind IN ('noaa_spc_storm_reports', 'crm_contacts', 'customer_import', 'permits_feed', 'pest_pressure_model', 'solar_fit_model', 'broadband_gap_model'));
EXCEPTION WHEN check_violation THEN
  RAISE EXCEPTION '0056 rollback refused: discovery sources exist and deleting them would cascade-delete prospects';
END $$;
DROP TABLE IF EXISTS discovery_attribution_policies, discovery_outcome_events, discovery_research_tasks, discovered_entities, discovery_checkpoints, discovery_scans CASCADE;
DROP FUNCTION IF EXISTS discovery_scan_guard();
DROP FUNCTION IF EXISTS discovery_outcome_source_guard();
DROP FUNCTION IF EXISTS discovery_outcome_guard();
