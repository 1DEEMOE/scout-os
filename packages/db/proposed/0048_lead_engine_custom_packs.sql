-- 0048 (PROPOSED, NOT APPLIED): owner-built Lead Engine industry packs.
-- The CHECK constraints mirror validateCustomDef in
-- packages/core/src/lead-engine/custom-packs.ts exactly, so a pack that the
-- app would refuse can never exist in the table. The app stores packs in
-- memory_records ('lead-custom-pack:<uuid>') until this file is moved into
-- migrations/ after review.
-- Rollback: 0048_lead_engine_custom_packs.down.sql

CREATE TABLE lead_engine_custom_packs (
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  label              text NOT NULL CHECK (length(label) BETWEEN 3 AND 60),
  summary            text NOT NULL CHECK (length(summary) BETWEEN 1 AND 180),
  signal_kinds       jsonb NOT NULL CHECK (jsonb_typeof(signal_kinds) = 'array' AND jsonb_array_length(signal_kinds) BETWEEN 1 AND 8),
  season_multipliers jsonb NOT NULL CHECK (jsonb_typeof(season_multipliers) = 'array' AND jsonb_array_length(season_multipliers) = 12),
  questions          jsonb NOT NULL CHECK (jsonb_typeof(questions) = 'array' AND jsonb_array_length(questions) BETWEEN 3 AND 6),
  stages             jsonb NOT NULL CHECK (jsonb_typeof(stages) = 'array' AND jsonb_array_length(stages) BETWEEN 3 AND 8),
  sms_template       text NOT NULL CHECK (length(sms_template) BETWEEN 20 AND 280),
  why_relevant       text NOT NULL CHECK (length(why_relevant) BETWEEN 20 AND 220),
  limitations        text NOT NULL CHECK (length(limitations) BETWEEN 20 AND 400),
  created_by         text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX lead_engine_custom_packs_tenant_idx ON lead_engine_custom_packs (tenant_id, created_at DESC);

ALTER TABLE lead_engine_custom_packs ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_engine_custom_packs FORCE ROW LEVEL SECURITY;
CREATE POLICY lead_engine_custom_packs_tenant ON lead_engine_custom_packs
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

-- No DELETE: a pack may be referenced by lead_engine_configs.pack_id and by
-- opportunities.vertical ('custom:<id>'); an unused pack is retired by the
-- app switching config away from it, not by deleting history.
GRANT SELECT, INSERT, UPDATE ON lead_engine_custom_packs TO app_user;
