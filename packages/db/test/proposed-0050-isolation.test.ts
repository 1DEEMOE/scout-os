import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

/**
 * Applies proposed 0050–0053 inside one transaction each, checks tenant
 * isolation as app_user, then rolls back. Nothing is committed and
 * schema_migrations is not touched.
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

async function withProposed(file: string, fn: (client: pg.Client, tenantA: string, tenantB: string) => Promise<void>) {
  const before = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '005%'");
  expect(before).toEqual([]);
  const client = new pg.Client({ connectionString: adminUrl() });
  await client.connect();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  try {
    await client.query("BEGIN");
    for (const statement of statements(file)) await client.query(statement);
    await client.query("SET LOCAL ROLE app_user");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
    await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Batch A')", [tenantA]);
    await fn(client, tenantA, tenantB);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }
  const after = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '005%'");
  expect(after).toEqual([]);
}

describe("proposed 0050–0053 (rolled back, never applied)", () => {
  it("isolates receptionist rows and keeps turns append-only", async () => {
    await withProposed("0050_ai_receptionist.sql", async (client, tenantA, tenantB) => {
      const customer = randomUUID();
      const session = randomUUID();
      await client.query(
        "INSERT INTO receptionist_customers (id, tenant_id, name, phone) VALUES ($1, $2, 'Ada', '+15555550123')",
        [customer, tenantA],
      );
      await client.query(
        "INSERT INTO receptionist_sessions (id, tenant_id, customer_id, channel, phone, phase, sandbox) VALUES ($1, $2, $3, 'sms', '+15555550123', 'intake', true)",
        [session, tenantA, customer],
      );
      await client.query(
        "INSERT INTO receptionist_turns (tenant_id, session_id, seq, role, body) VALUES ($1, $2, 1, 'customer', 'hello')",
        [tenantA, session],
      );
      await client.query(
        "INSERT INTO receptionist_slots (tenant_id, starts_at, ends_at, label) VALUES ($1, '2026-12-02T15:00:00Z', '2026-12-02T16:00:00Z', 'Tue 15:00')",
        [tenantA],
      );
      await expectPg(client, "UPDATE receptionist_sessions SET phase = 'flying' WHERE tenant_id = $1", [tenantA], /receptionist_sessions_phase_check/);
      await expectPg(client, "DELETE FROM receptionist_turns WHERE tenant_id = $1", [tenantA], /permission denied/);
      await expectPg(client, "UPDATE receptionist_turns SET body = 'changed' WHERE tenant_id = $1", [tenantA], /permission denied/);

      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantB]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Batch B')", [tenantB]);
      for (const table of ["receptionist_customers", "receptionist_sessions", "receptionist_turns", "receptionist_slots"]) {
        const hidden = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
        expect(hidden.rows[0]!.n).toBe(0);
      }
    });
  });

  it("isolates desk threads and refuses a delivered message", async () => {
    await withProposed("0051_unified_inbox.sql", async (client, tenantA, tenantB) => {
      const thread = randomUUID();
      const customer = randomUUID();
      await client.query(
        "INSERT INTO unified_threads (id, tenant_id, customer_id, last_channel, preview) VALUES ($1, $2, $3, 'sms', 'hello')",
        [thread, tenantA, customer],
      );
      await client.query(
        "INSERT INTO unified_messages (tenant_id, thread_id, channel, direction, body) VALUES ($1, $2, 'email', 'in', 'following up')",
        [tenantA, thread],
      );
      await expectPg(
        client,
        "INSERT INTO unified_messages (tenant_id, thread_id, channel, direction, body, delivery) VALUES ($1, $2, 'sms', 'out', 'sent', 'sent')",
        [tenantA, thread],
        /unified_messages_delivery_check/,
      );
      await expectPg(client, "DELETE FROM unified_messages WHERE tenant_id = $1", [tenantA], /permission denied/);
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantB]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Batch B')", [tenantB]);
      const hidden = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM unified_threads");
      expect(hidden.rows[0]!.n).toBe(0);
    });
  });

  it("isolates crew jobs and rejects a bad sync key", async () => {
    await withProposed("0052_crew_pwa.sql", async (client, tenantA, tenantB) => {
      const job = randomUUID();
      await client.query(
        "INSERT INTO crew_jobs (id, tenant_id, customer_id, title, address, scheduled_for) VALUES ($1, $2, $3, 'Visit', '12 Oak Street', '2026-12-01T15:00:00Z')",
        [job, tenantA, randomUUID()],
      );
      await client.query("INSERT INTO crew_sync_ops (tenant_id, idempotency_key, job_id) VALUES ($1, 'photo-before1', $2)", [tenantA, job]);
      await expectPg(client, "INSERT INTO crew_sync_ops (tenant_id, idempotency_key, job_id) VALUES ($1, 'bad', $2)", [tenantA, job], /crew_sync_ops_idempotency_key_check/);
      await expectPg(client, "DELETE FROM crew_jobs WHERE tenant_id = $1", [tenantA], /permission denied/);
      await expectPg(client, "UPDATE crew_jobs SET status = 'flying' WHERE tenant_id = $1", [tenantA], /crew_jobs_status_check/);
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantB]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Batch B')", [tenantB]);
      const hidden = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM crew_jobs");
      expect(hidden.rows[0]!.n).toBe(0);
    });
  });

  it("isolates scaffold rows and cannot mark a provider connected", async () => {
    await withProposed("0053_integration_scaffold.sql", async (client, tenantA, tenantB) => {
      await client.query("INSERT INTO integration_endpoints (tenant_id, provider) VALUES ($1, 'quickbooks')", [tenantA]);
      await client.query(
        "INSERT INTO integration_sync_log (tenant_id, provider, action, mock) VALUES ($1, 'quickbooks', 'preview', true)",
        [tenantA],
      );
      await client.query(
        "INSERT INTO csv_imports (tenant_id, kind, row_count, digest, created_by) VALUES ($1, 'customers', 1, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'owner')",
        [tenantA],
      );
      await expectPg(
        client,
        "UPDATE integration_endpoints SET state = 'connected' WHERE tenant_id = $1",
        [tenantA],
        /integration_endpoints_state_check/,
      );
      await expectPg(client, "DELETE FROM csv_imports WHERE tenant_id = $1", [tenantA], /permission denied/);
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantB]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Batch B')", [tenantB]);
      const hidden = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM integration_endpoints");
      expect(hidden.rows[0]!.n).toBe(0);
    });
  });

  it("has parseable down migrations", () => {
    const down = ["0050_ai_receptionist.down.sql", "0051_unified_inbox.down.sql", "0052_crew_pwa.down.sql", "0053_integration_scaffold.down.sql"]
      .flatMap((file) => statements(file))
      .join(" ");
    for (const table of ["receptionist_turns", "unified_messages", "crew_jobs", "csv_imports", "integration_endpoints"]) {
      expect(down).toMatch(new RegExp(`DROP TABLE IF EXISTS ${table}`, "i"));
    }
  });
});
