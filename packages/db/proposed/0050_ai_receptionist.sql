-- 0050 (PROPOSED, NOT APPLIED): AI receptionist sessions, turns, customers, slots.
-- The app stores the same records in memory_records (scope_ref b3rx:* and
-- b3cust:*) until this file is moved into migrations/ after review.
-- Rollback: 0050_ai_receptionist.down.sql
--
-- Why a real table: transcripts do not fit the 2000-character memory cap,
-- and a slot hold needs a row lock instead of a read-modify-write of JSON.

CREATE TABLE receptionist_customers (
  id                    uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name                  text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  phone                 text CHECK (phone IS NULL OR length(phone) <= 20),
  email                 text CHECK (email IS NULL OR length(email) <= 200),
  address               text CHECK (address IS NULL OR length(address) <= 200),
  vehicle_or_job        text CHECK (vehicle_or_job IS NULL OR length(vehicle_or_job) <= 160),
  insurance             text CHECK (insurance IS NULL OR length(insurance) <= 160),
  summary               text CHECK (summary IS NULL OR length(summary) <= 2000),
  transcript_session_id uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  created_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);

CREATE UNIQUE INDEX receptionist_customers_phone ON receptionist_customers (tenant_id, phone) WHERE phone IS NOT NULL;
CREATE INDEX receptionist_customers_email ON receptionist_customers (tenant_id, lower(email)) WHERE email IS NOT NULL;

CREATE TABLE receptionist_sessions (
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id      uuid,
  channel          text NOT NULL CHECK (channel IN ('sms', 'voice')),
  phone            text NOT NULL CHECK (length(phone) BETWEEN 8 AND 20),
  phase            text NOT NULL CHECK (phase IN ('intake', 'offer', 'booked', 'escalated', 'closed')),
  intake           jsonb NOT NULL DEFAULT '{}',
  sandbox          boolean NOT NULL DEFAULT true,
  booked_slot_id   uuid,
  escalate_reason  text CHECK (escalate_reason IS NULL OR length(escalate_reason) <= 40),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES receptionist_customers (tenant_id, id)
);

CREATE INDEX receptionist_sessions_phone ON receptionist_sessions (tenant_id, phone, phase);

CREATE TABLE receptionist_turns (
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  seq        integer NOT NULL CHECK (seq > 0),
  role       text NOT NULL CHECK (role IN ('customer', 'receptionist')),
  body       text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, session_id, seq),
  FOREIGN KEY (tenant_id, session_id) REFERENCES receptionist_sessions (tenant_id, id)
);

CREATE TABLE receptionist_slots (
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  starts_at  timestamptz NOT NULL,
  ends_at    timestamptz NOT NULL,
  label      text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'booked')),
  session_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  CHECK (ends_at > starts_at)
);

CREATE INDEX receptionist_slots_open ON receptionist_slots (tenant_id, starts_at) WHERE status = 'open';

ALTER TABLE receptionist_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE receptionist_customers FORCE ROW LEVEL SECURITY;
CREATE POLICY receptionist_customers_tenant ON receptionist_customers
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE receptionist_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE receptionist_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY receptionist_sessions_tenant ON receptionist_sessions
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE receptionist_turns ENABLE ROW LEVEL SECURITY;
ALTER TABLE receptionist_turns FORCE ROW LEVEL SECURITY;
CREATE POLICY receptionist_turns_tenant ON receptionist_turns
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE receptionist_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE receptionist_slots FORCE ROW LEVEL SECURITY;
CREATE POLICY receptionist_slots_tenant ON receptionist_slots
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE ON receptionist_customers TO app_user;
GRANT SELECT, INSERT, UPDATE ON receptionist_sessions TO app_user;
GRANT SELECT, INSERT ON receptionist_turns TO app_user;
GRANT SELECT, INSERT, UPDATE ON receptionist_slots TO app_user;
