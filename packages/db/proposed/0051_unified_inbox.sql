-- 0051 (PROPOSED, NOT APPLIED): one desk thread per customer.
-- The app stores threads in memory_records (scope_ref b3in:*) until this file
-- is moved into migrations/ after review.
-- Rollback: 0051_unified_inbox.down.sql
--
-- customer_id is the receptionist_customers id once 0050 is adopted. It is not
-- a foreign key here so each proposal can be reviewed on its own.
-- Messages are append-only. A draft is a message with draft = true. Delivery
-- is constrained to not_sent: this table does not record a provider send.

CREATE TABLE unified_threads (
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id      uuid NOT NULL,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'waiting', 'closed')),
  assignee_user_id text,
  last_channel     text NOT NULL CHECK (last_channel IN ('sms', 'email', 'web_form', 'call_summary')),
  preview          text NOT NULL DEFAULT '' CHECK (length(preview) <= 120),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, customer_id)
);

CREATE INDEX unified_threads_status ON unified_threads (tenant_id, status, updated_at DESC);

CREATE TABLE unified_messages (
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  thread_id       uuid NOT NULL,
  channel         text NOT NULL CHECK (channel IN ('sms', 'email', 'web_form', 'call_summary')),
  direction       text NOT NULL CHECK (direction IN ('in', 'out')),
  body            text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  draft           boolean NOT NULL DEFAULT false,
  delivery        text NOT NULL DEFAULT 'not_sent' CHECK (delivery = 'not_sent'),
  sent_by_user_id text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, thread_id) REFERENCES unified_threads (tenant_id, id)
);

CREATE INDEX unified_messages_thread ON unified_messages (tenant_id, thread_id, created_at);

ALTER TABLE unified_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE unified_threads FORCE ROW LEVEL SECURITY;
CREATE POLICY unified_threads_tenant ON unified_threads
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE unified_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE unified_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY unified_messages_tenant ON unified_messages
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE ON unified_threads TO app_user;
GRANT SELECT, INSERT ON unified_messages TO app_user;
