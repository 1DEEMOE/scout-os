-- Rollback of 0061. Loses only the bridge rows; the ledger entries and every legacy store are untouched, so no restriction is lifted.
-- Re-running the application backfill rebuilds the map (it is idempotent on the ledger idempotency keys).
SET LOCAL lock_timeout = '5s';
DROP FUNCTION IF EXISTS suppression_legacy_unmapped();
DROP TABLE IF EXISTS suppression_legacy_map;
DROP FUNCTION IF EXISTS suppression_legacy_map_append_only();
