import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

/**
 * Applies proposed 0040–0044 inside one transaction, checks tenant isolation
 * as app_user, then rolls back. schema_migrations is not touched.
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

const FILES = [
  "0040_payment_fraud.sql",
  "0041_weather_outreach.sql",
  "0042_compliance_receipts.sql",
  "0043_usage_caps.sql",
  "0044_monthly_reports.sql",
];

describe("proposed 0040-0044 batch 2 (rolled back, never applied)", () => {
  it("isolates the new tables by tenant and refuses bad values", async () => {
    const before = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '004%'");
    expect(before).toEqual([]);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    const a = randomUUID();
    const b = randomUUID();
    try {
      await client.query("BEGIN");
      for (const file of FILES) for (const statement of statements(file)) await client.query(statement);

      const forced = await client.query<{ relname: string; relforcerowsecurity: boolean }>(
        `SELECT relname, relforcerowsecurity FROM pg_class
         WHERE relname IN ('payment_fraud_assessments','weather_outreach_drafts','compliance_receipts','founding_claims','monthly_report_snapshots')
         ORDER BY relname`,
      );
      expect(forced.rows.every((r) => r.relforcerowsecurity)).toBe(true);
      expect(forced.rows).toHaveLength(5);

      await client.query("SET LOCAL ROLE app_user");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Batch A')", [a]);
      await client.query(
        `INSERT INTO payment_fraud_assessments (tenant_id, job_id, evidence_kind, amount_cents, expected_amount_cents, risk_score, created_by)
         VALUES ($1, 'job-1', 'check', 1000, 1000, 0, 'owner')`,
        [a],
      );
      await client.query(
        `INSERT INTO weather_outreach_drafts (tenant_id, alert_id, kind, segment, subject, body, created_by)
         VALUES ($1, 'alert-1', 'hail', 'glass_and_roof', 'Hail', 'Draft only', 'owner')`,
        [a],
      );
      await client.query(
        `INSERT INTO compliance_receipts (tenant_id, channel, quiet_hours, opted_out, template_id, sender_id, outcome)
         VALUES ($1, 'sms', 'open', false, 'tpl', 'owner', 'allowed')`,
        [a],
      );
      await client.query(
        `INSERT INTO founding_claims (org_id, tenant_id, plan_id, price_cents, months, expires_at)
         VALUES ($1, $1, 'growth', 14900, 12, now() + interval '12 months')`,
        [a],
      );
      await client.query(
        `INSERT INTO monthly_report_snapshots (tenant_id, period, leads, booked_jobs, revenue_cents, attributed_revenue_cents, reviews, hours_saved_minutes, created_by)
         VALUES ($1, '2026-12', 1, 1, 100, 100, 0, 6, 'owner')`,
        [a],
      );
      await client.query(
        `INSERT INTO usage_counters (tenant_id, metric, period, used) VALUES ($1, 'voice.minutes', '2026-12', 1)`,
        [a],
      );

      await expectPg(client, `INSERT INTO payment_fraud_assessments (tenant_id, job_id, evidence_kind, amount_cents, expected_amount_cents, risk_score, created_by) VALUES ($1, 'j', 'wire', 1, 1, 0, 'owner')`, [a], /evidence_kind/);
      await expectPg(client, `INSERT INTO weather_outreach_drafts (tenant_id, alert_id, kind, segment, subject, body, status, created_by) VALUES ($1, 'a', 'hail', 'glass_and_roof', 'S', 'B', 'sent', 'owner')`, [a], /status/);
      await expectPg(client, `INSERT INTO founding_claims (org_id, tenant_id, plan_id, price_cents, months, expires_at) VALUES ($1, $1, 'growth', 29900, 12, now())`, [a], /price_cents/);
      await expectPg(client, `DELETE FROM compliance_receipts WHERE tenant_id = $1`, [a], /permission denied/);

      await client.query("SELECT set_config('app.tenant_id', $1, true)", [b]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Batch B')", [b]);
      for (const table of ["payment_fraud_assessments", "weather_outreach_drafts", "compliance_receipts", "founding_claims", "monthly_report_snapshots"]) {
        const hidden = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
        expect(hidden.rows[0]!.n, table).toBe(0);
      }
      const hiddenUsage = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM usage_counters WHERE metric = 'voice.minutes'`);
      expect(hiddenUsage.rows[0]!.n).toBe(0);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }
    const after = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '004%'");
    expect(after).toEqual([]);
    const gone = await ownerQuery<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_class WHERE relname IN ('payment_fraud_assessments','weather_outreach_drafts','compliance_receipts','founding_claims','monthly_report_snapshots')",
    );
    expect(gone[0]?.n).toBe(0);
  });

  it("down files drop the tables and restore the usage metric check", () => {
    expect(statements("0040_payment_fraud.down.sql").join(" ")).toMatch(/payment_fraud_assessments/);
    expect(statements("0041_weather_outreach.down.sql").join(" ")).toMatch(/weather_outreach_drafts/);
    expect(statements("0042_compliance_receipts.down.sql").join(" ")).toMatch(/compliance_receipts/);
    expect(statements("0043_usage_caps.down.sql").join(" ")).toMatch(/routine.runs/);
    expect(statements("0044_monthly_reports.down.sql").join(" ")).toMatch(/monthly_report_snapshots/);
  });
});
