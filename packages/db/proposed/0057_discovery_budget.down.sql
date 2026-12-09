-- Rollback of 0057. Loses budget settings, reservations and overrides (spend history for budget purposes; task costs remain on discovery_research_tasks).
DROP TRIGGER IF EXISTS discovery_budget_settle ON discovery_research_tasks;
DROP FUNCTION IF EXISTS discovery_budget_settle();
DROP FUNCTION IF EXISTS discovery_reserve_budget(uuid, uuid, numeric, timestamptz);
DROP FUNCTION IF EXISTS discovery_budget_used(timestamptz, timestamptz, uuid);
DROP TABLE IF EXISTS discovery_budget_overrides, discovery_budget_reservations, discovery_budgets CASCADE;
DROP FUNCTION IF EXISTS discovery_budget_append_only();
