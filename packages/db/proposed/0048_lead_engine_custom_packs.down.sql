-- Rollback for 0048_lead_engine_custom_packs.sql (PROPOSED): drops the
-- custom-packs table. Interim packs in memory_records (lead-custom-pack:*)
-- are untouched; the app keeps working on them.

DROP TABLE IF EXISTS lead_engine_custom_packs;
