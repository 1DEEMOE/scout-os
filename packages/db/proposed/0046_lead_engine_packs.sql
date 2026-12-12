-- 0046 (PROPOSED, NOT APPLIED): Lead Engine industry packs. Widens three
-- CHECK constraints so the Lead Engine can store non-storm signal kinds,
-- the new adapter source kinds, and every industry pack id as an opportunity
-- vertical. No new tables; no data change. Until this is applied, the
-- engine writes only the three storm kinds to signal_observations and only
-- 'roofing' passes the opportunities vertical CHECK — anything else is
-- refused loudly by the database (covered by tests).
-- Rollback: 0046_lead_engine_packs.down.sql

-- Signal kinds: the shipped storm kinds plus the adapter kinds (permits,
-- seasonal pest pressure, solar fit, broadband gaps, past-customer
-- reactivation, posted bid/solicitation notices).
ALTER TABLE signal_observations DROP CONSTRAINT signal_observations_kind_check;
ALTER TABLE signal_observations ADD CONSTRAINT signal_observations_kind_check
  CHECK (kind IN ('hail', 'wind', 'tornado', 'permit', 'pest_pressure', 'solar_fit', 'broadband_gap', 'reactivation', 'bid_notice'));

-- Source kinds: the existing three plus the four adapter feeds/models, the
-- SAM.gov opportunities adapter, and the workspace-configured custom feed
-- kind. The reactivation adapter reuses 'crm_contacts'.
ALTER TABLE intelligence_sources DROP CONSTRAINT intelligence_sources_kind_check;
ALTER TABLE intelligence_sources ADD CONSTRAINT intelligence_sources_kind_check
  CHECK (kind IN ('noaa_spc_storm_reports', 'crm_contacts', 'customer_import', 'permits_feed', 'pest_pressure_model', 'solar_fit_model', 'broadband_gap_model', 'custom_feed', 'sam_gov'));

-- Opportunity verticals: the eight shipped pack ids, plus owner-built custom
-- packs keyed custom:<uuid>. The regex keeps the id space closed.
ALTER TABLE opportunities DROP CONSTRAINT opportunities_vertical_check;
ALTER TABLE opportunities ADD CONSTRAINT opportunities_vertical_check
  CHECK (vertical IN ('roofing', 'auto_glass', 'plumbing', 'hvac', 'generic', 'pest_control', 'solar', 'telecom')
         OR vertical ~ '^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
