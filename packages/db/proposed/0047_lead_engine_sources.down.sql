-- Rollback for 0047_lead_engine_sources.sql (PROPOSED): drops the Lead
-- Engine runtime tables. Interim data in memory_records (lead-engine:config,
-- leadenginecap:*, lead-campaign:*) is untouched; the app keeps working on it.

DROP TABLE IF EXISTS lead_campaigns;
DROP TABLE IF EXISTS lead_engine_usage;
DROP TABLE IF EXISTS lead_engine_configs;
