-- 0056 (PROPOSED, NOT APPLIED, ADDITIVE): durable discovery. Depends ONLY on the applied 0011 scout schema (intelligence_sources, prospects, organizations, app_current_tenant()).
-- Reuses: prospects (a discovered business becomes a prospect; no second CRM), intelligence_sources (provenance/rights), RLS pattern of 0011.
-- Adds five tables (a fifth, append-only discovery_outcome_events, records owner actions and acquisition outcomes for the moat): discovery_scans (history, versions, costs, status), discovered_entities (decision ledger incl. rejections, provenance, evidence), discovery_checkpoints (incremental scans),
-- discovery_research_tasks (bounded research state). Widens intelligence_sources.kind. Does not touch opportunities.vertical (0046 does) nor 0053 attributes (evaluation integration reads them when 0053 lands).
-- Rollback: 0056_discovery_persistence.down.sql (refuses when discovery sources exist, because deleting them would cascade-delete prospects).
DO $$ BEGIN
  IF to_regclass('public.prospects') IS NULL OR to_regclass('public.intelligence_sources') IS NULL OR to_regprocedure('public.app_current_tenant()') IS NULL THEN
    RAISE EXCEPTION '0056 requires 0011 to be applied first';
  END IF;
END $$;

-- Source kinds: superset of the 0011 list and the 0046 proposal, plus the two discovery sources. Superset on purpose: applying 0046 later is harmless, applying this after 0046 loses nothing.
ALTER TABLE intelligence_sources DROP CONSTRAINT intelligence_sources_kind_check;
ALTER TABLE intelligence_sources ADD CONSTRAINT intelligence_sources_kind_check
  CHECK (kind IN ('noaa_spc_storm_reports', 'crm_contacts', 'customer_import', 'permits_feed', 'pest_pressure_model', 'solar_fit_model', 'broadband_gap_model', 'overture_places', 'sam_gov_opportunities'));

CREATE TABLE discovery_scans (
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_id          uuid NOT NULL,
  idempotency_key    text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9:_./-]{8,120}$'),
  strategy_hash      text NOT NULL CHECK (strategy_hash ~ '^[0-9a-f]{64}$'),
  reviewed_by        text NOT NULL CHECK (length(reviewed_by) BETWEEN 1 AND 200),
  status             text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
  conditions         text[] NOT NULL DEFAULT '{}' CHECK (conditions <@ ARRAY['invalid_taxonomy_mapping', 'valid_category_no_local_businesses', 'unverifiable_category', 'source_outage', 'empty_extract', 'unsupported_schema']::text[]),
  dataset_release    text CHECK (length(dataset_release) <= 60),
  schema_version     text CHECK (length(schema_version) <= 30),
  taxonomy_version   text CHECK (length(taxonomy_version) <= 60),
  attribution        text CHECK (length(attribution) <= 1000),
  bounds             jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(bounds) <= 2048),
  strategy_summary   jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(strategy_summary) <= 8192),   -- plain-English snapshot of the reviewed strategy this scan ran, for the Radar
  download_bytes     bigint CHECK (download_bytes >= 0),
  extract_ms         integer CHECK (extract_ms >= 0),
  scan_ms            integer CHECK (scan_ms >= 0),
  rows_read          integer NOT NULL DEFAULT 0 CHECK (rows_read >= 0),
  rows_rejected      integer NOT NULL DEFAULT 0 CHECK (rows_rejected >= 0),
  rows_duplicate     integer NOT NULL DEFAULT 0 CHECK (rows_duplicate >= 0),
  unknown_providers  integer NOT NULL DEFAULT 0 CHECK (unknown_providers >= 0),
  candidates         integer NOT NULL DEFAULT 0 CHECK (candidates >= 0),
  cost_usd_measured  numeric(12,6) CHECK (cost_usd_measured >= 0),   -- NULL = not measured; never a guess
  cost_usd_estimated numeric(12,6) CHECK (cost_usd_estimated >= 0),
  started_at         timestamptz NOT NULL DEFAULT now(),
  finished_at        timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, source_id) REFERENCES intelligence_sources (tenant_id, id) ON DELETE CASCADE,
  CHECK ((status = 'running') = (finished_at IS NULL)),
  CHECK (status <> 'failed' OR candidates = 0),                    -- a failed scan reports no candidates
  CHECK (status <> 'succeeded' OR NOT (conditions && ARRAY['source_outage', 'empty_extract', 'unsupported_schema', 'invalid_taxonomy_mapping']::text[]))
);
CREATE INDEX discovery_scans_recent_idx ON discovery_scans (tenant_id, started_at DESC);
-- Concurrent scans of the same reviewed strategy on the same source are refused by the database, not by hope.
CREATE UNIQUE INDEX discovery_scans_one_running ON discovery_scans (tenant_id, source_id, strategy_hash) WHERE status = 'running';

CREATE TABLE discovered_entities (
  id                    uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  scan_id               uuid NOT NULL,
  prospect_id           uuid,
  provider_entity_id    text NOT NULL CHECK (length(provider_entity_id) BETWEEN 1 AND 200),
  dedupe_key            text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 300),
  decision              text NOT NULL CHECK (decision IN ('accepted', 'rejected')),
  reject_reason         text CHECK (length(reject_reason) <= 100),
  name                  text CHECK (length(name) BETWEEN 1 AND 200),
  category              text CHECK (length(category) <= 120),
  existence_confidence  numeric(4,3) CHECK (existence_confidence BETWEEN 0 AND 1),   -- likelihood the place exists; NOT fit, intent or contact validity
  operating_status      text CHECK (operating_status IN ('open', 'closed', 'temporarily_closed', 'unknown')),
  providers             text[] NOT NULL DEFAULT '{}' CHECK (cardinality(providers) <= 20),
  licenses              text[] NOT NULL DEFAULT '{}' CHECK (cardinality(licenses) <= 20),
  evidence              jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(evidence) <= 4096),
  buying_intent         text NOT NULL DEFAULT 'none_established' CHECK (buying_intent = 'none_established'),   -- public listings never establish intent
  contact_state         text NOT NULL DEFAULT 'none' CHECK (contact_state IN ('none', 'discovered')),         -- never above "discovered": public contact data is not consent
  retention_until       timestamptz NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, scan_id, provider_entity_id),
  FOREIGN KEY (tenant_id, scan_id) REFERENCES discovery_scans (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, prospect_id) REFERENCES prospects (tenant_id, id) ON DELETE SET NULL (prospect_id),
  CHECK ((decision = 'rejected') = (reject_reason IS NOT NULL)),
  CHECK (decision = 'accepted' OR (prospect_id IS NULL AND name IS NULL)),     -- a rejection keeps the reason and ids, not the business's details
  CHECK (decision = 'rejected' OR name IS NOT NULL)
);
CREATE INDEX discovered_entities_dedupe_idx ON discovered_entities (tenant_id, dedupe_key);
CREATE INDEX discovered_entities_prospect_idx ON discovered_entities (tenant_id, prospect_id) WHERE prospect_id IS NOT NULL;
CREATE INDEX discovered_entities_retention_idx ON discovered_entities (tenant_id, retention_until);

CREATE TABLE discovery_checkpoints (
  tenant_id            uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_id            uuid NOT NULL,
  scope_key            text NOT NULL CHECK (scope_key ~ '^[A-Za-z0-9:_./-]{1,120}$'),
  dataset_release      text NOT NULL CHECK (length(dataset_release) <= 60),
  cursor               text CHECK (length(cursor) <= 300),
  last_success_scan_id uuid NOT NULL,
  last_success_at      timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, source_id, scope_key),
  FOREIGN KEY (tenant_id, source_id) REFERENCES intelligence_sources (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, last_success_scan_id) REFERENCES discovery_scans (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE discovery_research_tasks (
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  entity_id          uuid NOT NULL,
  research_version   text NOT NULL CHECK (research_version ~ '^[A-Za-z0-9:_./-]{1,60}$'),
  status             text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'skipped_budget', 'cancelled')),
  attempts           integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  budget_usd_cap     numeric(12,6) NOT NULL CHECK (budget_usd_cap >= 0),
  cost_usd_measured  numeric(12,6) CHECK (cost_usd_measured >= 0),
  lease_until        timestamptz,
  lease_token        uuid,                                       -- fencing: only the worker holding the current token may write; reclaim or cancel replaces/clears it
  failure_note       text CHECK (length(failure_note) <= 300),
  result             jsonb CHECK (pg_column_size(result) <= 16384),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, entity_id, research_version),                 -- idempotent: the same entity is researched once per research version
  FOREIGN KEY (tenant_id, entity_id) REFERENCES discovered_entities (tenant_id, id) ON DELETE CASCADE,
  CHECK ((status = 'done') = (result IS NOT NULL)),
  CHECK (status <> 'running' OR (lease_until IS NOT NULL AND lease_token IS NOT NULL))
);

-- Append-only outcome and owner-action events. Connects what the owner did and what happened to the source, strategy and evidence. Per-tenant only; nothing here is read across tenants.
-- Nothing is ever edited or deleted: a mistake is fixed by a later 'outcome_corrected' event that points at the earlier one, a refund is its own event, and money is split into booked / invoiced / collected / refunded.
-- source: 'manual' = the owner typed it. 'payment_confirmed' is reserved for a future restricted payment-reconciliation role; the app role cannot write it, so a manual entry can never pass as a confirmed payment.
CREATE TABLE discovery_outcome_events (
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  entity_id        uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('saved', 'dismissed', 'monitoring', 'research_requested', 'opportunity_accepted', 'opportunity_rejected', 'action_accepted', 'action_rejected', 'research_completed',
                                                 'authorized_contact', 'response_received', 'quote_requested', 'appointment_booked', 'existing_relationship', 'customer_reported_source', 'customer_acquired',
                                                 'revenue_booked', 'revenue_invoiced', 'revenue_collected', 'refund_issued', 'repeat_business', 'outcome_corrected')),
  actor_id         text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 200),
  amount_cents     bigint CHECK (amount_cents > 0),
  note             text CHECK (length(note) <= 500),
  source           text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'payment_confirmed')),
  external_ref     text CHECK (length(external_ref) BETWEEN 1 AND 200),
  idempotency_key  text CHECK (length(idempotency_key) BETWEEN 1 AND 100),
  corrects_event_id uuid,
  occurred_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, entity_id) REFERENCES discovered_entities (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, corrects_event_id) REFERENCES discovery_outcome_events (tenant_id, id) ON DELETE CASCADE,
  CHECK ((kind IN ('revenue_booked', 'revenue_invoiced', 'revenue_collected', 'refund_issued', 'repeat_business')) = (amount_cents IS NOT NULL)),
  CHECK ((kind = 'outcome_corrected') = (corrects_event_id IS NOT NULL)),
  CHECK (source = 'manual' OR external_ref IS NOT NULL)
);
CREATE UNIQUE INDEX discovery_outcome_idem_idx ON discovery_outcome_events (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX discovery_outcome_ref_idx ON discovery_outcome_events (tenant_id, source, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX discovery_outcome_events_entity_idx ON discovery_outcome_events (tenant_id, entity_id, occurred_at DESC);
CREATE FUNCTION discovery_outcome_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;   -- cascade from an erased entity or tenant
  RAISE EXCEPTION 'outcome events are append-only' USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER discovery_outcome_guard BEFORE UPDATE OR DELETE ON discovery_outcome_events FOR EACH ROW EXECUTE FUNCTION discovery_outcome_guard();

CREATE FUNCTION discovery_outcome_source_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.source = 'payment_confirmed' AND pg_has_role(session_user, 'app_user', 'member') THEN
    RAISE EXCEPTION 'confirmed payment events are written only by the payment reconciliation role' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER discovery_outcome_source_guard BEFORE INSERT ON discovery_outcome_events FOR EACH ROW EXECUTE FUNCTION discovery_outcome_source_guard();

-- Attribution policy versions per workspace. Append-only: a change adds a version, and the report states which version produced each number. No row means the built-in default (version 0: 180 days).
CREATE TABLE discovery_attribution_policies (
  tenant_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  version     int NOT NULL CHECK (version >= 1),
  window_days int NOT NULL CHECK (window_days BETWEEN 7 AND 730),
  reason      text NOT NULL CHECK (length(reason) BETWEEN 5 AND 300),
  created_by  text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, version)
);
CREATE TRIGGER discovery_policy_guard BEFORE UPDATE OR DELETE ON discovery_attribution_policies FOR EACH ROW EXECUTE FUNCTION discovery_outcome_guard();

-- A finished scan is history: its outcome cannot be rewritten.
CREATE FUNCTION discovery_scan_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.status <> 'running' THEN RAISE EXCEPTION 'a finished discovery scan cannot be changed' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.source_id <> OLD.source_id OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.strategy_hash <> OLD.strategy_hash OR NEW.started_at <> OLD.started_at THEN
    RAISE EXCEPTION 'scan identity is immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER discovery_scan_guard BEFORE UPDATE ON discovery_scans FOR EACH ROW EXECUTE FUNCTION discovery_scan_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['discovery_scans', 'discovered_entities', 'discovery_checkpoints', 'discovery_research_tasks', 'discovery_outcome_events', 'discovery_attribution_policies'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t || '_tenant', t);
  END LOOP;
END $$;

REVOKE ALL ON discovery_scans, discovered_entities, discovery_checkpoints, discovery_research_tasks, discovery_outcome_events, discovery_attribution_policies FROM PUBLIC;
GRANT SELECT, INSERT ON discovery_attribution_policies TO app_user;
GRANT SELECT, INSERT ON discovery_outcome_events TO app_user;   -- append-only; rows leave only by cascade when an entity or tenant is erased
-- Exact grants. Scans: insert, read, finish (column-limited update), delete for retention/erasure. Entities: insert, read, link a prospect, delete for erasure/retention. Checkpoints: upsert, no delete.
GRANT SELECT, INSERT, DELETE ON discovery_scans TO app_user;
GRANT UPDATE (status, conditions, dataset_release, schema_version, taxonomy_version, attribution, download_bytes, extract_ms, scan_ms, rows_read, rows_rejected, rows_duplicate, unknown_providers, candidates, cost_usd_measured, cost_usd_estimated, finished_at) ON discovery_scans TO app_user;
GRANT SELECT, INSERT, DELETE ON discovered_entities TO app_user;
GRANT UPDATE (prospect_id) ON discovered_entities TO app_user;
GRANT SELECT, INSERT, UPDATE ON discovery_checkpoints TO app_user;
GRANT SELECT, INSERT, DELETE ON discovery_research_tasks TO app_user;
GRANT UPDATE (status, attempts, cost_usd_measured, lease_until, lease_token, failure_note, result, updated_at) ON discovery_research_tasks TO app_user;
