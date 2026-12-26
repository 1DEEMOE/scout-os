-- 0060 (PROPOSED, NOT APPLIED, ADDITIVE): Project Demand search index. Depends ONLY on the applied 0001 schema (organizations, app_current_tenant()).
-- No extensions: PostgreSQL built-in full-text search (english configuration, GIN) and a plain-SQL haversine function. Nothing needs PostGIS, pg_trgm or a vector type.
-- Every safeguard the application enforces is also a constraint or trigger here, so a bug or a hand-written query cannot create unsupported direct demand, resurrect a suppressed organization, or store taxpayer identifiers.
-- Rollback: 0060_demand_index.down.sql (refuses while durable suppressions exist, because dropping them would silently lift opt-outs).
DO $$ BEGIN
  IF to_regclass('public.organizations') IS NULL OR to_regprocedure('public.app_current_tenant()') IS NULL THEN
    RAISE EXCEPTION '0060 requires the base schema (organizations, app_current_tenant) to be applied first';
  END IF;
END $$;

-- Great-circle distance in statute miles (same radius as the application's distanceMiles).
CREATE FUNCTION demand_distance_miles(lat1 double precision, lon1 double precision, lat2 double precision, lon2 double precision) RETURNS double precision
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT 3958.8 * 2 * asin(least(1.0, sqrt(power(sin(radians(lat2 - lat1) / 2), 2) + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lon2 - lon1) / 2), 2))))
$$;

CREATE TABLE demand_records (
  id                        text NOT NULL CHECK (id ~ '^dm_[0-9a-f]{24}$'),            -- sha256(tenant|source|source_record) prefix: tenant-scoped and stable
  tenant_id                 uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_id                 text NOT NULL CHECK (source_id ~ '^[a-z][a-z0-9_]{2,40}$' AND source_id NOT IN ('public_forums', 'marketplace_apis', 'firecrawl_maps', 'apify_google_places')),   -- sources that may not be stored can never be rows
  source_record_id          text NOT NULL CHECK (length(source_record_id) BETWEEN 1 AND 200),
  source_policy_version     text NOT NULL CHECK (source_policy_version ~ '^\d{4}-\d{2}-\d{2}\.\d+$'),
  synthetic                 boolean NOT NULL DEFAULT false,
  evidence_kind             text NOT NULL CHECK (evidence_kind IN ('quote_request', 'inbound_inquiry', 'procurement_notice', 'public_service_request', 'commercial_expansion', 'new_business_record', 'construction_activity', 'environmental_event', 'contract_renewal_notice', 'business_listing', 'aggregate_statistic', 'unverified_text')),
  tier                      text NOT NULL CHECK (tier IN ('A', 'B', 'C', 'D', 'E', 'F')),
  issuer_is_individual      boolean NOT NULL DEFAULT false,
  title                     text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  evidence_excerpt          text NOT NULL DEFAULT '' CHECK (length(evidence_excerpt) <= 2000),
  evidence_url              text CHECK (evidence_url IS NULL OR (length(evidence_url) <= 1000 AND evidence_url ~ '^https://')),
  requested_service         text NOT NULL CHECK (length(requested_service) BETWEEN 1 AND 120),
  organization_name         text CHECK (length(organization_name) <= 200),
  area_text                 text CHECK (length(area_text) <= 200),
  lat                       double precision CHECK (lat BETWEEN -90 AND 90),
  lon                       double precision CHECK (lon BETWEEN -180 AND 180),
  published_at              timestamptz,
  retrieved_at              timestamptz NOT NULL,
  event_at                  timestamptz,
  expires_at                timestamptz,
  retain_until              timestamptz NOT NULL,
  source_confidence         integer NOT NULL CHECK (source_confidence BETWEEN 0 AND 100),
  commercial                boolean NOT NULL,
  required_qualifications   text[] NOT NULL DEFAULT '{}' CHECK (cardinality(required_qualifications) <= 20),
  budget_cents              bigint CHECK (budget_cents >= 0),
  dedupe_key                text NOT NULL CHECK (dedupe_key ~ '^[0-9a-f]{64}$'),
  -- Five independent lifecycle dimensions, plus two sticky flags. "Actionable" is derived, never stored.
  verification              text NOT NULL DEFAULT 'unverified' CHECK (verification IN ('unverified', 'pending', 'verified', 'rejected')),
  availability              text NOT NULL DEFAULT 'open' CHECK (availability IN ('open', 'expired', 'withdrawn', 'fulfilled', 'invalidated')),
  compatibility             text NOT NULL DEFAULT 'unknown' CHECK (compatibility IN ('unknown', 'compatible', 'incompatible')),
  communication             text NOT NULL DEFAULT 'unknown' CHECK (communication IN ('not_permitted', 'unknown', 'permitted')),
  acquisition               text NOT NULL DEFAULT 'none' CHECK (acquisition IN ('none', 'reviewed', 'accepted', 'quoted', 'booked', 'completed')),
  declined                  boolean NOT NULL DEFAULT false,
  suppressed                boolean NOT NULL DEFAULT false,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  search_vector             tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(requested_service, '')), 'A') || setweight(to_tsvector('english', coalesce(title, '')), 'B') || setweight(to_tsvector('english', coalesce(evidence_excerpt, '')), 'C')
  ) STORED,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, source_id, source_record_id),
  UNIQUE (tenant_id, dedupe_key),                                                      -- one opportunity once, however many source records describe it
  -- The tier follows from the KIND of evidence. Relevance can never promote a record: a listing is never direct demand.
  CONSTRAINT demand_tier_matches_kind CHECK (
    (tier = 'A' AND evidence_kind IN ('quote_request', 'inbound_inquiry', 'public_service_request')) OR
    (tier = 'B' AND evidence_kind = 'procurement_notice') OR
    (tier = 'C' AND evidence_kind IN ('commercial_expansion', 'new_business_record', 'construction_activity', 'environmental_event', 'contract_renewal_notice')) OR
    (tier = 'D' AND evidence_kind = 'business_listing') OR
    (tier = 'E' AND evidence_kind = 'aggregate_statistic') OR
    (tier = 'F' AND evidence_kind = 'unverified_text')),
  -- Organization-only: private individuals appear only in first-party, consent-based sources.
  CONSTRAINT demand_individuals_first_party_only CHECK (NOT issuer_is_individual OR source_id IN ('nodwright_requests', 'fixture_first_party')),
  CONSTRAINT demand_first_party_kinds CHECK (evidence_kind NOT IN ('quote_request', 'inbound_inquiry') OR source_id IN ('nodwright_requests', 'fixture_first_party')),
  CONSTRAINT demand_organization_required CHECK (organization_name IS NOT NULL OR issuer_is_individual OR tier = 'E'),
  -- Synthetic data can never be mistaken for real, nor real data labelled synthetic.
  CONSTRAINT demand_synthetic_matches_source CHECK (synthetic = (source_id LIKE 'fixture\_%')),
  -- Taxpayer and financial identifiers never enter the index. Contact details are never stored in discoverable text.
  CONSTRAINT demand_no_taxpayer_data CHECK ((title || ' ' || evidence_excerpt || ' ' || requested_service || ' ' || coalesce(organization_name, '')) !~* '(\d{3}-\d{2}-\d{4}|social security number|\mitin\M|\mw-?2\M|\m1099\M|adjusted gross income|routing number|bank account number|taxpayer id)'),
  CONSTRAINT demand_no_contact_in_text CHECK ((title || ' ' || evidence_excerpt) !~* '([[:alnum:]._%+-]+@[[:alnum:].-]+\.[[:alpha:]]{2,}|\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4})'),
  CONSTRAINT demand_geo_pair CHECK ((lat IS NULL) = (lon IS NULL)),
  CONSTRAINT demand_retention_after_publication CHECK (retain_until > coalesce(published_at, retrieved_at)),
  CONSTRAINT demand_expiry_after_publication CHECK (expires_at IS NULL OR published_at IS NULL OR expires_at > published_at),
  -- Permission to contact needs everything canContact needs; suppression always overrides.
  CONSTRAINT demand_communication_requires_actionable CHECK (communication <> 'permitted' OR (verification = 'verified' AND availability = 'open' AND compatibility = 'compatible' AND NOT suppressed AND NOT declined)),
  CONSTRAINT demand_suppressed_not_permitted CHECK (NOT suppressed OR communication = 'not_permitted'),
  CONSTRAINT demand_invalidated_state CHECK (availability <> 'invalidated' OR (verification = 'rejected' AND communication = 'not_permitted')),
  CONSTRAINT demand_progress_needs_evidence CHECK (acquisition = 'none' OR verification <> 'rejected' OR availability = 'invalidated')
);

CREATE INDEX demand_records_search_idx ON demand_records USING gin (search_vector);
CREATE INDEX demand_records_open_idx ON demand_records (tenant_id, tier, published_at DESC) WHERE availability = 'open' AND NOT suppressed;
CREATE INDEX demand_records_geo_idx ON demand_records (tenant_id, lat, lon) WHERE lat IS NOT NULL;
CREATE INDEX demand_records_expiry_idx ON demand_records (expires_at) WHERE availability = 'open' AND expires_at IS NOT NULL;
CREATE INDEX demand_records_retention_idx ON demand_records (retain_until);

-- Durable organization-level suppression: survives record deletion and retention purges, so a suppressed organization stays suppressed when the source republishes it.
CREATE TABLE demand_suppressions (
  tenant_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  org_key    text NOT NULL CHECK (length(org_key) BETWEEN 1 AND 200 AND org_key = lower(org_key)),
  reason     text CHECK (length(reason) <= 300),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, org_key)
);

-- Append-only lifecycle history: why a record is in the state it is in.
CREATE TABLE demand_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  record_id  text NOT NULL,
  event      text NOT NULL CHECK (event IN ('ingested', 'corrected', 'begin_verification', 'verified', 'rejected', 'expired', 'withdrawn', 'fulfilled', 'invalidated', 'compatibility_set', 'communication_granted', 'communication_revoked', 'suppressed', 'advanced', 'declined')),
  actor      text NOT NULL CHECK (length(actor) BETWEEN 1 AND 200),
  detail     jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(detail) <= 2048),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, record_id) REFERENCES demand_records (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX demand_events_record_idx ON demand_events (tenant_id, record_id, created_at);

CREATE FUNCTION demand_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;   -- cascade from an erased tenant or record
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER demand_events_guard BEFORE UPDATE OR DELETE ON demand_events FOR EACH ROW EXECUTE FUNCTION demand_append_only();
CREATE TRIGGER demand_suppressions_guard BEFORE UPDATE OR DELETE ON demand_suppressions FOR EACH ROW EXECUTE FUNCTION demand_append_only();

-- Lifecycle guard: what the application's transition table forbids, the database forbids too.
CREATE FUNCTION demand_record_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE facts_changed boolean;
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.id <> OLD.id OR NEW.source_id <> OLD.source_id OR NEW.source_record_id <> OLD.source_record_id OR NEW.evidence_kind <> OLD.evidence_kind OR NEW.tier <> OLD.tier OR NEW.issuer_is_individual <> OLD.issuer_is_individual THEN
    RAISE EXCEPTION 'a demand record''s identity, evidence kind and tier are immutable; ingest new evidence as a new record' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.suppressed AND NOT NEW.suppressed THEN RAISE EXCEPTION 'suppression is permanent' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF NEW.suppressed THEN NEW.communication := 'not_permitted'; END IF;   -- suppression always overrides permission
  IF OLD.availability = 'invalidated' AND NEW.availability <> 'invalidated' THEN RAISE EXCEPTION 'an invalidated record cannot be reopened' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF OLD.availability = 'fulfilled' AND NEW.availability <> 'fulfilled' THEN RAISE EXCEPTION 'a fulfilled record cannot be reopened' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF OLD.availability IN ('expired', 'withdrawn') AND NEW.availability = 'open' AND NOT (NEW.verification = 'pending' AND NEW.compatibility = 'unknown' AND NEW.communication <> 'permitted') THEN
    RAISE EXCEPTION 'reopening a closed record requires re-verification (pending, unknown fit, no contact permission)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.availability = 'open' AND NEW.availability IN ('expired', 'withdrawn', 'fulfilled', 'invalidated') THEN NEW.communication := 'not_permitted'; END IF;
  facts_changed := NEW.title IS DISTINCT FROM OLD.title OR NEW.evidence_excerpt IS DISTINCT FROM OLD.evidence_excerpt OR NEW.requested_service IS DISTINCT FROM OLD.requested_service OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.lat IS DISTINCT FROM OLD.lat OR NEW.lon IS DISTINCT FROM OLD.lon OR NEW.area_text IS DISTINCT FROM OLD.area_text OR NEW.required_qualifications IS DISTINCT FROM OLD.required_qualifications OR NEW.budget_cents IS DISTINCT FROM OLD.budget_cents;
  IF facts_changed AND OLD.verification = 'verified' AND OLD.availability = 'open' AND NEW.availability = 'open' AND NEW.verification = 'verified' THEN
    RAISE EXCEPTION 'a corrected record must be re-verified' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF facts_changed AND NEW.communication = 'permitted' AND OLD.communication = 'permitted' THEN
    RAISE EXCEPTION 'a corrected record loses contact permission until re-verified' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER demand_record_guard BEFORE UPDATE ON demand_records FOR EACH ROW EXECUTE FUNCTION demand_record_guard();

-- A suppressed organization stays suppressed when a source republishes it.
CREATE FUNCTION demand_apply_suppression() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.organization_name IS NOT NULL AND EXISTS (SELECT 1 FROM demand_suppressions s WHERE s.tenant_id = NEW.tenant_id AND s.org_key = lower(btrim(regexp_replace(NEW.organization_name, '[^A-Za-z0-9]+', ' ', 'g')))) THEN
    NEW.suppressed := true; NEW.communication := 'not_permitted';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER demand_apply_suppression BEFORE INSERT ON demand_records FOR EACH ROW EXECUTE FUNCTION demand_apply_suppression();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['demand_records', 'demand_suppressions', 'demand_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t || '_tenant', t);
  END LOOP;
END $$;

REVOKE ALL ON demand_records, demand_suppressions, demand_events FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON demand_records TO app_user;   -- delete: retention purge and tenant erasure
GRANT UPDATE (title, evidence_excerpt, requested_service, area_text, lat, lon, expires_at, retrieved_at, required_qualifications, budget_cents, verification, availability, compatibility, communication, acquisition, declined, suppressed, retain_until) ON demand_records TO app_user;
GRANT SELECT, INSERT ON demand_suppressions TO app_user;
GRANT SELECT, INSERT ON demand_events TO app_user;
GRANT USAGE ON SEQUENCE demand_events_id_seq TO app_user;
GRANT EXECUTE ON FUNCTION demand_distance_miles(double precision, double precision, double precision, double precision) TO app_user;
