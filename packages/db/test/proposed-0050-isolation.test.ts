import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

/**
 * Applies proposed 0050 inside one transaction on the test database, checks
 * the estimate CHECKs (which mirror the app's createEstimate validation),
 * per-tenant numbering uniqueness, and tenant isolation as app_user, then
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

const ITEMS = JSON.stringify([{ label: "Tear-off and replace", qty: 1, unitCents: 869000 }]);
const TOKEN_HASH = createHash("sha256").update("isolation-test-token").digest("hex");

const INSERT_EST = `INSERT INTO estimates
  (tenant_id, number, customer_name, phone, timezone, items, tax_rate_bps, token_hash, subtotal_cents, tax_cents, total_cents, created_by)
  VALUES ($1, $2, 'Maria Alvarez', '+13145550100', 'America/Chicago', $3, $4, $5, 869000, 71693, 940693, 'user-a')`;

describe("proposed 0050 commerce estimates (rolled back, never applied)", () => {
  const sqlUp = statements("0050_commerce.sql");
  const sqlDown = statements("0050_commerce.down.sql");

  it("constrains money, numbering, and tokens like the app, isolates tenants, then disappears on rollback", async () => {
    const before = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0050%'");
    expect(before).toEqual([]);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    const a = randomUUID();
    const b = randomUUID();
    try {
      await client.query("BEGIN");
      for (const statement of sqlUp) await client.query(statement);

      const forced = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'estimates'`,
      );
      expect(forced.rows).toEqual([{ relname: "estimates", relrowsecurity: true, relforcerowsecurity: true }]);

      await client.query("SET LOCAL ROLE app_user");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Estimate A')", [a]);

      await client.query(INSERT_EST, [a, "EST-1001", ITEMS, 825, TOKEN_HASH]);

      // The CHECKs mirror the app's validation.
      await expectPg(client, INSERT_EST, [a, "QUOTE-1", ITEMS, 825, TOKEN_HASH], /estimates_number_check/);
      await expectPg(client, INSERT_EST, [a, "EST-1002", "[]", 825, TOKEN_HASH], /estimates_items_check/);
      await expectPg(
        client,
        INSERT_EST,
        [a, "EST-1003", JSON.stringify(Array.from({ length: 11 }, () => ({ label: "x", qty: 1, unitCents: 1 }))), 825, TOKEN_HASH],
        /estimates_items_check/,
      );
      await expectPg(client, INSERT_EST, [a, "EST-1004", ITEMS, 3001, TOKEN_HASH], /estimates_tax_rate_bps_check/);
      await expectPg(client, INSERT_EST, [a, "EST-1005", ITEMS, 825, "not-a-hash"], /estimates_token_hash_check/);
      await expectPg(
        client,
        `INSERT INTO estimates (tenant_id, number, customer_name, items, status, token_hash, subtotal_cents, tax_cents, total_cents, created_by)
         VALUES ($1, 'EST-1006', 'X', $2, 'deleted', $3, 1, 0, 1, 'user-a')`,
        [a, ITEMS, TOKEN_HASH],
        /estimates_status_check/,
      );

      // Per-tenant numbering is unique: EST-1001 can't be minted twice.
      await expectPg(client, INSERT_EST, [a, "EST-1001", ITEMS, 825, TOKEN_HASH], /duplicate key/);

      // Tenant B cannot see A's estimates, and may reuse the same number.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [b]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Estimate B')", [b]);
      const hidden = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM estimates");
      expect(hidden.rows[0]!.n).toBe(0);
      await client.query(INSERT_EST, [b, "EST-1001", ITEMS, 0, TOKEN_HASH]);

      // app_user has no DELETE: an estimate is a financial record.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await expectPg(client, "DELETE FROM estimates WHERE tenant_id = $1", [a], /permission denied/);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }

    const after = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0050%'");
    expect(after).toEqual([]);
  });

  it("has a parseable down migration that drops the table", () => {
    expect(sqlDown.join(" ")).toMatch(/DROP TABLE IF EXISTS estimates/i);
  });
});
