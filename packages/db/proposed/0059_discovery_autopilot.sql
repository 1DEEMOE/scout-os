-- 0059: Acquisition Autopilot. Depends on 0056. PROPOSED: not applied to any real database.
-- Five controls, each independent and OFF by default. Nothing here can reach a customer: the only send record the database accepts is from the labelled mock provider.
-- A draft is immutable once written, so what a person approves is exactly what the (mock) provider is given.

CREATE TABLE autopilot_settings (
  tenant_id               uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  research_automation     boolean NOT NULL DEFAULT false,     -- control 2 (control 1, discovery, is the schedule in 0058)
  message_preparation     boolean NOT NULL DEFAULT false,     -- control 3: write drafts for a person to review
  communication_execution boolean NOT NULL DEFAULT false,     -- control 4: hand an APPROVED draft to the provider (mock only in this release)
  followup_automation     boolean NOT NULL DEFAULT false,     -- control 5: prepare follow-up drafts after a sent introduction goes unanswered
  approved_categories     text[] NOT NULL DEFAULT '{}' CHECK (cardinality(approved_categories) <= 50),   -- empty = nothing is approved for automation
  daily_draft_limit       integer NOT NULL DEFAULT 5 CHECK (daily_draft_limit BETWEEN 1 AND 50),
  daily_send_limit        integer NOT NULL DEFAULT 5 CHECK (daily_send_limit BETWEEN 1 AND 50),
  daily_research_limit    integer NOT NULL DEFAULT 10 CHECK (daily_research_limit BETWEEN 1 AND 100),
  followup_after_days     integer NOT NULL DEFAULT 7 CHECK (followup_after_days BETWEEN 3 AND 60),
  updated_by              text CHECK (length(updated_by) <= 200),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

-- Daily action counters. One atomic upsert takes a slot, so concurrent workers cannot exceed a limit.
CREATE TABLE autopilot_usage (
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  day       date NOT NULL,
  what      text NOT NULL CHECK (what IN ('research', 'draft', 'send')),
  n         integer NOT NULL DEFAULT 0 CHECK (n >= 0),
  PRIMARY KEY (tenant_id, day, what)
);

CREATE TABLE autopilot_exclusions (
  tenant_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider_entity_id text NOT NULL CHECK (length(provider_entity_id) BETWEEN 1 AND 200),   -- the source's stable id, so an exclusion survives re-scans
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  reason             text CHECK (length(reason) <= 300),
  created_by         text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, provider_entity_id)
);

CREATE TABLE autopilot_drafts (
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  entity_id      uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('introduction', 'partnership_inquiry', 'follow_up', 'inbound_response', 'appointment_request', 'quote_request', 'conversation_summary', 'handoff')),
  recipient      text CHECK (length(recipient) <= 254),           -- internal documents have none
  subject        text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  body           text NOT NULL CHECK (length(body) BETWEEN 1 AND 6000),
  evidence       jsonb NOT NULL DEFAULT '[]' CHECK (pg_column_size(evidence) <= 12288),   -- the quotes and sources the text rests on
  basis_hash     text NOT NULL CHECK (basis_hash ~ '^[0-9a-f]{64}$'),
  composer       text NOT NULL CHECK (length(composer) <= 60),     -- how it was written, e.g. "template (no AI)"
  cost_usd       numeric(12,6) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  status         text NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared', 'approved', 'rejected', 'blocked', 'expired', 'sent_mock')),
  status_reason  text CHECK (length(status_reason) <= 400),
  prepared_by    text NOT NULL CHECK (length(prepared_by) BETWEEN 1 AND 200),
  decided_by     text CHECK (length(decided_by) <= 200),
  decided_at     timestamptz,
  prepared_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, entity_id, kind, basis_hash),                  -- idempotent: the same basis never produces a second draft
  FOREIGN KEY (tenant_id, entity_id) REFERENCES discovered_entities (tenant_id, id) ON DELETE CASCADE,
  CHECK (kind IN ('conversation_summary', 'handoff') OR recipient IS NOT NULL),
  CHECK (kind NOT IN ('introduction', 'partnership_inquiry') OR jsonb_array_length(evidence) >= 1),   -- no first-contact draft without evidence
  CHECK (status NOT IN ('approved', 'rejected', 'sent_mock') OR decided_by IS NOT NULL)   -- a decision always names who made it
);
CREATE INDEX autopilot_drafts_recent_idx ON autopilot_drafts (tenant_id, prepared_at DESC);
-- Content is immutable; status only moves forward: prepared -> approved|rejected|blocked|expired, approved -> sent_mock|blocked|expired.
CREATE FUNCTION autopilot_draft_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'drafts are kept as a record' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.entity_id <> OLD.entity_id OR NEW.kind <> OLD.kind OR NEW.recipient IS DISTINCT FROM OLD.recipient OR NEW.subject <> OLD.subject OR NEW.body <> OLD.body
     OR NEW.evidence <> OLD.evidence OR NEW.basis_hash <> OLD.basis_hash OR NEW.composer <> OLD.composer OR NEW.cost_usd <> OLD.cost_usd OR NEW.prepared_by <> OLD.prepared_by OR NEW.prepared_at <> OLD.prepared_at THEN
    RAISE EXCEPTION 'a draft cannot be edited after it is written' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT ((OLD.status = 'prepared' AND NEW.status IN ('approved', 'rejected', 'blocked', 'expired')) OR (OLD.status = 'approved' AND NEW.status IN ('sent_mock', 'blocked', 'expired'))) THEN
    RAISE EXCEPTION 'a draft cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER autopilot_draft_guard BEFORE UPDATE OR DELETE ON autopilot_drafts FOR EACH ROW EXECUTE FUNCTION autopilot_draft_guard();

-- What Autopilot did, recommended, blocked or skipped, and why. Append-only: the history is not editable.
CREATE TABLE autopilot_events (
  id        uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  control   text NOT NULL CHECK (control IN ('discovery', 'research', 'message_preparation', 'communication', 'followup', 'settings')),
  action    text NOT NULL CHECK (length(action) BETWEEN 1 AND 80),
  outcome   text NOT NULL CHECK (outcome IN ('performed', 'recommended', 'blocked', 'skipped')),
  reason    text NOT NULL CHECK (length(reason) BETWEEN 1 AND 400),
  entity_id uuid,
  draft_id  uuid,
  actor     text NOT NULL CHECK (length(actor) BETWEEN 1 AND 200),
  at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id, entity_id) REFERENCES discovered_entities (tenant_id, id) ON DELETE SET NULL (entity_id),
  FOREIGN KEY (tenant_id, draft_id) REFERENCES autopilot_drafts (tenant_id, id) ON DELETE SET NULL (draft_id)
);
CREATE INDEX autopilot_events_recent_idx ON autopilot_events (tenant_id, at DESC);
CREATE TRIGGER autopilot_events_guard BEFORE UPDATE OR DELETE ON autopilot_events FOR EACH ROW EXECUTE FUNCTION discovery_outcome_guard();

-- The only send record this release can hold. provider is CHECK-pinned to 'mock': a live provider cannot be recorded here without a new migration and a new review.
CREATE TABLE autopilot_mock_sends (
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  draft_id   uuid NOT NULL,
  provider   text NOT NULL DEFAULT 'mock' CHECK (provider = 'mock'),
  to_hash    text NOT NULL CHECK (to_hash ~ '^[0-9a-f]{64}$'),
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, draft_id),                                        -- idempotent: one send record per draft
  FOREIGN KEY (tenant_id, draft_id) REFERENCES autopilot_drafts (tenant_id, id) ON DELETE CASCADE
);
CREATE TRIGGER autopilot_mock_sends_guard BEFORE UPDATE OR DELETE ON autopilot_mock_sends FOR EACH ROW EXECUTE FUNCTION discovery_outcome_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['autopilot_settings', 'autopilot_exclusions', 'autopilot_drafts', 'autopilot_events', 'autopilot_mock_sends', 'autopilot_usage'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t || '_tenant', t);
  END LOOP;
END $$;
REVOKE ALL ON autopilot_settings, autopilot_exclusions, autopilot_drafts, autopilot_events, autopilot_mock_sends, autopilot_usage FROM PUBLIC;
GRANT SELECT, INSERT ON autopilot_usage TO app_user;
GRANT UPDATE (n) ON autopilot_usage TO app_user;
GRANT SELECT, INSERT ON autopilot_settings TO app_user;
GRANT UPDATE (research_automation, message_preparation, communication_execution, followup_automation, approved_categories, daily_draft_limit, daily_send_limit, daily_research_limit, followup_after_days, updated_by, updated_at) ON autopilot_settings TO app_user;
GRANT SELECT, INSERT, DELETE ON autopilot_exclusions TO app_user;
GRANT SELECT, INSERT ON autopilot_drafts TO app_user;
GRANT UPDATE (status, status_reason, decided_by, decided_at) ON autopilot_drafts TO app_user;
GRANT SELECT, INSERT ON autopilot_events TO app_user;
GRANT SELECT, INSERT ON autopilot_mock_sends TO app_user;
