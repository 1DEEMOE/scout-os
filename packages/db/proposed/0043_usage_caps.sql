-- 0043 (PROPOSED, NOT APPLIED): usage-cap metrics and founding seats.
-- The running app meters voice/SMS/AI in memory_records (scope_ref
-- 'usagecap:YYYY-MM') and counts founding seats in webhook_events
-- (provider 'wos_founding') because this file is not applied.
-- The metric check is restored by 0043_usage_caps.down.sql to the 0013 list.
-- Rollback: 0043_usage_caps.down.sql

ALTER TABLE usage_counters DROP CONSTRAINT IF EXISTS usage_counters_metric_check;
ALTER TABLE usage_counters ADD CONSTRAINT usage_counters_metric_check
  CHECK (metric IN (
    'tasks', 'scout.opportunities', 'scout.prospect_rows', 'ai_cost_micros', 'routine.runs',
    'voice.minutes', 'sms.segments', 'ai.actions'
  ));

CREATE TABLE founding_claims (
  org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  tenant_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  plan_id       text NOT NULL CHECK (plan_id = 'growth'),
  price_cents   integer NOT NULL CHECK (price_cents = 14900),
  months        integer NOT NULL CHECK (months = 12),
  expires_at    timestamptz NOT NULL,
  claimed_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id),
  UNIQUE (tenant_id),
  CHECK (org_id = tenant_id)
);

ALTER TABLE founding_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE founding_claims FORCE ROW LEVEL SECURITY;
CREATE POLICY founding_claims_tenant ON founding_claims
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT ON founding_claims TO app_user;
