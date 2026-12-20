import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

/**
 * Applies proposed 0047 inside one transaction on the test database, checks
 * tenant isolation as app_user, then rolls the transaction back. Nothing is
 * committed and schema_migrations is not touched.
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

describe("proposed 0047 lead engine sources (rolled back, never applied)", () => {
  const sqlUp = statements("0047_lead_engine_sources.sql");
  const sqlDown = statements("0047_lead_engine_sources.down.sql");

  it("isolates engine rows by tenant, constrains months/cells/leads, then disappears on rollback", async () => {
    const before = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0047%'");
    expect(before).toEqual([]);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    const a = randomUUID();
    const b = randomUUID();
    try {
      await client.query("BEGIN");
      for (const statement of sqlUp) await client.query(statement);

      const forced = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('lead_engine_configs', 'lead_engine_usage', 'lead_campaigns') ORDER BY relname`,
      );
      expect(forced.rows).toEqual([
        { relname: "lead_campaigns", relrowsecurity: true, relforcerowsecurity: true },
        { relname: "lead_engine_configs", relrowsecurity: true, relforcerowsecurity: true },
        { relname: "lead_engine_usage", relrowsecurity: true, relforcerowsecurity: true },
      ]);

      await client.query("SET LOCAL ROLE app_user");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Engine A')", [a]);

      // Config: defaults and CHECKs.
      await client.query("INSERT INTO lead_engine_configs (tenant_id, pack_id, updated_by) VALUES ($1, 'roofing', 'user-a')", [a]);
      const cfg = await client.query<{ enabled_sources: string[]; seasonality: boolean }>("SELECT enabled_sources, seasonality FROM lead_engine_configs WHERE tenant_id = $1", [a]);
      expect(cfg.rows[0]).toMatchObject({ enabled_sources: ["storms"], seasonality: true });
      await expectPg(client, "INSERT INTO lead_engine_configs (tenant_id, pack_id, updated_by) VALUES ($1, '', 'user-a')", [a], /lead_engine_configs_pack_id_check/);

      // Usage: month bucket shape is enforced (2026-13 is not a month).
      await client.query("INSERT INTO lead_engine_usage (tenant_id, month, signals, leads, intake, updated_by) VALUES ($1, '2026-12', 10, 2, 5, 'user-a')", [a]);
      await expectPg(client, "INSERT INTO lead_engine_usage (tenant_id, month, updated_by) VALUES ($1, '2026-13', 'user-a')", [a], /lead_engine_usage_month_check/);
      await expectPg(client, "INSERT INTO lead_engine_usage (tenant_id, month, signals, updated_by) VALUES ($1, '2026-11', -1, 'user-a')", [a], /lead_engine_usage_signals_check/);

      // Campaigns: cell count 1–50, lead snapshot ≤ 20.
      await client.query("INSERT INTO lead_campaigns (tenant_id, name, cells, lead_ids, created_by) VALUES ($1, 'Storm push', '[\"TX|DALLAS\"]', $2, 'user-a')", [
        a,
        JSON.stringify([randomUUID()]),
      ]);
      await expectPg(client, "INSERT INTO lead_campaigns (tenant_id, name, cells, lead_ids, created_by) VALUES ($1, 'x', '[]', '[]', 'user-a')", [a], /lead_campaigns_cells_check/);
      const tooManyLeads = JSON.stringify(Array.from({ length: 21 }, () => randomUUID()));
      await expectPg(client, "INSERT INTO lead_campaigns (tenant_id, name, cells, lead_ids, created_by) VALUES ($1, 'x', '[\"TX|DALLAS\"]', $2, 'user-a')", [a, tooManyLeads], /lead_campaigns_lead_ids_check/);

      // Tenant B cannot see A's rows in any of the three tables.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [b]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Engine B')", [b]);
      for (const table of ["lead_engine_configs", "lead_engine_usage", "lead_campaigns"]) {
        const hidden = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
        expect(hidden.rows[0]!.n, table).toBe(0);
      }

      // app_user has no DELETE anywhere.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await expectPg(client, "DELETE FROM lead_engine_usage WHERE tenant_id = $1", [a], /permission denied/);
      await expectPg(client, "DELETE FROM lead_campaigns WHERE tenant_id = $1", [a], /permission denied/);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }

    const after = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0047%'");
    expect(after).toEqual([]);
  });

  it("has a parseable down migration that drops all three tables", () => {
    const flat = sqlDown.join(" ");
    expect(flat).toMatch(/DROP TABLE IF EXISTS lead_campaigns/i);
    expect(flat).toMatch(/DROP TABLE IF EXISTS lead_engine_usage/i);
    expect(flat).toMatch(/DROP TABLE IF EXISTS lead_engine_configs/i);
  });
});
