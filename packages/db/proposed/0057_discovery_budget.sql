-- 0057 (PROPOSED, NOT APPLIED, ADDITIVE): configurable per-workspace research budgets with atomic reservations. Depends on 0056.
-- Replaces the hard-coded development ceiling. Limits are data (per workspace), changeable by staff with an audit record in the app layer, and an override is an append-only row.
-- Estimated vs reserved vs actual: a reservation row holds the task's cap (reserved); when the task ends the trigger settles it to the measured cost (actual) or releases it when nothing was spent.
-- Atomicity: discovery_reserve_budget takes a per-workspace advisory lock, re-reads usage AFTER the lock (every plpgsql statement has its own snapshot at READ COMMITTED), then inserts. Concurrent workers cannot overspend.
-- The column defaults below are DEVELOPMENT DEFAULTS, not pricing. Subscription pricing must not be set until measured cost exists.
DO $$ BEGIN
  IF to_regclass('public.discovery_research_tasks') IS NULL THEN RAISE EXCEPTION '0057 requires 0056 to be applied first'; END IF;
END $$;

CREATE TABLE discovery_budgets (
  tenant_id            uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  monthly_usd          numeric(12,4) NOT NULL DEFAULT 5    CHECK (monthly_usd >= 0 AND monthly_usd <= 100000),
  daily_usd            numeric(12,4) NOT NULL DEFAULT 2    CHECK (daily_usd >= 0 AND daily_usd <= 100000),
  per_scan_usd         numeric(12,4) NOT NULL DEFAULT 2    CHECK (per_scan_usd >= 0 AND per_scan_usd <= 100000),
  per_opportunity_usd  numeric(12,6) NOT NULL DEFAULT 0.05 CHECK (per_opportunity_usd >= 0 AND per_opportunity_usd <= 1000),
  plan_allowance_usd   numeric(12,4) CHECK (plan_allowance_usd IS NULL OR plan_allowance_usd >= 0),  -- set from the subscription plan when one exists; NULL = no plan allowance recorded
  updated_by           text,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id)
);

CREATE TABLE discovery_budget_reservations (
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  task_id       uuid NOT NULL,                              -- deliberately no FK: erasing a business removes its task but the spend stays on the books (amounts only, no identity)
  scan_id       uuid,
  reserved_usd  numeric(12,6) NOT NULL CHECK (reserved_usd >= 0),
  actual_usd    numeric(12,6) CHECK (actual_usd >= 0),
  state         text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved', 'settled', 'released')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  settled_at    timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, task_id),                              -- one reservation per task: retries never double-reserve
  CHECK ((state = 'reserved') = (actual_usd IS NULL))
);
CREATE INDEX discovery_budget_reservations_period_idx ON discovery_budget_reservations (tenant_id, created_at);

CREATE TABLE discovery_budget_overrides (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  month       date NOT NULL CHECK (month = date_trunc('month', month)::date),
  extra_usd   numeric(12,4) NOT NULL CHECK (extra_usd > 0 AND extra_usd <= 100000),
  reason      text NOT NULL CHECK (length(reason) BETWEEN 5 AND 300),
  granted_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);
CREATE FUNCTION discovery_budget_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN RAISE EXCEPTION 'budget overrides are append-only' USING ERRCODE = 'integrity_constraint_violation'; END $$;
CREATE TRIGGER discovery_budget_overrides_guard BEFORE UPDATE OR DELETE ON discovery_budget_overrides FOR EACH ROW EXECUTE FUNCTION discovery_budget_append_only();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['discovery_budgets', 'discovery_budget_reservations', 'discovery_budget_overrides'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t || '_tenant', t);
  END LOOP;
END $$;
REVOKE ALL ON discovery_budgets, discovery_budget_reservations, discovery_budget_overrides FROM PUBLIC;
GRANT SELECT, INSERT ON discovery_budgets TO app_user;
GRANT UPDATE (monthly_usd, daily_usd, per_scan_usd, per_opportunity_usd, plan_allowance_usd, updated_by, updated_at) ON discovery_budgets TO app_user;
GRANT SELECT ON discovery_budget_reservations TO app_user;      -- written only by the two functions below, never directly
GRANT SELECT, INSERT ON discovery_budget_overrides TO app_user;

-- Spend in a window = settled/released actuals + still-held reservations. UTC day and month.
CREATE FUNCTION discovery_budget_used(p_from timestamptz, p_to timestamptz, p_scan uuid DEFAULT NULL) RETURNS numeric LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT COALESCE(sum(CASE WHEN state = 'reserved' THEN reserved_usd ELSE actual_usd END), 0)
    FROM discovery_budget_reservations
   WHERE tenant_id = app_current_tenant() AND created_at >= p_from AND created_at < p_to AND (p_scan IS NULL OR scan_id = p_scan)
$$;

CREATE FUNCTION discovery_reserve_budget(p_task uuid, p_scan uuid, p_amount numeric, p_now timestamptz DEFAULT now()) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_tenant uuid := app_current_tenant();
  b discovery_budgets%ROWTYPE;
  v_day_from timestamptz := date_trunc('day', p_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_month_from timestamptz := date_trunc('month', p_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_month_to timestamptz := (date_trunc('month', p_now AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC';
  v_extra numeric; v_monthly numeric;
BEGIN
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'no workspace context'; END IF;
  IF p_amount IS NULL OR p_amount < 0 THEN RAISE EXCEPTION 'invalid amount'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_tenant::text, 57));
  INSERT INTO discovery_budgets (tenant_id) VALUES (v_tenant) ON CONFLICT DO NOTHING;
  SELECT * INTO b FROM discovery_budgets WHERE tenant_id = v_tenant;
  IF EXISTS (SELECT 1 FROM discovery_budget_reservations WHERE tenant_id = v_tenant AND task_id = p_task) THEN RETURN 'already'; END IF;
  -- stale holds: a reservation whose task is gone or already finished must not keep blocking
  UPDATE discovery_budget_reservations r SET state = 'released', actual_usd = 0, settled_at = now()
   WHERE r.tenant_id = v_tenant AND r.state = 'reserved'
     AND NOT EXISTS (SELECT 1 FROM discovery_research_tasks t WHERE t.tenant_id = r.tenant_id AND t.id = r.task_id AND t.status IN ('queued', 'running'));
  SELECT COALESCE(sum(extra_usd), 0) INTO v_extra FROM discovery_budget_overrides WHERE tenant_id = v_tenant AND month = (v_month_from AT TIME ZONE 'UTC')::date;
  v_monthly := LEAST(b.monthly_usd, COALESCE(b.plan_allowance_usd, b.monthly_usd)) + v_extra;
  IF p_amount > b.per_opportunity_usd THEN RETURN 'denied_per_opportunity'; END IF;
  IF p_scan IS NOT NULL AND discovery_budget_used('-infinity', 'infinity', p_scan) + p_amount > b.per_scan_usd + 1e-9 THEN RETURN 'denied_per_scan'; END IF;
  IF discovery_budget_used(v_day_from, v_day_from + interval '1 day') + p_amount > b.daily_usd + 1e-9 THEN RETURN 'denied_daily'; END IF;
  IF discovery_budget_used(v_month_from, v_month_to) + p_amount > v_monthly + 1e-9 THEN RETURN 'denied_monthly'; END IF;
  INSERT INTO discovery_budget_reservations (tenant_id, task_id, scan_id, reserved_usd, created_at) VALUES (v_tenant, p_task, p_scan, p_amount, p_now);
  RETURN 'reserved';
END $$;
REVOKE ALL ON FUNCTION discovery_reserve_budget(uuid, uuid, numeric, timestamptz), discovery_budget_used(timestamptz, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION discovery_reserve_budget(uuid, uuid, numeric, timestamptz), discovery_budget_used(timestamptz, timestamptz, uuid) TO app_user;

-- Settlement is atomic with the task's status change: done/failed/skipped/cancelled settle to the measured cost; nothing spent = released.
CREATE FUNCTION discovery_budget_settle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.status IN ('done', 'failed', 'skipped_budget', 'cancelled') AND OLD.status IS DISTINCT FROM NEW.status THEN
    UPDATE discovery_budget_reservations
       SET state = CASE WHEN COALESCE(NEW.cost_usd_measured, 0) = 0 AND NEW.status <> 'done' THEN 'released' ELSE 'settled' END,
           actual_usd = COALESCE(NEW.cost_usd_measured, 0), settled_at = now()
     WHERE tenant_id = NEW.tenant_id AND task_id = NEW.id AND state = 'reserved';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER discovery_budget_settle AFTER UPDATE OF status ON discovery_research_tasks FOR EACH ROW EXECUTE FUNCTION discovery_budget_settle();
