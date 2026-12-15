-- Rollback for 0070_trial_expiry.sql
ALTER TABLE organizations DROP COLUMN IF EXISTS plan_trial_ends_at;
