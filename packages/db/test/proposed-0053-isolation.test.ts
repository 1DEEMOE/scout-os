import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

/**
 * Applies proposed 0053 inside one transaction on the test database, checks
 * the widened business_profiles vertical CHECK accepts every lead pack id
 * and still refuses junk, then rolls the transaction back. Nothing is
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

describe("proposed 0053 business profile verticals (rolled back, never applied)", () => {
  const sqlUp = statements("0053_business_profile_verticals.sql");
  const sqlDown = statements("0053_business_profile_verticals.down.sql");

  it("accepts every lead pack vertical, refuses junk, then disappears on rollback", async () => {
    const before = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0053%'");
    expect(before).toEqual([]);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    const a = randomUUID();
    try {
      await client.query("BEGIN");
      for (const statement of sqlUp) await client.query(statement);

      await client.query("SET LOCAL ROLE app_user");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Profiles A')", [a]);

      // Every shipped pack id plus a custom pack id saves (one fresh org
      // each: business_profiles is one-row-per-tenant and app_user can't
      // delete).
      const verticals = ["roofing", "auto_glass", "plumbing", "hvac", "generic", "pest_control", "solar", "telecom", `custom:${randomUUID()}`];
      for (const vertical of verticals) {
        const org = randomUUID();
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
        await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Profiles V')", [org]);
        await client.query(
          `INSERT INTO business_profiles (tenant_id, vertical, service_area, settings, updated_by)
           VALUES ($1, $2, '{"states":["TX"],"counties":[],"center":null}', '{}', 'user-a')`,
          [org, vertical],
        );
      }
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);

      // A free-text vertical and a malformed custom id are still refused.
      await expectPg(
        client,
        `INSERT INTO business_profiles (tenant_id, vertical, service_area, settings, updated_by)
         VALUES ($1, 'underwater_basket_weaving', '{"states":["TX"],"counties":[],"center":null}', '{}', 'user-a')`,
        [a],
        /business_profiles_vertical_check/,
      );
      await expectPg(
        client,
        `INSERT INTO business_profiles (tenant_id, vertical, service_area, settings, updated_by)
         VALUES ($1, 'custom:not-a-uuid', '{"states":["TX"],"counties":[],"center":null}', '{}', 'user-a')`,
        [a],
        /business_profiles_vertical_check/,
      );
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }

    const after = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0053%'");
    expect(after).toEqual([]);
  });

  it("has a parseable down migration that restores the roofing-only CHECK", () => {
    const flat = sqlDown.join(" ");
    expect(flat).toMatch(/business_profiles_vertical_check/i);
    expect(flat).toMatch(/vertical = 'roofing'/i);
  });
});
