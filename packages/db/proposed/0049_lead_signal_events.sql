-- 0049 (PROPOSED, NOT APPLIED): first-party lead signal events.
-- Why a new table: integration_events is only an idempotency claim (no occurrence time, no lead link, no
-- evidence, no verification); speed-to-lead leads live in untyped memory_records; signal_observations are
-- area-level public signals with no per-prospect link. None can carry a per-lead evidence timeline.
--
-- TRUST MODEL (enforced by the database):
--   app_user            request handlers. May INSERT unverified, UNLINKED website-form events only (RLS policy + column
--                       grants). Cannot set verification fields, received_at, retention, processing state or any prospect
--                       link; cannot supersede; cannot UPDATE or DELETE.
--   wos_signal_ingest   trusted ingestion path (provider-signature checks, authenticated mailbox sync, signed webhooks,
--                       staff-confirmed events). INSERT only; may link at insert with a recorded basis.
--   wos_signal_worker   trusted background processor. UPDATE only processing_status, processing_error, and a one-time
--                       prospect link with its basis. processed_at and intelligence_recalculated_at are STAMPED BY THE
--                       DATABASE (clock_timestamp()) on the transition to processed, never supplied. A linked event can
--                       only become processed when the prospect's opportunity shows an evaluation at or after receipt.
--   All three roles are NOLOGIN with no memberships. Deployment must create SEPARATE login principals, each a member of
--   exactly one role, and must never give those credentials to request handlers.
-- TIME: received_at defaults to clock_timestamp() (the instant of the INSERT, not now() = transaction start) and no role
--   may supply or change it. occurred_at is the source's claim and is capped at received_at + 5 minutes.
-- PRIVACY: no raw contact data or message bodies. Unmatched events keep only contact_key_hmac (HMAC-SHA256 of the
--   normalized email/phone under a server-side key) plus contact_key_version for rotation. consent_context is an
--   allowlisted schema (see lead_signal_consent_context_valid). evidence_ref is an opaque reference (provider SID, or a
--   SHA-256 of a message id), never an address; evidence_summary is rejected if it contains an email address or a phone
--   number pattern, and the ingestion code builds it from templates, never from message text.
-- CONSENT: consent_context is DESCRIPTIVE METADATA about what the source recorded, validated only for shape and allowed
--   values. It is NOT a consent ledger and never authorizes contact: a valid object (even scope 'marketing_email') does not mean
--   anyone may be messaged. Channel authorization, opt-outs and contact eligibility live in their own enforceable logic.
-- TEXT FILTER: lead_signal_text_clean is a best-effort backstop, not PII detection (unusual separators or partial numbers can
--   pass). Ingestion must build summaries from fixed templates and evidence_ref from opaque identifiers; never message bodies.
-- CHAINS: a supersession chain is locked per chain (advisory lock on its oldest event) by every writer of the chain (link,
--   supersede, purge), is linked or unlinked as a whole, and is retained/purged as a unit (see lead_signal_events_no_delete).
-- PURGE: deletes are owner-only and need SET LOCAL app.signal_purge_reason (a fixed list of codes). The accountable
--   identity is the AUTHENTICATED database principal (session_user), recorded with the connection details in the
--   append-only lead_signal_events_purge_log. The reason is an asserted intent, not an authenticated fact. Run each
--   purge process under its own login (retention sweeper, tenant eraser) so session_user names the process. A human or
--   service name in a session setting would be unauthenticated, so none is accepted. Deleting an organization cascades
--   through the same trigger; the erasure executor must set reason 'tenant_erasure' first.
-- ROLE ASSUMPTION: the two roles must not exist, or must carry the marker comment this migration writes; any other
--   pre-existing role aborts the migration. A pre-existing purge-log table must match the expected shape and owner.
-- Rollback: 0049_lead_signal_events.down.sql
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE r text; rr pg_roles%ROWTYPE;
BEGIN
  IF current_setting('server_version_num')::int < 160000 THEN
    RAISE EXCEPTION 'migration 0049 requires PostgreSQL 16 or later (role membership inherit/set options)';
  END IF;
  FOREACH r IN ARRAY ARRAY['wos_signal_ingest', 'wos_signal_worker'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      -- A comment is only a claim of ownership. An existing role is adopted only if it is ALSO in exactly the state this
      -- migration would have created: marker present AND (validated below) no elevated attribute, membership or setting.
      IF coalesce(shobj_description((SELECT oid FROM pg_roles WHERE rolname = r), 'pg_authid'), '') <> 'created by migration 0049' THEN
        RAISE EXCEPTION 'role % already exists and was not created by 0049; refusing to adopt it', r;
      END IF;
    ELSE
      -- The intended migration principal (wos_owner) is NOSUPERUSER NOCREATEROLE and cannot create roles. Role provisioning is a
      -- separate, explicitly privileged bootstrap: B001_bootstrap_roles_signal_ingest.sql, run once by the administrative principal.
      IF NOT (SELECT rolsuper OR rolcreaterole FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'role % does not exist and the migration principal cannot create roles; run B001_bootstrap_roles_signal_ingest.sql as the administrative principal first', r;
      END IF;
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', r);
      EXECUTE format('COMMENT ON ROLE %I IS %L', r, 'created by migration 0049');
    END IF;
    -- Validate the final state of BOTH fresh and adopted roles.
    SELECT * INTO rr FROM pg_roles WHERE rolname = r;
    IF rr.rolcanlogin OR rr.rolsuper OR rr.rolcreatedb OR rr.rolcreaterole OR rr.rolreplication OR rr.rolbypassrls THEN
      RAISE EXCEPTION 'role % carries an elevated attribute (login/superuser/createdb/createrole/replication/bypassrls); refusing to adopt it', r;
    END IF;
    IF rr.rolconfig IS NOT NULL OR EXISTS (SELECT 1 FROM pg_db_role_setting WHERE setrole = rr.oid) THEN
      RAISE EXCEPTION 'role % has per-role configuration settings; refusing to adopt it', r;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member = rr.oid) THEN
      RAISE EXCEPTION 'role % is a member of other roles (inherited privileges); refusing to adopt it', r;
    END IF;
    -- Members that can inherit the role's privileges or SET ROLE to it are refused. A membership that carries ONLY the ADMIN option
    -- (inherit false, set false) confers no privileges; PostgreSQL 16 creates exactly that for a CREATEROLE principal that creates
    -- the role (the bootstrap principal), so it is tolerated and documented.
    IF EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = rr.oid AND (inherit_option OR set_option)) THEN
      RAISE EXCEPTION 'role % has member roles that inherit its privileges; refusing to adopt it (revoke the memberships, then re-apply)', r;
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION lead_signal_consent_context_valid(c jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT jsonb_typeof(c) = 'object'
    AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(c) k WHERE k NOT IN ('scope', 'basis', 'channel', 'recorded_at', 'revoked', 'policy_version'))
    AND (NOT c ? 'scope' OR (jsonb_typeof(c -> 'scope') = 'string' AND c ->> 'scope' IN ('respond_to_request', 'marketing_email', 'marketing_sms', 'none')))
    AND (NOT c ? 'basis' OR (jsonb_typeof(c -> 'basis') = 'string' AND c ->> 'basis' IN ('inbound_request', 'form_checkbox', 'keyword_start', 'staff_recorded', 'none')))
    AND (NOT c ? 'channel' OR (jsonb_typeof(c -> 'channel') = 'string' AND c ->> 'channel' IN ('email', 'sms', 'voice', 'web')))
    AND (NOT c ? 'recorded_at' OR (jsonb_typeof(c -> 'recorded_at') = 'string' AND c ->> 'recorded_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$'))
    AND (NOT c ? 'revoked' OR jsonb_typeof(c -> 'revoked') = 'boolean')
    AND (NOT c ? 'policy_version' OR (jsonb_typeof(c -> 'policy_version') = 'string' AND c ->> 'policy_version' ~ '^v[0-9]{1,3}(\.[0-9]{1,3}){0,2}$'))
$$;

-- evidence_summary hygiene: no email address, no phone-number pattern, no long digit run.
CREATE FUNCTION lead_signal_text_clean(t text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT t !~ '[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+'
     AND t !~ '[0-9]{7,}'
     AND t !~ '\(?[0-9]{3}\)?[ .-][0-9]{3}[ .-][0-9]{4}'
     AND t !~ '\+[0-9][0-9 .-]{7,}'
$$;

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
  received_at                  timestamptz NOT NULL DEFAULT clock_timestamp(),
  source_system                text NOT NULL CHECK (source_system IN ('web_form', 'front_desk', 'twilio_voice', 'twilio_sms', 'mailbox_sync', 'signed_webhook', 'staff')),
  -- The specific connected integration (one mailbox, one telephony account, one webhook endpoint). Opaque, no whitespace.
  source_ref                   text NOT NULL DEFAULT '' CHECK (length(source_ref) <= 80 AND source_ref ~ '^[A-Za-z0-9:_./-]*$'),
  external_event_id            text NOT NULL CHECK (length(external_event_id) BETWEEN 1 AND 200 AND external_event_id ~ '^[A-Za-z0-9:_./-]+$'),
  idempotency_key              text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200 AND idempotency_key ~ '^[A-Za-z0-9:_./-]+$'),
  verification_status          text NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('verified', 'unverified')),
  verification_method          text NOT NULL DEFAULT 'tenant_form_token' CHECK (verification_method IN ('provider_signature', 'authenticated_mailbox', 'signed_webhook', 'tenant_form_token', 'contact_confirmation', 'staff_confirmed')),
  verified_at                  timestamptz,
  evidence_ref                 text NOT NULL CHECK (evidence_ref ~ '^[A-Za-z0-9:_./-]{1,200}$'),
  evidence_summary             text NOT NULL CHECK (length(evidence_summary) BETWEEN 1 AND 300 AND lead_signal_text_clean(evidence_summary)),
  contact_channel              text NOT NULL CHECK (contact_channel IN ('email', 'sms', 'voice', 'web')),
  contact_key_hmac             text CHECK (contact_key_hmac ~ '^[0-9a-f]{64}$'),
  contact_key_version          smallint CHECK (contact_key_version >= 1),
  consent_context              jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (lead_signal_consent_context_valid(consent_context) AND pg_column_size(consent_context) <= 512),
  processing_status            text NOT NULL DEFAULT 'received' CHECK (processing_status IN ('received', 'processed', 'failed')),
  processed_at                 timestamptz,
  processing_error             text CHECK (length(processing_error) <= 200 AND lead_signal_text_clean(processing_error)),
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
  -- DEFERRED so a whole supersession chain can be purged as one unit (see lead_signal_events_no_delete); the insert trigger still validates the target immediately.
  FOREIGN KEY (tenant_id, supersedes_event_id) REFERENCES lead_signal_events (tenant_id, id) DEFERRABLE INITIALLY DEFERRED,
  CHECK ((verification_status = 'verified') = (verified_at IS NOT NULL)),
  CHECK (verification_status = 'verified' OR verification_method = 'tenant_form_token'),
  CHECK (occurred_at <= received_at + interval '5 minutes'),
  CHECK ((processing_status = 'processed') = (processed_at IS NOT NULL)),
  CHECK ((contact_key_hmac IS NULL) = (contact_key_version IS NULL)),
  CHECK (supersedes_event_id IS NULL OR supersedes_event_id <> id),
  CHECK (kind <> 'retraction' OR supersedes_event_id IS NOT NULL),
  CHECK (prospect_id IS NULL OR prospect_link_basis IS NOT NULL),
  -- Source contract: the only verification combinations each source can ever carry. A form token proves which tenant's
  -- form was used, not who the contact is, so a form event is verified only through contact_confirmation.
  CHECK (
       (source_system IN ('web_form', 'front_desk') AND ((verification_method = 'tenant_form_token' AND verification_status = 'unverified')
                                                      OR (verification_method = 'contact_confirmation' AND verification_status = 'verified')))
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
-- Unmatched-contact lookup: query each ACTIVE key version, e.g. (contact_key_hmac, contact_key_version) IN ((h_old, 1), (h_new, 2)).
CREATE INDEX lead_signal_events_unmatched_idx ON lead_signal_events (tenant_id, contact_key_hmac, contact_key_version) WHERE prospect_id IS NULL AND contact_key_hmac IS NOT NULL;
CREATE UNIQUE INDEX lead_signal_events_supersedes_once ON lead_signal_events (tenant_id, supersedes_event_id) WHERE supersedes_event_id IS NOT NULL;

-- Purge log. A table that already exists (kept by an earlier rollback) is adopted only if its shape, owner, constraints AND
-- security configuration match; unexpected ACL entries are REVOKED (explicit policy) and the final state is verified for
-- fresh and adopted tables alike. Policies, rewrite rules, inheritance, row security and foreign triggers are REFUSED.
DO $$
DECLARE shape text; g oid; gname text; l regclass; col record;
BEGIN
  IF to_regclass('public.lead_signal_events_purge_log') IS NOT NULL THEN
    l := 'public.lead_signal_events_purge_log'::regclass;
    SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod), ',' ORDER BY attnum) INTO shape
      FROM pg_attribute WHERE attrelid = l AND attnum > 0 AND NOT attisdropped;
    IF shape IS DISTINCT FROM 'id:bigint,tenant_id:uuid,event_id:uuid,purged_by:text,ran_as:text,client_addr:inet,backend_pid:integer,txid:bigint,reason:text,purged_at:timestamp with time zone'
       OR (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = l) <> current_user
       OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = l AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%tenant_erasure%') THEN
      RAISE EXCEPTION 'lead_signal_events_purge_log already exists with an incompatible shape, owner or constraints; refusing to adopt it';
    END IF;
    IF (SELECT relkind <> 'r' OR relispartition OR relhassubclass OR relrowsecurity OR relforcerowsecurity OR relhasrules FROM pg_class WHERE oid = l)
       OR EXISTS (SELECT 1 FROM pg_inherits WHERE inhrelid = l OR inhparent = l)
       OR EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = l)
       OR EXISTS (SELECT 1 FROM pg_rewrite WHERE ev_class = l)
       OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = l AND NOT tgisinternal AND tgname NOT IN ('lead_signal_purge_log_guard_row', 'lead_signal_purge_log_guard_stmt')) THEN
      RAISE EXCEPTION 'lead_signal_events_purge_log already exists with policies, rules, inheritance, row security or foreign triggers; refusing to adopt it';
    END IF;
  ELSE
    CREATE TABLE public.lead_signal_events_purge_log (
      id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      tenant_id   uuid NOT NULL,
      event_id    uuid NOT NULL,
      purged_by   text NOT NULL,
      ran_as      text NOT NULL,
      client_addr inet,
      backend_pid integer NOT NULL,
      txid        bigint NOT NULL,
      reason      text NOT NULL CHECK (reason IN ('retention_expiry', 'tenant_erasure', 'subject_erasure', 'legal_hold_release', 'owner_correction')),
      purged_at   timestamptz NOT NULL DEFAULT clock_timestamp()
    );
  END IF;
  l := 'public.lead_signal_events_purge_log'::regclass;
  -- Policy for pre-existing grants: revoke every column-level privilege (named per column and grantee) and every table-level
  -- privilege held by anyone but the owner, PUBLIC included. ALL PRIVILEGES covers grant options; CASCADE removes grants that a
  -- grant-option holder passed on. Column privileges are revoked EXPLICITLY, not left to the table-level statement.
  FOR col IN
    SELECT a.attname, (aclexplode(a.attacl)).grantee AS grantee FROM pg_attribute a
      WHERE a.attrelid = l AND a.attacl IS NOT NULL
  LOOP
    CONTINUE WHEN col.grantee = (SELECT relowner FROM pg_class WHERE oid = l);
    IF col.grantee = 0 THEN
      EXECUTE format('REVOKE ALL (%I) ON public.lead_signal_events_purge_log FROM PUBLIC CASCADE', col.attname);
    ELSE
      EXECUTE format('REVOKE ALL (%I) ON public.lead_signal_events_purge_log FROM %I CASCADE', col.attname, pg_get_userbyid(col.grantee));
    END IF;
  END LOOP;
  FOR g IN
    SELECT DISTINCT (aclexplode(relacl)).grantee FROM pg_class WHERE oid = l
  LOOP
    CONTINUE WHEN g = (SELECT relowner FROM pg_class WHERE oid = l);
    IF g = 0 THEN
      REVOKE ALL ON public.lead_signal_events_purge_log FROM PUBLIC CASCADE;
    ELSE
      gname := pg_get_userbyid(g);
      EXECUTE format('REVOKE ALL ON public.lead_signal_events_purge_log FROM %I CASCADE', gname);
    END IF;
  END LOOP;
  -- Verify the resulting state (fresh or adopted): nobody but the owner holds any privilege on the table or its columns.
  IF EXISTS (
    SELECT 1 FROM (
      SELECT (aclexplode(relacl)).grantee AS grantee FROM pg_class WHERE oid = l
      UNION ALL SELECT (aclexplode(attacl)).grantee FROM pg_attribute WHERE attrelid = l AND attacl IS NOT NULL) x
    WHERE grantee <> (SELECT relowner FROM pg_class WHERE oid = l)) THEN
    RAISE EXCEPTION 'lead_signal_events_purge_log still carries privileges for a non-owner after revocation';
  END IF;
END $$;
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

-- INSERT: a superseding event inherits its target's lead; a chain is never partially linked.
CREATE FUNCTION lead_signal_events_insert_check() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE t lead_signal_events%ROWTYPE; root uuid;
BEGIN
  IF NEW.supersedes_event_id IS NOT NULL THEN
    -- Serialize with every other writer of this chain (late linking, other supersessions, purge): one advisory lock per chain,
    -- keyed on the chain's oldest event (ancestry is immutable, so the key is stable). Taken BEFORE the target is read, so the
    -- read below sees any association committed by a transaction that held the lock first.
    WITH RECURSIVE up AS (
      SELECT id, supersedes_event_id FROM lead_signal_events WHERE tenant_id = NEW.tenant_id AND id = NEW.supersedes_event_id
      UNION ALL
      SELECT e.id, e.supersedes_event_id FROM lead_signal_events e JOIN up u ON e.tenant_id = NEW.tenant_id AND e.id = u.supersedes_event_id
    ) SELECT id INTO root FROM up WHERE supersedes_event_id IS NULL;
    IF root IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('lead_signal_chain:' || NEW.tenant_id::text || ':' || root::text, 0));
    END IF;
    SELECT * INTO t FROM lead_signal_events WHERE tenant_id = NEW.tenant_id AND id = NEW.supersedes_event_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'superseded event not found in this tenant' USING ERRCODE = 'foreign_key_violation'; END IF;
    IF t.kind = 'retraction' THEN RAISE EXCEPTION 'a retraction cannot be superseded' USING ERRCODE = 'integrity_constraint_violation'; END IF;
    IF t.prospect_id IS NOT NULL THEN
      IF NEW.prospect_id IS NOT NULL AND NEW.prospect_id <> t.prospect_id THEN
        RAISE EXCEPTION 'superseding event must concern the same lead' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      NEW.prospect_id := t.prospect_id;
      NEW.prospect_link_basis := coalesce(NEW.prospect_link_basis, 'inherited_supersession');
    ELSIF NEW.prospect_id IS NOT NULL THEN
      RAISE EXCEPTION 'link the supersession chain first: the superseded event has no lead' USING ERRCODE = 'integrity_constraint_violation';
    ELSIF t.prospect_linked_at IS NOT NULL THEN
      RAISE EXCEPTION 'the superseded event had its lead association cleared' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.received_at < t.received_at THEN RAISE EXCEPTION 'superseding event cannot predate its target' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  END IF;
  NEW.prospect_linked_at := CASE WHEN NEW.prospect_id IS NOT NULL THEN clock_timestamp() ELSE NULL END;
  RETURN NEW;
END $$;
CREATE TRIGGER lead_signal_events_insert_check BEFORE INSERT ON lead_signal_events FOR EACH ROW EXECUTE FUNCTION lead_signal_events_insert_check();

-- UPDATE: evidence immutable; processing is a state machine with database-stamped times; the lead link is permanent
-- and a late link propagates atomically through the whole supersession chain (or the whole update is rejected).
CREATE FUNCTION lead_signal_events_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  chain uuid[]; n_other int; n_upd int; root uuid;
  v_transition boolean := NEW.processing_status = 'processed' AND OLD.processing_status <> 'processed';
  v_late boolean := false;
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
      -- legitimate ON DELETE SET NULL from the prospects foreign key: link cleared, linked_at kept
    ELSE
      IF OLD.prospect_linked_at IS NOT NULL THEN
        RAISE EXCEPTION 'a cleared lead association cannot be re-linked' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF pg_trigger_depth() > 1 AND NEW.prospect_link_basis IS DISTINCT FROM 'inherited_supersession' THEN
        RAISE EXCEPTION 'a nested lead association may only be a supersession propagation' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      -- the whole supersession chain this event belongs to (both directions)
      IF pg_trigger_depth() <= 1 THEN
        -- Chain lock (same key as insert_check and purge). The chain, its members' links and conflicts are all read AFTER the
        -- lock is held, so competing associations and competing supersession inserts are serialized, not raced. Two writers
        -- that already hold different chain rows can still deadlock; PostgreSQL aborts one (SQLSTATE 40P01) and nothing commits.
        WITH RECURSIVE anc AS (
          SELECT id, supersedes_event_id FROM lead_signal_events WHERE tenant_id = OLD.tenant_id AND id = OLD.id
          UNION ALL
          SELECT e.id, e.supersedes_event_id FROM lead_signal_events e JOIN anc u ON e.tenant_id = OLD.tenant_id AND e.id = u.supersedes_event_id
        ) SELECT id INTO root FROM anc WHERE supersedes_event_id IS NULL;
        PERFORM pg_advisory_xact_lock(hashtextextended('lead_signal_chain:' || OLD.tenant_id::text || ':' || coalesce(root, OLD.id)::text, 0));
      END IF;
      WITH RECURSIVE up AS (
        SELECT id, supersedes_event_id FROM lead_signal_events WHERE tenant_id = OLD.tenant_id AND id = OLD.id
        UNION ALL
        SELECT e.id, e.supersedes_event_id FROM lead_signal_events e JOIN up u ON e.tenant_id = OLD.tenant_id AND e.id = u.supersedes_event_id
      ), down AS (
        SELECT id FROM lead_signal_events WHERE tenant_id = OLD.tenant_id AND id = OLD.id
        UNION ALL
        SELECT e.id FROM lead_signal_events e JOIN down d ON e.tenant_id = OLD.tenant_id AND e.supersedes_event_id = d.id
      )
      SELECT array_agg(DISTINCT id) INTO chain FROM (SELECT id FROM up UNION SELECT id FROM down) m;
      IF EXISTS (SELECT 1 FROM lead_signal_events e WHERE e.tenant_id = OLD.tenant_id AND e.id = ANY (chain) AND e.id <> OLD.id
                 AND ((e.prospect_id IS NOT NULL AND e.prospect_id <> NEW.prospect_id) OR (e.prospect_id IS NULL AND e.prospect_linked_at IS NOT NULL))) THEN
        RAISE EXCEPTION 'association conflicts with its supersession chain' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF pg_trigger_depth() <= 1 THEN
        SELECT count(*) INTO n_other FROM lead_signal_events e WHERE e.tenant_id = OLD.tenant_id AND e.id = ANY (chain) AND e.id <> OLD.id AND e.prospect_id IS NULL;
        UPDATE lead_signal_events e SET prospect_id = NEW.prospect_id, prospect_link_basis = 'inherited_supersession'
          WHERE e.tenant_id = OLD.tenant_id AND e.id = ANY (chain) AND e.id <> OLD.id AND e.prospect_id IS NULL AND e.prospect_linked_at IS NULL;
        GET DIAGNOSTICS n_upd = ROW_COUNT;
        IF n_upd <> n_other THEN
          RAISE EXCEPTION 'supersession chain changed concurrently; retry' USING ERRCODE = 'serialization_failure';
        END IF;
      END IF;
      NEW.prospect_linked_at := clock_timestamp();
      v_late := OLD.processing_status = 'processed';
    END IF;
  END IF;

  IF NEW.processing_status IS DISTINCT FROM OLD.processing_status AND NOT (
       (OLD.processing_status = 'received' AND NEW.processing_status IN ('processed', 'failed'))
    OR (OLD.processing_status = 'failed' AND NEW.processing_status = 'received')) THEN
    RAISE EXCEPTION 'invalid processing transition % -> %', OLD.processing_status, NEW.processing_status USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF NEW.processing_status <> 'processed' AND NEW.intelligence_recalculated_at IS NOT NULL THEN
    RAISE EXCEPTION 'intelligence cannot be marked recalculated before the event is processed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT (v_transition OR v_late) AND (NEW.processed_at IS DISTINCT FROM OLD.processed_at
     OR NEW.intelligence_recalculated_at IS DISTINCT FROM OLD.intelligence_recalculated_at) THEN
    RAISE EXCEPTION 'processing timestamps and intelligence_recalculated_at are assigned by the database (terminal once set)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF v_transition OR v_late THEN
    IF NEW.prospect_id IS NOT NULL THEN
      -- A linked event is only 'processed' when the lead's opportunity was evaluated at or after the event was received.
      IF NOT EXISTS (SELECT 1 FROM opportunities o
                     WHERE o.tenant_id = NEW.tenant_id AND o.prospect_id = NEW.prospect_id
                       AND nullif(o.explanation #>> '{intelligence,evaluatedAt}', '') IS NOT NULL
                       AND (o.explanation #>> '{intelligence,evaluatedAt}')::timestamptz >= NEW.received_at) THEN
        RAISE EXCEPTION 'cannot mark a linked event processed: no intelligence evaluation at or after its receipt' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      NEW.intelligence_recalculated_at := clock_timestamp();
    ELSE
      NEW.intelligence_recalculated_at := NULL; -- no lead, no evaluation to claim
    END IF;
    IF v_transition THEN NEW.processed_at := clock_timestamp(); END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lead_signal_events_guard BEFORE UPDATE ON lead_signal_events FOR EACH ROW EXECUTE FUNCTION lead_signal_events_guard();

-- DELETE/TRUNCATE: owner path only, validated reason, always logged against the AUTHENTICATED principal. Never truncate.
CREATE FUNCTION lead_signal_events_no_delete() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE why text := nullif(current_setting('app.signal_purge_reason', true), ''); root uuid; chain uuid[];
BEGIN
  IF TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'lead_signal_events cannot be truncated' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF current_user <> (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'lead_signal_events'::regclass) THEN
    RAISE EXCEPTION 'only the owner erasure/retention path may delete signal events' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF why IS NULL THEN RAISE EXCEPTION 'deleting signal events requires SET LOCAL app.signal_purge_reason' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF why NOT IN ('retention_expiry', 'tenant_erasure', 'subject_erasure', 'legal_hold_release', 'owner_correction') THEN
    RAISE EXCEPTION 'unknown purge reason %', why USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- REASON GATING. 'tenant_erasure' is valid only for the organization cascade (a nested delete that is not a chain expansion);
  -- a direct delete of events cannot use it, and the cascade cannot use any other reason. Chain expansion (set by
  -- lead_signal_events_purge_rest) inherits the ordinary reason of the top-level statement.
  IF pg_trigger_depth() <= 1 THEN
    IF why = 'tenant_erasure' THEN
      RAISE EXCEPTION 'reason tenant_erasure is only valid when an organization is erased' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF coalesce(current_setting('app.signal_chain_expansion', true), '') <> txid_current()::text THEN
    -- A nested delete that is not our own chain expansion (the marker carries THIS transaction's id, so a stale or hand-set value
    -- from another transaction never matches). pg_trigger_depth() only says "some trigger is running", it does not say which one,
    -- so the organization cascade is recognized by what must be true during it, not by depth alone: reason tenant_erasure, the
    -- erased tenant's own context, and the organization row already deleted.
    IF why <> 'tenant_erasure' THEN
      RAISE EXCEPTION 'a nested delete of signal events is only valid as chain expansion or while an organization is erased (reason tenant_erasure)' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF app_current_tenant() IS DISTINCT FROM OLD.tenant_id THEN
      RAISE EXCEPTION 'tenant erasure must run in the erased tenant''s own context (app.tenant_id)' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM organizations WHERE id = OLD.tenant_id) THEN
      RAISE EXCEPTION 'a nested delete of signal events is only valid while its organization is being erased' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  -- CHAIN SEMANTICS: a supersession chain describes one lead's evolving evidence, so it is retained and purged AS A UNIT.
  --   * retention_expiry and legal_hold_release (a hold ends, so only EXPIRED records become deletable): an event is skipped (the
  --     delete returns no row, nothing is logged) until EVERY event in its chain has expired; the newest event governs the chain.
  --   * subject_erasure and owner_correction: deleting any event also deletes the rest of its chain in the same transaction
  --     (AFTER trigger lead_signal_events_purge_rest), expired or not; the chain is one lead's evidence. 
  --   * tenant_erasure: the organization cascade removes every event of the tenant.
  --   Every deleted row is logged individually (same txid, same reason), so the audit trail names every erased event.
  --   The supersedes foreign key is DEFERRED so a chain can be removed in any order. Nested deletes (the chain expansion itself
  --   and the organization cascade) never expand again: a cascade already removes every event of the tenant.
  IF pg_trigger_depth() <= 1 THEN
    WITH RECURSIVE anc AS (
      SELECT id, supersedes_event_id FROM lead_signal_events WHERE tenant_id = OLD.tenant_id AND id = OLD.id
      UNION ALL
      SELECT e.id, e.supersedes_event_id FROM lead_signal_events e JOIN anc u ON e.tenant_id = OLD.tenant_id AND e.id = u.supersedes_event_id
    ) SELECT id INTO root FROM anc WHERE supersedes_event_id IS NULL;
    PERFORM pg_advisory_xact_lock(hashtextextended('lead_signal_chain:' || OLD.tenant_id::text || ':' || coalesce(root, OLD.id)::text, 0));
    IF why IN ('retention_expiry', 'legal_hold_release') THEN
      WITH RECURSIVE down AS (
        SELECT id FROM lead_signal_events WHERE tenant_id = OLD.tenant_id AND id = coalesce(root, OLD.id)
        UNION ALL
        SELECT e.id FROM lead_signal_events e JOIN down d ON e.tenant_id = OLD.tenant_id AND e.supersedes_event_id = d.id
      ) SELECT array_agg(id) INTO chain FROM down;
      IF EXISTS (SELECT 1 FROM lead_signal_events e WHERE e.tenant_id = OLD.tenant_id AND e.id = ANY (chain) AND e.retention_until > now()) THEN
        RETURN NULL;
      END IF;
    END IF;
  END IF;
  INSERT INTO lead_signal_events_purge_log (tenant_id, event_id, purged_by, ran_as, client_addr, backend_pid, txid, reason)
    VALUES (OLD.tenant_id, OLD.id, session_user, current_user, inet_client_addr(), pg_backend_pid(), txid_current(), why);
  RETURN OLD;
END $$;
CREATE TRIGGER lead_signal_events_no_delete BEFORE DELETE ON lead_signal_events FOR EACH ROW EXECUTE FUNCTION lead_signal_events_no_delete();
CREATE TRIGGER lead_signal_events_no_truncate BEFORE TRUNCATE ON lead_signal_events FOR EACH STATEMENT EXECUTE FUNCTION lead_signal_events_no_delete();

-- AFTER the statement's own rows are processed (a BEFORE trigger must not delete rows its own command is still scanning),
-- remove whatever is left of the deleted event's supersession chain. Each removal fires the logging trigger above.
CREATE FUNCTION lead_signal_events_purge_rest() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF pg_trigger_depth() <= 1 THEN
    PERFORM set_config('app.signal_chain_expansion', txid_current()::text, true);
    DELETE FROM lead_signal_events e WHERE e.tenant_id = OLD.tenant_id AND e.id IN (
      WITH RECURSIVE anc AS (
        SELECT id, supersedes_event_id FROM lead_signal_events WHERE tenant_id = OLD.tenant_id AND id = OLD.supersedes_event_id
        UNION ALL
        SELECT x.id, x.supersedes_event_id FROM lead_signal_events x JOIN anc u ON x.tenant_id = OLD.tenant_id AND x.id = u.supersedes_event_id
      ), down AS (
        SELECT id FROM lead_signal_events WHERE tenant_id = OLD.tenant_id AND supersedes_event_id = OLD.id
        UNION ALL
        SELECT x.id FROM lead_signal_events x JOIN down d ON x.tenant_id = OLD.tenant_id AND x.supersedes_event_id = d.id
      ) SELECT id FROM anc UNION SELECT id FROM down);
    PERFORM set_config('app.signal_chain_expansion', 'off', true);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER lead_signal_events_purge_rest AFTER DELETE ON lead_signal_events FOR EACH ROW EXECUTE FUNCTION lead_signal_events_purge_rest();

-- ENABLE ALWAYS: guards also fire under session_replication_role = replica. A table owner can still ALTER TABLE ...
-- DISABLE TRIGGER; that needs the owner credential, which the app never holds. DDL audit logging should record it.
ALTER TABLE lead_signal_events ENABLE ALWAYS TRIGGER lead_signal_events_insert_check;
ALTER TABLE lead_signal_events ENABLE ALWAYS TRIGGER lead_signal_events_guard;
ALTER TABLE lead_signal_events ENABLE ALWAYS TRIGGER lead_signal_events_no_delete;
ALTER TABLE lead_signal_events ENABLE ALWAYS TRIGGER lead_signal_events_no_truncate;
ALTER TABLE lead_signal_events ENABLE ALWAYS TRIGGER lead_signal_events_purge_rest;

ALTER TABLE lead_signal_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_signal_events FORCE ROW LEVEL SECURITY;
CREATE POLICY lead_signal_events_read ON lead_signal_events FOR SELECT USING (tenant_id = app_current_tenant());
CREATE POLICY lead_signal_events_insert_web ON lead_signal_events FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_current_tenant() AND source_system = 'web_form' AND verification_status = 'unverified' AND prospect_id IS NULL
              AND kind IN ('contact_form', 'quote_request', 'estimate_request', 'appointment_request'));
CREATE POLICY lead_signal_events_insert_trusted ON lead_signal_events FOR INSERT TO wos_signal_ingest
  WITH CHECK (tenant_id = app_current_tenant());
CREATE POLICY lead_signal_events_update_worker ON lead_signal_events FOR UPDATE TO wos_signal_worker
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
-- DELETE: tenant-scoped, and FORCE ROW LEVEL SECURITY applies to the owner too. Ordinary purges (retention, subject erasure, legal-hold
-- release, owner correction) therefore see and delete only the tenant named by app.tenant_id; a cross-tenant delete removes nothing.
-- Tenant erasure is a SEPARATE mechanism: deleting the organization row cascades (referential-integrity actions run without the
-- owner's FORCE RLS) and is accepted only with reason 'tenant_erasure' (see lead_signal_events_no_delete). No app role holds DELETE.
CREATE POLICY lead_signal_events_purge ON lead_signal_events FOR DELETE USING (tenant_id = app_current_tenant());

-- Default privileges (ALTER DEFAULT PRIVILEGES) may have granted on the new table already: clear every named grantee explicitly.
REVOKE ALL ON lead_signal_events FROM PUBLIC, app_user, wos_signal_ingest, wos_signal_worker;
GRANT SELECT ON lead_signal_events TO app_user, wos_signal_ingest, wos_signal_worker;
GRANT INSERT (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key,
              evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version, consent_context)
  ON lead_signal_events TO app_user;
GRANT INSERT (tenant_id, prospect_id, prospect_link_basis, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key,
              verification_status, verification_method, verified_at,
              evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version, consent_context, supersedes_event_id)
  ON lead_signal_events TO wos_signal_ingest;
-- Worker: processing outcome and the one-time link only. Timestamps are stamped by the trigger, not granted.
GRANT UPDATE (processing_status, processing_error, prospect_id, prospect_link_basis) ON lead_signal_events TO wos_signal_worker;
GRANT SELECT (tenant_id, prospect_id, explanation) ON opportunities TO wos_signal_worker;
GRANT EXECUTE ON FUNCTION app_current_tenant() TO wos_signal_ingest, wos_signal_worker;
