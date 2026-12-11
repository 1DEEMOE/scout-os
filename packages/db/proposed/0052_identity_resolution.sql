-- 0052 (PROPOSED, NOT APPLIED): Phase 4 customer identity foundation. ADDITIVE ONLY; depends on 0049 (lead_signal_events, wos_signal_worker),
-- 0051 (signal_processing_state, signal_caller_is_owner) and the accepted prospects / organization_members tables. Does not modify 0049, 0050 or 0051.
-- (0046 is a different, still-unreviewed proposal and is untouched.) Migration number verified against the actual sequence: 0049, 0050, 0051 are taken.
--
-- WHAT IT ADDS (DATABASE-ENFORCED unless stated):
--   identity_contact_keys              Tenant-scoped, versioned HMAC contact keys (Phase 1 derivation; no raw contact stored) related to a PROSPECT with a
--                                      BASIS and a validity interval. Candidate relationships (observed, crm_import) never establish identity; only
--                                      contact_confirmation (trusted service) and staff_confirmed (review function) are VERIFIED bases. A relationship is
--                                      ended, never rewritten: historical ownership is preserved and a reassigned number does not carry identity forward.
--   identity_resolution_decisions      Append-only identity ledger: what was observed, inferred, verified or staff-confirmed, with rule version, candidate
--                                      references (ids only), ownership context, conflict reason and actor. Redaction (subject erasure) is the only change.
--   identity_review_cases              Ambiguous / conflicting identities awaiting a human. Closed only by identity_review_decide.
--   identity_candidate_rejections      A staff rejection of (key, prospect) so the same wrong candidate is not proposed again.
--   identity_candidates()              Lease-gated candidate read for ONE leased event (no free-form probing of the registry).
--   identity_resolve_commit()          FENCED, ATOMIC commit: re-reads the evidence under locks, refuses an association the evidence does not support,
--                                      links the event (through the 0049 guard trigger), records the decision. Stale lease => nothing changes.
--   identity_review_decide()           Staff confirmation / rejection / deferral. Requires an owner/admin membership; labeled staff_confirmed (never
--                                      provider-verified); never touches consent or suppression.
--   identity_duplicate_candidates()    Read-only duplicate DETECTION by shared keys. There is no merge here (merge stays the reversible link feature).
--   identity_redact_subject()          Owner-only audited redaction of ledger references to an erased subject.
-- LOCK ORDER in identity_resolve_commit and identity_review_decide (never inverted): contact-key advisory lock -> prospect rows (by id) -> event row
-- (the 0049 chain lock is taken inside its guard trigger) -> processing row. Suppression is NOT consulted here: it is independent of identity and
-- enforced at dispatch (Phase 2); the commit only RECORDS the caller's suppression observation.
-- Privileges: wos_signal_worker gains EXECUTE on the commit/candidate functions and LOSES its direct UPDATE on lead_signal_events (prospect_id,
-- prospect_link_basis): an association can no longer be written without evidence. app_user gets review/duplicate/key functions only.
-- Rollback: 0052_identity_resolution.down.sql
DO $$
BEGIN
  IF to_regclass('public.signal_processing_state') IS NULL OR to_regclass('public.lead_signal_events') IS NULL OR to_regclass('public.prospects') IS NULL
     OR to_regprocedure('public.signal_caller_is_owner()') IS NULL THEN
    RAISE EXCEPTION '0052 requires 0049 and 0051 to be applied first';
  END IF;
END $$;

-- ===================== contact-key registry =====================
CREATE TABLE identity_contact_keys (
  id            uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  prospect_id   uuid NOT NULL,
  channel       text NOT NULL CHECK (channel IN ('email', 'sms', 'voice')),
  key_hmac      text NOT NULL CHECK (key_hmac ~ '^[0-9a-f]{64}$'),
  key_version   smallint NOT NULL CHECK (key_version >= 1),
  basis         text NOT NULL CHECK (basis IN ('observed', 'crm_import', 'contact_confirmation', 'staff_confirmed')),
  evidence_ref  text NOT NULL CHECK (evidence_ref ~ '^[A-Za-z0-9:_./-]{1,200}$'),
  valid_from    timestamptz NOT NULL,
  valid_to      timestamptz,
  ended_reason  text CHECK (ended_reason IN ('superseded', 'reassigned', 'invalid', 'staff_removed')),
  created_by    text NOT NULL DEFAULT session_user,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, prospect_id) REFERENCES prospects (tenant_id, id) ON DELETE CASCADE,
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  CHECK ((valid_to IS NULL) = (ended_reason IS NULL))
);
CREATE UNIQUE INDEX identity_keys_active_uq ON identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version) WHERE valid_to IS NULL;
CREATE INDEX identity_keys_lookup_idx ON identity_contact_keys (tenant_id, channel, key_hmac, key_version);
CREATE INDEX identity_keys_prospect_idx ON identity_contact_keys (tenant_id, prospect_id);

CREATE FUNCTION identity_keys_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Only a referential cascade (prospect or organization erased) may remove a relationship; nothing deletes one directly.
    IF pg_trigger_depth() <= 1 THEN RAISE EXCEPTION 'identity contact keys are ended, not deleted' USING ERRCODE = 'integrity_constraint_violation'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.prospect_id IS DISTINCT FROM OLD.prospect_id
     OR NEW.channel IS DISTINCT FROM OLD.channel OR NEW.key_hmac IS DISTINCT FROM OLD.key_hmac OR NEW.key_version IS DISTINCT FROM OLD.key_version
     OR NEW.basis IS DISTINCT FROM OLD.basis OR NEW.evidence_ref IS DISTINCT FROM OLD.evidence_ref OR NEW.valid_from IS DISTINCT FROM OLD.valid_from
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at OR OLD.valid_to IS NOT NULL THEN
    RAISE EXCEPTION 'a contact-key relationship can only be ended once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER identity_keys_guard BEFORE UPDATE OR DELETE ON identity_contact_keys FOR EACH ROW EXECUTE FUNCTION identity_keys_guard();

-- ===================== resolution ledger (append-only) =====================
CREATE TABLE identity_resolution_decisions (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_id              uuid NOT NULL,          -- no FK: erasing an event must not erase the audit fact that a decision was made
  rule_version          text NOT NULL CHECK (rule_version ~ '^[a-z0-9_.-]{1,40}$'),
  decision_kind         text NOT NULL CHECK (decision_kind IN ('system', 'staff_confirm', 'staff_reject', 'staff_defer')),
  outcome               text NOT NULL CHECK (outcome IN ('verified_match', 'candidate_match', 'ambiguous_match', 'conflicting_match', 'unmatched', 'invalid_contact')),
  evidence_class        text NOT NULL CHECK (evidence_class IN ('observed', 'inferred', 'verified', 'staff_confirmed')),
  selected_prospect_id  uuid,
  selected_key_id       uuid,
  candidate_refs        jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(candidate_refs) = 'array' AND pg_column_size(candidate_refs) <= 4096),
  ownership_context     jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(ownership_context) = 'array' AND pg_column_size(ownership_context) <= 4096),
  conflict_reason       text CHECK (conflict_reason ~ '^[a-z0-9_]{1,40}$'),
  suppression_observed  text NOT NULL DEFAULT 'unknown' CHECK (suppression_observed IN ('none', 'suppressed', 'unknown')),
  review_required       boolean NOT NULL DEFAULT false,
  opportunity_ref       uuid,
  opportunity_disposition text CHECK (opportunity_disposition ~ '^[a-z0-9_]{1,40}$'),
  event_occurred_at     timestamptz NOT NULL,
  actor_ref             text NOT NULL CHECK (actor_ref ~ '^[A-Za-z0-9:_./@-]{1,120}$'),
  reason                text CHECK (length(reason) <= 500),
  processed_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  redacted_at           timestamptz,
  UNIQUE (tenant_id, id),
  CHECK (outcome <> 'verified_match' OR (selected_prospect_id IS NOT NULL AND selected_key_id IS NOT NULL)),
  CHECK ((evidence_class = 'verified') = (outcome = 'verified_match' AND decision_kind = 'system')),
  CHECK ((evidence_class = 'staff_confirmed') = (decision_kind = 'staff_confirm')),
  CHECK (decision_kind = 'system' OR reason IS NOT NULL)
);
CREATE INDEX identity_decisions_event_idx ON identity_resolution_decisions (tenant_id, event_id, processed_at DESC);
CREATE INDEX identity_decisions_prospect_idx ON identity_resolution_decisions (tenant_id, selected_prospect_id) WHERE selected_prospect_id IS NOT NULL;

CREATE FUNCTION identity_decisions_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() <= 1 OR EXISTS (SELECT 1 FROM organizations WHERE id = OLD.tenant_id) THEN
      RAISE EXCEPTION 'the identity ledger is append-only' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  -- The ONLY permitted change is audited redaction of subject references, performed by identity_redact_subject (transaction-local marker).
  -- The marker is a transaction-local flag set by identity_redact_subject; a session setting must never authorize on its own, so the change
  -- must also run as the OWNER of that function (a SECURITY DEFINER body executes as its owner; no restricted login ever does).
  IF current_setting('wos.identity_redaction', true) = 'on'
     AND current_user = (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid = to_regprocedure('public.identity_redact_subject(uuid,uuid,text)'))
     AND NEW.redacted_at IS NOT NULL AND OLD.redacted_at IS NULL AND NEW.selected_prospect_id IS NULL AND NEW.selected_key_id IS NULL
     AND NEW.candidate_refs = '[]'::jsonb AND NEW.ownership_context = '[]'::jsonb AND NEW.opportunity_ref IS NULL
     AND (to_jsonb(NEW) - 'selected_prospect_id' - 'selected_key_id' - 'candidate_refs' - 'ownership_context' - 'opportunity_ref' - 'redacted_at' - 'reason'
          = to_jsonb(OLD) - 'selected_prospect_id' - 'selected_key_id' - 'candidate_refs' - 'ownership_context' - 'opportunity_ref' - 'redacted_at' - 'reason') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'the identity ledger is append-only' USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER identity_decisions_guard BEFORE UPDATE OR DELETE ON identity_resolution_decisions FOR EACH ROW EXECUTE FUNCTION identity_decisions_guard();
CREATE FUNCTION identity_decisions_no_truncate() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$ BEGIN RAISE EXCEPTION 'the identity ledger is append-only' USING ERRCODE = 'integrity_constraint_violation'; END $$;
CREATE TRIGGER identity_decisions_no_truncate BEFORE TRUNCATE ON identity_resolution_decisions FOR EACH STATEMENT EXECUTE FUNCTION identity_decisions_no_truncate();

CREATE TABLE identity_redaction_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id uuid NOT NULL, prospect_ref_hash text NOT NULL, rows_redacted integer NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 300), redacted_by text NOT NULL DEFAULT session_user, redacted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- ===================== review cases + rejections =====================
CREATE TABLE identity_review_cases (
  id               uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_id         uuid NOT NULL,
  candidate_ids    uuid[] NOT NULL CHECK (cardinality(candidate_ids) BETWEEN 1 AND 20),
  reason_code      text NOT NULL CHECK (reason_code ~ '^[a-z0-9_]{1,40}$'),
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'confirmed', 'rejected', 'left_unresolved')),
  decision_id      uuid,
  decided_by       text,
  decided_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  CHECK ((status = 'open') = (decided_at IS NULL)),
  FOREIGN KEY (tenant_id, event_id) REFERENCES lead_signal_events (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX identity_review_open_uq ON identity_review_cases (tenant_id, event_id) WHERE status = 'open';

CREATE TABLE identity_candidate_rejections (
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, channel text NOT NULL CHECK (channel IN ('email', 'sms', 'voice')),
  key_hmac text NOT NULL CHECK (key_hmac ~ '^[0-9a-f]{64}$'), key_version smallint NOT NULL CHECK (key_version >= 1), prospect_id uuid NOT NULL,
  rejected_by text NOT NULL, rejected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, channel, key_hmac, key_version, prospect_id),
  FOREIGN KEY (tenant_id, prospect_id) REFERENCES prospects (tenant_id, id) ON DELETE CASCADE
);

-- ===================== shared helpers =====================
-- Interval state of a relationship at a moment: never trust "currently active" for a historical event.
CREATE FUNCTION identity_interval_state(p_from timestamptz, p_to timestamptz, p_at timestamptz) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN p_from > p_at THEN 'not_yet' WHEN p_to IS NOT NULL AND p_to <= p_at THEN 'ended' ELSE 'current' END
$$;
-- Authentic provider events only: a form, or anything unverified, can never ground a VERIFIED identity (provider authentication is not personal identity,
-- but an unauthenticated event is not even that).
CREATE FUNCTION identity_event_is_authentic(p_source text, p_status text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT p_status = 'verified' AND p_source IN ('twilio_sms', 'twilio_voice', 'mailbox_sync', 'signed_webhook')
$$;
CREATE FUNCTION identity_basis_rank(p_basis text) RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE p_basis WHEN 'staff_confirmed' THEN 3 WHEN 'contact_confirmation' THEN 2 ELSE 1 END
$$;
CREATE FUNCTION identity_basis_is_verified(p_basis text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT p_basis IN ('contact_confirmation', 'staff_confirmed')
$$;
-- The worker's tenant context is derived from a VALIDATED lease, never supplied by the caller.
CREATE FUNCTION identity_lease_tenant(p_tenant uuid, p_event uuid, p_token uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM signal_processing_state s WHERE s.tenant_id = p_tenant AND s.event_id = p_event AND s.status = 'leased'
                  AND s.lease_token = p_token AND s.lease_expires_at > clock_timestamp()) THEN
    RAISE EXCEPTION 'stale_lease' USING ERRCODE = 'SG001';
  END IF;
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
END $$;

-- Candidate rows for the leased event's contact (plus other-version keys of the SAME contact computed by the caller). Read-only; tenant from the lease.
CREATE FUNCTION identity_candidates(p_tenant uuid, p_event uuid, p_token uuid, p_alt_hmacs text[] DEFAULT '{}', p_alt_versions smallint[] DEFAULT '{}')
RETURNS TABLE (key_id uuid, prospect_id uuid, basis text, key_version smallint, valid_from timestamptz, valid_to timestamptz, ended_reason text, interval_state text, rejected boolean, event_occurred_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE ev lead_signal_events%ROWTYPE;
BEGIN
  PERFORM identity_lease_tenant(p_tenant, p_event, p_token);
  IF cardinality(p_alt_hmacs) <> cardinality(p_alt_versions) OR cardinality(p_alt_hmacs) > 8 THEN RAISE EXCEPTION 'invalid_alternate_keys'; END IF;
  SELECT * INTO ev FROM lead_signal_events x WHERE x.tenant_id = p_tenant AND x.id = p_event;
  IF NOT FOUND THEN RAISE EXCEPTION 'event_not_found'; END IF;
  IF ev.contact_key_hmac IS NULL THEN RETURN; END IF;
  RETURN QUERY
    SELECT k.id, k.prospect_id, k.basis, k.key_version, k.valid_from, k.valid_to, k.ended_reason, identity_interval_state(k.valid_from, k.valid_to, ev.occurred_at),
           EXISTS (SELECT 1 FROM identity_candidate_rejections r WHERE r.tenant_id = k.tenant_id AND r.channel = k.channel AND r.key_hmac = k.key_hmac AND r.key_version = k.key_version AND r.prospect_id = k.prospect_id),
           ev.occurred_at
      FROM identity_contact_keys k
     WHERE k.tenant_id = p_tenant AND k.channel = ev.contact_channel
       AND (k.key_hmac, k.key_version) IN (SELECT ev.contact_key_hmac, ev.contact_key_version UNION ALL SELECT a.h, a.v FROM unnest(p_alt_hmacs, p_alt_versions) AS a(h, v))
     ORDER BY k.prospect_id, k.id;
END $$;

-- One active relationship per (prospect, contact key). A STRONGER basis supersedes a weaker active one (the weaker interval is ended, not rewritten);
-- an equal or weaker basis returns the existing relationship, so a candidate observation can never downgrade or masquerade as a verified one.
CREATE FUNCTION identity_key_upsert(p_tenant uuid, p_prospect uuid, p_channel text, p_hmac text, p_version smallint, p_basis text, p_evidence text, p_from timestamptz, p_by text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE cur identity_contact_keys%ROWTYPE; rank_new integer := identity_basis_rank(p_basis); id uuid;
BEGIN
  SELECT * INTO cur FROM identity_contact_keys k WHERE k.tenant_id = p_tenant AND k.prospect_id = p_prospect AND k.channel = p_channel AND k.key_hmac = p_hmac AND k.key_version = p_version AND k.valid_to IS NULL FOR UPDATE;
  IF FOUND THEN
    IF rank_new <= identity_basis_rank(cur.basis) THEN RETURN cur.id; END IF;
    UPDATE identity_contact_keys k SET valid_to = greatest(clock_timestamp(), k.valid_from + interval '1 microsecond'), ended_reason = 'superseded' WHERE k.id = cur.id;
    p_from := least(p_from, cur.valid_from);
  END IF;
  INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from, created_by)
  VALUES (p_tenant, p_prospect, p_channel, p_hmac, p_version, p_basis, p_evidence, p_from, p_by) RETURNING identity_contact_keys.id INTO id;
  RETURN id;
END $$;

-- Facts about the leased event that a resolver needs even when there are NO candidates (lease-gated; no free-form reads).
CREATE FUNCTION identity_event_facts(p_tenant uuid, p_event uuid, p_token uuid) RETURNS TABLE (has_contact_key boolean, authentic boolean, already_linked boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM identity_lease_tenant(p_tenant, p_event, p_token);
  RETURN QUERY SELECT e.contact_key_hmac IS NOT NULL, identity_event_is_authentic(e.source_system, e.verification_status), e.prospect_id IS NOT NULL
    FROM lead_signal_events e WHERE e.tenant_id = p_tenant AND e.id = p_event;
END $$;

-- Existing opportunities of the prospects that hold a relationship to this event's contact (read-only; stage and vertical only). Never creates or changes one.
CREATE FUNCTION identity_candidate_opportunities(p_tenant uuid, p_event uuid, p_token uuid) RETURNS TABLE (prospect_id uuid, opportunity_id uuid, stage text, vertical text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE ev lead_signal_events%ROWTYPE;
BEGIN
  PERFORM identity_lease_tenant(p_tenant, p_event, p_token);
  SELECT * INTO ev FROM lead_signal_events e WHERE e.tenant_id = p_tenant AND e.id = p_event;
  IF NOT FOUND OR ev.contact_key_hmac IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT o.prospect_id, o.id, o.stage, o.vertical FROM opportunities o
    WHERE o.tenant_id = p_tenant AND o.prospect_id IN (SELECT k.prospect_id FROM identity_contact_keys k WHERE k.tenant_id = p_tenant AND k.channel = ev.contact_channel AND k.key_hmac = ev.contact_key_hmac AND k.key_version = ev.contact_key_version)
    ORDER BY o.prospect_id, o.id;
END $$;

-- ===================== key registration =====================
-- app_user (staff tooling / CRM import) may record OBSERVED and CRM_IMPORT relationships only: a candidate relationship, never a verified one.
-- contact_confirmation is reserved for the trusted worker service; staff_confirmed is written only by identity_review_decide.
CREATE FUNCTION identity_key_register(p_prospect uuid, p_channel text, p_hmac text, p_version smallint, p_basis text, p_evidence text, p_valid_from timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t uuid := nullif(current_setting('app.tenant_id', true), '')::uuid; id uuid; is_worker boolean := pg_has_role(session_user, 'wos_signal_worker', 'MEMBER');
BEGIN
  IF t IS NULL THEN RAISE EXCEPTION 'tenant context required'; END IF;
  IF p_basis = 'staff_confirmed' OR (p_basis = 'contact_confirmation' AND NOT is_worker) OR p_basis NOT IN ('observed', 'crm_import', 'contact_confirmation') THEN
    RAISE EXCEPTION 'basis % cannot be recorded by this caller', p_basis USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_valid_from > clock_timestamp() + interval '5 minutes' THEN RAISE EXCEPTION 'a relationship cannot start in the future'; END IF;
  id := identity_key_upsert(t, p_prospect, p_channel, p_hmac, p_version, p_basis, p_evidence, p_valid_from, session_user);
  RETURN id;
END $$;

CREATE FUNCTION identity_key_end(p_key uuid, p_reason text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t uuid := nullif(current_setting('app.tenant_id', true), '')::uuid; n integer;
BEGIN
  IF t IS NULL THEN RAISE EXCEPTION 'tenant context required'; END IF;
  IF p_reason NOT IN ('superseded', 'reassigned', 'invalid', 'staff_removed') THEN RAISE EXCEPTION 'invalid_end_reason'; END IF;
  UPDATE identity_contact_keys k SET valid_to = greatest(clock_timestamp(), k.valid_from + interval '1 microsecond'), ended_reason = p_reason WHERE k.tenant_id = t AND k.id = p_key AND k.valid_to IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RAISE EXCEPTION 'no active relationship to end'; END IF;
END $$;

-- ===================== fenced atomic resolution commit =====================
CREATE FUNCTION identity_resolve_commit(
  p_tenant uuid, p_event uuid, p_token uuid, p_rule_version text, p_outcome text, p_selected_prospect uuid, p_selected_key uuid,
  p_candidate_refs jsonb, p_ownership jsonb, p_conflict_reason text, p_suppression text, p_review boolean, p_opportunity uuid, p_opportunity_disposition text,
  p_alt_hmacs text[] DEFAULT '{}', p_alt_versions smallint[] DEFAULT '{}') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE ev lead_signal_events%ROWTYPE; dec uuid; k record; subjects uuid[]; sel_basis text; sel_ok boolean := false; cands uuid[]; nverified integer; expected text;
BEGIN
  IF p_outcome NOT IN ('verified_match', 'candidate_match', 'ambiguous_match', 'conflicting_match', 'unmatched', 'invalid_contact') THEN RAISE EXCEPTION 'invalid_outcome'; END IF;
  IF p_suppression NOT IN ('none', 'suppressed', 'unknown') THEN RAISE EXCEPTION 'invalid_suppression_observation'; END IF;
  IF cardinality(p_alt_hmacs) <> cardinality(p_alt_versions) OR cardinality(p_alt_hmacs) > 8 THEN RAISE EXCEPTION 'invalid_alternate_keys'; END IF;
  PERFORM identity_lease_tenant(p_tenant, p_event, p_token);              -- fast fail; re-checked under lock below
  SELECT * INTO ev FROM lead_signal_events x WHERE x.tenant_id = p_tenant AND x.id = p_event;
  IF NOT FOUND THEN RAISE EXCEPTION 'event_not_found'; END IF;
  -- 1. contact-key lock (same key => same serialization point for worker commits and staff decisions)
  IF ev.contact_key_hmac IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('identity_key:' || p_tenant::text || ':' || ev.contact_channel || ':' || ev.contact_key_hmac, 0)); END IF;
  -- 2. prospect rows, ascending id
  SELECT array_agg(DISTINCT x.prospect_id ORDER BY x.prospect_id) INTO cands FROM identity_contact_keys x WHERE x.tenant_id = p_tenant AND x.channel = ev.contact_channel AND ev.contact_key_hmac IS NOT NULL
     AND (x.key_hmac, x.key_version) IN (SELECT ev.contact_key_hmac, ev.contact_key_version UNION ALL SELECT a.h, a.v FROM unnest(p_alt_hmacs, p_alt_versions) AS a(h, v));
  IF cands IS NOT NULL THEN PERFORM 1 FROM prospects p WHERE p.tenant_id = p_tenant AND p.id = ANY (cands) ORDER BY p.id FOR UPDATE; END IF;
  -- 3. event row, 4. processing row (the fence)
  SELECT * INTO ev FROM lead_signal_events x WHERE x.tenant_id = p_tenant AND x.id = p_event FOR UPDATE;
  PERFORM 1 FROM signal_processing_state s WHERE s.tenant_id = p_tenant AND s.event_id = p_event AND s.status = 'leased' AND s.lease_token = p_token AND s.lease_expires_at > clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'stale_lease' USING ERRCODE = 'SG001'; END IF;

  -- Re-read the evidence UNDER THE LOCKS. READ COMMITTED sees committed changes made while this call waited; the caller's snapshot is never trusted.
  SELECT array_agg(DISTINCT x.prospect_id ORDER BY x.prospect_id) INTO subjects
    FROM identity_contact_keys x
   WHERE x.tenant_id = p_tenant AND x.channel = ev.contact_channel AND ev.contact_key_hmac IS NOT NULL
     AND (x.key_hmac, x.key_version) IN (SELECT ev.contact_key_hmac, ev.contact_key_version UNION ALL SELECT a.h, a.v FROM unnest(p_alt_hmacs, p_alt_versions) AS a(h, v))
     AND identity_interval_state(x.valid_from, x.valid_to, ev.occurred_at) = 'current'
     AND NOT EXISTS (SELECT 1 FROM identity_candidate_rejections r WHERE r.tenant_id = x.tenant_id AND r.channel = x.channel AND r.key_hmac = x.key_hmac AND r.key_version = x.key_version AND r.prospect_id = x.prospect_id);

  -- The database computes the outcome the evidence supports and refuses a decision that disagrees (parity with the TypeScript resolver is a tested contract).
  -- A decision based on a stale snapshot is therefore never recorded; the worker re-resolves from fresh evidence.
  SELECT count(DISTINCT x.prospect_id) INTO nverified
    FROM identity_contact_keys x
   WHERE x.tenant_id = p_tenant AND x.channel = ev.contact_channel AND ev.contact_key_hmac IS NOT NULL AND identity_basis_is_verified(x.basis)
     AND (x.key_hmac, x.key_version) IN (SELECT ev.contact_key_hmac, ev.contact_key_version UNION ALL SELECT a.h, a.v FROM unnest(p_alt_hmacs, p_alt_versions) AS a(h, v))
     AND identity_interval_state(x.valid_from, x.valid_to, ev.occurred_at) = 'current'
     AND NOT EXISTS (SELECT 1 FROM identity_candidate_rejections r WHERE r.tenant_id = x.tenant_id AND r.channel = x.channel AND r.key_hmac = x.key_hmac AND r.key_version = x.key_version AND r.prospect_id = x.prospect_id);
  expected := CASE
    WHEN ev.contact_key_hmac IS NULL THEN 'invalid_contact'
    WHEN coalesce(cardinality(subjects), 0) = 0 THEN 'unmatched'
    WHEN cardinality(subjects) > 1 THEN CASE WHEN nverified > 1 THEN 'conflicting_match' ELSE 'ambiguous_match' END
    WHEN nverified = 1 AND identity_event_is_authentic(ev.source_system, ev.verification_status) THEN 'verified_match'
    ELSE 'candidate_match' END;
  IF p_outcome <> expected THEN RAISE EXCEPTION 'evidence_changed' USING ERRCODE = 'SG002'; END IF;

  IF p_outcome = 'verified_match' THEN
    IF p_selected_prospect IS NULL OR p_selected_key IS NULL THEN RAISE EXCEPTION 'verified match requires a selected relationship'; END IF;
    SELECT x.basis INTO sel_basis FROM identity_contact_keys x WHERE x.tenant_id = p_tenant AND x.id = p_selected_key AND x.prospect_id = p_selected_prospect
       AND identity_interval_state(x.valid_from, x.valid_to, ev.occurred_at) = 'current';
    sel_ok := sel_basis IS NOT NULL AND identity_basis_is_verified(sel_basis) AND identity_event_is_authentic(ev.source_system, ev.verification_status)
              AND subjects = ARRAY[p_selected_prospect] AND (ev.prospect_id IS NULL OR ev.prospect_id = p_selected_prospect);
    IF NOT sel_ok THEN RAISE EXCEPTION 'evidence_changed' USING ERRCODE = 'SG002'; END IF;
    UPDATE lead_signal_events e SET prospect_id = p_selected_prospect, prospect_link_basis = 'verified_contact_match'
     WHERE e.tenant_id = p_tenant AND e.id = p_event AND e.prospect_id IS NULL;
  ELSIF p_selected_prospect IS NOT NULL OR p_selected_key IS NOT NULL THEN
    RAISE EXCEPTION 'only a verified match may select a relationship';
  END IF;

  INSERT INTO identity_resolution_decisions (tenant_id, event_id, rule_version, decision_kind, outcome, evidence_class, selected_prospect_id, selected_key_id, candidate_refs, ownership_context,
         conflict_reason, suppression_observed, review_required, opportunity_ref, opportunity_disposition, event_occurred_at, actor_ref)
  VALUES (p_tenant, p_event, p_rule_version, 'system', p_outcome, CASE WHEN p_outcome = 'verified_match' THEN 'verified' WHEN p_outcome IN ('candidate_match', 'ambiguous_match', 'conflicting_match') THEN 'inferred' ELSE 'observed' END,
          p_selected_prospect, p_selected_key, coalesce(p_candidate_refs, '[]'::jsonb), coalesce(p_ownership, '[]'::jsonb), p_conflict_reason, p_suppression, coalesce(p_review, false),
          p_opportunity, p_opportunity_disposition, ev.occurred_at, 'worker:' || session_user)
  RETURNING id INTO dec;
  -- The resolution and the completion of the processing row are ONE atomic step: the lease is consumed here, so the same token can never commit twice.
  UPDATE signal_processing_state s SET status = 'completed', failure_code = NULL, lease_token = NULL, lease_owner = NULL, lease_expires_at = NULL, updated_at = clock_timestamp()
   WHERE s.tenant_id = p_tenant AND s.event_id = p_event AND s.lease_token = p_token;
  IF coalesce(p_review, false) THEN
    IF cands IS NULL OR cardinality(cands) = 0 THEN RAISE EXCEPTION 'a review case needs candidates'; END IF;
    INSERT INTO identity_review_cases (tenant_id, event_id, candidate_ids, reason_code) VALUES (p_tenant, p_event, cands[1:20], coalesce(p_conflict_reason, 'needs_review'))
      ON CONFLICT (tenant_id, event_id) WHERE status = 'open' DO NOTHING;
  END IF;
  RETURN dec;
END $$;

-- ===================== staff review =====================
CREATE FUNCTION identity_review_decide(p_case uuid, p_decision text, p_prospect uuid, p_reason text, p_actor_user text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t uuid := nullif(current_setting('app.tenant_id', true), '')::uuid; c identity_review_cases%ROWTYPE; ev lead_signal_events%ROWTYPE; dec uuid; kid uuid; cnt integer;
BEGIN
  IF t IS NULL THEN RAISE EXCEPTION 'tenant context required'; END IF;
  IF p_decision NOT IN ('confirm', 'reject', 'leave_unresolved') THEN RAISE EXCEPTION 'invalid_decision'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 OR length(p_reason) > 500 THEN RAISE EXCEPTION 'a reason is required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM organization_members m WHERE m.tenant_id = t AND m.user_id = p_actor_user AND m.role IN ('owner', 'admin')) THEN
    RAISE EXCEPTION 'only an owner or admin of this organization may decide an identity case' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO c FROM identity_review_cases x WHERE x.tenant_id = t AND x.id = p_case;
  IF NOT FOUND THEN RAISE EXCEPTION 'case_not_found'; END IF;
  SELECT * INTO ev FROM lead_signal_events x WHERE x.tenant_id = t AND x.id = c.event_id;
  IF ev.contact_key_hmac IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('identity_key:' || t::text || ':' || ev.contact_channel || ':' || ev.contact_key_hmac, 0)); END IF;
  PERFORM 1 FROM prospects p WHERE p.tenant_id = t AND p.id = ANY (c.candidate_ids) ORDER BY p.id FOR UPDATE;
  SELECT * INTO c FROM identity_review_cases x WHERE x.tenant_id = t AND x.id = p_case FOR UPDATE;
  IF c.status <> 'open' THEN RAISE EXCEPTION 'case_already_decided'; END IF;
  SELECT * INTO ev FROM lead_signal_events x WHERE x.tenant_id = t AND x.id = c.event_id FOR UPDATE;
  IF p_decision IN ('confirm', 'reject') AND (p_prospect IS NULL OR NOT (p_prospect = ANY (c.candidate_ids))) THEN RAISE EXCEPTION 'the chosen prospect is not a candidate of this case'; END IF;
  IF p_decision = 'confirm' THEN
    IF ev.contact_key_hmac IS NULL THEN RAISE EXCEPTION 'event has no contact key'; END IF;
    IF ev.prospect_id IS NOT NULL AND ev.prospect_id <> p_prospect THEN RAISE EXCEPTION 'event already linked to another prospect'; END IF;
    -- The relationship starts when the staff member confirmed it (not backdated); label is staff_confirmed, never a provider basis.
    kid := identity_key_upsert(t, p_prospect, ev.contact_channel, ev.contact_key_hmac, ev.contact_key_version, 'staff_confirmed', 'staff:case:' || p_case::text, least(ev.occurred_at, clock_timestamp()), 'staff:' || p_actor_user);
    UPDATE lead_signal_events e SET prospect_id = p_prospect, prospect_link_basis = 'staff_confirmed' WHERE e.tenant_id = t AND e.id = ev.id AND e.prospect_id IS NULL;
  ELSIF p_decision = 'reject' THEN
    IF ev.contact_key_hmac IS NOT NULL THEN
      INSERT INTO identity_candidate_rejections (tenant_id, channel, key_hmac, key_version, prospect_id, rejected_by) VALUES (t, ev.contact_channel, ev.contact_key_hmac, ev.contact_key_version, p_prospect, 'staff:' || p_actor_user) ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  INSERT INTO identity_resolution_decisions (tenant_id, event_id, rule_version, decision_kind, outcome, evidence_class, selected_prospect_id, selected_key_id, candidate_refs, conflict_reason, suppression_observed,
         review_required, event_occurred_at, actor_ref, reason)
  VALUES (t, ev.id, 'staff_review.v1', CASE p_decision WHEN 'confirm' THEN 'staff_confirm' WHEN 'reject' THEN 'staff_reject' ELSE 'staff_defer' END,
          CASE p_decision WHEN 'confirm' THEN 'candidate_match' ELSE 'unmatched' END, CASE p_decision WHEN 'confirm' THEN 'staff_confirmed' ELSE 'observed' END,
          CASE WHEN p_decision = 'confirm' THEN p_prospect END, CASE WHEN p_decision = 'confirm' THEN kid END,
          to_jsonb(c.candidate_ids), NULL, 'unknown', p_decision = 'leave_unresolved', ev.occurred_at, 'staff:' || p_actor_user, p_reason)
  RETURNING id INTO dec;
  UPDATE identity_review_cases x SET status = CASE p_decision WHEN 'confirm' THEN 'confirmed' WHEN 'reject' THEN 'rejected' ELSE 'left_unresolved' END, decision_id = dec, decided_by = 'staff:' || p_actor_user, decided_at = clock_timestamp()
   WHERE x.tenant_id = t AND x.id = p_case;
  -- A deferred case stays visible: re-open a fresh case so the event does not silently vanish from the queue.
  IF p_decision = 'leave_unresolved' THEN
    INSERT INTO identity_review_cases (tenant_id, event_id, candidate_ids, reason_code) VALUES (t, ev.id, c.candidate_ids, 'deferred_by_staff') ON CONFLICT (tenant_id, event_id) WHERE status = 'open' DO NOTHING;
  END IF;
  RETURN dec;
END $$;

-- ===================== duplicate DETECTION (no merge) =====================
CREATE FUNCTION identity_duplicate_candidates(p_prospect uuid) RETURNS TABLE (other_prospect uuid, shared_keys integer, both_current integer, strongest_basis_self text, strongest_basis_other text, channels text[], first_shared timestamptz, last_shared timestamptz, classification text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH me AS (SELECT * FROM identity_contact_keys WHERE tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid AND prospect_id = p_prospect),
  pairs AS (
    SELECT o.prospect_id AS other, m.channel, m.basis AS mb, o.basis AS ob, (m.valid_to IS NULL AND o.valid_to IS NULL) AS cur, greatest(m.valid_from, o.valid_from) AS ts
      FROM me m JOIN identity_contact_keys o ON o.tenant_id = m.tenant_id AND o.channel = m.channel AND o.key_hmac = m.key_hmac AND o.key_version = m.key_version AND o.prospect_id <> m.prospect_id)
  SELECT other, count(*)::integer, count(*) FILTER (WHERE cur)::integer,
         CASE WHEN bool_or(identity_basis_is_verified(mb)) THEN 'verified' ELSE 'candidate' END, CASE WHEN bool_or(identity_basis_is_verified(ob)) THEN 'verified' ELSE 'candidate' END,
         array_agg(DISTINCT channel ORDER BY channel), min(ts), max(ts),
         -- Classification is a DETECTION grade, not identity: strong needs a verified relationship on BOTH sides over a shared key; everything else is possible.
         CASE WHEN bool_or(identity_basis_is_verified(mb)) AND bool_or(identity_basis_is_verified(ob)) THEN 'strong_review' ELSE 'possible_review' END
    FROM pairs GROUP BY other ORDER BY 1
$$;

-- ===================== erasure =====================
CREATE FUNCTION identity_redact_subject(p_tenant uuid, p_prospect uuid, p_reason text) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE n integer;
BEGIN
  IF NOT signal_caller_is_owner() THEN RAISE EXCEPTION 'owner only' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN RAISE EXCEPTION 'a reason is required'; END IF;
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  PERFORM set_config('wos.identity_redaction', 'on', true);
  UPDATE identity_resolution_decisions d SET selected_prospect_id = NULL, selected_key_id = NULL, candidate_refs = '[]'::jsonb, ownership_context = '[]'::jsonb, opportunity_ref = NULL, redacted_at = clock_timestamp(),
         reason = CASE WHEN d.reason IS NULL THEN NULL ELSE '[redacted]' END    -- staff free text may contain personal data
   WHERE d.tenant_id = p_tenant AND (d.selected_prospect_id = p_prospect OR d.candidate_refs @> to_jsonb(ARRAY[p_prospect::text]) OR d.candidate_refs @> jsonb_build_array(jsonb_build_object('prospect_id', p_prospect::text)));
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('wos.identity_redaction', 'off', true);
  DELETE FROM identity_candidate_rejections r WHERE r.tenant_id = p_tenant AND r.prospect_id = p_prospect;
  -- review cases: drop the erased id from candidate lists; a case whose ONLY candidate was the erased subject has nothing left to decide and is removed
  DELETE FROM identity_review_cases c WHERE c.tenant_id = p_tenant AND c.candidate_ids = ARRAY[p_prospect];
  UPDATE identity_review_cases c SET candidate_ids = array_remove(c.candidate_ids, p_prospect) WHERE c.tenant_id = p_tenant AND p_prospect = ANY (c.candidate_ids);
  INSERT INTO identity_redaction_log (tenant_id, prospect_ref_hash, rows_redacted, reason) VALUES (p_tenant, encode(sha256(convert_to(p_prospect::text, 'UTF8')), 'hex'), n, p_reason);
  RETURN n;
END $$;

-- ===================== RLS, privileges =====================
ALTER TABLE identity_contact_keys ENABLE ROW LEVEL SECURITY;           ALTER TABLE identity_contact_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE identity_resolution_decisions ENABLE ROW LEVEL SECURITY;   ALTER TABLE identity_resolution_decisions FORCE ROW LEVEL SECURITY;
ALTER TABLE identity_review_cases ENABLE ROW LEVEL SECURITY;           ALTER TABLE identity_review_cases FORCE ROW LEVEL SECURITY;
ALTER TABLE identity_candidate_rejections ENABLE ROW LEVEL SECURITY;   ALTER TABLE identity_candidate_rejections FORCE ROW LEVEL SECURITY;
ALTER TABLE identity_redaction_log ENABLE ROW LEVEL SECURITY;          ALTER TABLE identity_redaction_log FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_keys_rw ON identity_contact_keys FOR ALL USING (tenant_id = app_current_tenant() OR signal_caller_is_owner()) WITH CHECK (tenant_id = app_current_tenant() OR signal_caller_is_owner());
CREATE POLICY identity_decisions_rw ON identity_resolution_decisions FOR ALL USING (tenant_id = app_current_tenant() OR signal_caller_is_owner()) WITH CHECK (tenant_id = app_current_tenant() OR signal_caller_is_owner());
CREATE POLICY identity_cases_rw ON identity_review_cases FOR ALL USING (tenant_id = app_current_tenant() OR signal_caller_is_owner()) WITH CHECK (tenant_id = app_current_tenant() OR signal_caller_is_owner());
CREATE POLICY identity_rejections_rw ON identity_candidate_rejections FOR ALL USING (tenant_id = app_current_tenant() OR signal_caller_is_owner()) WITH CHECK (tenant_id = app_current_tenant() OR signal_caller_is_owner());
CREATE POLICY identity_redaction_owner ON identity_redaction_log FOR ALL USING (signal_caller_is_owner()) WITH CHECK (signal_caller_is_owner());
-- The definer functions run as the owner: the owner must be able to update the event link (0049 guard trigger still decides WHAT may change).
CREATE POLICY lead_signal_events_update_identity ON lead_signal_events FOR UPDATE USING (signal_caller_is_owner() AND tenant_id = app_current_tenant()) WITH CHECK (signal_caller_is_owner() AND tenant_id = app_current_tenant());

REVOKE ALL ON identity_contact_keys, identity_resolution_decisions, identity_review_cases, identity_candidate_rejections, identity_redaction_log FROM PUBLIC, app_user, wos_signal_ingest, wos_signal_worker;
GRANT SELECT ON identity_contact_keys, identity_resolution_decisions, identity_review_cases TO app_user;
GRANT SELECT ON identity_resolution_decisions TO wos_signal_worker;   -- reads only; every write is a function
-- STRENGTHENING: an association can only be written through identity_resolve_commit / identity_review_decide (evidence re-read under lock).
REVOKE UPDATE (prospect_id, prospect_link_basis) ON lead_signal_events FROM wos_signal_worker;
GRANT UPDATE (processing_status, processing_error) ON lead_signal_events TO wos_signal_worker;

REVOKE ALL ON FUNCTION identity_key_upsert(uuid, uuid, text, text, smallint, text, text, timestamptz, text), identity_lease_tenant(uuid, uuid, uuid), identity_event_facts(uuid, uuid, uuid), identity_candidate_opportunities(uuid, uuid, uuid), identity_candidates(uuid, uuid, uuid, text[], smallint[]), identity_resolve_commit(uuid, uuid, uuid, text, text, uuid, uuid, jsonb, jsonb, text, text, boolean, uuid, text, text[], smallint[]),
  identity_key_register(uuid, text, text, smallint, text, text, timestamptz), identity_key_end(uuid, text), identity_review_decide(uuid, text, uuid, text, text),
  identity_duplicate_candidates(uuid), identity_redact_subject(uuid, uuid, text), identity_interval_state(timestamptz, timestamptz, timestamptz), identity_event_is_authentic(text, text), identity_basis_is_verified(text), identity_basis_rank(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity_interval_state(timestamptz, timestamptz, timestamptz), identity_event_is_authentic(text, text), identity_basis_is_verified(text), identity_basis_rank(text) TO app_user, wos_signal_worker;
GRANT EXECUTE ON FUNCTION identity_event_facts(uuid, uuid, uuid), identity_candidate_opportunities(uuid, uuid, uuid), identity_candidates(uuid, uuid, uuid, text[], smallint[]), identity_resolve_commit(uuid, uuid, uuid, text, text, uuid, uuid, jsonb, jsonb, text, text, boolean, uuid, text, text[], smallint[]) TO wos_signal_worker;
GRANT EXECUTE ON FUNCTION identity_key_register(uuid, text, text, smallint, text, text, timestamptz), identity_key_end(uuid, text) TO app_user, wos_signal_worker;
GRANT EXECUTE ON FUNCTION identity_review_decide(uuid, text, uuid, text, text), identity_duplicate_candidates(uuid) TO app_user;
