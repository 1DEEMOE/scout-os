-- Rollback for 0052_benchmarks.sql (PROPOSED): drops the shared cells table.
-- Interim data in memory_records (bench:cells) is untouched; the app keeps
-- working on it.

DROP TABLE IF EXISTS benchmark_cells;
