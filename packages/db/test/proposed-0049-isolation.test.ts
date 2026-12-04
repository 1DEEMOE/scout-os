import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";

/**
 * Applies proposed 0049 inside ONE transaction on the test database, checks every constraint, idempotency,
 * the append-only guard, privileges and tenant isolation, then rolls everything back. Nothing is committed
 * and schema_migrations is not touched.
 */
function statements(file: string): string[] {
  // Split on semicolons that end a statement, keeping the plpgsql function body ($$ ... $$) whole.
  const raw = readFileSync(path.resolve(import.meta.dirname, "../proposed", file), "utf8").replace(/--[^\n]*/g, "");
  const out: string[] = [];
  let cur = "", inDollar = false;
  for (const part of raw.split(/(\$\$)/)) {
    if (part === "$$") { inDollar = !inDollar; cur += part; continue; }
    if (inDollar) { cur += part; continue; }
    const pieces = part.split(";");
    pieces.forEach((p, i) => { cur += p; if (i < pieces.length - 1) { if (cur.trim()) out.push(cur.trim()); cur = ""; } });
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function adminUrl(): string {
  if (process.env.DATABASE_URL_ADMIN) return process.env.DATABASE_URL_ADMIN;
  const app = new URL(process.env.DATABASE_URL ?? "postgres://app_user:app_dev_pw@127.0.0.1:5432/wos_test");
  app.username = "postgres"; app.password = "";
  return app.toString();
}
async function expectPg(client: pg.Client, sqlText: string, params: unknown[], pattern: RegExp) {
  await client.query("SAVEPOINT expect_fail");
  const err = await client.query(sqlText, params).then(() => undefined, (e: unknown) => e as { message: string });
  await client.query("ROLLBACK TO SAVEPOINT expect_fail");
  expect(err, "expected the statement to fail").toBeDefined();
  expect(err?.message).toMatch(pattern);
}

describe("proposed 0049 lead_signal_events (rolled back, never applied)", () => {
  const up = statements("0049_lead_signal_events.sql");
  const down = statements("0049_lead_signal_events.down.sql");

  it("enforces constraints, idempotency, append-only, privileges and tenant isolation, then disappears on rollback", async () => {
    const c = new pg.Client({ connectionString: adminUrl() });
    await c.connect();
    try {
      await c.query("BEGIN");
      for (const s of up) await c.query(s);
      const [a, b] = [randomUUID(), randomUUID()];
      for (const t of [a, b]) await c.query("INSERT INTO organizations (id, name) VALUES ($1, $2)", [t, `Org ${t.slice(0, 4)}`]);
      const src = randomUUID();
      await c.query("INSERT INTO intelligence_sources (id, tenant_id, kind, label, usage_rights, created_by) VALUES ($1, $2, 'crm_contacts', 'x', 'own', 'test')", [src, a]);
      const pid = randomUUID();
      await c.query("INSERT INTO prospects (id, tenant_id, source_id, name, dedupe_key, retention_until) VALUES ($1, $2, $3, 'P', 'k1', now() + interval '30 days')", [pid, a, src]);
      const prospect = true;

      const ins = (over: Record<string, unknown> = {}) => {
        const v = { tenant: a, prospect: null, kind: "quote_request", occurred: "now()", ver: "verified", method: "provider_signature", key: randomUUID(), ...over };
        return c.query(
          `INSERT INTO lead_signal_events (tenant_id, prospect_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel)
           VALUES ($1, $2, $3, ${v.occurred as string}, 'twilio_sms', $4, $4, $5, $6, ${v.ver === "verified" ? "now()" : "NULL"}, 'ref', 'A quote request', 'sms') RETURNING id`,
          [v.tenant, v.prospect, v.kind, v.key, v.ver, v.method],
        );
      };

      // valid rows
      const first = (await ins({ key: "idem-1" })).rows[0]!.id as string;
      await ins({ tenant: b, key: "idem-1" }); // same key, other tenant: allowed

      // idempotency is enforced by the database, per tenant
      await expectPg(c, `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'reply', now(), 'twilio_sms', 'SM2', 'idem-1', 'verified', 'provider_signature', now(), 'r', 's', 'sms')`, [a], /duplicate key|idempotency/);

      // constraints
      await expectPg(c, `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'made_up', now(), 'twilio_sms', 'E', 'k-bad-kind', 'verified', 'provider_signature', now(), 'r', 's', 'sms')`, [a], /kind_check/);
      await expectPg(c, `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'reply', now(), 'twilio_sms', 'E', 'k-ver', 'verified', 'provider_signature', NULL, 'r', 's', 'sms')`, [a], /check/);
      await expectPg(c, `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'reply', now(), 'web_form', 'E', 'k-unv', 'unverified', 'provider_signature', 'r', 's', 'web')`, [a], /check/); // unverified must be a form submission
      await expectPg(c, `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'reply', now() + interval '2 hours', 'twilio_sms', 'E', 'k-future', 'verified', 'provider_signature', now(), 'r', 's', 'sms')`, [a], /check/); // future-dated
      await expectPg(c, `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version) VALUES ($1, 'reply', now(), 'twilio_sms', 'E', 'k-hash', 'verified', 'provider_signature', now(), 'r', 's', 'sms', 'not-a-hash', 1)`, [a], /check/);
      await expectPg(c, `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'retraction', now(), 'staff', 'E', 'k-retract', 'verified', 'staff_confirmed', now(), 'r', 's', 'web')`, [a], /check/); // retraction needs a target

      // an old event keeps its original time (replay cannot make it current)
      const old = (await ins({ key: "idem-old", occurred: "now() - interval '40 days'" })).rows[0]!.id as string;
      const t = await c.query("SELECT occurred_at < now() - interval '39 days' AS old FROM lead_signal_events WHERE id = $1", [old]);
      expect(t.rows[0]!.old).toBe(true);

      // superseding (compensating) event
      const sup = await c.query(`INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, supersedes_event_id) VALUES ($1, 'retraction', now(), 'staff', 'E', 'k-retract-ok', 'verified', 'staff_confirmed', now(), 'r', 'Withdrawn by staff', 'web', $2) RETURNING id`, [a, first]);
      expect(sup.rows).toHaveLength(1);
      await expectPg(c, `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, supersedes_event_id) VALUES ($1, 'retraction', now(), 'staff', 'E', 'k-xt', 'verified', 'staff_confirmed', now(), 'r', 's', 'web', $2)`, [a, (await ins({ tenant: b, key: "other" })).rows[0]!.id], /not found in this tenant/); // cannot supersede another tenant's event

      // append-only guard (even for the table owner / superuser path)
      await expectPg(c, "UPDATE lead_signal_events SET evidence_summary = 'rewritten' WHERE id = $1", [first], /append-only/);
      await expectPg(c, "UPDATE lead_signal_events SET verification_status = 'unverified' WHERE id = $1", [first], /append-only/);
      await expectPg(c, "UPDATE lead_signal_events SET occurred_at = now() WHERE id = $1", [old], /append-only/);
      // processing columns may change
      await c.query("UPDATE lead_signal_events SET processing_status = 'processed', processed_at = now(), intelligence_recalculated_at = now() WHERE id = $1", [first]);
      await c.query("UPDATE lead_signal_events SET processing_status = 'failed', processing_error = 'boom' WHERE id = $1", [old]);

      // prospect link: fill once, never re-point
      if (prospect) {
        const u = (await ins({ key: "unmatched" })).rows[0]!.id as string;
        await c.query("UPDATE lead_signal_events SET prospect_id = $1 WHERE id = $2", [pid, u]);
        await expectPg(c, "UPDATE lead_signal_events SET prospect_id = $1 WHERE id = $2", [randomUUID(), u], /append-only|foreign key/);
        // purging the prospect keeps the evidence and clears only the link
        await c.query("DELETE FROM prospects WHERE id = $1", [pid]);
        const kept = await c.query("SELECT prospect_id FROM lead_signal_events WHERE id = $1", [u]);
        expect(kept.rows[0]!.prospect_id).toBeNull();
      }

      // processing state machine
      await expectPg(c, "UPDATE lead_signal_events SET processing_status = 'processed', processed_at = now() WHERE id = $1", [old], /invalid processing transition/); // failed -> processed is illegal
      await c.query("UPDATE lead_signal_events SET processing_status = 'received' WHERE id = $1", [old]); // explicit retry
      await expectPg(c, "UPDATE lead_signal_events SET intelligence_recalculated_at = now() WHERE id = $1", [old], /recalculated|check/); // not processed yet
      await expectPg(c, "UPDATE lead_signal_events SET processing_status = 'received', processed_at = NULL WHERE id = $1", [first], /invalid processing transition|terminal/); // processed is terminal

      // supersession rules
      await expectPg(c, "INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, supersedes_event_id) VALUES ($1, 'retraction', now(), 'staff', 'dup-retract', 'k-retract-2', 'verified', 'staff_confirmed', now(), 'r', 's', 'web', $2)", [a, first], /duplicate key|supersedes_once/); // a target is superseded once
      const retractionId = sup.rows[0]!.id as string;
      await expectPg(c, "INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, supersedes_event_id) VALUES ($1, 'retraction', now(), 'staff', 'rr', 'k-rr', 'verified', 'staff_confirmed', now(), 'r', 's', 'web', $2)", [a, retractionId], /retraction cannot be superseded/);

      // provider identity: the same provider event id cannot be stored twice even with a different idempotency key
      await c.query(`INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'reply', now(), 'twilio_sms', 'SMPROV1', 'prov-a', 'verified', 'provider_signature', now(), 'r', 's', 'sms')`, [a]);
      await expectPg(c, `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'reply', now(), 'twilio_sms', 'SMPROV1', 'prov-b', 'verified', 'provider_signature', now(), 'r', 's', 'sms')`, [a], /duplicate key/);

      // owner cannot truncate; delete only for the owner path
      await expectPg(c, "TRUNCATE lead_signal_events", [], /cannot be truncated/);

      // ---- app_user (request handlers): RLS isolation, cannot self-verify, no DELETE, no evidence UPDATE ----
      await c.query("SET LOCAL ROLE app_user");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      const mine = await c.query("SELECT count(*)::int AS n FROM lead_signal_events");
      expect(mine.rows[0]!.n).toBeGreaterThan(0);
      const others = await c.query("SELECT count(*)::int AS n FROM lead_signal_events WHERE tenant_id = $1", [b]);
      expect(others.rows[0]!.n).toBe(0);
      const plain = "INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'contact_form', now(), 'web_form', 'f1', 'form-1', 'r', 'Form submitted', 'web') RETURNING verification_status, verification_method, verified_at";
      const formRow = await c.query(plain, [a]);
      expect(formRow.rows[0]).toEqual({ verification_status: "unverified", verification_method: "tenant_form_token", verified_at: null }); // defaults, never self-chosen
      await expectPg(c, "INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'quote_request', now(), 'web_form', 'f2', 'form-2', 'verified', 'r', 's', 'web')", [a], /permission denied/);
      await expectPg(c, "INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'quote_request', now(), 'web_form', 'f3', 'form-3', now(), 'r', 's', 'web')", [a], /permission denied/);
      await expectPg(c, "INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_method, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'quote_request', now(), 'web_form', 'f4', 'form-4', 'provider_signature', 'r', 's', 'web')", [a], /permission denied/);
      await expectPg(c, "DELETE FROM lead_signal_events WHERE id = $1", [first], /permission denied/);
      await expectPg(c, "UPDATE lead_signal_events SET evidence_summary = 'x' WHERE id = $1", [first], /permission denied/);
      await expectPg(c, "UPDATE lead_signal_events SET verification_status = 'verified' WHERE id = $1", [formRow.rows[0] ? (await c.query("SELECT id FROM lead_signal_events WHERE idempotency_key = 'form-1'")).rows[0]!.id : first], /permission denied/);
      await expectPg(c, plain.replace("'form-1'", "'cross'").replace("'f1'", "'f9'"), [b], /row-level security/);
      await c.query("RESET ROLE");

      // ---- wos_signal_ingest (trusted path): may write verified rows, still tenant-scoped, still no DELETE ----
      await c.query("SET LOCAL ROLE wos_signal_ingest");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      const trusted = await c.query("INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'quote_request', now(), 'twilio_sms', 'SMTRUST', 'trusted-1', 'verified', 'provider_signature', now(), 'r', 'Signed provider event', 'sms') RETURNING verification_status", [a]);
      expect(trusted.rows[0]!.verification_status).toBe("verified");
      await expectPg(c, "INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'quote_request', now(), 'twilio_sms', 'SMX', 'trusted-x', 'verified', 'provider_signature', now(), 'r', 's', 'sms')", [b], /row-level security/);
      await expectPg(c, "DELETE FROM lead_signal_events WHERE tenant_id = $1", [a], /permission denied/);
      await c.query("RESET ROLE");

      // rollback script removes it (inside the same transaction)
      for (const s of down) await c.query(s);
      const gone = await c.query("SELECT to_regclass('lead_signal_events') AS t");
      expect(gone.rows[0]!.t).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      const after = await c.query("SELECT to_regclass('lead_signal_events') AS t");
      expect(after.rows[0]!.t).toBeNull(); // nothing was ever committed
      await c.end();
    }
  });
});
