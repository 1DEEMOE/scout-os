-- 0052 (PROPOSED, NOT APPLIED): Industry benchmark cells — k-anonymous
-- cross-tenant aggregates. One row per (industry pack, signal kind): how
-- many DISTINCT businesses contributed, how many outcomes were observed,
-- and the Laplace-smoothed share that advanced. Counts and rates only: no
-- tenant id, no customer data, no money.
--
-- This table replaces the interim fan-out (the rollup writes cells into each
-- tenant's own memory_records at 'bench:cells') with a single shared table.
-- The app does not read this table yet; it is moved into migrations/ only
-- after review.
-- Rollback: 0052_benchmarks.down.sql
--
-- Privacy is enforced in the DDL, not just in the writer: the CHECKs mirror
-- BENCHMARK_MIN_TENANTS / BENCHMARK_MIN_OUTCOMES in
-- packages/core/src/lead-engine/benchmarks.ts (change both together), so no
-- code path — reviewed or not — can store a cell backed by fewer than five
-- businesses or twenty outcomes.
--
-- Grants are deliberate: app_user can SELECT (the cells are global
-- aggregates, safe for any tenant to read) but cannot write. Only the
-- platform scanner role (the BYPASSRLS connection the rollup already uses)
-- writes, so no tenant can stuff the ballot box through the app role.

CREATE TABLE benchmark_cells (
  pack_id     text NOT NULL CHECK (length(pack_id) BETWEEN 1 AND 64),
  kind        text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]{0,63}$'),
  -- Distinct contributing businesses. The k in k-anonymity.
  tenants     integer NOT NULL CHECK (tenants >= 5),
  -- Observed outcomes behind the rate.
  outcomes    integer NOT NULL CHECK (outcomes >= 20),
  -- Laplace-smoothed share of outcomes that advanced: (advanced+1)/(n+2).
  conversion  numeric(5, 4) NOT NULL CHECK (conversion BETWEEN 0 AND 1),
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pack_id, kind)
);

ALTER TABLE benchmark_cells ENABLE ROW LEVEL SECURITY;
ALTER TABLE benchmark_cells FORCE ROW LEVEL SECURITY;
-- Global aggregates: every tenant may read every cell. The CHECKs above are
-- what make that safe.
CREATE POLICY benchmark_cells_read_all ON benchmark_cells FOR SELECT USING (true);

GRANT SELECT ON benchmark_cells TO app_user;
