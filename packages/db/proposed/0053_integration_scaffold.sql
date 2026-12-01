-- 0053 (PROPOSED, NOT APPLIED): integration scaffold status, sync log, CSV imports.
-- The app stores previews in memory_records (scope_ref b3int:* and b3imp:*)
-- until this file is moved into migrations/ after review.
-- Rollback: 0053_integration_scaffold.down.sql
--
-- No credential columns. state stays needs_credentials until the owner
-- connects an account in a later, reviewed change. mock defaults true.
-- Review replies are not a table: publishing is refused in the app.

CREATE TABLE integration_endpoints (
  tenant_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider   text NOT NULL CHECK (provider IN ('quickbooks', 'google_calendar', 'google_business_profile')),
  state      text NOT NULL DEFAULT 'needs_credentials' CHECK (state = 'needs_credentials'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, provider)
);

CREATE TABLE integration_sync_log (
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider     text NOT NULL CHECK (provider IN ('quickbooks', 'google_calendar', 'google_business_profile', 'csv')),
  action       text NOT NULL CHECK (length(action) BETWEEN 1 AND 40),
  mock         boolean NOT NULL DEFAULT true,
  external_ref text CHECK (external_ref IS NULL OR length(external_ref) <= 80),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id)
);

CREATE INDEX integration_sync_log_provider ON integration_sync_log (tenant_id, provider, created_at DESC);

CREATE TABLE csv_imports (
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('customers', 'jobs')),
  row_count  integer NOT NULL CHECK (row_count >= 0),
  digest     text NOT NULL CHECK (length(digest) = 32),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (tenant_id, digest)
);

ALTER TABLE integration_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_endpoints FORCE ROW LEVEL SECURITY;
CREATE POLICY integration_endpoints_tenant ON integration_endpoints
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE integration_sync_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_sync_log FORCE ROW LEVEL SECURITY;
CREATE POLICY integration_sync_log_tenant ON integration_sync_log
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE csv_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE csv_imports FORCE ROW LEVEL SECURITY;
CREATE POLICY csv_imports_tenant ON csv_imports
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE ON integration_endpoints TO app_user;
GRANT SELECT, INSERT ON integration_sync_log TO app_user;
GRANT SELECT, INSERT ON csv_imports TO app_user;
