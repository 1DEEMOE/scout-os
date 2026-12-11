-- 0058: continuous discovery. Depends on 0056 (and 0057 for budgets). PROPOSED: not applied to any real database.
-- Everything is per workspace and off by default. A schedule only records WHEN a run is due; nothing here starts a scan by itself, and hosted activation is a separate, unbuilt decision.

CREATE TABLE discovery_schedules (
  tenant_id               uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  enabled                 boolean NOT NULL DEFAULT false,
  frequency               text NOT NULL DEFAULT 'weekly' CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  next_run_at             timestamptz,
  paused                  boolean NOT NULL DEFAULT false,
  pause_reason            text CHECK (length(pause_reason) <= 300),
  research_refresh        boolean NOT NULL DEFAULT false,            -- re-research businesses already researched once their findings go stale
  research_refresh_days   integer NOT NULL DEFAULT 90 CHECK (research_refresh_days BETWEEN 14 AND 365),
  max_refresh_per_run     integer NOT NULL DEFAULT 10 CHECK (max_refresh_per_run BETWEEN 1 AND 100),
  notify_daily_summary    boolean NOT NULL DEFAULT false,
  notify_channel          text NOT NULL DEFAULT 'in_app' CHECK (notify_channel IN ('in_app', 'email')),   -- email stays unused until a live mail provider is separately authorized
  consecutive_failures    integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  lease_until             timestamptz,
  lease_token             uuid,                                       -- fencing: a worker writes only while it holds the current token
  updated_by              text CHECK (length(updated_by) <= 200),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CHECK ((lease_until IS NULL) = (lease_token IS NULL)),
  CHECK (NOT enabled OR next_run_at IS NOT NULL)
);

CREATE TABLE discovery_schedule_runs (
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  slot          timestamptz NOT NULL,                                   -- the time this run was due
  attempt       integer NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 3),
  status        text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'partial', 'failed', 'skipped')),
  reason        text CHECK (length(reason) <= 400),                     -- plain-English why: skipped, partial, failed or interrupted
  scan_id       uuid,
  new_count     integer NOT NULL DEFAULT 0 CHECK (new_count >= 0),
  changed_count integer NOT NULL DEFAULT 0 CHECK (changed_count >= 0),
  refresh_queued integer NOT NULL DEFAULT 0 CHECK (refresh_queued >= 0),
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, slot, attempt),                                    -- idempotent: the same slot and attempt can never be recorded twice
  FOREIGN KEY (tenant_id, scan_id) REFERENCES discovery_scans (tenant_id, id) ON DELETE SET NULL (scan_id),
  CHECK ((status = 'running') = (finished_at IS NULL))
);
CREATE UNIQUE INDEX discovery_schedule_runs_one_running ON discovery_schedule_runs (tenant_id) WHERE status = 'running';
CREATE INDEX discovery_schedule_runs_recent_idx ON discovery_schedule_runs (tenant_id, started_at DESC);

-- Append-only record of what CHANGED between observations. A repeated observation hits the unique fingerprint and records nothing, so repeats are never counted as news.
CREATE TABLE discovery_changes (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  entity_id   uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('new_business', 'operating_status_changed', 'evidence_changed', 'new_evidence')),
  fingerprint text NOT NULL CHECK (length(fingerprint) BETWEEN 8 AND 128),
  detail      text NOT NULL CHECK (length(detail) BETWEEN 1 AND 300),
  observed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, entity_id, kind, fingerprint),
  FOREIGN KEY (tenant_id, entity_id) REFERENCES discovered_entities (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX discovery_changes_recent_idx ON discovery_changes (tenant_id, observed_at DESC);
CREATE TRIGGER discovery_changes_guard BEFORE UPDATE OR DELETE ON discovery_changes FOR EACH ROW EXECUTE FUNCTION discovery_outcome_guard();

CREATE TABLE discovery_source_health (
  tenant_id            uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_id            uuid NOT NULL,
  last_success_at      timestamptz,
  last_failure_at      timestamptz,
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_failure_note    text CHECK (length(last_failure_note) <= 300),
  PRIMARY KEY (tenant_id, source_id),
  FOREIGN KEY (tenant_id, source_id) REFERENCES intelligence_sources (tenant_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['discovery_schedules', 'discovery_schedule_runs', 'discovery_changes', 'discovery_source_health'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t || '_tenant', t);
  END LOOP;
END $$;
REVOKE ALL ON discovery_schedules, discovery_schedule_runs, discovery_changes, discovery_source_health FROM PUBLIC;
GRANT SELECT, INSERT ON discovery_schedules TO app_user;
GRANT UPDATE (enabled, frequency, next_run_at, paused, pause_reason, research_refresh, research_refresh_days, max_refresh_per_run, notify_daily_summary, notify_channel, consecutive_failures, lease_until, lease_token, updated_by, updated_at) ON discovery_schedules TO app_user;
GRANT SELECT, INSERT ON discovery_schedule_runs TO app_user;
GRANT UPDATE (status, reason, scan_id, new_count, changed_count, refresh_queued, finished_at) ON discovery_schedule_runs TO app_user;
GRANT SELECT, INSERT ON discovery_changes TO app_user;
GRANT SELECT, INSERT, UPDATE ON discovery_source_health TO app_user;
