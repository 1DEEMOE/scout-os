-- 0061 (PROPOSED, NOT APPLIED, ADDITIVE): suppression consolidation, step 1 of 2. Depends on 0050 (communication_ledger) and 0060 (demand_suppressions).
-- WHY: the communication ledger is the one authority for suppression, but its contact keys are keyed HMACs that SQL cannot compute (the keyring lives
-- in the application). A legacy row can therefore only be copied into the ledger by an application-side backfill (owner principal, import_legacy rows).
-- This table is the AUDITABLE BRIDGE: one row per legacy suppression that has been carried into the ledger, naming the ledger idempotency key it became.
-- With it SQL can prove completeness (suppression_legacy_unmapped) without ever knowing a key, and a rollback can restore every legacy row.
-- NOTHING IS DELETED OR MODIFIED in any legacy store. Historical restrictions stay in force while the map is filled.
-- Principals: wos_owner writes (backfill); app_user can only READ its own tenant's rows. Append-only. Tenant-isolated by FORCE RLS.
DO $$ BEGIN
  IF to_regclass('public.communication_ledger') IS NULL OR to_regclass('public.demand_suppressions') IS NULL THEN
    RAISE EXCEPTION '0061 requires 0050 (communication_ledger) and 0060 (demand_suppressions) to be applied first';
  END IF;
END $$;

CREATE TABLE suppression_legacy_map (
  tenant_id            uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  legacy_store         text        NOT NULL CHECK (legacy_store IN ('demand_suppressions', 'suppression_list')),
  legacy_key           text        NOT NULL CHECK (length(legacy_key) BETWEEN 1 AND 254),   -- org_key (lower-cased) or the lower-cased email value
  legacy_reason        text,
  legacy_created_by    text,
  legacy_created_at    timestamptz,
  ledger_idempotency_key text      NOT NULL CHECK (length(ledger_idempotency_key) BETWEEN 8 AND 200),
  mapped_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, legacy_store, legacy_key)
);

CREATE FUNCTION suppression_legacy_map_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;   -- tenant erasure cascades from organizations
  RAISE EXCEPTION 'suppression_legacy_map is append-only' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER suppression_legacy_map_guard BEFORE UPDATE OR DELETE ON suppression_legacy_map FOR EACH ROW EXECUTE FUNCTION suppression_legacy_map_append_only();

ALTER TABLE suppression_legacy_map ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppression_legacy_map FORCE ROW LEVEL SECURITY;
CREATE POLICY suppression_legacy_map_tenant ON suppression_legacy_map USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
REVOKE ALL ON suppression_legacy_map FROM PUBLIC;
GRANT SELECT ON suppression_legacy_map TO app_user;

-- Legacy suppressions NOT yet carried into the ledger, for the CURRENT tenant (RLS scopes it; INVOKER, so it can never reveal another tenant).
CREATE FUNCTION suppression_legacy_unmapped() RETURNS TABLE (legacy_store text, legacy_key text) LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT 'demand_suppressions'::text, d.org_key FROM demand_suppressions d
   WHERE NOT EXISTS (SELECT 1 FROM suppression_legacy_map m WHERE m.tenant_id = d.tenant_id AND m.legacy_store = 'demand_suppressions' AND m.legacy_key = d.org_key)
  UNION ALL
  SELECT 'suppression_list'::text, s.value FROM suppression_list s
   WHERE s.channel = 'email'
     AND NOT EXISTS (SELECT 1 FROM suppression_legacy_map m WHERE m.tenant_id = s.tenant_id AND m.legacy_store = 'suppression_list' AND m.legacy_key = s.value)
$$;
REVOKE ALL ON FUNCTION suppression_legacy_unmapped() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION suppression_legacy_unmapped() TO app_user;
