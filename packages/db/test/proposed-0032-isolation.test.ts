import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

function statements(file: string): string[] {
  const raw = readFileSync(path.resolve(import.meta.dirname, "../proposed", file), "utf8");
  return raw.split(/;\s*(?:\n|$)/).map((s) => s.replace(/--[^\n]*/g, "").trim()).filter(Boolean);
}

function adminUrl(): string {
  if (process.env.DATABASE_URL_ADMIN) return process.env.DATABASE_URL_ADMIN;
  const app = new URL(process.env.DATABASE_URL ?? "postgres://app_user:app_dev_pw@127.0.0.1:5432/wos_test");
  app.username = "postgres";
  app.password = "";
  return app.toString();
}

async function expectPg(client: pg.Client, sqlText: string, params: unknown[], pattern: RegExp) {
  await client.query("SAVEPOINT expect_fail");
  const err = await client.query(sqlText, params).then(() => undefined, (e: unknown) => e as { message: string });
  await client.query("ROLLBACK TO SAVEPOINT expect_fail");
  expect(err, "expected the statement to fail").toBeDefined();
  expect(err?.message).toMatch(pattern);
}

const TABLES = ["batch2_feature_flags", "payment_fraud_findings", "weather_outreach_drafts", "compliance_receipts", "monthly_reports", "usage_topups"];

describe("proposed 0032 feature batch 2 (rolled back, never applied)", () => {
  const sqlUp = statements("0032_feature_batch_2.sql");
  const sqlDown = statements("0032_feature_batch_2.down.sql");

  it("isolates every new table by tenant, then disappears on rollback", async () => {
    expect(await ownerQuery("SELECT name FROM schema_migrations WHERE name LIKE '0032%'")).toEqual([]);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    const a = randomUUID();
    const b = randomUUID();
    const customer = randomUUID();
    try {
      await client.query("BEGIN");
      for (const statement of sqlUp) await client.query(statement);
      const forced = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ANY($1::text[]) ORDER BY relname`,
        [TABLES],
      );
      expect(forced.rows).toHaveLength(TABLES.length);
      for (const row of forced.rows) {
        expect(row.relrowsecurity, row.relname).toBe(true);
        expect(row.relforcerowsecurity, row.relname).toBe(true);
      }
      await client.query("SET LOCAL ROLE app_user");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Batch2 A')", [a]);
      await client.query("INSERT INTO batch2_feature_flags (tenant_id, flag, enabled, updated_by) VALUES ($1, 'payment_fraud', false, 'user-a')", [a]);
      await client.query("INSERT INTO payment_fraud_findings (tenant_id, flag, detail) VALUES ($1, 'lookalike_domain', 'paypa1 vs paypal')", [a]);
      await client.query("INSERT INTO weather_outreach_drafts (tenant_id, alert_id, customer_id, channel, status) VALUES ($1, 'alert-1', $2, 'email', 'pending_approval')", [a, customer]);
      await client.query("INSERT INTO compliance_receipts (tenant_id, channel, outcome, checks, template_version, recipient_hash) VALUES ($1, 'sms', 'blocked', '[]', '2026-12-01', $2)", [a, "ab".repeat(32)]);
      await client.query("INSERT INTO monthly_reports (tenant_id, period, status) VALUES ($1, '2026-12', 'draft')", [a]);
      await client.query("INSERT INTO usage_topups (tenant_id, metric, period, units, granted_by) VALUES ($1, 'sms', '2026-12', 10, 'user-a')", [a]);
      const flag = await client.query<{ enabled: boolean }>("SELECT enabled FROM batch2_feature_flags");
      expect(flag.rows[0]!.enabled).toBe(false);
      await expectPg(client, "INSERT INTO batch2_feature_flags (tenant_id, flag, updated_by) VALUES ($1, 'nope', 'user-a')", [a], /batch2_feature_flags_flag_check/);
      await expectPg(client, "DELETE FROM compliance_receipts", [], /permission denied/);
      await expectPg(client, "UPDATE compliance_receipts SET outcome = 'allowed'", [], /permission denied/);
      await expectPg(client, "DELETE FROM payment_fraud_findings", [], /permission denied/);

      await client.query("SELECT set_config('app.tenant_id', $1, true)", [b]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Batch2 B')", [b]);
      for (const table of TABLES) {
        const hidden = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
        expect(hidden.rows[0]!.n, table).toBe(0);
      }
      await client.query("INSERT INTO batch2_feature_flags (tenant_id, flag, enabled, updated_by) VALUES ($1, 'usage_caps', false, 'user-b')", [b]);
      const moved = await client.query("UPDATE batch2_feature_flags SET enabled = true WHERE tenant_id = $1", [a]);
      expect(moved.rowCount).toBe(0);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }
    expect(await ownerQuery("SELECT name FROM schema_migrations WHERE name LIKE '0032%'")).toEqual([]);
    expect(await ownerQuery("SELECT relname FROM pg_class WHERE relname = ANY($1::text[])", [TABLES])).toEqual([]);
  });

  it("has a down migration that drops every new table", () => {
    const down = sqlDown.join(" ");
    for (const table of TABLES) expect(down).toMatch(new RegExp(`DROP TABLE IF EXISTS ${table}`, "i"));
  });
});
