-- Rollback for 0045_batch3_lead_engine.sql (PROPOSED): drops the lead-engine
-- tables. Interim data in memory_records (lead-assign:*, merge-link:*,
-- deal-health:config) is untouched; the app keeps working on it.

DROP TABLE IF EXISTS deal_health_configs;
DROP TABLE IF EXISTS contact_merge_links;
DROP TABLE IF EXISTS contact_owners;
DROP TABLE IF EXISTS lead_assignment_configs;
