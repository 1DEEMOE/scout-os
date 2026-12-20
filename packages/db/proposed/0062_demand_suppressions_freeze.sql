-- 0062 (PROPOSED, NOT APPLIED): suppression consolidation, step 2 of 2. FREEZES demand_suppressions as a read-only legacy store; it does NOT drop it.
-- New suppressions are written to the communication ledger only. The table, every row, and the demand_apply_suppression trigger stay in place, so every
-- historical restriction keeps blocking exactly as before (nothing becomes actionable). Dropping the table is deliberately left to a later, separately
-- reviewed step after the ledger-backed resolver has run in production.
-- GUARD: refuses unless EVERY legacy row, in EVERY tenant, is mapped into the ledger. Cross-tenant verification needs an administrative principal
-- (superuser or BYPASSRLS): under FORCE RLS an ordinary owner sees no tenant's rows, so a vacuous "nothing unmapped" would be a false pass. We fail closed.
DO $$
DECLARE n bigint;
BEGIN
  IF to_regclass('public.suppression_legacy_map') IS NULL THEN RAISE EXCEPTION '0062 requires 0061 (suppression_legacy_map)'; END IF;
  IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION '0062 must run as an administrative principal: under FORCE RLS this role cannot see every tenant, so completeness cannot be verified';
  END IF;
  SELECT count(*) INTO n FROM demand_suppressions d
   WHERE NOT EXISTS (SELECT 1 FROM suppression_legacy_map m WHERE m.tenant_id = d.tenant_id AND m.legacy_store = 'demand_suppressions' AND m.legacy_key = d.org_key);
  IF n > 0 THEN RAISE EXCEPTION '0062 refused: % demand_suppressions row(s) are not mapped into the communication ledger', n; END IF;
  SELECT count(*) INTO n FROM suppression_legacy_map m
   WHERE m.legacy_store = 'demand_suppressions'
     AND NOT EXISTS (SELECT 1 FROM communication_ledger l WHERE l.tenant_id = m.tenant_id AND l.idempotency_key = m.ledger_idempotency_key AND l.entry_kind = 'suppress');
  IF n > 0 THEN RAISE EXCEPTION '0062 refused: % mapped row(s) have no matching suppress entry in the ledger', n; END IF;
END $$;
REVOKE INSERT ON demand_suppressions FROM app_user;
