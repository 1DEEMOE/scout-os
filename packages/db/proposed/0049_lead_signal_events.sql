-- 0049 (PROPOSED, NOT APPLIED): first-party lead signal events.
-- Why a new table: integration_events is only an idempotency claim (no occurrence time, no lead link, no
-- evidence, no verification); speed-to-lead leads live in untyped memory_records; signal_observations are
-- area-level public signals with no per-prospect link. None can carry a per-lead evidence timeline.
--
-- TRUST MODEL (enforced by the database):
--   app_user            request handlers. May INSERT unverified, UNLINKED website-form events only (RLS policy + column
--                       grants). Cannot set verification fields, received_at, retention, processing state or any prospect
--                       link; cannot supersede; cannot UPDATE or DELETE. A form submission is never attached to a prospect
--                       by the handler that received it: a trusted path links it, and records the basis.
--   wos_signal_ingest   trusted ingestion path (provider-signature checks, authenticated mailbox sync, signed
--                       webhooks, staff-confirmed events). INSERT only; may link at insert with a recorded basis. Source/kind/verification-method combinations
--                       are fixed by table CHECKs, so even this role cannot mint an impossible event.
--   wos_signal_worker   trusted background processor. UPDATE only the processing columns and a one-time prospect link (with
--                       its basis). It cannot mark an event processed for a linked prospect unless the database shows
--                       an intelligence evaluation of that prospect's opportunity at or after the event's receipt.
--   All three roles are NOLOGIN and have no memberships. Deployment must create SEPARATE login principals that are
--   members of exactly one of them, and must not hand those credentials to request handlers.
-- received_at is assigned by the database (now()) and no role may supply or change it.
-- Append-only: evidence columns can never change; corrections are NEW rows that supersede.
-- Raw PII is not stored: unmatched events keep only contact_key_hmac (HMAC-SHA256 of the normalized email/phone under a
-- server-side key) plus contact_key_version for rotation. Message bodies and call audio are never stored here.
-- Erasure/retention deletes are owner-only and need SET LOCAL app.signal_purge_reason (a fixed list of codes) and
-- app.signal_purge_actor (the accountable process or person). Each purged row is logged in the append-only
-- lead_signal_events_purge_log (opaque ids and the reason only, no contact data, no event kind). Deleting an
-- organization cascades through the same trigger, so tenant erasure cannot skip the logging; the erasure executor
-- must set reason 'tenant_erasure' and an actor first, or the delete is refused.
-- ROLE ASSUMPTION: the three roles must not exist, or must carry the marker comment this migration writes. Any other
-- pre-existing role of that name aborts the migration, so rollback can restore the prior state exactly.
-- Rollback: 0049_lead_signal_events.down.sql
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['wos_signal_ingest', 'wos_signal_worker'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      IF coalesce(shobj_description((SELECT oid FROM pg_roles WHERE rolname = r), 'pg_authid'), '') <> 'created by migration 0049' THEN
        RAISE EXCEPTION 'role % already exists and was not created by 0049; refusing to adopt it', r;
      END IF;
    ELSE
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', r);
      EXECUTE format('COMMENT ON ROLE %I IS %L', r, 'created by migration 0049');
    END IF;
  END LOOP;
END $$;

CREATE TABLE lead_signal_events (
  id                           uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id                    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  prospect_id                  uuid,
  prospect_linked_at           timestamptz,
  prospect_link_basis          text CHECK (prospect_link_basis IN ('verified_contact_match', 'form_token', 'staff_confirmed', 'inherited_supersession')),
  kind                         text NOT NULL CHECK (kind IN (
    'quote_request', 'estimate_request', 'contact_form', 'appointment_request',
    'inbound_call', 'missed_call', 'callback_after_missed',
    'inbound_message', 'reply', 'positive_response',
    'rejection', 'unsubscribe', 'do_not_contact', 'invalid_contact',
    'retraction')),
  occurred_at                  timestamptz NOT NULL,
  received_at                  timestamptz NOT NULL DEFAULT now(),
  source_system                text NOT NULL CHECK (source_system IN ('web_form', 'front_desk', 'twilio_voice', 'twilio_sms', 'mailbox_sync', 'signed_webhook', 'staff')),
  -- The specific connected integration (one mailbox, one telephony account, one webhook endpoint).
  source_ref                   text NOT NULL DEFAULT '' CHECK (length(source_ref) <= 80),
  external_event_id            text NOT NULL CHECK (length(external_event_id) BETWEEN 1 AND 200),
  idempotency_key              text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  verification_status          text NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('verified', 'unverified')),
  verification_method          text NOT NULL DEFAULT 'tenant_form_token' CHECK (verification_method IN ('provider_signature', 'authenticated_mailbox', 'signed_webhook', 'tenant_form_token', 'contact_confirmation', 'staff_confirmed')),
  verified_at                  timestamptz,
  evidence_ref                 text NOT NULL CHECK (length(evidence_ref) <= 200),
  evidence_summary             text NOT NULL CHECK (length(evidence_summary) BETWEEN 1 AND 300),
  contact_channel              text NOT NULL CHECK (contact_channel IN ('email', 'sms', 'voice', 'web')),
  contact_key_hmac             text CHECK (contact_key_hmac ~ '^[0-9a-f]{64}$'),
  contact_key_version          smallint CHECK (contact_key_version >= 1),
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
  -- Idempotency is per integration: two mailboxes or two Twilio accounts may reuse an id; one integration may not.
  UNIQUE (tenant_id, source_system, source_ref, external_event_id),
  UNIQUE (tenant_id, source_system, source_ref, idempotency_key),
  FOREIGN KEY (tenant_id, prospect_id) REFERENCES prospects (tenant_id, id) ON DELETE SET NULL (prospect_id),
  FOREIGN KEY (tenant_id, supersedes_event_id) REFERENCES lead_signal_events (tenant_id, id),
  CHECK ((verification_status = 'verified') = (verified_at IS NOT NULL)),
  CHECK (verification_status = 'verified' OR verification_method = 'tenant_form_token'),
  CHECK (occurred_at <= received_at + interval '5 minutes'),
  CHECK ((processing_status = 'processed') = (processed_at IS NOT NULL)),
  CHECK ((contact_key_hmac IS NULL) = (contact_key_version IS NULL)),
  CHECK (supersedes_event_id IS NULL OR supersedes_event_id <> id),
  CHECK (kind <> 'retraction' OR supersedes_event_id IS NOT NULL),
  CHECK (prospect_id IS NULL OR prospect_link_basis IS NOT NULL),
  -- Source contract: which verification method each source can ever carry.
  CHECK (
       (source_system IN ('web_form', 'front_desk') AND verification_method IN ('tenant_form_token', 'contact_confirmation'))
    OR (source_system IN ('twilio_voice', 'twilio_sms') AND verification_method = 'provider_signature' AND verification_status = 'verified')
    OR (source_system = 'mailbox_sync' AND verification_method = 'authenticated_mailbox' AND verification_status = 'verified')
    OR (source_system = 'signed_webhook' AND verification_method = 'signed_webhook' AND verification_status = 'verified')
    OR (source_system = 'staff' AND verification_method = 'staff_confirmed' AND verification_status = 'verified')),
  -- Integration identity is mandatory for every provider-backed source.
  CHECK (source_system IN ('web_form', 'front_desk') OR source_ref <> ''),
  -- Kind contract: which kinds each source may create. Only staff can retract; only messaging/staff can opt out.
  CHECK (
       (source_system IN ('web_form', 'front_desk') AND kind IN ('contact_form', 'quote_request', 'estimate_request', 'appointment_request'))
    OR (source_system = 'twilio_voice' AND kind IN ('inbound_call', 'missed_call', 'callback_after_missed', 'quote_request', 'appointment_request', 'invalid_contact'))
    OR (source_system IN ('twilio_sms', 'mailbox_sync') AND kind IN ('inbound_message', 'reply', 'positive_response', 'rejection', 'unsubscribe', 'do_not_contact', 'invalid_contact', 'quote_request', 'estimate_request', 'appointment_request'))
    OR (source_system = 'signed_webhook' AND kind IN ('contact_form', 'quote_request', 'estimate_request', 'appointment_request', 'inbound_call', 'missed_call', 'inbound_message', 'reply'))
    OR (source_system = 'staff' AND kind IN ('unsubscribe', 'do_not_contact', 'rejection', 'invalid_contact', 'retraction'))),
  CHECK (kind <> 'retraction' OR source_system = 'staff')
);

CREATE INDEX lead_signal_events_prospect_idx ON lead_signal_events (tenant_id, prospect_id, occurred_at DESC) WHERE prospect_id IS NOT NULL;
CREATE INDEX lead_signal_events_pending_idx ON lead_signal_events (tenant_id, received_at) WHERE processing_status <> 'processed';
CREATE INDEX lead_signal_events_unmatched_idx ON lead_signal_events (tenant_id, contact_key_hmac, contact_key_version) WHERE prospect_id IS NULL AND contact_key_hmac IS NOT NULL;
CREATE UNIQUE INDEX lead_signal_events_supersedes_once ON lead_signal_events (tenant_id, supersedes_event_id) WHERE supersedes_event_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS lead_signal_events_purge_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id  uuid NOT NULL,
  event_id   uuid NOT NULL,
  purged_by  text NOT NULL,
  actor      text NOT NULL CHECK (length(actor) BETWEEN 3 AND 80),
  reason     text NOT NULL CHECK (reason IN ('retention_expiry', 'tenant_erasure', 'subject_erasure', 'legal_hold_release', 'owner_correction')),
  purged_at  timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON lead_signal_events_purge_log FROM PUBLIC;
CREATE OR REPLACE FUNCTION lead_signal_purge_log_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION 'lead_signal_events_purge_log is append-only' USING ERRCODE = 'insufficient_privilege';
END $$;
DROP TRIGGER IF EXISTS lead_signal_purge_log_guard_row ON lead_signal_events_purge_log;
DROP TRIGGER IF EXISTS lead_signal_purge_log_guard_stmt ON lead_signal_events_purge_log;
CREATE TRIGGER lead_signal_purge_log_guard_row BEFORE UPDATE OR DELETE ON lead_signal_events_purge_log FOR EACH ROW EXECUTE FUNCTION lead_signal_purge_log_guard();
CREATE TRIGGER lead_signal_purge_log_guard_stmt BEFORE TRUNCATE ON lead_signal_events_purge_log FOR EACH STATEMENT EXECUTE FUNCTION lead_signal_purge_log_guard();
ALTER TABLE lead_signal_events_purge_log ENABLE ALWAYS TRIGGER lead_signal_purge_log_guard_row;
ALTER TABLE lead_signal_events_purge_log ENABLE ALWAYS TRIGGER lead_signal_purge_log_guard_stmt;

-- INSERT: stamp the link time, make a superseding event inherit its target's lead, validate the supersession.
CREATE FUNCTION lead_signal_events_insert_check() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE t lead_signal_events%ROWTYPE;
BEGIN
  IF NEW.supersedes_event_id IS NOT NULL THEN
    SELECT * INTO t FROM lead_signal_events WHERE tenant_id = NEW.tenant_id AND id = NEW.supersedes_event_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'superseded event not found in this tenant' USING ERRCODE = 'foreign_key_violation'; END IF;
    IF t.kind = 'retraction' THEN RAISE EXCEPTION 'a retraction cannot be superseded' USING ERRCODE = 'integrity_constraint_violation'; END IF;
    IF t.prospect_id IS NOT NULL THEN
      IF NEW.prospect_id IS NOT NULL AND NEW.prospect_id <> t.prospect_id THEN
        RAISE EXCEPTION 'superseding event must concern the same lead' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      NEW.prospect_id := t.prospect_id;
      NEW.prospect_link_basis := coalesce(NEW.prospect_link_basis, 'inherited_supersession');
    END IF;
    IF NEW.received_at < t.received_at THEN RAISE EXCEPTION 'superseding event cannot predate its target' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  END IF;
  NEW.prospect_linked_at := CASE WHEN NEW.prospect_id IS NOT NULL THEN now() ELSE NULL END;
  RETURN NEW;
END $$;
CREATE TRIGGER lead_signal_events_insert_check BEFORE INSERT ON lead_signal_events FOR EACH ROW EXECUTE FUNCTION lead_signal_events_insert_check();

-- UPDATE: evidence immutable; processing is a state machine; the prospect link is permanent.
-- A link can be set once (NULL -> lead). It can only become NULL through the foreign key's ON DELETE SET NULL
-- (the only caller that runs this trigger nested, pg_trigger_depth() > 1), and a cleared link can never be re-set.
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
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.prospect_linked_at IS DISTINCT FROM OLD.prospect_linked_at THEN
    RAISE EXCEPTION 'lead_signal_events is append-only: evidence columns cannot change; add a superseding event instead' USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF NEW.prospect_link_basis IS DISTINCT FROM OLD.prospect_link_basis
     AND NOT (OLD.prospect_link_basis IS NULL AND OLD.prospect_id IS NULL AND NEW.prospect_id IS NOT NULL) THEN
    RAISE EXCEPTION 'the basis of a lead association cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF NEW.prospect_id IS DISTINCT FROM OLD.prospect_id THEN
    IF OLD.prospect_id IS NOT NULL THEN
      IF NEW.prospect_id IS NOT NULL OR pg_trigger_depth() <= 1 THEN
        RAISE EXCEPTION 'a lead association is permanent and cannot be cleared or moved' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      -- legitimate ON DELETE SET NULL from the prospects foreign key: the link is cleared, linked_at is kept
    ELSE
      IF OLD.prospect_linked_at IS NOT NULL THEN
        RAISE EXCEPTION 'a cleared lead association cannot be re-linked' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      -- late association must stay consistent with both ends of any supersession
      IF EXISTS (SELECT 1 FROM lead_signal_events e WHERE e.tenant_id = OLD.tenant_id AND e.id = OLD.supersedes_event_id AND e.prospect_id IS NOT NULL AND e.prospect_id <> NEW.prospect_id)
         OR EXISTS (SELECT 1 FROM lead_signal_events e WHERE e.tenant_id = OLD.tenant_id AND e.supersedes_event_id = OLD.id AND e.prospect_id IS NOT NULL AND e.prospect_id <> NEW.prospect_id) THEN
        RAISE EXCEPTION 'association conflicts with a superseding or superseded event' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      NEW.prospect_linked_at := now();
    END IF;
  END IF;

  IF NEW.processing_status IS DISTINCT FROM OLD.processing_status AND NOT (
       (OLD.processing_status = 'received' AND NEW.processing_status IN ('processed', 'failed'))
    OR (OLD.processing_status = 'failed' AND NEW.processing_status = 'received')) THEN
    RAISE EXCEPTION 'invalid processing transition % -> %', OLD.processing_status, NEW.processing_status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- An event tied to a lead is only 'processed' when the database shows that the lead's opportunity was evaluated at or
  -- after the event was received. The worker cannot claim processing that left no evaluation behind.
  IF NEW.processing_status = 'processed' AND NEW.prospect_id IS NOT NULL
     AND (OLD.processing_status <> 'processed' OR OLD.prospect_id IS NULL) THEN
    IF NEW.intelligence_recalculated_at IS NULL OR NEW.intelligence_recalculated_at < NEW.received_at
       OR NOT EXISTS (SELECT 1 FROM opportunities o
                      WHERE o.tenant_id = NEW.tenant_id AND o.prospect_id = NEW.prospect_id
                        AND nullif(o.explanation #>> '{intelligence,evaluatedAt}', '') IS NOT NULL
                        AND (o.explanation #>> '{intelligence,evaluatedAt}')::timestamptz >= NEW.received_at) THEN
      RAISE EXCEPTION 'cannot mark a linked event processed: no intelligence evaluation at or after its receipt' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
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

-- DELETE/TRUNCATE: owner path only, with a stated reason, always logged. Never truncate.
CREATE FUNCTION lead_signal_events_no_delete() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE why text := nullif(current_setting('app.signal_purge_reason', true), '');
        who text := nullif(current_setting('app.signal_purge_actor', true), '');
BEGIN
  IF TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'lead_signal_events cannot be truncated' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF current_user <> (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'lead_signal_events'::regclass) THEN
    RAISE EXCEPTION 'only the owner erasure/retention path may delete signal events' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF why IS NULL OR who IS NULL THEN RAISE EXCEPTION 'deleting signal events requires SET LOCAL app.signal_purge_reason and app.signal_purge_actor' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF why NOT IN ('retention_expiry', 'tenant_erasure', 'subject_erasure', 'legal_hold_release', 'owner_correction') THEN
    RAISE EXCEPTION 'unknown purge reason %', why USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  INSERT INTO lead_signal_events_purge_log (tenant_id, event_id, purged_by, actor, reason) VALUES (OLD.tenant_id, OLD.id, session_user, who, why);
  RETURN OLD;
END $$;
CREATE TRIGGER lead_signal_events_no_delete BEFORE DELETE ON lead_signal_events FOR EACH ROW EXECUTE FUNCTION lead_signal_events_no_delete();
CREATE TRIGGER lead_signal_events_no_truncate BEFORE TRUNCATE ON lead_signal_events FOR EACH STATEMENT EXECUTE FUNCTION lead_signal_events_no_delete();

-- ENABLE ALWAYS: guards also fire under session_replication_role = replica. A table owner can still ALTER TABLE ...
-- DISABLE TRIGGER; that needs the owner credential, which the app never holds. DDL audit logging should record it.
ALTER TABLE lead_signal_events ENABLE ALWAYS TRIGGER lead_signal_events_insert_check;
ALTER TABLE lead_signal_events ENABLE ALWAYS TRIGGER lead_signal_events_guard;
ALTER TABLE lead_signal_events ENABLE ALWAYS TRIGGER lead_signal_events_no_delete;
ALTER TABLE lead_signal_events ENABLE ALWAYS TRIGGER lead_signal_events_no_truncate;

ALTER TABLE lead_signal_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_signal_events FORCE ROW LEVEL SECURITY;
CREATE POLICY lead_signal_events_read ON lead_signal_events FOR SELECT USING (tenant_id = app_current_tenant());
-- Request handlers: unverified website-form evidence only.
CREATE POLICY lead_signal_events_insert_web ON lead_signal_events FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_current_tenant() AND source_system = 'web_form' AND verification_status = 'unverified' AND prospect_id IS NULL
              AND kind IN ('contact_form', 'quote_request', 'estimate_request', 'appointment_request'));
CREATE POLICY lead_signal_events_insert_trusted ON lead_signal_events FOR INSERT TO wos_signal_ingest
  WITH CHECK (tenant_id = app_current_tenant());
CREATE POLICY lead_signal_events_update_worker ON lead_signal_events FOR UPDATE TO wos_signal_worker
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
-- DELETE: needed for the owner's erasure/retention path and for ON DELETE CASCADE from organizations. No app role holds
-- the DELETE privilege, and the trigger above restricts it to the owner.
CREATE POLICY lead_signal_events_purge ON lead_signal_events FOR DELETE USING (true);

REVOKE ALL ON lead_signal_events FROM PUBLIC;
GRANT SELECT ON lead_signal_events TO app_user, wos_signal_ingest, wos_signal_worker;
-- app_user: no received_at, no verification columns, no supersession, no processing, no retention.
GRANT INSERT (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key,
              evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version, consent_context)
  ON lead_signal_events TO app_user;
GRANT INSERT (tenant_id, prospect_id, prospect_link_basis, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key,
              verification_status, verification_method, verified_at,
              evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version, consent_context, supersedes_event_id)
  ON lead_signal_events TO wos_signal_ingest;
GRANT UPDATE (processing_status, processed_at, processing_error, intelligence_recalculated_at, prospect_id, prospect_link_basis) ON lead_signal_events TO wos_signal_worker;
-- The worker reads only what the processed-guard needs from opportunities (RLS still confines it to the tenant).
GRANT SELECT (tenant_id, prospect_id, explanation) ON opportunities TO wos_signal_worker;
GRANT EXECUTE ON FUNCTION app_current_tenant() TO wos_signal_ingest, wos_signal_worker;
