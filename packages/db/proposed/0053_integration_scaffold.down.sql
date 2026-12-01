-- Rollback for proposed 0053 (integration scaffold).
DROP TABLE IF EXISTS csv_imports;
DROP TABLE IF EXISTS integration_sync_log;
DROP TABLE IF EXISTS integration_endpoints;
