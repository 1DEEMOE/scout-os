import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

/**
 * Applies proposed 0045 inside one transaction on the test database, checks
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

describe("proposed 0045 lead engine (rolled back, never applied)", () => {
  const sqlUp = statements("0045_batch3_lead_engine.sql");
  const sqlDown = statements("0045_batch3_lead_engine.down.sql");

  it("isolates lead-engine rows by tenant, constrains fallback/self-merge/stale-days, then disappears on rollback", async () => {
    const before = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0045%'");
    expect(before).toEqual([]);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    const a = randomUUID();
    const b = randomUUID();
    try {
      await client.query("BEGIN");
      for (const statement of sqlUp) await client.query(statement);

      const forced = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('lead_assignment_configs', 'contact_owners', 'contact_merge_links', 'deal_health_configs') ORDER BY relname`,
      );
      expect(forced.rows).toEqual([
        { relname: "contact_merge_links", relrowsecurity: true, relforcerowsecurity: true },
        { relname: "contact_owners", relrowsecurity: true, relforcerowsecurity: true },
        { relname: "deal_health_configs", relrowsecurity: true, relforcerowsecurity: true },
        { relname: "lead_assignment_configs", relrowsecurity: true, relforcerowsecurity: true },
      ]);

      await client.query("SET LOCAL ROLE app_user");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Lead engine A')", [a]);
      const winnerId = randomUUID();
      const mergedId = randomUUID();
      await client.query("INSERT INTO contacts (tenant_id, id, name, email, source) VALUES ($1, $2, 'Winner', 'win-a@example.test', 'manual')", [a, winnerId]);
      await client.query("INSERT INTO contacts (tenant_id, id, name, email, source) VALUES ($1, $2, 'Dupe', 'win-b@example.test', 'inbox')", [a, mergedId]);

      // Config defaults: first_manager fallback, cursor 0.
      await client.query("INSERT INTO lead_assignment_configs (tenant_id, rules, round_robin) VALUES ($1, '[]', '[\"user-a\"]')", [a]);
      const cfg = await client.query<{ fallback: string; cursor: number }>("SELECT fallback, cursor FROM lead_assignment_configs WHERE tenant_id = $1", [a]);
      expect(cfg.rows[0]).toMatchObject({ fallback: "first_manager", cursor: 0 });

      // CHECK constraints refuse junk.
      await expectPg(client, "UPDATE lead_assignment_configs SET fallback = 'random' WHERE tenant_id = $1", [a], /lead_assignment_configs_fallback_check/);
      await expectPg(client, "UPDATE lead_assignment_configs SET cursor = -1 WHERE tenant_id = $1", [a], /lead_assignment_configs_cursor_check/);
      await expectPg(client, "INSERT INTO deal_health_configs (tenant_id, stale_after_days) VALUES ($1, 0)", [a], /deal_health_configs_stale_after_days_check/);
      await expectPg(client, "INSERT INTO deal_health_configs (tenant_id, stale_after_days) VALUES ($1, 91)", [a], /deal_health_configs_stale_after_days_check/);
      await expectPg(
        client,
        "INSERT INTO contact_merge_links (tenant_id, merged_contact_id, winner_contact_id, created_by) VALUES ($1, $2, $2, 'user-a')",
        [a, winnerId],
        /contact_merge_links_check/,
      );

      // Owner + merge link for A.
      await client.query("INSERT INTO contact_owners (tenant_id, contact_id, owner_user_id, assigned_by, created_by) VALUES ($1, $2, 'user-a', 'round_robin', 'user-a')", [a, winnerId]);
      await client.query(
        "INSERT INTO contact_merge_links (tenant_id, merged_contact_id, winner_contact_id, moved_deal_ids, created_by) VALUES ($1, $2, $3, '[]', 'user-a')",
        [a, mergedId, winnerId],
      );
      // Upsert semantics: owner reassignment is an UPDATE, not a second row.
      await client.query("UPDATE contact_owners SET owner_user_id = 'user-b' WHERE tenant_id = $1 AND contact_id = $2", [a, winnerId]);
      const owners = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM contact_owners WHERE tenant_id = $1", [a]);
      expect(owners.rows[0]!.n).toBe(1);

      // Tenant B cannot see A's rows in any of the four tables.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [b]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Lead engine B')", [b]);
      for (const table of ["lead_assignment_configs", "contact_owners", "contact_merge_links", "deal_health_configs"]) {
        const hidden = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
        expect(hidden.rows[0]!.n, table).toBe(0);
      }

      // app_user has no DELETE: undo is the undone flag, reassignment is an UPDATE.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await expectPg(client, "DELETE FROM contact_merge_links WHERE tenant_id = $1", [a], /permission denied/);
      await expectPg(client, "DELETE FROM contact_owners WHERE tenant_id = $1", [a], /permission denied/);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }

    const after = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0045%'");
    expect(after).toEqual([]);
  });

  it("has a parseable down migration that drops all four tables", () => {
    const flat = sqlDown.join(" ");
    expect(flat).toMatch(/DROP TABLE IF EXISTS lead_assignment_configs/i);
    expect(flat).toMatch(/DROP TABLE IF EXISTS contact_owners/i);
    expect(flat).toMatch(/DROP TABLE IF EXISTS contact_merge_links/i);
    expect(flat).toMatch(/DROP TABLE IF EXISTS deal_health_configs/i);
  });
});
