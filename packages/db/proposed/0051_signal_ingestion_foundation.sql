-- 0051 (PROPOSED, NOT APPLIED): Phase 3 signal-ingestion foundation. ADDITIVE ONLY: depends on 0049 (lead_signal_events, wos_signal_ingest,
-- wos_signal_worker) and B002_bootstrap_roles_signal_reconciler.sql (wos_signal_reconciler). Does not modify 0049 or 0050.
--
-- WHAT IT ADDS (each is a DATABASE-ENFORCED guarantee unless stated):
--   signal_endpoint_assignments  Historical endpoint ownership with generations. Owner-written only (activation and deactivation functions refuse
--                                overlapping ownership). Ingestion can only ASK who owned an endpoint at a time (signal_resolve_endpoint), never list them.
--   signal_replay_ledger         Persistent, tenant-scoped replay identity (HMAC) per source and endpoint generation, independent of lead_signal_events,
--                                so deleting or erasing an event does not reopen replay. A replay never changes first_seen_at.
--   signal_event_provenance      Why an event has the occurrence time it has. fresh_intent_eligible is derived by the database from the provenance:
--                                server receipt, unknown and client times can never be eligible.
--   signal_processing_state      Durable lease queue with FENCING: complete, retry and park require the current lease token and an unexpired lease.
--   signal_reconciliation_*      Provider cursors, reconciliation runs written ONLY by wos_signal_reconciler with database-stamped time, and decisions on
--                                uncertain deliveries. signal_reconciliation_covers answers whether a hold-release is backed by a completed run.
--   signal_ingest_counters       Hourly outcome counters under stable reason codes. No raw data.
-- NOT enforced here (trusted-service or application guarantees): that the caller really verified the provider signature, the correctness of key versions,
-- and the provider-side completeness of a reconciliation listing. A reconciler credential holder can still lie about what the provider returned;
-- the run records WHO (session_user) and a digest so a lie is attributable and checkable against the provider log.
-- Rollback: 0051_signal_ingestion_foundation.down.sql
CREATE FUNCTION signal_caller_is_owner() RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT pg_has_role(current_user, (SELECT c.relowner FROM pg_class c WHERE c.oid = 'public.lead_signal_events'::regclass), 'MEMBER')
$$;

-- ===================== endpoint ownership =====================
CREATE TABLE signal_endpoint_assignments (
  id                   uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider             text NOT NULL CHECK (provider IN ('twilio')),
  account_ref          text NOT NULL CHECK (account_ref ~ '^[A-Za-z0-9:_./-]{1,80}$'),
  endpoint_hmac        text NOT NULL CHECK (endpoint_hmac ~ '^[0-9a-f]{64}$'),
  endpoint_key_version smallint NOT NULL CHECK (endpoint_key_version >= 1),
  generation           integer NOT NULL CHECK (generation >= 1),
  source_ref           text NOT NULL CHECK (source_ref ~ '^[A-Za-z0-9:_./-]{1,80}$'),
  valid_from           timestamptz NOT NULL,
  valid_to             timestamptz,
  deactivated_reason   text CHECK (deactivated_reason IS NULL OR deactivated_reason ~ '^[a-z0-9_]{1,40}$'),
  created_by           text NOT NULL DEFAULT session_user,
  created_at           timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  CHECK ((valid_to IS NULL) = (deactivated_reason IS NULL)),
  UNIQUE (provider, account_ref, endpoint_hmac, generation)
);
CREATE INDEX signal_endpoint_assignments_lookup ON signal_endpoint_assignments (provider, account_ref, endpoint_hmac, valid_from);
CREATE INDEX signal_endpoint_assignments_tenant ON signal_endpoint_assignments (tenant_id);

CREATE FUNCTION signal_endpoint_assignments_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.signal_endpoint_erasure', true) IS DISTINCT FROM 'tenant_erasure' THEN
      RAISE EXCEPTION 'signal_endpoint_assignments is append-only';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.provider <> OLD.provider OR NEW.account_ref <> OLD.account_ref OR NEW.endpoint_hmac <> OLD.endpoint_hmac
       OR NEW.endpoint_key_version <> OLD.endpoint_key_version OR NEW.generation <> OLD.generation OR NEW.source_ref <> OLD.source_ref OR NEW.valid_from <> OLD.valid_from
       OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at OR OLD.valid_to IS NOT NULL THEN
      RAISE EXCEPTION 'signal_endpoint_assignments is append-only: only a one-time deactivation may change a row';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER signal_endpoint_assignments_guard BEFORE UPDATE OR DELETE ON signal_endpoint_assignments FOR EACH ROW EXECUTE FUNCTION signal_endpoint_assignments_guard();
CREATE FUNCTION signal_endpoint_assignments_no_truncate() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$ BEGIN RAISE EXCEPTION 'signal_endpoint_assignments cannot be truncated'; END $$;
CREATE TRIGGER signal_endpoint_assignments_no_truncate BEFORE TRUNCATE ON signal_endpoint_assignments FOR EACH STATEMENT EXECUTE FUNCTION signal_endpoint_assignments_no_truncate();
ALTER TABLE signal_endpoint_assignments ENABLE ALWAYS TRIGGER signal_endpoint_assignments_guard;
ALTER TABLE signal_endpoint_assignments ENABLE ALWAYS TRIGGER signal_endpoint_assignments_no_truncate;

-- Owner-only activation: refuses any overlap with an existing interval for the same endpoint under ANY key version, and assigns the next generation.
CREATE FUNCTION signal_endpoint_activate(p_tenant uuid, p_provider text, p_account_ref text, p_hmacs text[], p_active_version smallint, p_source_ref text, p_valid_from timestamptz)
RETURNS integer LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE gen integer;
BEGIN
  IF NOT signal_caller_is_owner() THEN RAISE EXCEPTION 'endpoint activation is owner-only'; END IF;
  IF p_hmacs IS NULL OR array_length(p_hmacs, 1) IS NULL OR p_active_version IS NULL OR p_valid_from IS NULL THEN RAISE EXCEPTION 'endpoint_activation_incomplete'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('endpoint:' || p_provider || ':' || p_account_ref, 0));
  IF EXISTS (SELECT 1 FROM signal_endpoint_assignments a WHERE a.provider = p_provider AND a.account_ref = p_account_ref AND a.endpoint_hmac = ANY (p_hmacs)
             AND (a.valid_to IS NULL OR a.valid_to > p_valid_from)) THEN
    RAISE EXCEPTION 'endpoint_already_assigned';
  END IF;
  SELECT coalesce(max(a.generation), 0) + 1 INTO gen FROM signal_endpoint_assignments a WHERE a.provider = p_provider AND a.account_ref = p_account_ref AND a.endpoint_hmac = ANY (p_hmacs);
  INSERT INTO signal_endpoint_assignments (tenant_id, provider, account_ref, endpoint_hmac, endpoint_key_version, generation, source_ref, valid_from)
  VALUES (p_tenant, p_provider, p_account_ref, p_hmacs[1], p_active_version, gen, p_source_ref, p_valid_from);
  RETURN gen;
END $$;

CREATE FUNCTION signal_endpoint_deactivate(p_provider text, p_account_ref text, p_hmacs text[], p_valid_to timestamptz, p_reason text) RETURNS integer LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE n integer;
BEGIN
  IF NOT signal_caller_is_owner() THEN RAISE EXCEPTION 'endpoint deactivation is owner-only'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('endpoint:' || p_provider || ':' || p_account_ref, 0));
  UPDATE signal_endpoint_assignments a SET valid_to = p_valid_to, deactivated_reason = p_reason
   WHERE a.provider = p_provider AND a.account_ref = p_account_ref AND a.endpoint_hmac = ANY (p_hmacs) AND a.valid_to IS NULL AND a.valid_from < p_valid_to;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RAISE EXCEPTION 'no_open_assignment'; END IF;
  RETURN n;
END $$;

-- Who owned this endpoint at p_at (NULL = right now)? Returns exactly one row. verdict: ok, ambiguous, inactive, no_owner_at_time, unknown.
-- The caller never sees other tenants' endpoints. A time-less lookup resolves only the CURRENT owner and must not be used for historical events.
CREATE FUNCTION signal_resolve_endpoint(p_provider text, p_account_ref text, p_hmacs text[], p_at timestamptz DEFAULT NULL)
RETURNS TABLE (tenant_id uuid, generation integer, source_ref text, verdict text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t timestamptz := coalesce(p_at, clock_timestamp()); n integer; any_rows boolean;
BEGIN
  SELECT count(*) INTO n FROM signal_endpoint_assignments a
   WHERE a.provider = p_provider AND a.account_ref = p_account_ref AND a.endpoint_hmac = ANY (p_hmacs) AND a.valid_from <= t AND (a.valid_to IS NULL OR a.valid_to > t);
  IF n = 1 THEN
    RETURN QUERY SELECT a.tenant_id, a.generation, a.source_ref, 'ok'::text FROM signal_endpoint_assignments a
     WHERE a.provider = p_provider AND a.account_ref = p_account_ref AND a.endpoint_hmac = ANY (p_hmacs) AND a.valid_from <= t AND (a.valid_to IS NULL OR a.valid_to > t);
  ELSIF n > 1 THEN
    RETURN QUERY SELECT NULL::uuid, NULL::integer, NULL::text, 'ambiguous'::text;
  ELSE
    SELECT EXISTS (SELECT 1 FROM signal_endpoint_assignments a WHERE a.provider = p_provider AND a.account_ref = p_account_ref AND a.endpoint_hmac = ANY (p_hmacs)) INTO any_rows;
    RETURN QUERY SELECT NULL::uuid, NULL::integer, NULL::text, CASE WHEN NOT any_rows THEN 'unknown' WHEN p_at IS NULL THEN 'inactive' ELSE 'no_owner_at_time' END;
  END IF;
END $$;

-- ===================== persistent replay protection =====================
CREATE TABLE signal_replay_ledger (
  tenant_id           uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_system       text NOT NULL CHECK (source_system IN ('web_form', 'front_desk', 'twilio_voice', 'twilio_sms', 'mailbox_sync', 'signed_webhook', 'staff')),
  endpoint_generation integer NOT NULL CHECK (endpoint_generation >= 0),
  replay_hmac         text NOT NULL CHECK (replay_hmac ~ '^[0-9a-f]{64}$'),
  replay_key_version  smallint NOT NULL CHECK (replay_key_version >= 1),
  body_fingerprint    text NOT NULL CHECK (body_fingerprint ~ '^[0-9a-f]{64}$'),
  occurred_at         timestamptz NOT NULL,
  first_seen_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  seen_count          integer NOT NULL DEFAULT 1,
  conflict_count      integer NOT NULL DEFAULT 0,
  tombstone_until     timestamptz,
  PRIMARY KEY (tenant_id, source_system, endpoint_generation, replay_hmac)
);
CREATE FUNCTION signal_replay_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT signal_caller_is_owner() OR current_setting('app.signal_replay_purge', true) IS DISTINCT FROM 'owner_approved_retention' THEN
      RAISE EXCEPTION 'signal_replay_ledger rows are deleted only by the owner under an approved retention or erasure process';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.source_system <> OLD.source_system OR NEW.endpoint_generation <> OLD.endpoint_generation OR NEW.replay_hmac <> OLD.replay_hmac
     OR NEW.body_fingerprint <> OLD.body_fingerprint OR NEW.first_seen_at <> OLD.first_seen_at OR NEW.occurred_at <> OLD.occurred_at THEN
    RAISE EXCEPTION 'signal_replay_ledger identity, fingerprint and first-seen time are immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER signal_replay_guard BEFORE UPDATE OR DELETE ON signal_replay_ledger FOR EACH ROW EXECUTE FUNCTION signal_replay_guard();
CREATE FUNCTION signal_replay_no_truncate() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$ BEGIN RAISE EXCEPTION 'signal_replay_ledger cannot be truncated'; END $$;
CREATE TRIGGER signal_replay_no_truncate BEFORE TRUNCATE ON signal_replay_ledger FOR EACH STATEMENT EXECUTE FUNCTION signal_replay_no_truncate();
ALTER TABLE signal_replay_ledger ENABLE ALWAYS TRIGGER signal_replay_guard;
ALTER TABLE signal_replay_ledger ENABLE ALWAYS TRIGGER signal_replay_no_truncate;

-- new | duplicate | conflict. p_hmacs holds the replay id under EVERY key version (rotation-safe); the first element is the active-version id and is the one stored.
CREATE FUNCTION signal_replay_claim(p_tenant uuid, p_source text, p_generation integer, p_hmacs text[], p_active_version smallint, p_body_fp text, p_occurred_at timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r signal_replay_ledger%ROWTYPE;
BEGIN
  IF p_hmacs IS NULL OR array_length(p_hmacs, 1) IS NULL THEN RAISE EXCEPTION 'replay_id_required'; END IF;
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  PERFORM pg_advisory_xact_lock(hashtextextended('replay:' || p_tenant::text || ':' || p_source || ':' || p_generation::text || ':' || p_hmacs[1], 0));
  SELECT * INTO r FROM signal_replay_ledger l WHERE l.tenant_id = p_tenant AND l.source_system = p_source AND l.endpoint_generation = p_generation AND l.replay_hmac = ANY (p_hmacs) LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    IF r.body_fingerprint = p_body_fp THEN
      UPDATE signal_replay_ledger SET seen_count = seen_count + 1, last_seen_at = clock_timestamp() WHERE tenant_id = r.tenant_id AND source_system = r.source_system AND endpoint_generation = r.endpoint_generation AND replay_hmac = r.replay_hmac;
      RETURN 'duplicate';
    END IF;
    UPDATE signal_replay_ledger SET conflict_count = conflict_count + 1, last_seen_at = clock_timestamp() WHERE tenant_id = r.tenant_id AND source_system = r.source_system AND endpoint_generation = r.endpoint_generation AND replay_hmac = r.replay_hmac;
    RETURN 'conflict';
  END IF;
  INSERT INTO signal_replay_ledger (tenant_id, source_system, endpoint_generation, replay_hmac, replay_key_version, body_fingerprint, occurred_at)
  VALUES (p_tenant, p_source, p_generation, p_hmacs[1], p_active_version, p_body_fp, p_occurred_at);
  RETURN 'new';
END $$;

-- ===================== occurrence-time provenance =====================
CREATE TABLE signal_event_provenance (
  tenant_id              uuid NOT NULL,
  event_id               uuid NOT NULL,
  provenance             text NOT NULL CHECK (provenance IN ('provider_authoritative', 'authenticated_mailbox', 'server_receipt', 'untrusted_client', 'unknown')),
  delivery_mode          text NOT NULL CHECK (delivery_mode IN ('live', 'reconciliation')),
  provider_time          timestamptz,
  server_receipt_at      timestamptz NOT NULL,
  fresh_intent_eligible  boolean NOT NULL,
  client_time_ignored    boolean NOT NULL DEFAULT false,
  recorded_at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, event_id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES lead_signal_events (tenant_id, id) ON DELETE CASCADE,
  CHECK ((provenance IN ('provider_authoritative', 'authenticated_mailbox')) = (provider_time IS NOT NULL)),
  CHECK (fresh_intent_eligible = (provenance IN ('provider_authoritative', 'authenticated_mailbox')))
);
CREATE FUNCTION signal_event_provenance_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'signal_event_provenance is append-only'; END IF;
  IF NOT EXISTS (SELECT 1 FROM lead_signal_events e WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.event_id AND e.occurred_at = coalesce(NEW.provider_time, e.occurred_at)) THEN
    RAISE EXCEPTION 'provenance does not match the event occurrence time';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER signal_event_provenance_guard BEFORE INSERT OR UPDATE ON signal_event_provenance FOR EACH ROW EXECUTE FUNCTION signal_event_provenance_guard();
ALTER TABLE signal_event_provenance ENABLE ALWAYS TRIGGER signal_event_provenance_guard;

-- ===================== durable processing with lease fencing =====================
CREATE TABLE signal_processing_state (
  tenant_id        uuid NOT NULL,
  event_id         uuid NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'completed', 'parked')),
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_token      uuid,
  lease_owner      text CHECK (lease_owner IS NULL OR lease_owner ~ '^[A-Za-z0-9:_./-]{1,80}$'),
  lease_expires_at timestamptz,
  next_attempt_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  evaluation_time  timestamptz NOT NULL DEFAULT clock_timestamp(),
  failure_code     text CHECK (failure_code IS NULL OR failure_code ~ '^[a-z0-9_]{1,40}$'),
  updated_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, event_id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES lead_signal_events (tenant_id, id) ON DELETE CASCADE,
  CHECK ((status = 'leased') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL AND lease_owner IS NOT NULL))
);
CREATE INDEX signal_processing_claimable ON signal_processing_state (next_attempt_at) WHERE status = 'pending';
CREATE INDEX signal_processing_leased ON signal_processing_state (lease_expires_at) WHERE status = 'leased';
CREATE FUNCTION signal_processing_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' OR NEW.attempts <> 0 THEN RAISE EXCEPTION 'a processing row starts pending with no attempts'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.event_id <> OLD.event_id OR NEW.evaluation_time <> OLD.evaluation_time OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'processing identity and evaluation time are immutable';
  END IF;
  IF OLD.status IN ('completed', 'parked') AND NEW.status <> OLD.status THEN RAISE EXCEPTION 'a completed or parked event is terminal (re-queue is an owner action)'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER signal_processing_guard BEFORE INSERT OR UPDATE ON signal_processing_state FOR EACH ROW EXECUTE FUNCTION signal_processing_guard();
ALTER TABLE signal_processing_state ENABLE ALWAYS TRIGGER signal_processing_guard;

CREATE FUNCTION signal_processing_claim(p_worker text, p_lease_seconds integer, p_limit integer)
RETURNS TABLE (tenant_id uuid, event_id uuid, lease_token uuid, attempts integer, evaluation_time timestamptz) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r record; tok uuid; max_attempts constant integer := 5;
BEGIN
  IF p_lease_seconds IS NULL OR p_lease_seconds < 1 OR p_lease_seconds > 900 OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN RAISE EXCEPTION 'invalid_claim_parameters'; END IF;
  FOR r IN
    SELECT s.tenant_id AS t, s.event_id AS e, s.attempts AS a FROM signal_processing_state s
     WHERE (s.status = 'pending' AND s.next_attempt_at <= clock_timestamp()) OR (s.status = 'leased' AND s.lease_expires_at <= clock_timestamp())
     ORDER BY s.next_attempt_at, s.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  LOOP
    IF r.a >= max_attempts THEN
      UPDATE signal_processing_state s SET status = 'parked', failure_code = 'max_attempts', lease_token = NULL, lease_owner = NULL, lease_expires_at = NULL, updated_at = clock_timestamp()
       WHERE s.tenant_id = r.t AND s.event_id = r.e;
    ELSE
      tok := gen_random_uuid();
      UPDATE signal_processing_state s SET status = 'leased', attempts = s.attempts + 1, lease_token = tok, lease_owner = p_worker, lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds), updated_at = clock_timestamp()
       WHERE s.tenant_id = r.t AND s.event_id = r.e;
      RETURN QUERY SELECT s.tenant_id, s.event_id, s.lease_token, s.attempts, s.evaluation_time FROM signal_processing_state s WHERE s.tenant_id = r.t AND s.event_id = r.e;
    END IF;
  END LOOP;
END $$;

-- Fenced transitions: the CURRENT lease token and an UNEXPIRED lease are both required, otherwise the call fails and changes nothing.
CREATE FUNCTION signal_processing_finish(p_tenant uuid, p_event uuid, p_token uuid, p_outcome text, p_code text DEFAULT NULL, p_delay_seconds integer DEFAULT 0)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE n integer;
BEGIN
  IF p_outcome NOT IN ('completed', 'retry', 'parked') THEN RAISE EXCEPTION 'invalid_outcome'; END IF;
  IF p_outcome <> 'completed' AND (p_code IS NULL OR p_code !~ '^[a-z0-9_]{1,40}$') THEN RAISE EXCEPTION 'a stable failure code is required'; END IF;
  IF p_outcome = 'retry' AND (p_delay_seconds IS NULL OR p_delay_seconds < 0 OR p_delay_seconds > 86400) THEN RAISE EXCEPTION 'invalid_retry_delay'; END IF;
  UPDATE signal_processing_state s SET
      status = CASE p_outcome WHEN 'completed' THEN 'completed' WHEN 'parked' THEN 'parked' ELSE 'pending' END,
      failure_code = CASE p_outcome WHEN 'completed' THEN NULL ELSE p_code END,
      next_attempt_at = CASE p_outcome WHEN 'retry' THEN clock_timestamp() + make_interval(secs => p_delay_seconds) ELSE s.next_attempt_at END,
      lease_token = NULL, lease_owner = NULL, lease_expires_at = NULL, updated_at = clock_timestamp()
   WHERE s.tenant_id = p_tenant AND s.event_id = p_event AND s.status = 'leased' AND s.lease_token = p_token AND s.lease_expires_at > clock_timestamp();
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RAISE EXCEPTION 'stale_lease' USING ERRCODE = 'SG001'; END IF;
END $$;

-- ===================== reconciliation =====================
CREATE TABLE signal_reconciliation_cursors (
  tenant_id            uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_system        text NOT NULL CHECK (source_system IN ('twilio_sms', 'twilio_voice', 'mailbox_sync')),
  source_ref           text NOT NULL CHECK (source_ref ~ '^[A-Za-z0-9:_./-]{1,80}$'),
  cursor_value         text NOT NULL CHECK (cursor_value ~ '^[A-Za-z0-9:_./=+-]{0,200}$'),
  through_occurred_at  timestamptz NOT NULL,
  updated_at           timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, source_system, source_ref)
);
CREATE TABLE signal_reconciliation_runs (
  id                     uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id              uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_system          text NOT NULL CHECK (source_system IN ('twilio_sms', 'twilio_voice', 'mailbox_sync')),
  source_ref             text NOT NULL CHECK (source_ref ~ '^[A-Za-z0-9:_./-]{1,80}$'),
  window_start           timestamptz NOT NULL,
  window_end             timestamptz NOT NULL,
  provider_events_seen   integer NOT NULL CHECK (provider_events_seen >= 0),
  accepted_new           integer NOT NULL CHECK (accepted_new >= 0),
  already_known          integer NOT NULL CHECK (already_known >= 0),
  unresolved             integer NOT NULL CHECK (unresolved >= 0),
  evidence_digest        text NOT NULL CHECK (evidence_digest ~ '^[0-9a-f]{64}$'),
  status                 text NOT NULL CHECK (status IN ('complete', 'incomplete')),
  completed_at           timestamptz NOT NULL DEFAULT clock_timestamp(),
  run_by                 text NOT NULL DEFAULT session_user,
  CHECK (window_end > window_start),
  CHECK (provider_events_seen = accepted_new + already_known + unresolved),
  CHECK ((status = 'complete') = (unresolved = 0))
);
CREATE INDEX signal_reconciliation_runs_cover ON signal_reconciliation_runs (tenant_id, source_system, status, window_start, window_end);
CREATE TABLE signal_reconciliation_decisions (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  run_id                uuid NOT NULL REFERENCES signal_reconciliation_runs(id),
  tenant_id             uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  subject_ref           text NOT NULL CHECK (subject_ref ~ '^[A-Za-z0-9:_./-]{1,200}$'),
  decision              text NOT NULL CHECK (decision IN ('accepted_by_provider', 'not_accepted_by_provider', 'unresolved')),
  provider_evidence_ref text CHECK (provider_evidence_ref IS NULL OR provider_evidence_ref ~ '^[A-Za-z0-9:_./-]{1,200}$'),
  decided_at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by            text NOT NULL DEFAULT session_user,
  CHECK ((decision = 'accepted_by_provider') = (provider_evidence_ref IS NOT NULL))
);
CREATE FUNCTION signal_reconciliation_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.signal_endpoint_erasure', true) = 'tenant_erasure' THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
CREATE TRIGGER signal_reconciliation_runs_append_only BEFORE UPDATE OR DELETE ON signal_reconciliation_runs FOR EACH ROW EXECUTE FUNCTION signal_reconciliation_append_only();
CREATE TRIGGER signal_reconciliation_decisions_append_only BEFORE UPDATE OR DELETE ON signal_reconciliation_decisions FOR EACH ROW EXECUTE FUNCTION signal_reconciliation_append_only();
ALTER TABLE signal_reconciliation_runs ENABLE ALWAYS TRIGGER signal_reconciliation_runs_append_only;
ALTER TABLE signal_reconciliation_decisions ENABLE ALWAYS TRIGGER signal_reconciliation_decisions_append_only;

CREATE FUNCTION signal_reconciliation_record(p_tenant uuid, p_source text, p_ref text, p_start timestamptz, p_end timestamptz, p_seen integer, p_new integer, p_known integer, p_unresolved integer, p_digest text, p_cursor text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE rid uuid; st text;
BEGIN
  IF p_end > clock_timestamp() THEN RAISE EXCEPTION 'reconciliation window ends in the future'; END IF;
  st := CASE WHEN p_unresolved = 0 THEN 'complete' ELSE 'incomplete' END;
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  INSERT INTO signal_reconciliation_runs (tenant_id, source_system, source_ref, window_start, window_end, provider_events_seen, accepted_new, already_known, unresolved, evidence_digest, status)
  VALUES (p_tenant, p_source, p_ref, p_start, p_end, p_seen, p_new, p_known, p_unresolved, p_digest, st) RETURNING id INTO rid;
  IF st = 'complete' THEN
    INSERT INTO signal_reconciliation_cursors (tenant_id, source_system, source_ref, cursor_value, through_occurred_at) VALUES (p_tenant, p_source, p_ref, coalesce(p_cursor, ''), p_end)
    ON CONFLICT (tenant_id, source_system, source_ref) DO UPDATE SET cursor_value = EXCLUDED.cursor_value, through_occurred_at = EXCLUDED.through_occurred_at, updated_at = clock_timestamp()
     WHERE signal_reconciliation_cursors.through_occurred_at < EXCLUDED.through_occurred_at;
  END IF;
  RETURN rid;
END $$;

CREATE FUNCTION signal_reconciliation_decide(p_run uuid, p_subject text, p_decision text, p_evidence text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t uuid; did uuid;
BEGIN
  SELECT tenant_id INTO t FROM signal_reconciliation_runs WHERE id = p_run;
  IF t IS NULL THEN RAISE EXCEPTION 'unknown_run'; END IF;
  PERFORM set_config('app.tenant_id', t::text, true);
  INSERT INTO signal_reconciliation_decisions (run_id, tenant_id, subject_ref, decision, provider_evidence_ref) VALUES (p_run, t, p_subject, p_decision, p_evidence) RETURNING id INTO did;
  RETURN did;
END $$;

-- Is a hold released only on the strength of a COMPLETED reconciliation? One tenant, a source, and the outage window [p_since, p_until]: a single complete run
-- must cover the whole window AND have been completed after p_until (so it saw the outage period). Caller-supplied notes prove nothing.
CREATE FUNCTION signal_reconciliation_covers(p_tenant uuid, p_source text, p_since timestamptz, p_until timestamptz) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM signal_reconciliation_runs r WHERE r.tenant_id = p_tenant AND r.source_system = p_source AND r.status = 'complete'
                  AND r.window_start <= p_since AND r.window_end >= p_until AND r.completed_at > p_until)
$$;
-- Global hold: every tenant that had an endpoint assignment active at any point in the window needs a covering run. Returns how many are NOT covered (0 = releasable).
CREATE FUNCTION signal_reconciliation_uncovered_tenants(p_since timestamptz, p_until timestamptz) RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT count(*)::integer FROM (SELECT DISTINCT a.tenant_id FROM signal_endpoint_assignments a WHERE a.valid_from <= p_until AND (a.valid_to IS NULL OR a.valid_to >= p_since)) t
   WHERE NOT signal_reconciliation_covers(t.tenant_id, 'twilio_sms', p_since, p_until)
$$;

-- ===================== form events: provenance + processing registered by the database =====================
-- app_user may insert ONLY unverified website-form events (0049) and is granted nothing on provenance/processing. This function gives such an
-- event its server-receipt provenance and a pending processing row in the SAME transaction, and refuses anything else. It cannot be used to
-- register another tenant's event, a verified event, or a provider event, and it can never mark anything fresh-intent eligible.
CREATE FUNCTION signal_register_form_event(p_event uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t uuid := nullif(current_setting('app.tenant_id', true), '')::uuid; e lead_signal_events%ROWTYPE;
BEGIN
  IF t IS NULL THEN RAISE EXCEPTION 'tenant context required'; END IF;
  SELECT * INTO e FROM lead_signal_events x WHERE x.tenant_id = t AND x.id = p_event;
  IF NOT FOUND OR e.source_system NOT IN ('web_form', 'front_desk') OR e.verification_status <> 'unverified' THEN RAISE EXCEPTION 'not an unverified form event of this tenant'; END IF;
  INSERT INTO signal_event_provenance (tenant_id, event_id, provenance, delivery_mode, provider_time, server_receipt_at, fresh_intent_eligible)
  VALUES (t, p_event, 'server_receipt', 'live', NULL, e.occurred_at, false) ON CONFLICT DO NOTHING;
  INSERT INTO signal_processing_state (tenant_id, event_id) VALUES (t, p_event) ON CONFLICT DO NOTHING;
END $$;

-- ===================== operational counters =====================
CREATE TABLE signal_ingest_counters (
  bucket        timestamptz NOT NULL,
  tenant_id     uuid REFERENCES organizations(id) ON DELETE CASCADE,
  source_system text NOT NULL CHECK (source_system IN ('web_form', 'front_desk', 'twilio_voice', 'twilio_sms', 'mailbox_sync', 'signed_webhook', 'staff')),
  outcome       text NOT NULL CHECK (outcome IN ('accepted', 'duplicate', 'replay_conflict', 'signature_invalid', 'account_mismatch', 'destination_mismatch', 'tenant_unattributed',
                                                  'endpoint_ambiguous', 'endpoint_inactive', 'malformed', 'time_untrusted', 'stop_failed', 'acceptance_failed', 'quarantined')),
  n             bigint NOT NULL DEFAULT 0,
  UNIQUE NULLS NOT DISTINCT (bucket, tenant_id, source_system, outcome)
);
CREATE FUNCTION signal_count(p_tenant uuid, p_source text, p_outcome text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF p_tenant IS NOT NULL THEN PERFORM set_config('app.tenant_id', p_tenant::text, true); END IF;
  INSERT INTO signal_ingest_counters (bucket, tenant_id, source_system, outcome, n) VALUES (date_trunc('hour', clock_timestamp()), p_tenant, p_source, p_outcome, 1)
  ON CONFLICT (bucket, tenant_id, source_system, outcome) DO UPDATE SET n = signal_ingest_counters.n + 1;
END $$;

-- ===================== RLS and privileges =====================
ALTER TABLE signal_endpoint_assignments ENABLE ROW LEVEL SECURITY;  ALTER TABLE signal_endpoint_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE signal_replay_ledger ENABLE ROW LEVEL SECURITY;         ALTER TABLE signal_replay_ledger FORCE ROW LEVEL SECURITY;
ALTER TABLE signal_event_provenance ENABLE ROW LEVEL SECURITY;      ALTER TABLE signal_event_provenance FORCE ROW LEVEL SECURITY;
ALTER TABLE signal_processing_state ENABLE ROW LEVEL SECURITY;      ALTER TABLE signal_processing_state FORCE ROW LEVEL SECURITY;
ALTER TABLE signal_reconciliation_cursors ENABLE ROW LEVEL SECURITY; ALTER TABLE signal_reconciliation_cursors FORCE ROW LEVEL SECURITY;
ALTER TABLE signal_reconciliation_runs ENABLE ROW LEVEL SECURITY;   ALTER TABLE signal_reconciliation_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE signal_reconciliation_decisions ENABLE ROW LEVEL SECURITY; ALTER TABLE signal_reconciliation_decisions FORCE ROW LEVEL SECURITY;
ALTER TABLE signal_ingest_counters ENABLE ROW LEVEL SECURITY;       ALTER TABLE signal_ingest_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY signal_endpoint_owner ON signal_endpoint_assignments FOR ALL USING (signal_caller_is_owner()) WITH CHECK (signal_caller_is_owner());
CREATE POLICY signal_replay_rw ON signal_replay_ledger FOR ALL USING (signal_caller_is_owner() OR tenant_id = app_current_tenant()) WITH CHECK (signal_caller_is_owner() OR tenant_id = app_current_tenant());
CREATE POLICY signal_provenance_read ON signal_event_provenance FOR SELECT USING (signal_caller_is_owner() OR tenant_id = app_current_tenant());
CREATE POLICY signal_provenance_insert ON signal_event_provenance FOR INSERT TO wos_signal_ingest WITH CHECK (tenant_id = app_current_tenant());
CREATE POLICY signal_provenance_owner ON signal_event_provenance FOR ALL USING (signal_caller_is_owner()) WITH CHECK (signal_caller_is_owner());
CREATE POLICY signal_processing_read ON signal_processing_state FOR SELECT USING (signal_caller_is_owner() OR tenant_id = app_current_tenant());
CREATE POLICY signal_processing_insert ON signal_processing_state FOR INSERT TO wos_signal_ingest WITH CHECK (tenant_id = app_current_tenant());
CREATE POLICY signal_processing_owner ON signal_processing_state FOR ALL USING (signal_caller_is_owner()) WITH CHECK (signal_caller_is_owner());
CREATE POLICY signal_recon_cursors_read ON signal_reconciliation_cursors FOR SELECT USING (signal_caller_is_owner() OR tenant_id = app_current_tenant());
CREATE POLICY signal_recon_cursors_write ON signal_reconciliation_cursors FOR ALL USING (signal_caller_is_owner()) WITH CHECK (signal_caller_is_owner());
CREATE POLICY signal_recon_runs_read ON signal_reconciliation_runs FOR SELECT USING (signal_caller_is_owner() OR tenant_id = app_current_tenant());
CREATE POLICY signal_recon_runs_write ON signal_reconciliation_runs FOR ALL USING (signal_caller_is_owner()) WITH CHECK (signal_caller_is_owner());
CREATE POLICY signal_recon_decisions_read ON signal_reconciliation_decisions FOR SELECT USING (signal_caller_is_owner() OR tenant_id = app_current_tenant());
CREATE POLICY signal_recon_decisions_write ON signal_reconciliation_decisions FOR ALL USING (signal_caller_is_owner()) WITH CHECK (signal_caller_is_owner());
CREATE POLICY signal_counters_read ON signal_ingest_counters FOR SELECT USING (signal_caller_is_owner() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()));
CREATE POLICY signal_counters_write ON signal_ingest_counters FOR ALL USING (signal_caller_is_owner()) WITH CHECK (signal_caller_is_owner());

REVOKE ALL ON signal_endpoint_assignments, signal_replay_ledger, signal_event_provenance, signal_processing_state, signal_reconciliation_cursors, signal_reconciliation_runs,
  signal_reconciliation_decisions, signal_ingest_counters FROM PUBLIC, app_user, wos_signal_ingest, wos_signal_worker, wos_signal_reconciler;
GRANT SELECT ON signal_event_provenance, signal_processing_state, signal_reconciliation_cursors, signal_reconciliation_runs, signal_reconciliation_decisions, signal_ingest_counters TO app_user;
GRANT SELECT ON signal_event_provenance, signal_processing_state TO wos_signal_ingest, wos_signal_worker;
GRANT INSERT (tenant_id, event_id, provenance, delivery_mode, provider_time, server_receipt_at, fresh_intent_eligible, client_time_ignored) ON signal_event_provenance TO wos_signal_ingest;
GRANT INSERT (tenant_id, event_id, evaluation_time) ON signal_processing_state TO wos_signal_ingest;
GRANT SELECT ON signal_reconciliation_cursors, signal_reconciliation_runs TO wos_signal_reconciler;

REVOKE ALL ON FUNCTION signal_caller_is_owner(), signal_endpoint_activate(uuid, text, text, text[], smallint, text, timestamptz), signal_endpoint_deactivate(text, text, text[], timestamptz, text),
  signal_resolve_endpoint(text, text, text[], timestamptz), signal_replay_claim(uuid, text, integer, text[], smallint, text, timestamptz), signal_processing_claim(text, integer, integer),
  signal_processing_finish(uuid, uuid, uuid, text, text, integer), signal_reconciliation_record(uuid, text, text, timestamptz, timestamptz, integer, integer, integer, integer, text, text),
  signal_reconciliation_decide(uuid, text, text, text), signal_reconciliation_covers(uuid, text, timestamptz, timestamptz), signal_reconciliation_uncovered_tenants(timestamptz, timestamptz),
  signal_count(uuid, text, text), signal_register_form_event(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION signal_caller_is_owner() TO app_user, wos_signal_ingest, wos_signal_worker, wos_signal_reconciler;
GRANT EXECUTE ON FUNCTION signal_resolve_endpoint(text, text, text[], timestamptz) TO wos_signal_ingest, wos_signal_reconciler;
GRANT EXECUTE ON FUNCTION signal_replay_claim(uuid, text, integer, text[], smallint, text, timestamptz) TO wos_signal_ingest, wos_signal_reconciler;
GRANT EXECUTE ON FUNCTION signal_processing_claim(text, integer, integer), signal_processing_finish(uuid, uuid, uuid, text, text, integer) TO wos_signal_worker;
GRANT EXECUTE ON FUNCTION signal_reconciliation_record(uuid, text, text, timestamptz, timestamptz, integer, integer, integer, integer, text, text), signal_reconciliation_decide(uuid, text, text, text) TO wos_signal_reconciler;
GRANT EXECUTE ON FUNCTION signal_reconciliation_covers(uuid, text, timestamptz, timestamptz), signal_reconciliation_uncovered_tenants(timestamptz, timestamptz) TO app_user, wos_signal_reconciler;
GRANT EXECUTE ON FUNCTION signal_count(uuid, text, text) TO wos_signal_ingest, wos_signal_worker, wos_signal_reconciler;
GRANT EXECUTE ON FUNCTION signal_register_form_event(uuid) TO app_user;
