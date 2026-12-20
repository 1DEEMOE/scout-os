-- 0040 (PROPOSED, NOT APPLIED): payment-document checks before a job is
-- recorded as paid. The app stores the score in memory_records (scope_ref
-- 'pf:<id>' and 'jobpay:<id>') until this file is reviewed and moved.
-- incoming_documents.kind only allows invoice and estimate, so checks,
-- screenshots, and remittances do not go in that table.
-- Rollback: 0040_payment_fraud.down.sql

CREATE TABLE payment_fraud_assessments (
  id                     uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  job_id                 text NOT NULL CHECK (length(job_id) BETWEEN 1 AND 64),
  invoice_id             uuid,
  evidence_kind          text NOT NULL CHECK (evidence_kind IN ('check', 'payment_screenshot', 'remittance')),
  amount_cents           bigint NOT NULL CHECK (amount_cents >= 0),
  expected_amount_cents  bigint NOT NULL CHECK (expected_amount_cents >= 0),
  risk_flags             jsonb NOT NULL DEFAULT '[]',
  risk_score             smallint NOT NULL CHECK (risk_score BETWEEN 0 AND 100),
  blocks_paid            boolean NOT NULL DEFAULT false,
  cleared                boolean NOT NULL DEFAULT false,
  instrument_number      text CHECK (instrument_number IS NULL OR length(instrument_number) BETWEEN 1 AND 40),
  created_by             text NOT NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);

CREATE INDEX payment_fraud_job_idx ON payment_fraud_assessments (tenant_id, job_id, created_at DESC);

ALTER TABLE payment_fraud_assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_fraud_assessments FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_fraud_assessments_tenant ON payment_fraud_assessments
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE ON payment_fraud_assessments TO app_user;
