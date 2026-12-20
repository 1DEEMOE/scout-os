-- 0042 (PROPOSED, NOT APPLIED): one receipt per outbound SMS, email, or call
-- attempt. Append-only. The app stores receipts in memory_records
-- (scope_ref 'cmp:<id>') until this file is reviewed.
-- Rollback: 0042_compliance_receipts.down.sql

CREATE TABLE compliance_receipts (
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  channel         text NOT NULL CHECK (channel IN ('sms', 'email', 'call')),
  consent_source  text CHECK (consent_source IS NULL OR length(consent_source) BETWEEN 1 AND 80),
  consent_at      timestamptz,
  quiet_hours     text NOT NULL CHECK (quiet_hours IN ('open', 'closed', 'not_applicable')),
  opted_out       boolean NOT NULL,
  template_id     text NOT NULL CHECK (length(template_id) BETWEEN 1 AND 80),
  sender_id       text NOT NULL CHECK (length(sender_id) BETWEEN 1 AND 80),
  outcome         text NOT NULL CHECK (outcome IN ('allowed', 'blocked')),
  reason          text CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 80),
  placed          boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);

CREATE INDEX compliance_receipts_recent_idx ON compliance_receipts (tenant_id, created_at DESC);

ALTER TABLE compliance_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE compliance_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY compliance_receipts_tenant ON compliance_receipts
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT ON compliance_receipts TO app_user;
