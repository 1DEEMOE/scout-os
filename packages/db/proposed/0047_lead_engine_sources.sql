-- 0047 (PROPOSED, NOT APPLIED): Lead Engine runtime tables — per-org engine
-- configuration, monthly volume-cap usage, and campaigns. The app does not
-- read these tables yet: config lives in memory_records scope
-- 'lead-engine:config', monthly usage at 'leadenginecap:YYYY-MM', and
-- campaigns at 'lead-campaign:<uuid>' until this file is moved into
-- migrations/ after review.
-- Rollback: 0047_lead_engine_sources.down.sql
--
-- Why not memory_records long-term: the 2000-char cap bounds a campaign's
-- lead snapshot, monthly usage needs atomic read-modify-write under one
-- row (today it is a delete+insert serialized by an advisory lock), and
-- cross-tenant safety rests on app code remembering the tenant predicate.
-- Real tables get CHECK-constrained values and RLS enforced by the database.

-- One engine config per workspace. pack_id is a shipped pack id or
-- custom:<uuid>; enabled_sources is a list of source ids (max 10).
CREATE TABLE lead_engine_configs (
  tenant_id       uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  pack_id         text NOT NULL CHECK (length(pack_id) BETWEEN 1 AND 80),
  enabled_sources jsonb NOT NULL DEFAULT '["storms"]' CHECK (jsonb_typeof(enabled_sources) = 'array' AND jsonb_array_length(enabled_sources) <= 10),
  seasonality     boolean NOT NULL DEFAULT true,
  updated_by      text NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Monthly Lead Engine usage per plan cap kind. One row per org per month;
-- the month bucket is YYYY-MM. No DELETE: usage is a billing fact.
CREATE TABLE lead_engine_usage (
  tenant_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  month       text NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  signals     integer NOT NULL DEFAULT 0 CHECK (signals >= 0),
  leads       integer NOT NULL DEFAULT 0 CHECK (leads >= 0),
  intake      integer NOT NULL DEFAULT 0 CHECK (intake >= 0),
  updated_by  text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, month)
);

-- A campaign: a named snapshot of demand cells and the top leads in them at
-- creation time. lead_ids is capped at 20 (the snapshot size); cells at 50.
CREATE TABLE lead_campaigns (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  cells       jsonb NOT NULL CHECK (jsonb_typeof(cells) = 'array' AND jsonb_array_length(cells) BETWEEN 1 AND 50),
  lead_ids    jsonb NOT NULL CHECK (jsonb_typeof(lead_ids) = 'array' AND jsonb_array_length(lead_ids) <= 20),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX lead_campaigns_tenant_idx ON lead_campaigns (tenant_id, created_at DESC);

-- Same tenant policy as migrations 0001–0019: the row's tenant_id must be
-- the transaction's app.tenant_id. FORCE so the table owner is not exempt.
ALTER TABLE lead_engine_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_engine_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY lead_engine_configs_tenant ON lead_engine_configs
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE lead_engine_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_engine_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY lead_engine_usage_tenant ON lead_engine_usage
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE lead_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_campaigns FORCE ROW LEVEL SECURITY;
CREATE POLICY lead_campaigns_tenant ON lead_campaigns
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

-- No DELETE anywhere: config and usage are billing facts, and a campaign is
-- a record of what was sent to a mailer.
GRANT SELECT, INSERT, UPDATE ON lead_engine_configs TO app_user;
GRANT SELECT, INSERT, UPDATE ON lead_engine_usage TO app_user;
GRANT SELECT, INSERT, UPDATE ON lead_campaigns TO app_user;
