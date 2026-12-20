-- 0053 (PROPOSED, NOT APPLIED): Phase 5 durable intelligence evaluation ledger. ADDITIVE ONLY; depends on 0049 (lead_signal_events, wos_signal_worker),
-- 0050 (comm_effective_state), 0051 (signal_event_provenance, signal_caller_is_owner) and 0052 (identity registry/decisions) plus the accepted prospects,
-- opportunities, business_profiles and organization tables. Does not modify 0049-0052. Migration number verified against the sequence: 0049-0052 are taken
-- (0046 is a different, unreviewed proposal and is untouched).
--
-- WHAT IT ADDS (DATABASE-ENFORCED unless stated):
--   intelligence_prospect_attributes  Evidence-backed facts about a prospect (category, industry, size, value, property type) with source and recorder. Insert-only.
--   intelligence_evaluations          APPEND-ONLY evaluation ledger: per (tenant, prospect) sequence, model/config version and hash, canonical input fingerprint, every
--                                     dimension, the exact included and excluded evidence ids with reasons, the explanation and the input snapshot. Redaction (subject
--                                     erasure) is the only change, performed by intelligence_redact_subject running as its owner (a session setting never authorizes).
--   intelligence_eval_queue           One coalescing work row per prospect with a lease: duplicate requests collapse; a request that arrives during an evaluation stays pending.
--   intelligence_eval_claim/snapshot/commit/finish   Lease-gated, FENCED worker functions. Commit re-checks the lease UNDER the prospect lock, compares the expected sequence
--                                     (a stale evaluation can never replace a newer one), refuses an older evaluation time, and records nothing for an identical fingerprint.
--   identity_decisions_request_eval   Trigger: an identity decision for a prospect enqueues an evaluation atomically with the decision (no lost work).
-- LOCK ORDER (never inverted): prospect row -> queue row. (Identity commit order is unchanged: key lock -> prospect rows -> event -> processing row; the trigger runs last.)
-- SUPPRESSION is read live from the Phase 2 ledger inside the snapshot (comm_effective_state); the stored evaluation records what was observed, and the CURRENT
-- recommendation is always recomputed against live suppression by the application. Evaluation never grants permission.
-- Rollback: 0053_intelligence_evaluation.down.sql
DO $$
BEGIN
  IF to_regclass('public.identity_resolution_decisions') IS NULL OR to_regprocedure('public.comm_effective_state(uuid,text,text[],text)') IS NULL
     OR to_regclass('public.signal_event_provenance') IS NULL OR to_regprocedure('public.signal_caller_is_owner()') IS NULL OR to_regclass('public.prospects') IS NULL THEN
    RAISE EXCEPTION '0053 requires 0049, 0050, 0051 and 0052 to be applied first';
  END IF;
END $$;

-- ===================== prospect attributes (evidence-backed; insert-only) =====================
CREATE TABLE intelligence_prospect_attributes (
  id           uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  prospect_id  uuid NOT NULL,
  attribute    text NOT NULL CHECK (attribute IN ('customer_category', 'industry', 'size_band', 'value_band', 'property_type')),
  value        text NOT NULL CHECK (value ~ '^[a-z0-9_]{1,40}$'),
  source       text NOT NULL CHECK (source IN ('crm_import', 'staff_entered', 'customer_stated', 'public_record')),
  evidence_ref text NOT NULL CHECK (evidence_ref ~ '^[A-Za-z0-9:_./-]{1,200}$'),
  recorded_by  text NOT NULL DEFAULT session_user,
  recorded_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, prospect_id) REFERENCES prospects (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX intelligence_attrs_prospect_idx ON intelligence_prospect_attributes (tenant_id, prospect_id, attribute, recorded_at DESC);
CREATE FUNCTION intelligence_attrs_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;   -- cascade from an erased prospect or tenant
  RAISE EXCEPTION 'prospect attributes are insert-only' USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER intelligence_attrs_guard BEFORE UPDATE OR DELETE ON intelligence_prospect_attributes FOR EACH ROW EXECUTE FUNCTION intelligence_attrs_guard();

-- ===================== evaluation ledger (append-only) =====================
CREATE TABLE intelligence_evaluations (
  id                  uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  prospect_id         uuid,            -- NULL only after audited redaction; no FK so erasing a prospect never erases the audit fact
  seq                 bigint NOT NULL CHECK (seq >= 1),
  evaluated_at        timestamptz NOT NULL,
  model_version       text NOT NULL CHECK (model_version ~ '^[A-Za-z0-9:_./-]{1,100}$'),
  config_version      text NOT NULL CHECK (config_version ~ '^[A-Za-z0-9:_./-]{1,100}$'),
  config_hash         text NOT NULL CHECK (config_hash ~ '^[0-9a-f]{64}$'),
  fingerprint         text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  fingerprint_schema  smallint NOT NULL CHECK (fingerprint_schema >= 1),
  icp_fit             numeric(4,1) CHECK (icp_fit BETWEEN 0 AND 100),
  intent              numeric(4,1) NOT NULL CHECK (intent BETWEEN 0 AND 100),
  contactability      numeric(4,1) NOT NULL CHECK (contactability BETWEEN 0 AND 100),
  overall             numeric(4,1) NOT NULL CHECK (overall BETWEEN 0 AND 100),
  classification      text NOT NULL CHECK (classification IN ('hot', 'warm', 'nurture', 'new', 'unqualified')),
  priority            smallint NOT NULL CHECK (priority BETWEEN 1 AND 10),
  confidence          text NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  data_coverage       smallint NOT NULL CHECK (data_coverage BETWEEN 0 AND 100),
  identity_state      text NOT NULL CHECK (identity_state IN ('verified', 'staff_confirmed', 'candidate', 'ambiguous', 'conflicting', 'unresolved')),
  suppression_state   jsonb NOT NULL CHECK (jsonb_typeof(suppression_state) = 'object'),
  next_action_code    text NOT NULL CHECK (next_action_code ~ '^[a-z_]{1,40}$'),
  included_evidence   jsonb NOT NULL CHECK (jsonb_typeof(included_evidence) = 'array' AND pg_column_size(included_evidence) <= 32768),
  excluded_evidence   jsonb NOT NULL CHECK (jsonb_typeof(excluded_evidence) = 'array' AND pg_column_size(excluded_evidence) <= 32768),
  explanation         jsonb NOT NULL CHECK (jsonb_typeof(explanation) = 'object' AND pg_column_size(explanation) <= 16384),
  input_snapshot      jsonb NOT NULL CHECK (jsonb_typeof(input_snapshot) = 'object' AND pg_column_size(input_snapshot) <= 65536),
  actor_ref           text NOT NULL CHECK (actor_ref ~ '^[A-Za-z0-9:_./@-]{1,120}$'),
  recorded_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  redacted_at         timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, prospect_id, seq),
  CHECK ((prospect_id IS NULL) = (redacted_at IS NOT NULL))
);
CREATE INDEX intelligence_eval_latest_idx ON intelligence_evaluations (tenant_id, prospect_id, seq DESC);
CREATE INDEX intelligence_eval_class_idx ON intelligence_evaluations (tenant_id, classification, evaluated_at DESC);

CREATE FUNCTION intelligence_evaluations_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() <= 1 OR EXISTS (SELECT 1 FROM organizations WHERE id = OLD.tenant_id) THEN
      RAISE EXCEPTION 'the evaluation ledger is append-only' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  -- The ONLY permitted change: audited redaction. The marker is transaction-local AND the change must run as the OWNER of the erasure function:
  -- a session setting never authorizes on its own.
  IF current_setting('wos.intelligence_redaction', true) = 'on'
     AND current_user = (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid = to_regprocedure('public.intelligence_redact_subject(uuid,uuid,text)'))
     AND NEW.redacted_at IS NOT NULL AND OLD.redacted_at IS NULL AND NEW.prospect_id IS NULL
     AND NEW.input_snapshot = '{}'::jsonb AND NEW.explanation = '{}'::jsonb AND NEW.included_evidence = '[]'::jsonb AND NEW.excluded_evidence = '[]'::jsonb
     AND (to_jsonb(NEW) - 'prospect_id' - 'redacted_at' - 'input_snapshot' - 'explanation' - 'included_evidence' - 'excluded_evidence' - 'fingerprint'
          = to_jsonb(OLD) - 'prospect_id' - 'redacted_at' - 'input_snapshot' - 'explanation' - 'included_evidence' - 'excluded_evidence' - 'fingerprint') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'the evaluation ledger is append-only' USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER intelligence_evaluations_guard BEFORE UPDATE OR DELETE ON intelligence_evaluations FOR EACH ROW EXECUTE FUNCTION intelligence_evaluations_guard();
CREATE FUNCTION intelligence_evaluations_no_truncate() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$ BEGIN RAISE EXCEPTION 'the evaluation ledger is append-only' USING ERRCODE = 'integrity_constraint_violation'; END $$;
CREATE TRIGGER intelligence_evaluations_no_truncate BEFORE TRUNCATE ON intelligence_evaluations FOR EACH STATEMENT EXECUTE FUNCTION intelligence_evaluations_no_truncate();

-- ===================== coalescing work queue =====================
CREATE TABLE intelligence_eval_queue (
  tenant_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  prospect_id      uuid NOT NULL,
  requested_seq    bigint NOT NULL DEFAULT 1 CHECK (requested_seq >= 1),
  done_seq         bigint NOT NULL DEFAULT 0 CHECK (done_seq >= 0),
  reason           text NOT NULL CHECK (reason ~ '^[a-z0-9_]{1,40}$'),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('idle', 'pending', 'leased', 'parked')),
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_token      uuid,
  lease_owner      text CHECK (lease_owner IS NULL OR lease_owner ~ '^[A-Za-z0-9:_./-]{1,80}$'),
  lease_expires_at timestamptz,
  next_attempt_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  failure_code     text CHECK (failure_code IS NULL OR failure_code ~ '^[a-z0-9_]{1,40}$'),
  updated_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, prospect_id),
  FOREIGN KEY (tenant_id, prospect_id) REFERENCES prospects (tenant_id, id) ON DELETE CASCADE,
  CHECK ((status = 'leased') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL AND lease_owner IS NOT NULL)),
  CHECK (done_seq <= requested_seq)
);
CREATE INDEX intelligence_eval_claimable ON intelligence_eval_queue (next_attempt_at) WHERE status = 'pending';
CREATE INDEX intelligence_eval_leased ON intelligence_eval_queue (lease_expires_at) WHERE status = 'leased';

-- ===================== helpers =====================
CREATE FUNCTION intelligence_lease_tenant(p_tenant uuid, p_prospect uuid, p_token uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true);   -- the queue read below is the validation; nothing is returned on failure
  IF NOT EXISTS (SELECT 1 FROM intelligence_eval_queue q WHERE q.tenant_id = p_tenant AND q.prospect_id = p_prospect AND q.status = 'leased'
                  AND q.lease_token = p_token AND q.lease_expires_at > clock_timestamp()) THEN
    PERFORM set_config('app.tenant_id', '', true);
    RAISE EXCEPTION 'stale_lease' USING ERRCODE = 'SG001';
  END IF;
END $$;

CREATE FUNCTION intelligence_request_eval(p_tenant uuid, p_prospect uuid, p_reason text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO intelligence_eval_queue (tenant_id, prospect_id, reason) VALUES (p_tenant, p_prospect, p_reason)
  ON CONFLICT (tenant_id, prospect_id) DO UPDATE SET
    requested_seq = intelligence_eval_queue.requested_seq + 1, reason = EXCLUDED.reason,
    status = CASE WHEN intelligence_eval_queue.status = 'leased' THEN 'leased' ELSE 'pending' END,   -- a request during an evaluation stays pending after it
    attempts = CASE WHEN intelligence_eval_queue.status = 'parked' THEN 0 ELSE intelligence_eval_queue.attempts END,   -- new evidence un-parks
    failure_code = CASE WHEN intelligence_eval_queue.status = 'parked' THEN NULL ELSE intelligence_eval_queue.failure_code END,
    next_attempt_at = CASE WHEN intelligence_eval_queue.status = 'leased' THEN intelligence_eval_queue.next_attempt_at ELSE clock_timestamp() END,
    updated_at = clock_timestamp();
END $$;

CREATE FUNCTION identity_decisions_request_eval() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.selected_prospect_id IS NOT NULL THEN PERFORM intelligence_request_eval(NEW.tenant_id, NEW.selected_prospect_id, 'identity_decision'); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER identity_decisions_request_eval AFTER INSERT ON identity_resolution_decisions FOR EACH ROW EXECUTE FUNCTION identity_decisions_request_eval();

-- ===================== worker functions (wos_signal_worker only) =====================
CREATE FUNCTION intelligence_eval_claim(p_worker text, p_lease_seconds integer, p_limit integer)
RETURNS TABLE (tenant_id uuid, prospect_id uuid, lease_token uuid, requested_seq bigint, attempts integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r record; tok uuid; max_attempts constant integer := 5;
BEGIN
  IF NOT pg_has_role(session_user, 'wos_signal_worker', 'MEMBER') THEN RAISE EXCEPTION 'worker only' USING ERRCODE = '42501'; END IF;
  IF p_worker IS NULL OR p_worker !~ '^[A-Za-z0-9:_./-]{1,80}$' OR p_lease_seconds IS NULL OR p_lease_seconds < 1 OR p_lease_seconds > 900 OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'invalid_claim_parameters';
  END IF;
  FOR r IN
    SELECT q.tenant_id AS t, q.prospect_id AS p, q.attempts AS a FROM intelligence_eval_queue q
     WHERE q.requested_seq > q.done_seq AND ((q.status = 'pending' AND q.next_attempt_at <= clock_timestamp()) OR (q.status = 'leased' AND q.lease_expires_at <= clock_timestamp()))
     ORDER BY q.next_attempt_at, q.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  LOOP
    IF r.a >= max_attempts THEN
      UPDATE intelligence_eval_queue q SET status = 'parked', failure_code = 'max_attempts', lease_token = NULL, lease_owner = NULL, lease_expires_at = NULL, updated_at = clock_timestamp()
       WHERE q.tenant_id = r.t AND q.prospect_id = r.p;
    ELSE
      tok := gen_random_uuid();
      UPDATE intelligence_eval_queue q SET status = 'leased', attempts = q.attempts + 1, lease_token = tok, lease_owner = p_worker,
             lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds), updated_at = clock_timestamp()
       WHERE q.tenant_id = r.t AND q.prospect_id = r.p;
      RETURN QUERY SELECT q.tenant_id, q.prospect_id, q.lease_token, q.requested_seq, q.attempts FROM intelligence_eval_queue q WHERE q.tenant_id = r.t AND q.prospect_id = r.p;
    END IF;
  END LOOP;
END $$;

-- ONE lease-gated read of everything the evaluation needs. Raw contact values are never returned (presence flags and key-derived states only).
CREATE FUNCTION intelligence_eval_snapshot(p_tenant uuid, p_prospect uuid, p_token uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE pr prospects%ROWTYPE; latest record; ident text; ch text; keys text[]; sup jsonb := '{}'::jsonb; cons jsonb := '{}'::jsonb; ver jsonb := '{}'::jsonb; st text; cst text; has_contact boolean; ev jsonb; attrs jsonb; prof jsonb; term text[] := '{}';
BEGIN
  IF NOT pg_has_role(session_user, 'wos_signal_worker', 'MEMBER') THEN RAISE EXCEPTION 'worker only' USING ERRCODE = '42501'; END IF;
  PERFORM intelligence_lease_tenant(p_tenant, p_prospect, p_token);
  SELECT * INTO pr FROM prospects WHERE tenant_id = p_tenant AND id = p_prospect;
  IF NOT FOUND THEN RAISE EXCEPTION 'prospect_gone'; END IF;
  SELECT e.seq, e.evaluated_at INTO latest FROM intelligence_evaluations e WHERE e.tenant_id = p_tenant AND e.prospect_id = p_prospect ORDER BY e.seq DESC LIMIT 1;

  -- identity: an open review case naming the prospect is ambiguous; otherwise the strongest ACTIVE relationship basis
  IF EXISTS (SELECT 1 FROM identity_review_cases c WHERE c.tenant_id = p_tenant AND c.status = 'open' AND p_prospect = ANY (c.candidate_ids)) THEN ident := 'ambiguous';
  ELSE
    SELECT CASE max(identity_basis_rank(k.basis)) WHEN 3 THEN 'staff_confirmed' WHEN 2 THEN 'verified' WHEN 1 THEN 'candidate' ELSE 'unresolved' END INTO ident
      FROM identity_contact_keys k WHERE k.tenant_id = p_tenant AND k.prospect_id = p_prospect AND k.valid_to IS NULL;
    ident := COALESCE(ident, 'unresolved');
  END IF;

  FOREACH ch IN ARRAY ARRAY['email', 'sms', 'voice'] LOOP
    SELECT COALESCE(array_agg(DISTINCT k.key_hmac), '{}') INTO keys FROM identity_contact_keys k WHERE k.tenant_id = p_tenant AND k.prospect_id = p_prospect AND k.channel = ch AND k.valid_to IS NULL;
    has_contact := cardinality(keys) > 0 OR (ch = 'email' AND pr.email IS NOT NULL) OR (ch IN ('sms', 'voice') AND pr.phone IS NOT NULL);
    st := comm_effective_state(p_tenant, ch, keys, 'marketing');
    cst := comm_effective_state(p_tenant, ch, keys, 'marketing');
    IF ch = 'email' AND pr.email IS NOT NULL AND EXISTS (SELECT 1 FROM suppression_list s WHERE s.tenant_id = p_tenant AND s.channel = 'email' AND s.value = lower(pr.email)) THEN st := 'suppressed'; END IF;
    sup := sup || jsonb_build_object(ch, CASE WHEN NOT has_contact THEN 'none' WHEN st = 'suppressed' THEN 'suppressed' ELSE 'none' END);
    cons := cons || jsonb_build_object(ch, CASE WHEN NOT has_contact THEN 'none' WHEN cst = 'consented' THEN 'granted' WHEN cst = 'revoked' THEN 'revoked' ELSE 'none' END);
    ver := ver || jsonb_build_object(ch, CASE
      WHEN EXISTS (SELECT 1 FROM identity_contact_keys k WHERE k.tenant_id = p_tenant AND k.prospect_id = p_prospect AND k.channel = ch AND k.valid_to IS NULL AND identity_basis_is_verified(k.basis)) THEN 'verified'
      WHEN has_contact THEN 'unverified' ELSE 'absent' END);
  END LOOP;
  IF pr.email IS NOT NULL AND EXISTS (SELECT 1 FROM communication_permissions p WHERE p.tenant_id = p_tenant AND p.channel = 'email' AND p.value = lower(pr.email) AND p.revoked_at IS NULL)
     AND (cons->>'email') = 'none' THEN cons := cons || jsonb_build_object('email', 'granted'); END IF;

  SELECT COALESCE(jsonb_agg(x ORDER BY x->>'id'), '[]'::jsonb) INTO ev FROM (
    SELECT jsonb_build_object('id', e.id, 'kind', e.kind, 'occurredAt', to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'verificationStatus', e.verification_status,
           'verificationMethod', e.verification_method, 'source', e.source_system, 'channel', e.contact_channel, 'provenance', COALESCE(pv.provenance, 'unknown'), 'deliveryMode', COALESCE(pv.delivery_mode, 'live'),
           'retracted', EXISTS (SELECT 1 FROM lead_signal_events r WHERE r.tenant_id = e.tenant_id AND r.kind = 'retraction' AND r.supersedes_event_id = e.id)) AS x
      FROM lead_signal_events e LEFT JOIN signal_event_provenance pv ON pv.tenant_id = e.tenant_id AND pv.event_id = e.id
     WHERE e.tenant_id = p_tenant AND e.prospect_id = p_prospect AND e.kind <> 'retraction' ORDER BY e.occurred_at DESC, e.id LIMIT 200) s;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('attribute', a.attribute, 'value', a.value, 'source', a.source) ORDER BY a.attribute, a.value), '[]'::jsonb) INTO attrs FROM (
    SELECT DISTINCT ON (attribute) attribute, value, source FROM intelligence_prospect_attributes WHERE tenant_id = p_tenant AND prospect_id = p_prospect ORDER BY attribute, recorded_at DESC, id) a;
  SELECT jsonb_build_object('services', b.services, 'serviceArea', b.service_area, 'idealCustomer', b.ideal_customer, 'settings', b.settings, 'status', b.status, 'reviewedAt', b.reviewed_at)
    INTO prof FROM business_profiles b WHERE b.tenant_id = p_tenant ORDER BY b.updated_at DESC LIMIT 1;
  IF EXISTS (SELECT 1 FROM opportunities o WHERE o.tenant_id = p_tenant AND o.prospect_id = p_prospect AND o.stage = 'disqualified') THEN term := array_append(term, 'disqualified'); END IF;
  IF EXISTS (SELECT 1 FROM lead_signal_events e WHERE e.tenant_id = p_tenant AND e.prospect_id = p_prospect AND e.kind = 'rejection'
              AND NOT EXISTS (SELECT 1 FROM lead_signal_events r WHERE r.tenant_id = e.tenant_id AND r.kind = 'retraction' AND r.supersedes_event_id = e.id)) THEN term := array_append(term, 'rejection'); END IF;

  RETURN jsonb_build_object(
    'prospect', jsonb_build_object('id', pr.id, 'kind', pr.kind, 'state', pr.state, 'county', pr.county, 'hasCoords', pr.lat IS NOT NULL, 'hasAddress', pr.address IS NOT NULL,
       'lat', pr.lat, 'lon', pr.lon, 'createdAt', to_char(pr.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'demo', pr.demo),
    'identity', ident, 'events', ev, 'attributes', attrs, 'profile', COALESCE(prof, 'null'::jsonb), 'verification', ver, 'suppression', sup, 'consent', cons, 'terminal', to_jsonb(term),
    'latestSeq', COALESCE(latest.seq, 0), 'latestEvaluatedAt', CASE WHEN latest.evaluated_at IS NULL THEN NULL ELSE to_char(latest.evaluated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END);
END $$;

-- FENCED commit. Lock order: prospect row -> queue row. The lease is re-checked UNDER the lock.
CREATE FUNCTION intelligence_eval_commit(p_tenant uuid, p_prospect uuid, p_token uuid, p_requested_seq bigint, p_expected_seq bigint, p_asof timestamptz, p_fingerprint text, p_fp_schema smallint,
  p_model text, p_config text, p_config_hash text, p_result jsonb, p_snapshot jsonb, p_actor text)
RETURNS TABLE (outcome text, evaluation_id uuid, evaluation_seq bigint) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE q intelligence_eval_queue%ROWTYPE; last record; new_id uuid; new_seq bigint;
BEGIN
  IF NOT pg_has_role(session_user, 'wos_signal_worker', 'MEMBER') THEN RAISE EXCEPTION 'worker only' USING ERRCODE = '42501'; END IF;
  PERFORM intelligence_lease_tenant(p_tenant, p_prospect, p_token);
  PERFORM 1 FROM prospects WHERE tenant_id = p_tenant AND id = p_prospect FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'prospect_gone'; END IF;
  SELECT * INTO q FROM intelligence_eval_queue x WHERE x.tenant_id = p_tenant AND x.prospect_id = p_prospect FOR UPDATE;
  IF q.status IS DISTINCT FROM 'leased' OR q.lease_token IS DISTINCT FROM p_token OR q.lease_expires_at <= clock_timestamp() THEN RAISE EXCEPTION 'stale_lease' USING ERRCODE = 'SG001'; END IF;
  IF p_requested_seq IS NULL OR p_requested_seq > q.requested_seq OR p_requested_seq < q.done_seq THEN RAISE EXCEPTION 'invalid_requested_seq'; END IF;
  SELECT e.seq, e.evaluated_at, e.fingerprint INTO last FROM intelligence_evaluations e WHERE e.tenant_id = p_tenant AND e.prospect_id = p_prospect ORDER BY e.seq DESC LIMIT 1;
  IF COALESCE(last.seq, 0) <> p_expected_seq THEN
    -- a newer evaluation exists than the one this worker read: record nothing and leave the request pending so it is re-evaluated from fresh facts
    UPDATE intelligence_eval_queue x SET status = 'pending', lease_token = NULL, lease_owner = NULL, lease_expires_at = NULL, next_attempt_at = clock_timestamp(), updated_at = clock_timestamp() WHERE x.tenant_id = p_tenant AND x.prospect_id = p_prospect;
    RETURN QUERY SELECT 'superseded'::text, NULL::uuid, NULL::bigint; RETURN;
  END IF;
  IF last.evaluated_at IS NOT NULL AND p_asof < last.evaluated_at THEN
    UPDATE intelligence_eval_queue x SET status = 'pending', lease_token = NULL, lease_owner = NULL, lease_expires_at = NULL, next_attempt_at = clock_timestamp(), updated_at = clock_timestamp() WHERE x.tenant_id = p_tenant AND x.prospect_id = p_prospect;
    RETURN QUERY SELECT 'stale_time'::text, NULL::uuid, NULL::bigint; RETURN;
  END IF;
  IF last.fingerprint IS NOT DISTINCT FROM p_fingerprint THEN
    outcome := 'duplicate'; new_id := NULL; new_seq := last.seq;
  ELSE
    new_seq := COALESCE(last.seq, 0) + 1;
    INSERT INTO intelligence_evaluations (tenant_id, prospect_id, seq, evaluated_at, model_version, config_version, config_hash, fingerprint, fingerprint_schema, icp_fit, intent, contactability, overall,
      classification, priority, confidence, data_coverage, identity_state, suppression_state, next_action_code, included_evidence, excluded_evidence, explanation, input_snapshot, actor_ref)
    VALUES (p_tenant, p_prospect, new_seq, p_asof, p_model, p_config, p_config_hash, p_fingerprint, p_fp_schema, (p_result->>'icpFit')::numeric, (p_result->>'intent')::numeric, (p_result->>'contactability')::numeric,
      (p_result->>'opportunity')::numeric, p_result->>'classification', (p_result->>'priority')::smallint, p_result->>'confidence', (p_result->>'dataCoverage')::smallint, p_result->>'identity',
      p_result->'suppression', p_result->'nextAction'->>'code', COALESCE(p_result->'includedEvidence', '[]'::jsonb), COALESCE(p_result->'excludedEvidence', '[]'::jsonb), COALESCE(p_result->'explanation', '{}'::jsonb), p_snapshot, p_actor)
    RETURNING id INTO new_id;
    outcome := 'committed';
  END IF;
  UPDATE intelligence_eval_queue x SET done_seq = GREATEST(x.done_seq, p_requested_seq), status = CASE WHEN x.requested_seq > p_requested_seq THEN 'pending' ELSE 'idle' END,
         lease_token = NULL, lease_owner = NULL, lease_expires_at = NULL, attempts = 0, failure_code = NULL, next_attempt_at = clock_timestamp(), updated_at = clock_timestamp()
   WHERE x.tenant_id = p_tenant AND x.prospect_id = p_prospect;
  RETURN QUERY SELECT outcome, new_id, new_seq;
END $$;

CREATE FUNCTION intelligence_eval_finish(p_tenant uuid, p_prospect uuid, p_token uuid, p_outcome text, p_code text, p_delay_seconds integer DEFAULT 0) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE n integer;
BEGIN
  IF NOT pg_has_role(session_user, 'wos_signal_worker', 'MEMBER') THEN RAISE EXCEPTION 'worker only' USING ERRCODE = '42501'; END IF;
  IF p_outcome NOT IN ('retry', 'parked') THEN RAISE EXCEPTION 'invalid_outcome'; END IF;
  IF p_code IS NULL OR p_code !~ '^[a-z0-9_]{1,40}$' THEN RAISE EXCEPTION 'a stable failure code is required'; END IF;
  IF p_outcome = 'retry' AND (p_delay_seconds IS NULL OR p_delay_seconds < 0 OR p_delay_seconds > 86400) THEN RAISE EXCEPTION 'invalid_retry_delay'; END IF;
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  UPDATE intelligence_eval_queue q SET status = CASE WHEN p_outcome = 'parked' THEN 'parked' ELSE 'pending' END, failure_code = p_code, lease_token = NULL, lease_owner = NULL, lease_expires_at = NULL,
         next_attempt_at = clock_timestamp() + make_interval(secs => CASE WHEN p_outcome = 'retry' THEN p_delay_seconds ELSE 0 END), updated_at = clock_timestamp()
   WHERE q.tenant_id = p_tenant AND q.prospect_id = p_prospect AND q.status = 'leased' AND q.lease_token = p_token AND q.lease_expires_at > clock_timestamp();
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'stale_lease' USING ERRCODE = 'SG001'; END IF;
END $$;

-- Owner-only audited erasure of a subject's evaluations (and attributes). Content and linkage are removed; the audit row remains.
CREATE FUNCTION intelligence_redact_subject(p_tenant uuid, p_prospect uuid, p_reason text) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE n integer;
BEGIN
  IF NOT signal_caller_is_owner() THEN RAISE EXCEPTION 'owner only' USING ERRCODE = '42501'; END IF;
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 1 AND 300 THEN RAISE EXCEPTION 'a reason is required'; END IF;
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  PERFORM set_config('wos.intelligence_redaction', 'on', true);
  UPDATE intelligence_evaluations SET prospect_id = NULL, redacted_at = clock_timestamp(), input_snapshot = '{}'::jsonb, explanation = '{}'::jsonb, included_evidence = '[]'::jsonb, excluded_evidence = '[]'::jsonb,
         fingerprint = repeat('0', 64) WHERE tenant_id = p_tenant AND prospect_id = p_prospect;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('wos.intelligence_redaction', 'off', true);
  DELETE FROM intelligence_eval_queue WHERE tenant_id = p_tenant AND prospect_id = p_prospect;
  INSERT INTO identity_redaction_log (tenant_id, prospect_ref_hash, rows_redacted, reason) VALUES (p_tenant, encode(sha256(convert_to('intel:' || p_prospect::text, 'UTF8')), 'hex'), n, p_reason);
  RETURN n;
END $$;

-- ===================== RLS and privileges =====================
ALTER TABLE intelligence_prospect_attributes ENABLE ROW LEVEL SECURITY; ALTER TABLE intelligence_prospect_attributes FORCE ROW LEVEL SECURITY;
ALTER TABLE intelligence_evaluations ENABLE ROW LEVEL SECURITY;         ALTER TABLE intelligence_evaluations FORCE ROW LEVEL SECURITY;
ALTER TABLE intelligence_eval_queue ENABLE ROW LEVEL SECURITY;          ALTER TABLE intelligence_eval_queue FORCE ROW LEVEL SECURITY;
CREATE POLICY intelligence_attrs_rw ON intelligence_prospect_attributes FOR ALL USING (tenant_id = app_current_tenant() OR signal_caller_is_owner()) WITH CHECK (tenant_id = app_current_tenant() OR signal_caller_is_owner());
CREATE POLICY intelligence_evals_rw ON intelligence_evaluations FOR ALL USING (tenant_id = app_current_tenant() OR signal_caller_is_owner()) WITH CHECK (tenant_id = app_current_tenant() OR signal_caller_is_owner());
CREATE POLICY intelligence_queue_rw ON intelligence_eval_queue FOR ALL USING (tenant_id = app_current_tenant() OR signal_caller_is_owner()) WITH CHECK (tenant_id = app_current_tenant() OR signal_caller_is_owner());

REVOKE ALL ON intelligence_prospect_attributes, intelligence_evaluations, intelligence_eval_queue FROM PUBLIC, app_user, wos_signal_ingest, wos_signal_worker;
GRANT SELECT, INSERT ON intelligence_prospect_attributes TO app_user;
GRANT SELECT ON intelligence_evaluations, intelligence_eval_queue TO app_user;
REVOKE ALL ON FUNCTION intelligence_lease_tenant(uuid, uuid, uuid), intelligence_request_eval(uuid, uuid, text), identity_decisions_request_eval(), intelligence_eval_claim(text, integer, integer), intelligence_eval_snapshot(uuid, uuid, uuid),
  intelligence_eval_commit(uuid, uuid, uuid, bigint, bigint, timestamptz, text, smallint, text, text, text, jsonb, jsonb, text), intelligence_eval_finish(uuid, uuid, uuid, text, text, integer), intelligence_redact_subject(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence_eval_claim(text, integer, integer), intelligence_eval_snapshot(uuid, uuid, uuid),
  intelligence_eval_commit(uuid, uuid, uuid, bigint, bigint, timestamptz, text, smallint, text, text, text, jsonb, jsonb, text), intelligence_eval_finish(uuid, uuid, uuid, text, text, integer) TO wos_signal_worker;
