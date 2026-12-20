-- 0066 (PROPOSED, NOT APPLIED): Website chat widget + AI receptionist.
-- chat_widget_configs holds the one-per-tenant widget setting; the widget
-- rides the front-desk channel token, so pausing the desk closes the widget
-- too. chat_widget_messages is the immutable record of what visitors wrote;
-- receptionist_drafts holds the AI's draft (and only the draft) for an inbox
-- task. The app does not read these tables yet: config lives at memory_records
-- scope 'chatw:config', message markers at 'chatw:msg:<channelId>:<clientId>',
-- and drafts at 'rxn:<taskId>' until this file is moved into migrations/
-- after review.
-- Rollback: 0066_chat_receptionist.down.sql
--
-- No DELETE is granted on chat_widget_messages: a customer's own words are
-- evidence in any dispute about consent, so the record stays. Drafts are not
-- evidence, but nothing in the app deletes them either, so no DELETE there.
--
-- channel_id / contact_id / task_id deliberately carry no cross-table FKs:
-- the interim store has none, the ids are uuids, and tenant isolation is
-- enforced by RLS rather than by referential topology.

CREATE TABLE chat_widget_configs (
  tenant_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  enabled     boolean NOT NULL DEFAULT false,
  greeting    text NOT NULL DEFAULT '' CHECK (length(greeting) <= 200),
  updated_by  text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id)
);

ALTER TABLE chat_widget_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_widget_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY chat_widget_configs_tenant ON chat_widget_configs
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE ON chat_widget_configs TO app_user;

CREATE TABLE chat_widget_messages (
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- The front-desk channel whose token the widget was embedded with.
  channel_id        uuid NOT NULL,
  contact_id        uuid NOT NULL,
  -- Client-generated id; the UNIQUE below makes a retried submit file once.
  client_message_id text NOT NULL CHECK (client_message_id ~ '^[A-Za-z0-9_-]{8,80}$'),
  body              text NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  -- sha256 of the submitter's IP for abuse review. Never the raw IP.
  ip_hash           text NOT NULL CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, channel_id, client_message_id)
);
CREATE INDEX chat_widget_messages_contact_idx ON chat_widget_messages (tenant_id, contact_id);

ALTER TABLE chat_widget_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_widget_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY chat_widget_messages_tenant ON chat_widget_messages
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT ON chat_widget_messages TO app_user;

CREATE TABLE receptionist_drafts (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- The inbox task whose customer message this answers. One draft per task.
  task_id     uuid NOT NULL,
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
  provider    text NOT NULL CHECK (length(provider) BETWEEN 1 AND 40),
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'queued')),
  -- Set when the draft is handed to the tier-2 send card. The draft itself
  -- is never a send; approval + the compliance choke point still gate it.
  approval_id uuid,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, task_id)
);

ALTER TABLE receptionist_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE receptionist_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY receptionist_drafts_tenant ON receptionist_drafts
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE ON receptionist_drafts TO app_user;
