-- 0049 (PROPOSED, NOT APPLIED): first-party lead signal events.
-- Why a new table: integration_events is only an idempotency claim (no occurrence time, no lead link, no
-- evidence, no verification); speed-to-lead leads live in untyped memory_records; signal_observations are
-- area-level public signals with no per-prospect link. None can carry a per-lead evidence timeline.
-- Append-only: evidence columns can never change (trigger below, plus the app role has no DELETE and may
-- UPDATE only the processing columns). Corrections are NEW rows that supersede (supersedes_event_id).
-- Raw PII is not stored: unmatched events keep only contact_key_hash, an HMAC-SHA256 (server-side key) of the
-- normalized email or phone, so it cannot be reversed by guessing numbers. Message bodies and call audio are
-- never stored here.
-- Rollback: 0049_lead_signal_events.down.sql
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE lead_signal_events (
  id                           uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id                    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  prospect_id                  uuid,
  kind                         text NOT NULL CHECK (kind IN (
    'quote_request', 'estimate_request', 'contact_form', 'appointment_request',
    'inbound_call', 'missed_call', 'callback_after_missed',
    'inbound_message', 'reply', 'positive_response',
    'rejection', 'unsubscribe', 'do_not_contact', 'invalid_contact',
    'retraction')),
  occurred_at                  timestamptz NOT NULL,
  received_at                  timestamptz NOT NULL DEFAULT now(),
  source_system                text NOT NULL CHECK (source_system IN ('web_form', 'front_desk', 'twilio_voice', 'twilio_sms', 'mailbox_sync', 'signed_webhook', 'staff')),
  source_ref                   text NOT NULL DEFAULT '' CHECK (length(source_ref) <= 80),
  external_event_id            text NOT NULL CHECK (length(external_event_id) BETWEEN 1 AND 200),
  idempotency_key              text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  -- Source authenticity, set only by server-side ingestion code. Never accepted from a request body.
  verification_status          text NOT NULL CHECK (verification_status IN ('verified', 'unverified')),
  verification_method          text NOT NULL CHECK (verification_method IN ('provider_signature', 'authenticated_mailbox', 'signed_webhook', 'tenant_form_token', 'staff_confirmed')),
  verified_at                  timestamptz,
  evidence_ref                 text NOT NULL CHECK (length(evidence_ref) <= 200),
  evidence_summary             text NOT NULL CHECK (length(evidence_summary) BETWEEN 1 AND 300),
  contact_channel              text NOT NULL CHECK (contact_channel IN ('email', 'sms', 'voice', 'web')),
  contact_key_hash             text CHECK (contact_key_hash ~ '^[0-9a-f]{64}$'),
  -- What the contact authorized, separate from authenticity and from intent. Small, structured, no free text PII.
  consent_context              jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(consent_context) = 'object' AND pg_column_size(consent_context) <= 2048),
  processing_status            text NOT NULL DEFAULT 'received' CHECK (processing_status IN ('received', 'processed', 'failed')),
  processed_at                 timestamptz,
  processing_error             text CHECK (length(processing_error) <= 200),
  intelligence_recalculated_at timestamptz,
  supersedes_event_id          uuid,
  retention_until              timestamptz NOT NULL DEFAULT (now() + interval '730 days'),
  created_at                   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, prospect_id) REFERENCES prospects (tenant_id, id) ON DELETE SET NULL (prospect_id),
  FOREIGN KEY (tenant_id, supersedes_event_id) REFERENCES lead_signal_events (tenant_id, id),
  CHECK ((verification_status = 'verified') = (verified_at IS NOT NULL)),
  CHECK (verification_status = 'verified' OR verification_method = 'tenant_form_token'),
  CHECK (occurred_at <= received_at + interval '5 minutes'),
  CHECK ((processing_status = 'processed') = (processed_at IS NOT NULL)),
  CHECK (supersedes_event_id IS NULL OR supersedes_event_id <> id),
  CHECK (kind <> 'retraction' OR supersedes_event_id IS NOT NULL)
);

CREATE INDEX lead_signal_events_prospect_idx ON lead_signal_events (tenant_id, prospect_id, occurred_at DESC) WHERE prospect_id IS NOT NULL;
CREATE INDEX lead_signal_events_pending_idx ON lead_signal_events (tenant_id, received_at) WHERE processing_status <> 'processed';
CREATE INDEX lead_signal_events_unmatched_idx ON lead_signal_events (tenant_id, contact_key_hash) WHERE prospect_id IS NULL AND contact_key_hash IS NOT NULL;
CREATE INDEX lead_signal_events_supersedes_idx ON lead_signal_events (tenant_id, supersedes_event_id) WHERE supersedes_event_id IS NOT NULL;

-- Append-only guard. Only the processing columns may change, and prospect_id may be filled in once
-- (late matching of an unmatched event) but never re-pointed. Applies to every role except a superuser
-- who disables triggers deliberately.
CREATE FUNCTION lead_signal_events_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.occurred_at IS DISTINCT FROM OLD.occurred_at OR NEW.received_at IS DISTINCT FROM OLD.received_at
     OR NEW.source_system IS DISTINCT FROM OLD.source_system OR NEW.source_ref IS DISTINCT FROM OLD.source_ref
     OR NEW.external_event_id IS DISTINCT FROM OLD.external_event_id OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.verification_status IS DISTINCT FROM OLD.verification_status OR NEW.verification_method IS DISTINCT FROM OLD.verification_method
     OR NEW.verified_at IS DISTINCT FROM OLD.verified_at OR NEW.evidence_ref IS DISTINCT FROM OLD.evidence_ref
     OR NEW.evidence_summary IS DISTINCT FROM OLD.evidence_summary OR NEW.contact_channel IS DISTINCT FROM OLD.contact_channel
     OR NEW.contact_key_hash IS DISTINCT FROM OLD.contact_key_hash OR NEW.consent_context IS DISTINCT FROM OLD.consent_context
     OR NEW.supersedes_event_id IS DISTINCT FROM OLD.supersedes_event_id OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (OLD.prospect_id IS NOT NULL AND NEW.prospect_id IS NOT NULL AND NEW.prospect_id IS DISTINCT FROM OLD.prospect_id) THEN
    RAISE EXCEPTION 'lead_signal_events is append-only: evidence columns cannot change; add a superseding event instead' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lead_signal_events_guard BEFORE UPDATE ON lead_signal_events FOR EACH ROW EXECUTE FUNCTION lead_signal_events_guard();

ALTER TABLE lead_signal_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_signal_events FORCE ROW LEVEL SECURITY;
CREATE POLICY lead_signal_events_tenant ON lead_signal_events
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

-- No DELETE for the app role (erasure and retention pruning run as the privileged owner path).
GRANT SELECT, INSERT ON lead_signal_events TO app_user;
GRANT UPDATE (processing_status, processed_at, processing_error, intelligence_recalculated_at, prospect_id) ON lead_signal_events TO app_user;
