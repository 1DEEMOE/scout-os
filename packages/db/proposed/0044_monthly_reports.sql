-- 0044 (PROPOSED, NOT APPLIED): a stored monthly results snapshot.
-- The app computes the report on read and does not write this table.
-- Rollback: 0044_monthly_reports.down.sql

CREATE TABLE monthly_report_snapshots (
  tenant_id                  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  period                     text NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  leads                      integer NOT NULL CHECK (leads >= 0),
  booked_jobs                integer NOT NULL CHECK (booked_jobs >= 0),
  revenue_cents              bigint NOT NULL CHECK (revenue_cents >= 0),
  attributed_revenue_cents   bigint NOT NULL CHECK (attributed_revenue_cents >= 0),
  reviews                    integer NOT NULL CHECK (reviews >= 0),
  reviews_requested          integer NOT NULL DEFAULT 0 CHECK (reviews_requested >= 0),
  reviews_received           integer NOT NULL DEFAULT 0 CHECK (reviews_received >= 0),
  missed_calls_recovered     integer NOT NULL DEFAULT 0 CHECK (missed_calls_recovered >= 0),
  response_seconds           integer CHECK (response_seconds IS NULL OR response_seconds >= 0),
  hours_saved_minutes        integer NOT NULL CHECK (hours_saved_minutes >= 0),
  created_by                 text NOT NULL,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, period)
);

ALTER TABLE monthly_report_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE monthly_report_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY monthly_report_snapshots_tenant ON monthly_report_snapshots
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT ON monthly_report_snapshots TO app_user;
