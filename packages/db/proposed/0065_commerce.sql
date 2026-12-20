-- 0065 (PROPOSED, NOT APPLIED): Estimates — the money loop. Draft → sent →
-- viewed → accepted/declined → paid/cancelled, priced in integer cents, with
-- the public share link stored as a token HASH (the raw token only ever lives
-- in the URL). The app does not read this table yet: estimates live in
-- memory_records scope 'est:<uuid>' (counter at 'est:counter') until this
-- file is moved into migrations/ after review.
-- Rollback: 0065_commerce.down.sql
--
-- Why not memory_records long-term: the 2000-char interim cap is why an
-- estimate is limited to 10 line items. A real table removes that ceiling,
-- enforces the status machine and money math in the database, makes the
-- per-tenant EST-nnnn numbering unique, and puts tenant isolation under RLS
-- instead of application discipline.
--
-- No DELETE is granted: an estimate is a financial record. End-of-life is the
-- 'cancelled' status, and won revenue (accepted + paid totals) must stay
-- summable forever.

CREATE TABLE estimates (
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- Per-tenant human number, e.g. EST-1001. The app mints it from a counter.
  number        text NOT NULL CHECK (number ~ '^EST-[0-9]{4,}$'),
  customer_name text NOT NULL CHECK (length(customer_name) BETWEEN 1 AND 120),
  phone         text CHECK (phone IS NULL OR length(phone) BETWEEN 7 AND 32),
  email         text CHECK (email IS NULL OR length(email) <= 200),
  -- Recipient's IANA zone for quiet hours; blank fails closed at the gate.
  timezone      text NOT NULL DEFAULT '' CHECK (length(timezone) <= 64),
  -- [{label: 1..60, qty: >0, unitCents: >=0}], at most 10 lines.
  items         jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) BETWEEN 1 AND 10),
  -- Basis points of subtotal, e.g. 825 = 8.25%.
  tax_rate_bps  integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 3000),
  note          text CHECK (note IS NULL OR length(note) <= 240),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'viewed', 'accepted', 'declined', 'paid', 'cancelled')),
  -- sha256 of the bearer token in /e/<orgId>/<token>. Never the raw token.
  token_hash    text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  currency      text NOT NULL DEFAULT 'usd' CHECK (currency = 'usd'),
  -- Attribution: which lead/campaign this work came from.
  lead_id       text,
  campaign_id   text,
  subtotal_cents integer NOT NULL CHECK (subtotal_cents >= 0),
  tax_cents      integer NOT NULL CHECK (tax_cents >= 0),
  total_cents    integer NOT NULL CHECK (total_cents >= 0),
  signer_name   text CHECK (signer_name IS NULL OR length(signer_name) BETWEEN 2 AND 120),
  -- Owner's attestation of how the money arrived (4..200 chars). We never
  -- auto-charge; 'paid' is recorded, never collected by us.
  paid_note     text CHECK (paid_note IS NULL OR length(paid_note) BETWEEN 4 AND 200),
  -- NULL until a payment link exists; 'mock' until Stripe Connect is configured.
  payment_mode  text CHECK (payment_mode IS NULL OR payment_mode IN ('mock', 'connect')),
  pending_approval_id uuid,
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  viewed_at     timestamptz,
  decided_at    timestamptz,
  paid_at       timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number)
);
-- Public page lookup by bearer token; won-revenue sums by status.
CREATE INDEX estimates_token_idx ON estimates (tenant_id, token_hash);
CREATE INDEX estimates_status_idx ON estimates (tenant_id, status);

ALTER TABLE estimates ENABLE ROW LEVEL SECURITY;
ALTER TABLE estimates FORCE ROW LEVEL SECURITY;
CREATE POLICY estimates_tenant ON estimates
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE ON estimates TO app_user;
