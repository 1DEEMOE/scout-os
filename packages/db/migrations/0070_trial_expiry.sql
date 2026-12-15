-- 0070: trial expiry (audit SEC-01). Trial plans (growth/scout_pro) were
-- applied with no end date, so trialDays was decorative and trials never
-- expired. applyPlan now stamps plan_trial_ends_at for trial grants and
-- clears it for paid/operator grants; entitlementsIn falls back to the
-- base plan once it passes. NULL = not a trial (or a pre-0070 grant,
-- grandfathered rather than yanked).
-- Rollback: ALTER TABLE organizations DROP COLUMN plan_trial_ends_at;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS plan_trial_ends_at timestamptz;
