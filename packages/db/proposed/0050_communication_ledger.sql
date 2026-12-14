-- 0050 (PROPOSED, NOT APPLIED): authoritative communication suppression and consent ledger ("M-E").
-- Purpose: one append-only, tenant-scoped record of suppression, consent granted, consent revoked and renewed consent, with
-- deterministic effective state. It replaces the scattered legacy stores (memory_records speed:stop / speed:start / speed:consent
-- and suppression_list) ONLY after an explicit, reviewed dual-read period. Nothing here is applied to any real database.
--
-- WHAT IS RECORDED (and what is not):
--   entry_kind  suppress | consent_granted | consent_revoked | consent_renewed
--   scope       how far a SUPPRESSION reaches: channel_only | phone_sms_voice (one phone number across SMS and voice) | all_channels.
--               Consent never spills across channels: it is channel-specific. A STOP keyword is recorded phone_sms_voice (conservative;
--               legal review required before production). Email opt-outs are channel_only.
--   purpose_scope  what a consent covers (marketing, sales_followup, review_request, customer_requested, all_commercial, all).
--   source / evidence_ref / evidence_summary / recorded_principal / recorded_at: provenance. recorded_at is stamped by the database
--               (clock_timestamp) and recorded_principal is the AUTHENTICATED session user; no role may supply either.
--   contact_key  HMAC-SHA256 hex of the normalized contact under the Phase 1 contact sub-key (tenant, channel, key version inside the
--               derivation). NO raw phone number or email is stored. Lookups pass every held key version and, for email, the
--               case-folded candidate keys (Phase 1 suppressionKeys), so rotation and case variants cannot bypass a suppression.
-- DETERMINISM: effective state is computed by comm_effective_state() over entries ordered by seq (an identity column), never by clock.
--   suppress => suppressed.  consent_revoked => revoked.  consent_granted / consent_renewed => consented, BUT while the state is
--   suppressed or revoked only an entry with independent_evidence = true lifts it (evidence the SUBSCRIBER produced: their own START
--   keyword or a form submission, with an evidence_ref). Staff entries, imports and legacy rows can never lift a suppression.
--   There is deliberately NO retraction entry kind: retracting evidence elsewhere (lead_signal_events) never restores authorization.
--   The authorization decision treats 'suppressed' and 'revoked' as blocked; 'no_record' is NOT permission (purpose rules decide).
-- IDEMPOTENCY: UNIQUE (tenant_id, idempotency_key); writers use INSERT ... ON CONFLICT DO NOTHING (provider SID hash as the key).
-- APPEND-ONLY: UPDATE is always rejected. DELETE is rejected unless app.comm_ledger_purge_reason is one of a fixed list AND the caller is
--   the table owner (tenant erasure, retention expiry, reviewed subject erasure). Organization deletion cascades through the same trigger.
-- EVIDENCE INTEGRITY (Phase 2 final closure): a caller-supplied boolean, source string or evidence reference NEVER establishes authenticated
--   consent. Suppression is asymmetric: an unauthenticated writer may always ADD a suppression (the failure direction is safe: a false
--   opt-out only blocks messages) but can never LIFT one. app_user's INSERT policy therefore forbids independent_evidence = true,
--   consent_renewed, and the sources start_keyword / provider_webhook / import_legacy. Authenticated evidence enters ONLY through
--   comm_record_authenticated_evidence(), a SECURITY DEFINER function executable only by the evidence-authentication principal
--   (role comm_evidence_authenticator, provisioned by the bootstrap step, granted to the Phase 3 ingest service). Whether that
--   principal actually verified a provider signature is a TRUSTED-SERVICE guarantee (Phase 3), not a database guarantee.
--   evidence_ref of authenticated rows is unique per tenant (replayed provider events cannot create a second consent).
--   Consent is purpose-scoped: comm_effective_state(..., p_purpose) ignores consent that does not cover the requested purpose.
-- PRIVILEGES: app_user gets SELECT and a COLUMN-LIMITED INSERT (no seq, id, recorded_at, recorded_principal) under the RLS above.
--   Only the owner (migration/backfill/erasure principal) may write import_legacy rows or delete.
--   No UPDATE, no TRUNCATE, no DELETE for any non-owner. Separate ingest/send principals are a Phase 3 hardening step.
-- Rollback: 0050_communication_ledger.down.sql (DATA LOSS: export first).
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE FUNCTION comm_ledger_text_clean(t text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT t !~ '[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+'
     AND t !~ '[0-9]{7,}'
     AND t !~ '\(?[0-9]{3}\)?[ .-][0-9]{3}[ .-][0-9]{4}'
     AND t !~ '\+[0-9][0-9 .-]{7,}'
$$;

CREATE TABLE communication_ledger (
  seq                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id                   uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  tenant_id            uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  channel              text NOT NULL CHECK (channel IN ('email', 'sms', 'voice')),
  scope                text NOT NULL DEFAULT 'channel_only' CHECK (scope IN ('channel_only', 'phone_sms_voice', 'all_channels')),
  entry_kind           text NOT NULL CHECK (entry_kind IN ('suppress', 'consent_granted', 'consent_revoked', 'consent_renewed')),
  purpose_scope        text NOT NULL DEFAULT 'all' CHECK (purpose_scope IN ('marketing', 'sales_followup', 'review_request', 'customer_requested', 'all_commercial', 'all')),
  contact_key          text NOT NULL CHECK (contact_key ~ '^[0-9a-f]{64}$'),
  contact_key_version  smallint NOT NULL CHECK (contact_key_version >= 1),
  source               text NOT NULL CHECK (source IN ('stop_keyword', 'start_keyword', 'email_optout', 'complaint', 'bounce', 'staff', 'form_checkbox', 'provider_webhook', 'import_legacy')),
  independent_evidence boolean NOT NULL DEFAULT false,
  evidence_ref         text CHECK (evidence_ref IS NULL OR (length(evidence_ref) BETWEEN 1 AND 200 AND evidence_ref ~ '^[A-Za-z0-9:_./-]+$')),
  evidence_summary     text CHECK (evidence_summary IS NULL OR (length(evidence_summary) <= 300 AND comm_ledger_text_clean(evidence_summary))),
  idempotency_key      text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200 AND idempotency_key ~ '^[A-Za-z0-9:_./-]+$'),
  legacy_origin        text CHECK (legacy_origin IS NULL OR legacy_origin IN ('memory_records:speed:stop', 'memory_records:speed:start', 'memory_records:speed:consent', 'suppression_list', 'demand_suppressions')),
  recorded_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  recorded_principal   text NOT NULL DEFAULT session_user,
  UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT comm_ledger_scope_channel CHECK (scope = 'channel_only' OR scope = 'all_channels' OR (scope = 'phone_sms_voice' AND channel IN ('sms', 'voice'))),
  CONSTRAINT comm_ledger_suppress_sources CHECK (entry_kind NOT IN ('suppress', 'consent_revoked') OR source IN ('stop_keyword', 'email_optout', 'complaint', 'bounce', 'staff', 'provider_webhook', 'import_legacy')),
  CONSTRAINT comm_ledger_independent_only_consent CHECK (NOT independent_evidence OR entry_kind IN ('consent_granted', 'consent_renewed')),
  CONSTRAINT comm_ledger_independent_sources CHECK (NOT independent_evidence OR (source IN ('start_keyword', 'form_checkbox') AND evidence_ref IS NOT NULL)),
  CONSTRAINT comm_ledger_legacy_pair CHECK ((source = 'import_legacy') = (legacy_origin IS NOT NULL)),
  CONSTRAINT comm_ledger_suppress_all_purposes CHECK (entry_kind NOT IN ('suppress', 'consent_revoked') OR purpose_scope = 'all')
);
CREATE UNIQUE INDEX communication_ledger_evidence_once ON communication_ledger (tenant_id, evidence_ref) WHERE independent_evidence;
CREATE INDEX communication_ledger_lookup ON communication_ledger (tenant_id, contact_key, channel, seq);
CREATE INDEX communication_ledger_tenant_seq ON communication_ledger (tenant_id, seq);

CREATE FUNCTION comm_covers_purpose(p_scope text, p_purpose text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT p_purpose IS NULL OR p_scope = 'all' OR p_scope = p_purpose
         OR (p_scope = 'all_commercial' AND p_purpose IN ('marketing', 'sales_followup', 'review_request'))
$$;

CREATE FUNCTION comm_effective_state(p_tenant uuid, p_channel text, p_keys text[], p_purpose text DEFAULT NULL) RETURNS text LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE r record; st text := 'no_record';
BEGIN
  FOR r IN
    SELECT entry_kind, independent_evidence, purpose_scope FROM communication_ledger
     WHERE tenant_id = p_tenant AND contact_key = ANY (p_keys)
       AND (
         channel = p_channel
         OR (entry_kind IN ('suppress', 'consent_revoked') AND (scope = 'all_channels' OR (scope = 'phone_sms_voice' AND channel IN ('sms', 'voice') AND p_channel IN ('sms', 'voice'))))
       )
     ORDER BY seq
  LOOP
    IF r.entry_kind = 'suppress' THEN st := 'suppressed';
    ELSIF r.entry_kind = 'consent_revoked' THEN st := 'revoked';
    ELSIF NOT comm_covers_purpose(r.purpose_scope, p_purpose) THEN NULL;           -- consent for another purpose is not consent for this one
    ELSIF st IN ('suppressed', 'revoked') THEN
      IF r.independent_evidence THEN st := 'consented'; END IF;
    ELSE st := 'consented';
    END IF;
  END LOOP;
  RETURN st;
END $$;

CREATE FUNCTION communication_ledger_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.entry_kind IN ('consent_granted', 'consent_renewed') AND NOT NEW.independent_evidence
       AND comm_effective_state(NEW.tenant_id, NEW.channel, ARRAY[NEW.contact_key]) IN ('suppressed', 'revoked') THEN
      RAISE EXCEPTION 'communication_ledger: consent over an active suppression requires independent evidence' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'communication_ledger is append-only' USING ERRCODE = 'insufficient_privilege';
  ELSE
    IF coalesce(current_setting('app.comm_ledger_purge_reason', true), '') NOT IN ('tenant_erasure', 'retention_expiry', 'subject_erasure_reviewed') THEN
      RAISE EXCEPTION 'communication_ledger rows are only deleted for a recorded purge reason' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'communication_ledger'::regclass), 'USAGE') THEN
      RAISE EXCEPTION 'only the table owner may purge communication_ledger' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
END $$;
CREATE TRIGGER communication_ledger_guard_ins BEFORE INSERT ON communication_ledger FOR EACH ROW EXECUTE FUNCTION communication_ledger_guard();
CREATE TRIGGER communication_ledger_guard_mod BEFORE UPDATE OR DELETE ON communication_ledger FOR EACH ROW EXECUTE FUNCTION communication_ledger_guard();

ALTER TABLE communication_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE communication_ledger FORCE ROW LEVEL SECURITY;
CREATE POLICY communication_ledger_read ON communication_ledger FOR SELECT USING (tenant_id = app_current_tenant());
CREATE FUNCTION comm_ledger_caller_is_owner() RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'communication_ledger'::regclass), 'USAGE')
$$;
-- Unauthenticated writers (app_user): suppression is always accepted; nothing that could lift one, and nothing claiming provider/subscriber authority.
CREATE POLICY communication_ledger_insert ON communication_ledger FOR INSERT WITH CHECK (
  tenant_id = app_current_tenant()
  AND (comm_ledger_caller_is_owner()
       OR (NOT independent_evidence AND entry_kind <> 'consent_renewed' AND source NOT IN ('import_legacy', 'provider_webhook', 'start_keyword'))));
CREATE POLICY communication_ledger_purge ON communication_ledger FOR DELETE USING (tenant_id = app_current_tenant());

REVOKE ALL ON communication_ledger FROM PUBLIC;
GRANT SELECT ON communication_ledger TO app_user;
GRANT INSERT (tenant_id, channel, scope, entry_kind, purpose_scope, contact_key, contact_key_version, source, independent_evidence, evidence_ref, evidence_summary, idempotency_key, legacy_origin) ON communication_ledger TO app_user;
REVOKE ALL ON FUNCTION comm_effective_state(uuid, text, text[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION comm_effective_state(uuid, text, text[], text) TO app_user;

-- The ONLY way authenticated (independent) evidence enters the ledger. SECURITY DEFINER: runs as the table owner so the INSERT policy accepts
-- it; EXECUTE is granted only to the evidence-authentication principal. It validates shape; it cannot verify a provider signature (Phase 3 service).
CREATE FUNCTION comm_record_authenticated_evidence(
  p_tenant uuid, p_channel text, p_scope text, p_kind text, p_purpose text, p_contact_key text, p_key_version smallint,
  p_source text, p_evidence_ref text, p_idempotency_key text
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_seq bigint;
BEGIN
  IF p_kind NOT IN ('consent_granted', 'consent_renewed') THEN RAISE EXCEPTION 'authenticated evidence can only grant consent' USING ERRCODE = 'check_violation'; END IF;
  IF p_source NOT IN ('start_keyword', 'form_checkbox') OR p_evidence_ref IS NULL THEN RAISE EXCEPTION 'authenticated evidence needs a subscriber source and a reference' USING ERRCODE = 'check_violation'; END IF;
  IF p_scope <> 'channel_only' THEN RAISE EXCEPTION 'consent is channel-specific' USING ERRCODE = 'check_violation'; END IF;
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  INSERT INTO communication_ledger (tenant_id, channel, scope, entry_kind, purpose_scope, contact_key, contact_key_version, source, independent_evidence, evidence_ref, idempotency_key)
  VALUES (p_tenant, p_channel, p_scope, p_kind, p_purpose, p_contact_key, p_key_version, p_source, true, p_evidence_ref, p_idempotency_key)
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING seq INTO v_seq;
  RETURN v_seq;
END $$;
REVOKE ALL ON FUNCTION comm_record_authenticated_evidence(uuid, text, text, text, text, text, smallint, text, text, text) FROM PUBLIC;
-- Bootstrap prerequisite (NOT created here: roles are cluster-wide). Granted only if the DBA has provisioned the principal.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'comm_evidence_authenticator') THEN
    GRANT EXECUTE ON FUNCTION comm_record_authenticated_evidence(uuid, text, text, text, text, text, smallint, text, text, text) TO comm_evidence_authenticator;
    GRANT EXECUTE ON FUNCTION comm_effective_state(uuid, text, text[], text) TO comm_evidence_authenticator;
  END IF;
END $$;
