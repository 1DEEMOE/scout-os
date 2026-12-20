import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

/**
 * Applies proposed 0048 inside one transaction on the test database, checks
 * the custom-pack CHECKs (which mirror validateCustomDef) and tenant
 * isolation as app_user, then rolls the transaction back. Nothing is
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

const SEASONS = JSON.stringify(Array.from({ length: 12 }, () => 1));
const QUESTIONS = JSON.stringify(["q1", "q2", "q3"]);
const STAGES = JSON.stringify(["new", "quoted", "won"]);

describe("proposed 0048 lead engine custom packs (rolled back, never applied)", () => {
  const sqlUp = statements("0048_lead_engine_custom_packs.sql");
  const sqlDown = statements("0048_lead_engine_custom_packs.down.sql");

  it("constrains custom packs like the app validator, isolates tenants, then disappears on rollback", async () => {
    const before = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0048%'");
    expect(before).toEqual([]);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    const a = randomUUID();
    const b = randomUUID();
    try {
      await client.query("BEGIN");
      for (const statement of sqlUp) await client.query(statement);

      const forced = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'lead_engine_custom_packs'`,
      );
      expect(forced.rows).toEqual([{ relname: "lead_engine_custom_packs", relrowsecurity: true, relforcerowsecurity: true }]);

      await client.query("SET LOCAL ROLE app_user");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Custom A')", [a]);

      const insert = `INSERT INTO lead_engine_custom_packs
        (tenant_id, label, summary, signal_kinds, season_multipliers, questions, stages, sms_template, why_relevant, limitations, created_by)
        VALUES ($1, $2, 'A summary', '["hail"]', $3, $4, $5,
                'Hi {name}, this is {business} — can we help?',
                'These signals indicate likely demand for this trade.',
                'Signals are regional indicators only.', 'user-a')`;
      await client.query(insert, [a, "Fence installation", SEASONS, QUESTIONS, STAGES]);

      // The CHECKs mirror the app validator: labels, arrays, template lengths.
      await expectPg(client, insert, [a, "ab", SEASONS, QUESTIONS, STAGES], /lead_engine_custom_packs_label_check/);
      await expectPg(
        client,
        `INSERT INTO lead_engine_custom_packs
         (tenant_id, label, summary, signal_kinds, season_multipliers, questions, stages, sms_template, why_relevant, limitations, created_by)
         VALUES ($1, 'Good label', 'A summary', '[]', $2, $3, $4,
                 'Hi {name}, this is {business} — can we help?',
                 'These signals indicate likely demand for this trade.',
                 'Signals are regional indicators only.', 'user-a')`,
        [a, SEASONS, QUESTIONS, STAGES],
        /lead_engine_custom_packs_signal_kinds_check/,
      );
      await expectPg(client, insert, [a, "Good label", JSON.stringify([1, 1]), QUESTIONS, STAGES], /lead_engine_custom_packs_season_multipliers_check/);
      await expectPg(client, insert, [a, "Good label", SEASONS, JSON.stringify(["only-one"]), STAGES], /lead_engine_custom_packs_questions_check/);
      await expectPg(client, insert, [a, "Good label", SEASONS, QUESTIONS, JSON.stringify(["only-two", "x"])], /lead_engine_custom_packs_stages_check/);

      // Tenant B cannot see A's packs.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [b]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Custom B')", [b]);
      const hidden = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM lead_engine_custom_packs");
      expect(hidden.rows[0]!.n).toBe(0);

      // app_user has no DELETE.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await expectPg(client, "DELETE FROM lead_engine_custom_packs WHERE tenant_id = $1", [a], /permission denied/);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }

    const after = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0048%'");
    expect(after).toEqual([]);
  });

  it("has a parseable down migration that drops the table", () => {
    expect(sqlDown.join(" ")).toMatch(/DROP TABLE IF EXISTS lead_engine_custom_packs/i);
  });
});
