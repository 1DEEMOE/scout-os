import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

/**
 * Applies proposed 0031 inside one transaction on the test database, checks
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

const TABLES = [
  "workspace_feature_flags",
  "claim_subjects",
  "claim_packet_exports",
  "agent_booking_settings",
  "review_requests",
  "review_replies",
];

describe("proposed 0031 feature batch 1 (rolled back, never applied)", () => {
  const sqlUp = statements("0031_feature_batch_1.sql");
  const sqlDown = statements("0031_feature_batch_1.down.sql");

  it("isolates every new table by tenant, then disappears on rollback", async () => {
    const before = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0031%'");
    expect(before).toEqual([]);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    const a = randomUUID();
    const b = randomUUID();
    const jobA = randomUUID();
    try {
      await client.query("BEGIN");
      for (const statement of sqlUp) await client.query(statement);

      const forced = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
         WHERE relname = ANY($1::text[]) ORDER BY relname`,
        [TABLES],
      );
      expect(forced.rows).toHaveLength(TABLES.length);
      for (const row of forced.rows) {
        expect(row.relrowsecurity, row.relname).toBe(true);
        expect(row.relforcerowsecurity, row.relname).toBe(true);
      }

      await client.query("SET LOCAL ROLE app_user");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Batch A')", [a]);
      await client.query(
        "INSERT INTO workspace_feature_flags (tenant_id, flag, enabled, updated_by) VALUES ($1, 'proof_of_work', false, 'user-a')",
        [a],
      );
      await client.query(
        `INSERT INTO claim_subjects (tenant_id, job_id, trade, vin, glass_part, updated_by)
         VALUES ($1, $2, 'auto_glass', '1HGCM82633A004352', 'windshield', 'user-a')`,
        [a, jobA],
      );
      await client.query(
        `INSERT INTO claim_packet_exports (tenant_id, job_id, manifest_sha256, photo_count, chain_intact, exported_by)
         VALUES ($1, $2, $3, 1, true, 'user-a')`,
        [a, jobA, "ab".repeat(32)],
      );
      await client.query(
        "INSERT INTO agent_booking_settings (tenant_id, auto_confirm, updated_by) VALUES ($1, false, 'user-a')",
        [a],
      );
      await client.query(
        `INSERT INTO review_requests (tenant_id, job_id, status, channels, idempotency_key)
         VALUES ($1, $2, 'sent', '[]', 'review:job-a')`,
        [a, jobA],
      );
      await client.query(
        `INSERT INTO review_replies (tenant_id, external_ref, rating, review_text, draft_body, provider, status)
         VALUES ($1, 'manual-1', 5, 'On time.', 'Thank you.', 'stub', 'pending_approval')`,
        [a],
      );

      // Defaults and checks.
      const flag = await client.query<{ enabled: boolean }>("SELECT enabled FROM workspace_feature_flags");
      expect(flag.rows[0]!.enabled).toBe(false);
      const booking = await client.query<{ auto_confirm: boolean }>("SELECT auto_confirm FROM agent_booking_settings");
      expect(booking.rows[0]!.auto_confirm).toBe(false);
      await expectPg(
        client,
        "INSERT INTO workspace_feature_flags (tenant_id, flag, updated_by) VALUES ($1, 'god_mode', 'user-a')",
        [a],
        /workspace_feature_flags_flag_check/,
      );
      await expectPg(
        client,
        "INSERT INTO claim_subjects (tenant_id, job_id, trade, vin, updated_by) VALUES ($1, $2, 'auto_glass', 'BAD', 'user-a')",
        [a, randomUUID()],
        /claim_subjects_vin_check/,
      );
      await expectPg(
        client,
        "INSERT INTO review_replies (tenant_id, external_ref, rating, review_text, draft_body, provider, status) VALUES ($1, 'x', 9, 'Hi', 'Yo', 'stub', 'pending_approval')",
        [a],
        /review_replies_rating_check/,
      );

      // Tenant B sees none of A's rows and can hold its own.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [b]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Batch B')", [b]);
      for (const table of TABLES) {
        const hidden = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
        expect(hidden.rows[0]!.n, table).toBe(0);
      }
      await client.query(
        "INSERT INTO workspace_feature_flags (tenant_id, flag, enabled, updated_by) VALUES ($1, 'agent_booking', false, 'user-b')",
        [b],
      );
      await client.query(
        "INSERT INTO claim_subjects (tenant_id, job_id, trade, roof_section, updated_by) VALUES ($1, $2, 'roofing', 'north slope', 'user-b')",
        [b, randomUUID()],
      );
      await client.query(
        "INSERT INTO agent_booking_settings (tenant_id, updated_by) VALUES ($1, 'user-b')",
        [b],
      );
      await client.query(
        "INSERT INTO review_requests (tenant_id, job_id, status, idempotency_key) VALUES ($1, $2, 'blocked', 'review:job-b')",
        [b, randomUUID()],
      );
      await client.query(
        "INSERT INTO review_replies (tenant_id, external_ref, rating, review_text, draft_body, provider, status) VALUES ($1, 'manual-b', 2, 'Late.', 'We will look into this.', 'stub', 'pending_approval')",
        [b],
      );

      // B cannot update or delete A's rows (they are invisible) and cannot delete its own evidence.
      await expectPg(client, "DELETE FROM review_requests WHERE tenant_id = $1", [b], /permission denied/);
      await expectPg(client, "DELETE FROM claim_packet_exports WHERE tenant_id = $1", [a], /permission denied/);
      await expectPg(client, "UPDATE claim_packet_exports SET photo_count = 0", [], /permission denied/);
      const moved = await client.query("UPDATE workspace_feature_flags SET enabled = true WHERE tenant_id = $1", [a]);
      expect(moved.rowCount).toBe(0);

      // A still has its flag off: B's update did not land.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      const still = await client.query<{ enabled: boolean }>("SELECT enabled FROM workspace_feature_flags");
      expect(still.rows[0]!.enabled).toBe(false);
      const subjects = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM claim_subjects");
      expect(subjects.rows[0]!.n).toBe(1);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }

    const after = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0031%'");
    expect(after).toEqual([]);
    const leaked = await ownerQuery<{ relname: string }>(
      "SELECT relname FROM pg_class WHERE relname = ANY($1::text[])",
      [TABLES],
    );
    expect(leaked).toEqual([]);
  });

  it("has a down migration that drops every new table", () => {
    const down = sqlDown.join(" ");
    for (const table of TABLES) expect(down).toMatch(new RegExp(`DROP TABLE IF EXISTS ${table}`, "i"));
  });
});
