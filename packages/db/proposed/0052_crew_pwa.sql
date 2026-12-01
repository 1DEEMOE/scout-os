-- 0052 (PROPOSED, NOT APPLIED): crew jobs, photo hashes, signatures, sync keys.
-- The app stores jobs in memory_records (scope_ref b3crew:*) until this file
-- is moved into migrations/ after review.
-- Rollback: 0052_crew_pwa.down.sql
--
-- Photo bytes are not stored. The row keeps a sha256, a byte count, and
-- before/after. Sync keys are insert-only so a replay cannot apply twice.
-- A job is not deleted: done and cancelled are statuses. This proposal has
-- no cancelled status. done is terminal in the app.

CREATE TABLE crew_jobs (
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id      uuid NOT NULL,
  title            text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  address          text NOT NULL CHECK (length(address) BETWEEN 1 AND 200),
  scheduled_for    timestamptz NOT NULL,
  assignee_user_id text,
  status           text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'en_route', 'on_site', 'paused', 'done')),
  checklist        jsonb NOT NULL DEFAULT '[]',
  photos           jsonb NOT NULL DEFAULT '[]',
  signature        jsonb,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);

CREATE INDEX crew_jobs_day ON crew_jobs (tenant_id, scheduled_for);
CREATE INDEX crew_jobs_assignee ON crew_jobs (tenant_id, assignee_user_id, scheduled_for);

CREATE TABLE crew_sync_ops (
  tenant_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  idempotency_key  text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9:_-]{8,80}$'),
  job_id           uuid NOT NULL,
  applied_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, idempotency_key)
);

ALTER TABLE crew_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE crew_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY crew_jobs_tenant ON crew_jobs
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE crew_sync_ops ENABLE ROW LEVEL SECURITY;
ALTER TABLE crew_sync_ops FORCE ROW LEVEL SECURITY;
CREATE POLICY crew_sync_ops_tenant ON crew_sync_ops
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE ON crew_jobs TO app_user;
GRANT SELECT, INSERT ON crew_sync_ops TO app_user;
