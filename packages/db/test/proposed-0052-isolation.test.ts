import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

/**
 * Applies proposed 0052 inside one transaction on the test database, checks
 * that the k-anonymity floors are enforced by the DDL itself, that any tenant
 * (or no tenant) can read the aggregates but app_user cannot write them, and
 * rolls the transaction back. Nothing is committed and schema_migrations is
 * not touched.
 */
function statements(file: string): string[] {
  const raw = readFileSync(path.resolve(import.meta.dirname, "../proposed", file), "utf8");
  return raw
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.replace(/--[^\n]*/g, "").trim())
    .filter(Boolean);
}

function adminUrl(): string {
  if (process.env.DATABASE_URL_ADMIN) return process.env.DATABASE_URL_ADMIN;
  const app = new URL(process.env.DATABASE_URL ?? "postgres://app_user:app_dev_pw@127.0.0.1:5432/wos_test");
  app.username = "postgres";
  app.password = "";
  return app.toString();
}

/** A failed statement aborts the transaction, so expectations-on-failure need a savepoint. */
async function expectPg(client: pg.Client, sqlText: string, params: unknown[], pattern: RegExp) {
  await client.query("SAVEPOINT expect_fail");
  const err = await client.query(sqlText, params).then(
    () => undefined,
    (e: unknown) => e as { message: string },
  );
  await client.query("ROLLBACK TO SAVEPOINT expect_fail");
  expect(err, "expected the statement to fail").toBeDefined();
  expect(err?.message).toMatch(pattern);
}

const INSERT_CELL = `INSERT INTO benchmark_cells (pack_id, kind, tenants, outcomes, conversion) VALUES ('roofing', 'storm_damage', $1, $2, $3)`;

describe("proposed 0052 benchmark cells (rolled back, never applied)", () => {
  const sqlUp = statements("0052_benchmarks.sql");
  const sqlDown = statements("0052_benchmarks.down.sql");

  it("enforces the k floors in DDL, is readable by every tenant, and is not writable by app_user", async () => {
    const before = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0052%'");
    expect(before).toEqual([]);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    try {
      await client.query("BEGIN");
      for (const statement of sqlUp) await client.query(statement);

      const forced = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'benchmark_cells'`,
      );
      expect(forced.rows).toEqual([{ relname: "benchmark_cells", relrowsecurity: true, relforcerowsecurity: true }]);

      // A publishable cell (as the owner, standing in for the scanner role).
      await client.query(INSERT_CELL, [6, 48, 0.5]);

      // The DDL refuses to store a cell below either floor — even for the owner.
      await expectPg(client, INSERT_CELL, [4, 100, 0.5], /benchmark_cells_tenants_check/);
      await expectPg(client, INSERT_CELL, [12, 19, 0.5], /benchmark_cells_outcomes_check/);
      await expectPg(client, INSERT_CELL, [6, 48, 1.5], /benchmark_cells_conversion_check/);
      await expectPg(client, `INSERT INTO benchmark_cells (pack_id, kind, tenants, outcomes, conversion) VALUES ('roofing', 'Bad Kind', 6, 48, 0.5)`, [], /benchmark_cells_kind_check/);

      // Any tenant context can read the aggregates — they are global by design.
      await client.query("SET LOCAL ROLE app_user");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [randomUUID()]);
      const asTenant = await client.query<{ tenants: number }>("SELECT tenants FROM benchmark_cells WHERE pack_id = 'roofing'");
      expect(asTenant.rows).toEqual([{ tenants: 6 }]);

      // …but the app role can never write them: only the scanner role does.
      await expectPg(client, INSERT_CELL, [6, 48, 0.5], /permission denied/);
      await expectPg(client, "UPDATE benchmark_cells SET outcomes = outcomes + 1", [], /permission denied/);
      await expectPg(client, "DELETE FROM benchmark_cells", [], /permission denied/);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }

    const after = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0052%'");
    expect(after).toEqual([]);
  });

  it("has a parseable down migration that drops the table", () => {
    expect(sqlDown.join(" ")).toMatch(/DROP TABLE IF EXISTS benchmark_cells/i);
  });
});
