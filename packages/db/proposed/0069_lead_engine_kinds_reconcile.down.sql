-- Rollback for 0069 (PROPOSED): returns the constraints to the original 0046
-- shapes. Fails loudly if any row already uses 'bid_notice', 'custom_feed',
-- 'sam_gov' or 'plumbing' -- review those rows before rolling back.
-- It returns to the ORIGINAL 0046 shape, even on a database that ran main's edited 0046 before 0069 (that
-- database ends up narrower than it was). To reach the baseline, run 0046's down file after this one.

ALTER TABLE signal_observations DROP CONSTRAINT signal_observations_kind_check;
ALTER TABLE signal_observations ADD CONSTRAINT signal_observations_kind_check
  CHECK (kind IN ('hail', 'wind', 'tornado', 'permit', 'pest_pressure', 'solar_fit', 'broadband_gap', 'reactivation'));

ALTER TABLE intelligence_sources DROP CONSTRAINT intelligence_sources_kind_check;
ALTER TABLE intelligence_sources ADD CONSTRAINT intelligence_sources_kind_check
  CHECK (kind IN ('noaa_spc_storm_reports', 'crm_contacts', 'customer_import', 'permits_feed', 'pest_pressure_model', 'solar_fit_model', 'broadband_gap_model'));

ALTER TABLE opportunities DROP CONSTRAINT opportunities_vertical_check;
ALTER TABLE opportunities ADD CONSTRAINT opportunities_vertical_check
  CHECK (vertical IN ('roofing', 'auto_glass', 'generic', 'pest_control', 'solar', 'telecom', 'hvac')
         OR vertical ~ '^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
