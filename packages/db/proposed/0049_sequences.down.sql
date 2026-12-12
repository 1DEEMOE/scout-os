-- Rollback for 0049_sequences.sql (PROPOSED): drops the sequence tables.
-- Interim data in memory_records (seq:tpl:*, seq:enr:*) is untouched; the app
-- keeps working on it.

DROP TABLE IF EXISTS sequence_enrollments;
DROP TABLE IF EXISTS sequence_templates;
