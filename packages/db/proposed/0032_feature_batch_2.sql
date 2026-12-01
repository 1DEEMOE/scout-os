-- 0032 (PROPOSED, NOT APPLIED): feature batch 2.
-- Fraud findings, weather drafts, immutable send receipts, monthly reports,
-- usage top-ups, and workspace flags. The app stores the same facts in
-- memory_records until this file is reviewed. Rollback: 0032_feature_batch_2.down.sql
-- Numbered 0032 so it does not collide with 0031 on the claim-packet branch.

CREATE TABLE batch2_feature_flags (
  tenant_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  flag       text NOT NULL CHECK (flag IN ('payment_fraud', 'weather_outreach', 'compliance_receipts', 'monthly_report', 'usage_caps')),
  enabled    boolean NOT NULL DEFAULT false,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, flag)
);

CREATE TABLE payment_fraud_findings (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  document_id uuid,
  flag        text NOT NULL CHECK (flag IN ('lookalike_domain', 'vendor_amount_outlier', 'bank_recently_changed')),
  detail      text NOT NULL CHECK (length(detail) BETWEEN 1 AND 300),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);

-- Drafts only. status approved_to_copy still means a person must send it.
CREATE TABLE weather_outreach_drafts (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  alert_id    text NOT NULL CHECK (length(alert_id) BETWEEN 1 AND 300),
  customer_id uuid NOT NULL,
  channel     text NOT NULL CHECK (channel IN ('email', 'sms')),
  status      text NOT NULL CHECK (status IN ('pending_approval', 'approved_to_copy', 'rejected')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, alert_id, customer_id, channel)
);

-- One row per attempted send. No UPDATE and no DELETE: a receipt is the record of the check.
CREATE TABLE compliance_receipts (
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  channel           text NOT NULL CHECK (channel IN ('sms', 'email')),
  outcome           text NOT NULL CHECK (outcome IN ('allowed', 'blocked')),
  checks            jsonb NOT NULL,
  template_version  text NOT NULL CHECK (length(template_version) BETWEEN 1 AND 40),
  approved_by       text,
  recipient_hash    text NOT NULL CHECK (recipient_hash ~ '^[0-9a-f]{64}$'),
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);

CREATE TABLE monthly_reports (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  period      text NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  status      text NOT NULL CHECK (status IN ('draft', 'pending_approval', 'sent')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, period)
);

-- Owner opt-in extra units. Not an automatic overage charge.
CREATE TABLE usage_topups (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  metric      text NOT NULL CHECK (metric IN ('sms', 'voice_minutes')),
  period      text NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  units       integer NOT NULL CHECK (units > 0 AND units <= 100000),
  granted_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);

ALTER TABLE batch2_feature_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE batch2_feature_flags FORCE ROW LEVEL SECURITY;
CREATE POLICY batch2_feature_flags_tenant ON batch2_feature_flags
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE payment_fraud_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_fraud_findings FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_fraud_findings_tenant ON payment_fraud_findings
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE weather_outreach_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE weather_outreach_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY weather_outreach_drafts_tenant ON weather_outreach_drafts
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE compliance_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE compliance_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY compliance_receipts_tenant ON compliance_receipts
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE monthly_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE monthly_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY monthly_reports_tenant ON monthly_reports
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE usage_topups ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_topups FORCE ROW LEVEL SECURITY;
CREATE POLICY usage_topups_tenant ON usage_topups
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE ON batch2_feature_flags, weather_outreach_drafts, monthly_reports TO app_user;
GRANT SELECT, INSERT ON payment_fraud_findings, compliance_receipts, usage_topups TO app_user;
