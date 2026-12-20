-- Rollback of 0058. Schedules, run history, change records and source health are derived operational data; the discovered businesses themselves (0056) are untouched.
DROP TABLE IF EXISTS discovery_source_health, discovery_changes, discovery_schedule_runs, discovery_schedules CASCADE;
