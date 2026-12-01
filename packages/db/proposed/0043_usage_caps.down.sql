-- Rollback for proposed 0043. Restores the metric check from migration 0013.
DROP TABLE IF EXISTS founding_claims;

ALTER TABLE usage_counters DROP CONSTRAINT IF EXISTS usage_counters_metric_check;
ALTER TABLE usage_counters ADD CONSTRAINT usage_counters_metric_check
  CHECK (metric IN ('tasks', 'scout.opportunities', 'scout.prospect_rows', 'ai_cost_micros', 'routine.runs'));
