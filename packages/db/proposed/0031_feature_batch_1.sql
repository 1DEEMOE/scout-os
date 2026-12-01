-- 0031 (PROPOSED, NOT APPLIED): feature batch 1.
-- Proof-of-work claim subjects and export seals, workspace feature flags,
-- agent-booking auto-confirm, and review requests / reply drafts.
--
-- The running app does not read these tables. Flags, subjects, review rows,
-- and the auto-confirm switch live in memory_records until this file is
-- moved into migrations/ after review. Rollback: 0031_feature_batch_1.down.sql
--
-- Why not memory_records long-term: the 2000-character cap cannot hold a
-- manifest of many photos, and a review request is a compliance record that
-- should not be a delete-and-replace blob.

-- Workspace flags. No row means off. The app never inserts a default-on row.
CREATE TABLE workspace_feature_flags (
  tenant_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  flag       text NOT NULL CHECK (flag IN ('proof_of_work', 'agent_booking', 'review_requests')),
  enabled    boolean NOT NULL DEFAULT false,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, flag)
);

-- Industry fields for a claim packet. job_id is the same id the photos use
-- (a task or a jobs-workspace row). No FK: those ids live in different tables.
CREATE TABLE claim_subjects (
  tenant_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  job_id       uuid NOT NULL,
  trade        text NOT NULL CHECK (trade IN ('auto_glass', 'roofing', 'other')),
  vin          text CHECK (vin IS NULL OR vin ~ '^[A-HJ-NPR-Z0-9]{17}$'),
  glass_part   text CHECK (glass_part IS NULL OR length(glass_part) BETWEEN 1 AND 120),
  adas_note    text CHECK (adas_note IS NULL OR length(adas_note) BETWEEN 1 AND 500),
  roof_section text CHECK (roof_section IS NULL OR length(roof_section) BETWEEN 1 AND 120),
  material     text CHECK (material IS NULL OR length(material) BETWEEN 1 AND 120),
  damage_note  text CHECK (damage_note IS NULL OR length(damage_note) BETWEEN 1 AND 500),
  insurer_name text CHECK (insurer_name IS NULL OR length(insurer_name) BETWEEN 1 AND 120),
  claim_number text CHECK (claim_number IS NULL OR length(claim_number) BETWEEN 1 AND 80),
  updated_by   text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, job_id)
);

-- Seal of an export: the manifest hash, not the photos. Append-only.
CREATE TABLE claim_packet_exports (
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  job_id          uuid NOT NULL,
  manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  photo_count     integer NOT NULL CHECK (photo_count BETWEEN 0 AND 200),
  chain_intact    boolean NOT NULL,
  exported_by     text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);

CREATE INDEX claim_packet_exports_job_idx ON claim_packet_exports (tenant_id, job_id, created_at DESC);

-- Explicit opt-in. Default false: agent bookings stay pending for a person.
CREATE TABLE agent_booking_settings (
  tenant_id    uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  auto_confirm boolean NOT NULL DEFAULT false,
  updated_by   text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- One request per job. Customer address stays on the job, not here.
-- No DELETE: this is the record that a request was attempted for every
-- finished, paid job (no sentiment filter).
CREATE TABLE review_requests (
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  job_id           uuid NOT NULL,
  status           text NOT NULL CHECK (status IN ('queued', 'sent', 'partial', 'blocked', 'clicked')),
  channels         jsonb NOT NULL DEFAULT '[]',
  click_token_hash text CHECK (click_token_hash IS NULL OR click_token_hash ~ '^[0-9a-f]{64}$'),
  clicked_at       timestamptz,
  idempotency_key  text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 120),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, job_id),
  UNIQUE (tenant_id, idempotency_key)
);

-- Incoming review + draft reply. provider is stub until a live GBP port exists.
-- status stays pending_approval until a person approves. No DELETE.
CREATE TABLE review_replies (
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  external_ref text NOT NULL CHECK (length(external_ref) BETWEEN 1 AND 120),
  rating       smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  review_text  text NOT NULL CHECK (length(review_text) BETWEEN 1 AND 1000),
  draft_body   text NOT NULL CHECK (length(draft_body) BETWEEN 1 AND 1000),
  provider     text NOT NULL CHECK (provider IN ('stub')),
  status       text NOT NULL CHECK (status IN ('pending_approval', 'approved', 'rejected')),
  approved_by  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_at   timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, external_ref),
  CHECK ((status = 'pending_approval') = (approved_by IS NULL))
);

ALTER TABLE workspace_feature_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_feature_flags FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_feature_flags_tenant ON workspace_feature_flags
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE claim_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE claim_subjects FORCE ROW LEVEL SECURITY;
CREATE POLICY claim_subjects_tenant ON claim_subjects
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE claim_packet_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE claim_packet_exports FORCE ROW LEVEL SECURITY;
CREATE POLICY claim_packet_exports_tenant ON claim_packet_exports
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE agent_booking_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_booking_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_booking_settings_tenant ON agent_booking_settings
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE review_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY review_requests_tenant ON review_requests
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE review_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_replies FORCE ROW LEVEL SECURITY;
CREATE POLICY review_replies_tenant ON review_replies
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE ON workspace_feature_flags, claim_subjects, agent_booking_settings, review_requests, review_replies TO app_user;
-- Export seals are append-only: a later export is a new row, not an edit.
GRANT SELECT, INSERT ON claim_packet_exports TO app_user;
