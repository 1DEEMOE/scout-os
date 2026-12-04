-- Rollback for 0046_lead_engine_packs.sql (PROPOSED): restores the original
-- CHECK constraint shapes. Fails loudly if any row already uses a new kind
-- or vertical — that is the correct behaviour (review before rollback).

ALTER TABLE signal_observations DROP CONSTRAINT signal_observations_kind_check;
ALTER TABLE signal_observations ADD CONSTRAINT signal_observations_kind_check
  CHECK (kind IN ('hail', 'wind', 'tornado'));

ALTER TABLE intelligence_sources DROP CONSTRAINT intelligence_sources_kind_check;
ALTER TABLE intelligence_sources ADD CONSTRAINT intelligence_sources_kind_check
  CHECK (kind IN ('noaa_spc_storm_reports', 'crm_contacts', 'customer_import'));

ALTER TABLE opportunities DROP CONSTRAINT opportunities_vertical_check;
ALTER TABLE opportunities ADD CONSTRAINT opportunities_vertical_check
  CHECK (vertical IN ('roofing'));
