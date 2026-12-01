-- 0041 (PROPOSED, NOT APPLIED): weather outreach drafts. Approving a row
-- does not send it. There is no sent status. The app stores drafts in
-- memory_records (scope_ref 'wx:<id>') until this file is reviewed.
-- Rollback: 0041_weather_outreach.down.sql

CREATE TABLE weather_outreach_drafts (
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  alert_id         text NOT NULL CHECK (length(alert_id) BETWEEN 1 AND 120),
  kind             text NOT NULL CHECK (kind IN ('hail', 'heat', 'freeze', 'wind')),
  segment          text NOT NULL CHECK (segment IN ('glass_and_roof', 'heat_service', 'freeze_vulnerable', 'wind_damage')),
  customer_count   integer NOT NULL DEFAULT 0 CHECK (customer_count >= 0),
  subject          text NOT NULL CHECK (length(subject) BETWEEN 1 AND 120),
  body             text NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
  status           text NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'approved_unsent')),
  created_by       text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);

CREATE INDEX weather_outreach_status_idx ON weather_outreach_drafts (tenant_id, status, created_at DESC);

ALTER TABLE weather_outreach_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE weather_outreach_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY weather_outreach_drafts_tenant ON weather_outreach_drafts
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE ON weather_outreach_drafts TO app_user;
