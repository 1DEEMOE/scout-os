import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

/**
 * Applies proposed 0064 inside one transaction on the test database, checks
 * the sequence CHECKs (which mirror the app's validateSteps), the tenant-scoped
 * template FK, and tenant isolation as app_user, then rolls the transaction
 * back. Nothing is committed and schema_migrations is not touched.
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

const STEP = JSON.stringify([{ kind: "sms", delayMinutes: 0, body: "Hi {name}, {business} here." }]);

describe("proposed 0064 sequences (rolled back, never applied)", () => {
  const sqlUp = statements("0064_sequences.sql");
  const sqlDown = statements("0064_sequences.down.sql");

  it("constrains templates and enrollments, isolates tenants, then disappears on rollback", async () => {
    const before = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0064%'");
    expect(before).toEqual([]);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    const a = randomUUID();
    const b = randomUUID();
    try {
      await client.query("BEGIN");
      for (const statement of sqlUp) await client.query(statement);

      const forced = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('sequence_templates', 'sequence_enrollments') ORDER BY relname`,
      );
      expect(forced.rows).toEqual([
        { relname: "sequence_enrollments", relrowsecurity: true, relforcerowsecurity: true },
        { relname: "sequence_templates", relrowsecurity: true, relforcerowsecurity: true },
      ]);

      await client.query("SET LOCAL ROLE app_user");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Seq A')", [a]);

      const insertTpl = `INSERT INTO sequence_templates (tenant_id, name, steps, created_by) VALUES ($1, $2, $3, 'user-a') RETURNING id`;
      const tpl = await client.query<{ id: string }>(insertTpl, [a, "Storm follow-up", STEP]);

      // The CHECKs mirror the app: 1–5 steps, a named template.
      await expectPg(client, insertTpl, [a, "Empty", "[]"], /sequence_templates_steps_check/);
      await expectPg(client, insertTpl, [a, "Too many", JSON.stringify(Array.from({ length: 6 }, () => ({ kind: "sms", delayMinutes: 0, body: "x" })))], /sequence_templates_steps_check/);
      await expectPg(client, insertTpl, [a, "", STEP], /sequence_templates_name_check/);

      const insertEnr = `INSERT INTO sequence_enrollments (tenant_id, template_id, contact_name, phone, timezone, source, state, next_run_at, created_by)
        VALUES ($1, $2, 'Maria Alvarez', '+13145550100', 'America/Chicago', $3, $4, now(), 'user-a') RETURNING id`;
      await client.query(insertEnr, [a, tpl.rows[0]!.id, "manual", "active"]);

      // State and source are CHECK-constrained like the app's state machine.
      await expectPg(client, insertEnr, [a, tpl.rows[0]!.id, "manual", "deleted"], /sequence_enrollments_state_check/);
      await expectPg(client, insertEnr, [a, tpl.rows[0]!.id, "scraped", "active"], /sequence_enrollments_source_check/);

      // The (tenant_id, template_id) FK: a template must belong to the same tenant.
      await expectPg(
        client,
        `INSERT INTO sequence_enrollments (tenant_id, template_id, contact_name, phone, source, state, next_run_at, created_by)
         VALUES ($1, $2, 'X', '+13145550101', 'manual', 'active', now(), 'user-a')`,
        [a, randomUUID()],
        /sequence_enrollments_tenant_id_template_id_fkey|violates foreign key/,
      );

      // Tenant B cannot see A's templates or enrollments.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [b]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Seq B')", [b]);
      const hiddenTpl = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM sequence_templates");
      const hiddenEnr = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM sequence_enrollments");
      expect(hiddenTpl.rows[0]!.n).toBe(0);
      expect(hiddenEnr.rows[0]!.n).toBe(0);

      // app_user has no DELETE on either table.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await expectPg(client, "DELETE FROM sequence_enrollments WHERE tenant_id = $1", [a], /permission denied/);
      await expectPg(client, "DELETE FROM sequence_templates WHERE tenant_id = $1", [a], /permission denied/);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }

    const after = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0064%'");
    expect(after).toEqual([]);
  });

  it("has a parseable down migration that drops the tables", () => {
    expect(sqlDown.join(" ")).toMatch(/DROP TABLE IF EXISTS sequence_enrollments/i);
    expect(sqlDown.join(" ")).toMatch(/DROP TABLE IF EXISTS sequence_templates/i);
  });
});
