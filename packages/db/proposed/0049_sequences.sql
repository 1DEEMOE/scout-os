-- 0049 (PROPOSED, NOT APPLIED): Follow-up sequences — templates (ordered
-- steps) and per-contact enrollments with a CHECK-constrained state machine.
-- The app does not read these tables yet: templates live in memory_records
-- scope 'seq:tpl:<uuid>' and enrollments at 'seq:enr:<uuid>' until this file
-- is moved into migrations/ after review.
-- Rollback: 0049_sequences.down.sql
--
-- Why not memory_records long-term: the 2000-char interim cap is why a
-- template is limited to 5 steps of 280 chars and an enrollment keeps only 6
-- history entries. Real tables remove those ceilings, enforce the state
-- machine in the database, and put tenant isolation under RLS instead of
-- application discipline.

-- A named, ordered follow-up plan. steps is an array of
-- {kind: sms|call_task, delayMinutes: 0..10080, body: 1..280}.
CREATE TABLE sequence_templates (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  steps       jsonb NOT NULL CHECK (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) BETWEEN 1 AND 5),
  active      boolean NOT NULL DEFAULT true,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX sequence_templates_tenant_idx ON sequence_templates (tenant_id, created_at DESC);

-- One contact's walk through a template. States are terminal once left:
-- stopped_reply (the contact texted in), stopped_optout (STOP or a gate
-- refusal), completed, cancelled. step_index is the next step to prepare;
-- next_run_at is when. history is the append-only step record
-- ({s, r, at, reason?} entries). No DELETE: an enrollment is a compliance
-- record of who was contacted and why the chasing stopped.
CREATE TABLE sequence_enrollments (
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  template_id  uuid NOT NULL,
  contact_name text NOT NULL CHECK (length(contact_name) BETWEEN 1 AND 120),
  phone        text NOT NULL CHECK (length(phone) BETWEEN 7 AND 32),
  timezone     text NOT NULL DEFAULT '' CHECK (length(timezone) <= 64),
  source       text NOT NULL CHECK (source IN ('manual', 'campaign', 'lead_form')),
  source_id    text,
  state        text NOT NULL CHECK (state IN ('active', 'awaiting_approval', 'completed', 'stopped_reply', 'stopped_optout', 'cancelled')),
  step_index   integer NOT NULL DEFAULT 0 CHECK (step_index BETWEEN 0 AND 5),
  next_run_at  timestamptz NOT NULL,
  history      jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(history) = 'array'),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES sequence_templates (tenant_id, id)
);
-- The runner's due-scan and the reply/opt-out stop's phone lookup.
CREATE INDEX sequence_enrollments_due_idx ON sequence_enrollments (tenant_id, next_run_at) WHERE state IN ('active', 'awaiting_approval');
CREATE INDEX sequence_enrollments_phone_idx ON sequence_enrollments (tenant_id, phone) WHERE state IN ('active', 'awaiting_approval');

ALTER TABLE sequence_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE sequence_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY sequence_templates_tenant ON sequence_templates
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE sequence_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sequence_enrollments FORCE ROW LEVEL SECURITY;
CREATE POLICY sequence_enrollments_tenant ON sequence_enrollments
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE ON sequence_templates TO app_user;
GRANT SELECT, INSERT, UPDATE ON sequence_enrollments TO app_user;
