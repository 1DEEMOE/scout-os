-- Rollback for 0065_commerce.sql (PROPOSED): drops the estimates table.
-- Interim data in memory_records (est:*, est:counter) is untouched; the app
-- keeps working on it.

DROP TABLE IF EXISTS estimates;
