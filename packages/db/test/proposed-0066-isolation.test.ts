import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

/**
 * Applies proposed 0066 inside one transaction on the test database, checks
 * the CHECKs (which mirror the app's validation), the idempotency UNIQUE on
 * (tenant, channel, client message id), and tenant isolation as app_user,
 * then rolls the transaction back. Nothing is committed and schema_migrations
 * is not touched.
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

const IP_HASH = createHash("sha256").update("203.0.113.7").digest("hex");
const CHANNEL = randomUUID();
const CONTACT = randomUUID();
const TASK = randomUUID();

const INSERT_MSG = `INSERT INTO chat_widget_messages
  (tenant_id, channel_id, contact_id, client_message_id, body, ip_hash)
  VALUES ($1, $2, $3, $4, 'Do you service Creve Coeur?', $5)`;

const INSERT_DRAFT = `INSERT INTO receptionist_drafts
  (tenant_id, task_id, body, provider, created_by)
  VALUES ($1, $2, 'Hi, thanks for messaging us — a person will reply shortly.', 'mock', 'user-a')`;

describe("proposed 0066 chat widget + receptionist (rolled back, never applied)", () => {
  const sqlUp = statements("0066_chat_receptionist.sql");
  const sqlDown = statements("0066_chat_receptionist.down.sql");

  it("constrains widget messages and drafts like the app, isolates tenants, then disappears on rollback", async () => {
    const before = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0066%'");
    expect(before).toEqual([]);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    const a = randomUUID();
    const b = randomUUID();
    try {
      await client.query("BEGIN");
      for (const statement of sqlUp) await client.query(statement);

      const forced = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
         WHERE relname IN ('chat_widget_configs', 'chat_widget_messages', 'receptionist_drafts') ORDER BY relname`,
      );
      expect(forced.rows).toEqual([
        { relname: "chat_widget_configs", relrowsecurity: true, relforcerowsecurity: true },
        { relname: "chat_widget_messages", relrowsecurity: true, relforcerowsecurity: true },
        { relname: "receptionist_drafts", relrowsecurity: true, relforcerowsecurity: true },
      ]);

      await client.query("SET LOCAL ROLE app_user");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Chat A')", [a]);

      // The config defaults to off — the widget is hidden until a manager enables it.
      await client.query("INSERT INTO chat_widget_configs (tenant_id, updated_by) VALUES ($1, 'user-a')", [a]);
      const cfg = await client.query<{ enabled: boolean }>("SELECT enabled FROM chat_widget_configs WHERE tenant_id = $1", [a]);
      expect(cfg.rows[0]!.enabled).toBe(false);

      await client.query(INSERT_MSG, [a, CHANNEL, CONTACT, "client-msg-0001", IP_HASH]);
      await client.query(INSERT_DRAFT, [a, TASK]);

      // The CHECKs mirror the app's validation.
      await expectPg(client, INSERT_MSG, [a, CHANNEL, CONTACT, "short", IP_HASH], /chat_widget_messages_client_message_id_check/);
      await expectPg(client, INSERT_MSG, [a, CHANNEL, CONTACT, "has spaces in it!!", IP_HASH], /chat_widget_messages_client_message_id_check/);
      await expectPg(
        client,
        `INSERT INTO chat_widget_messages (tenant_id, channel_id, contact_id, client_message_id, body, ip_hash) VALUES ($1, $2, $3, 'client-msg-0002', '', $4)`,
        [a, CHANNEL, CONTACT, IP_HASH],
        /chat_widget_messages_body_check/,
      );
      await expectPg(client, INSERT_MSG, [a, CHANNEL, CONTACT, "client-msg-0003", "not-a-hash"], /chat_widget_messages_ip_hash_check/);
      await expectPg(
        client,
        `INSERT INTO receptionist_drafts (tenant_id, task_id, body, provider, status, created_by) VALUES ($1, $2, 'x', 'mock', 'sent', 'user-a')`,
        [a, randomUUID()],
        /receptionist_drafts_status_check/,
      );

      // Idempotency in the database: the same client message id files once.
      await expectPg(client, INSERT_MSG, [a, CHANNEL, CONTACT, "client-msg-0001", IP_HASH], /duplicate key/);
      // One draft per conversation.
      await expectPg(client, INSERT_DRAFT, [a, TASK], /duplicate key/);

      // Tenant B cannot see A's messages or drafts.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [b]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Chat B')", [b]);
      const hidden = await client.query<{ msgs: number; drafts: number }>(
        `SELECT (SELECT count(*)::int FROM chat_widget_messages) AS msgs, (SELECT count(*)::int FROM receptionist_drafts) AS drafts`,
      );
      expect(hidden.rows[0]).toEqual({ msgs: 0, drafts: 0 });
      // B may reuse the same client message id on its own channel.
      await client.query(INSERT_MSG, [b, randomUUID(), randomUUID(), "client-msg-0001", IP_HASH]);

      // app_user has no DELETE on the message record: a customer's words stay.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await expectPg(client, "DELETE FROM chat_widget_messages WHERE tenant_id = $1", [a], /permission denied/);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }

    const after = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0066%'");
    expect(after).toEqual([]);
  });

  it("has a parseable down migration that drops all three tables", () => {
    const joined = sqlDown.join(" ");
    expect(joined).toMatch(/DROP TABLE IF EXISTS receptionist_drafts/i);
    expect(joined).toMatch(/DROP TABLE IF EXISTS chat_widget_messages/i);
    expect(joined).toMatch(/DROP TABLE IF EXISTS chat_widget_configs/i);
  });
});
