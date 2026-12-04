-- 0049 (PROPOSED, NOT APPLIED): first-party lead signal events.
-- Why a new table: integration_events is only an idempotency claim (no occurrence time, no lead link, no
-- evidence, no verification); speed-to-lead leads live in untyped memory_records; signal_observations are
-- area-level public signals with no per-prospect link. None can carry a per-lead evidence timeline.
-- Append-only: evidence columns can never change (trigger below, plus the app role has no DELETE and may
-- UPDATE only the processing columns). Corrections are NEW rows that supersede (supersedes_event_id).
-- Raw PII is not stored: unmatched events keep only contact_key_hmac, an HMAC-SHA256 of the normalized email or
-- phone under a server-side key; contact_key_version names the key so it can be rotated (re-key by adding
-- new events; old rows keep their version). Message bodies and call audio are
-- never stored here.
-- TRUST BOUNDARY (enforced by the database, not by convention): app_user (request handlers, background jobs)
-- can INSERT only the non-authority columns, so every row it writes is 'unverified'/'tenant_form_token'.
-- Verified rows can only be written by the separate role wos_signal_ingest, which the trusted ingestion path
-- (provider-signature checks, authenticated mailbox sync, signed webhooks) uses on its own connection.
-- The deployment must give that role its own credentials; a request handler must never hold them.
-- Rollback: 0049_lead_signal_events.down.sql
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wos_signal_ingest') THEN
    CREATE ROLE wos_signal_ingest NOLOGIN;
  END IF;
END $$;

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
  verification_status          text NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('verified', 'unverified')),
  verification_method          text NOT NULL DEFAULT 'tenant_form_token' CHECK (verification_method IN ('provider_signature', 'authenticated_mailbox', 'signed_webhook', 'tenant_form_token', 'staff_confirmed')),
  verified_at                  timestamptz,
  evidence_ref                 text NOT NULL CHECK (length(evidence_ref) <= 200),
  evidence_summary             text NOT NULL CHECK (length(evidence_summary) BETWEEN 1 AND 300),
  contact_channel              text NOT NULL CHECK (contact_channel IN ('email', 'sms', 'voice', 'web')),
  contact_key_hmac             text CHECK (contact_key_hmac ~ '^[0-9a-f]{64}$'),
  contact_key_version          smallint CHECK (contact_key_version >= 1),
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
  UNIQUE (tenant_id, source_system, external_event_id),
  FOREIGN KEY (tenant_id, prospect_id) REFERENCES prospects (tenant_id, id) ON DELETE SET NULL (prospect_id),
  FOREIGN KEY (tenant_id, supersedes_event_id) REFERENCES lead_signal_events (tenant_id, id),
  CHECK ((verification_status = 'verified') = (verified_at IS NOT NULL)),
  CHECK (verification_status = 'verified' OR verification_method = 'tenant_form_token'),
  CHECK (occurred_at <= received_at + interval '5 minutes'),
  CHECK ((processing_status = 'processed') = (processed_at IS NOT NULL)),
  CHECK ((contact_key_hmac IS NULL) = (contact_key_version IS NULL)),
  CHECK (supersedes_event_id IS NULL OR supersedes_event_id <> id),
  CHECK (kind <> 'retraction' OR supersedes_event_id IS NOT NULL)
);

CREATE INDEX lead_signal_events_prospect_idx ON lead_signal_events (tenant_id, prospect_id, occurred_at DESC) WHERE prospect_id IS NOT NULL;
CREATE INDEX lead_signal_events_pending_idx ON lead_signal_events (tenant_id, received_at) WHERE processing_status <> 'processed';
CREATE INDEX lead_signal_events_unmatched_idx ON lead_signal_events (tenant_id, contact_key_hmac) WHERE prospect_id IS NULL AND contact_key_hmac IS NOT NULL;
-- An event can be superseded at most once, so chains are linear and a retraction cannot be raced.
CREATE UNIQUE INDEX lead_signal_events_supersedes_once ON lead_signal_events (tenant_id, supersedes_event_id) WHERE supersedes_event_id IS NOT NULL;

-- Append-only guard. Only the processing columns may change, and prospect_id may be filled in once
-- (late matching of an unmatched event) but never re-pointed. Applies to EVERY role including the owner.
-- Processing states are a state machine: received -> processed | failed; failed -> received (explicit retry);
-- processed is terminal. A failed event can never jump to processed, and intelligence_recalculated_at can only
-- be set on a processed row.
CREATE FUNCTION lead_signal_events_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.occurred_at IS DISTINCT FROM OLD.occurred_at OR NEW.received_at IS DISTINCT FROM OLD.received_at
     OR NEW.source_system IS DISTINCT FROM OLD.source_system OR NEW.source_ref IS DISTINCT FROM OLD.source_ref
     OR NEW.external_event_id IS DISTINCT FROM OLD.external_event_id OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.verification_status IS DISTINCT FROM OLD.verification_status OR NEW.verification_method IS DISTINCT FROM OLD.verification_method
     OR NEW.verified_at IS DISTINCT FROM OLD.verified_at OR NEW.evidence_ref IS DISTINCT FROM OLD.evidence_ref
     OR NEW.evidence_summary IS DISTINCT FROM OLD.evidence_summary OR NEW.contact_channel IS DISTINCT FROM OLD.contact_channel
     OR NEW.contact_key_hmac IS DISTINCT FROM OLD.contact_key_hmac OR NEW.contact_key_version IS DISTINCT FROM OLD.contact_key_version
     OR NEW.consent_context IS DISTINCT FROM OLD.consent_context
     OR NEW.supersedes_event_id IS DISTINCT FROM OLD.supersedes_event_id OR NEW.retention_until IS DISTINCT FROM OLD.retention_until
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (OLD.prospect_id IS NOT NULL AND NEW.prospect_id IS NOT NULL AND NEW.prospect_id IS DISTINCT FROM OLD.prospect_id) THEN
    RAISE EXCEPTION 'lead_signal_events is append-only: evidence columns cannot change; add a superseding event instead' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.processing_status IS DISTINCT FROM OLD.processing_status AND NOT (
       (OLD.processing_status = 'received' AND NEW.processing_status IN ('processed', 'failed'))
    OR (OLD.processing_status = 'failed' AND NEW.processing_status = 'received')) THEN
    RAISE EXCEPTION 'invalid processing transition % -> %', OLD.processing_status, NEW.processing_status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.intelligence_recalculated_at IS NOT NULL AND NEW.processing_status <> 'processed' THEN
    RAISE EXCEPTION 'intelligence cannot be marked recalculated before the event is processed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.processing_status = 'processed' AND (NEW.processed_at IS DISTINCT FROM OLD.processed_at
     OR (OLD.intelligence_recalculated_at IS NOT NULL AND NEW.intelligence_recalculated_at IS DISTINCT FROM OLD.intelligence_recalculated_at)) THEN
    RAISE EXCEPTION 'a processed event is terminal' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lead_signal_events_guard BEFORE UPDATE ON lead_signal_events FOR EACH ROW EXECUTE FUNCTION lead_signal_events_guard();

-- Supersession must be valid: same tenant (also the composite FK), target is not itself a retraction, the
-- target is for the same prospect when both are linked, and the superseding event is not older than its target.
CREATE FUNCTION lead_signal_events_supersede_check() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE t lead_signal_events%ROWTYPE;
BEGIN
  IF NEW.supersedes_event_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO t FROM lead_signal_events WHERE tenant_id = NEW.tenant_id AND id = NEW.supersedes_event_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'superseded event not found in this tenant' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF t.kind = 'retraction' THEN RAISE EXCEPTION 'a retraction cannot be superseded' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF t.prospect_id IS NOT NULL AND NEW.prospect_id IS NOT NULL AND t.prospect_id <> NEW.prospect_id THEN
    RAISE EXCEPTION 'superseding event must concern the same lead' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.received_at < t.received_at THEN RAISE EXCEPTION 'superseding event cannot predate its target' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lead_signal_events_supersede_check BEFORE INSERT ON lead_signal_events FOR EACH ROW EXECUTE FUNCTION lead_signal_events_supersede_check();

-- Deletion is for the table owner's erasure/retention path only; truncation never.
CREATE FUNCTION lead_signal_events_no_delete() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'lead_signal_events cannot be truncated' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF current_user <> (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'lead_signal_events'::regclass) THEN
    RAISE EXCEPTION 'only the owner erasure/retention path may delete signal events' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER lead_signal_events_no_delete BEFORE DELETE ON lead_signal_events FOR EACH ROW EXECUTE FUNCTION lead_signal_events_no_delete();
CREATE TRIGGER lead_signal_events_no_truncate BEFORE TRUNCATE ON lead_signal_events FOR EACH STATEMENT EXECUTE FUNCTION lead_signal_events_no_delete();

-- ENABLE ALWAYS: the guards also fire when a superuser sets session_replication_role = replica, which would
-- otherwise silently skip ordinary triggers. A table owner can still ALTER TABLE ... DISABLE TRIGGER; that is a
-- DDL act by the owner credential, which the app never holds (see TRUST BOUNDARY) and which pgaudit/DDL logging
-- should record. The database cannot make its own owner powerless.
ALTER TABLE lead_signal_events ENABLE ALWAYS TRIGGER lead_signal_events_guard;
ALTER TABLE lead_signal_events ENABLE ALWAYS TRIGGER lead_signal_events_supersede_check;
ALTER TABLE lead_signal_events ENABLE ALWAYS TRIGGER lead_signal_events_no_delete;
ALTER TABLE lead_signal_events ENABLE ALWAYS TRIGGER lead_signal_events_no_truncate;

ALTER TABLE lead_signal_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_signal_events FORCE ROW LEVEL SECURITY;
CREATE POLICY lead_signal_events_tenant ON lead_signal_events
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

-- Column-level privileges are the verification boundary. Neither app role can DELETE.
REVOKE ALL ON lead_signal_events FROM PUBLIC;
GRANT SELECT ON lead_signal_events TO app_user, wos_signal_ingest;
-- app_user: every column EXCEPT verification_status / verification_method / verified_at (they default to unverified).
GRANT INSERT (tenant_id, prospect_id, kind, occurred_at, received_at, source_system, source_ref, external_event_id, idempotency_key,
              evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version, consent_context, supersedes_event_id)
  ON lead_signal_events TO app_user;
-- wos_signal_ingest: the same plus the authority columns.
GRANT INSERT (tenant_id, prospect_id, kind, occurred_at, received_at, source_system, source_ref, external_event_id, idempotency_key,
              verification_status, verification_method, verified_at,
              evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version, consent_context, supersedes_event_id)
  ON lead_signal_events TO wos_signal_ingest;
GRANT UPDATE (processing_status, processed_at, processing_error, intelligence_recalculated_at, prospect_id) ON lead_signal_events TO app_user, wos_signal_ingest;
GRANT EXECUTE ON FUNCTION app_current_tenant() TO wos_signal_ingest;
