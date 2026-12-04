-- Rollback for 0049_lead_signal_events.sql (PROPOSED). Drops the table, its guard function and indexes.
-- DATA LOSS: every stored first-party signal event is deleted. Export first if any were recorded
-- (SELECT ... FROM lead_signal_events). Lead intelligence blocks stored on opportunities are untouched;
-- they simply stop including first-party events on the next evaluation.
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS lead_signal_events;
DROP FUNCTION IF EXISTS lead_signal_events_guard();
