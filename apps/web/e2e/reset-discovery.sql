-- Disposable e2e database ONLY. Removes the discovery tables so the seed can apply the current proposed 0056/0057. Run as the postgres superuser.
DELETE FROM intelligence_sources WHERE kind IN (SELECT kind FROM intelligence_sources WHERE kind NOT IN ('noaa_spc_storm_reports', 'crm_contacts', 'customer_import', 'permits_feed', 'pest_pressure_model', 'solar_fit_model', 'broadband_gap_model'));
\i ../../packages/db/proposed/0057_discovery_budget.down.sql
\i ../../packages/db/proposed/0056_discovery_persistence.down.sql
