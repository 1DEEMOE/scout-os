import { beginScratchRun, labelScratchDb } from "./scratch-safety";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { statements } from "./proposed-sql";
import {
  buildFormEvent, buildVerifiedEvent, EVENT_KINDS, Keyring, normalizeEmail, normalizePhone, resolveOccurrence, SecretKey, SOURCE_SYSTEMS, signWebhook, toInsertRow, validateContract,
  VERIFICATION_METHODS, verifySignedWebhook, type SignalEvent,
} from "../../core/src/signals/verification";

/**
 * Phase 1 contract parity against the REAL accepted 0049 in a disposable database (never a real database):
 *  (1) the full cross product source x kind x verification x status is accepted/refused by the Phase 1 contract exactly as
 *      the 0049 CHECK constraints accept/refuse it, and
 *  (2) rows produced by the Phase 1 builders insert successfully under the real roles' column grants and policies.
 */
function adminUrl(db: string): string {
  const base = new URL(process.env.DATABASE_URL_ADMIN ?? "postgres://postgres@127.0.0.1:5432/postgres");
  base.pathname = `/${db}`;
  return base.toString();
}
const fake = (n: number) => SecretKey.fromBytes(Buffer.alloc(32, n));

describe("Phase 1 event contract vs accepted 0049 (disposable database)", () => {
  it("agrees with every CHECK combination and inserts builder output under the real grants", async () => {
    const dbName = `wos_scratch_0049_${randomUUID().slice(0, 8)}`;
    const root = new pg.Client({ connectionString: adminUrl("postgres") });
    await root.connect();
    await beginScratchRun(root, adminUrl("postgres"), dbName);
    const clients: pg.Client[] = [];
    try {
      let created = false;
      for (let i = 0; i < 10 && !created; i++) {
        try { await root.query(`CREATE DATABASE ${dbName} TEMPLATE wos_test`); created = true; await labelScratchDb(root, dbName); }
        catch (e) { if (!/being accessed by other users/.test((e as Error).message)) throw e; await new Promise((r) => setTimeout(r, 500)); }
      }
      expect(created).toBe(true);
      const open = async (role: string | null, tenant: string) => {
        const c = new pg.Client({ connectionString: adminUrl(dbName) });
        await c.connect(); clients.push(c);
        if (role) await c.query(`SET ROLE ${role}`);
        await c.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]);
        return c;
      };
      const tenant = randomUUID();
      const admin = await open(null, tenant);
      for (const s of statements("0049_lead_signal_events.sql")) await admin.query(s);
      await admin.query("INSERT INTO organizations (id, name) VALUES ($1, 'Scratch')", [tenant]);

      // (1) full cross product via the superuser (CHECK constraints only; every attempt is rolled back)
      const base = (await admin.query(
        `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel)
         VALUES ($1, 'quote_request', now(), 'twilio_sms', 'base', 'base', 'base', 'verified', 'provider_signature', now(), 'r', 's', 'sms') RETURNING id`, [tenant])).rows[0].id as string;
      let n = 0, accepted = 0;
      const mismatches: string[] = [];
      await admin.query("BEGIN");
      for (const source of SOURCE_SYSTEMS) for (const kind of EVENT_KINDS) for (const method of VERIFICATION_METHODS) for (const status of ["verified", "unverified"] as const) {
        n++;
        let lib = true;
        try { validateContract(source, kind, status, method); } catch { lib = false; }
        await admin.query("SAVEPOINT x");
        const supersedes = kind === "retraction" ? base : null;
        const db = await admin.query(
          `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, supersedes_event_id)
           VALUES ($1, $2, now(), $3, 'ref-1', $4, $4, $5, $6, ${status === "verified" ? "now()" : "NULL"}, 'r', 's', 'web', $7) RETURNING id`, [tenant, kind, source, `p${n}`, status, method, supersedes]).then(() => true, () => false);
        await admin.query("ROLLBACK TO SAVEPOINT x");
        if (db) accepted++;
        if (db !== lib) mismatches.push(`${source}/${kind}/${status}/${method}: library=${lib} database=${db}`);
      }
      await admin.query("ROLLBACK");
      expect(n).toBe(SOURCE_SYSTEMS.length * EVENT_KINDS.length * VERIFICATION_METHODS.length * 2);
      expect(accepted).toBeGreaterThan(30); // not vacuous
      expect(mismatches).toEqual([]);

      // (2) builder output under the real roles
      const ring = new Keyring({ 1: fake(1) }, 1);
      const received = new Date();
      const live = resolveOccurrence({ mode: "live", receivedAt: received, intentCapable: true });
      const ingest = await open("wos_signal_ingest", tenant);
      const web = await open("app_user", tenant);
      const insertRow = async (c: pg.Client, row: Record<string, unknown>) => {
        const cols = Object.keys(row);
        const q = `INSERT INTO lead_signal_events (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`;
        return c.query(q, cols.map((k) => (k === "consent_context" ? JSON.stringify(row[k]) : row[k])));
      };
      const events: [SignalEvent, "ingest" | "app_user"][] = [];
      let k = 0;
      for (const kind of ["contact_form", "quote_request", "estimate_request", "appointment_request"] as const) {
        events.push([buildFormEvent({ tenantId: tenant, sourceSystem: "web_form", sourceRef: "form-1", kind, submissionId: `s${k++}`, occurrence: live, contact: { channel: "email", contact: normalizeEmail(`p${k}@example.com`) }, keyring: ring, consentContext: { scope: "respond_to_request", basis: "form_checkbox" } }), "app_user"]);
      }
      events.push([buildFormEvent({ tenantId: tenant, sourceSystem: "front_desk", sourceRef: "", kind: "quote_request", submissionId: "fd1", occurrence: live }), "ingest"]);
      const endpoint = { id: "crm-main", path: "/hooks/crm", secrets: [fake(7)] };
      const ts = String(Math.floor(received.getTime() / 1000)), body = "{}";
      const proof = verifySignedWebhook({ endpoint, method: "POST", rawBody: body, signatureHeader: signWebhook(endpoint, endpoint.secrets[0]!, "POST", ts, body), timestampHeader: ts, now: received });
      for (const kind of ["contact_form", "quote_request", "inbound_call", "missed_call", "inbound_message", "reply"] as const) {
        events.push([buildVerifiedEvent({ tenantId: tenant, sourceSystem: "signed_webhook", sourceRef: "crm-main", kind, externalEventId: `w-${kind}`, proof, occurrence: live, evidenceRef: `w-${kind}`, contact: { channel: "sms", contact: normalizePhone("+14155552671") }, keyring: ring }), "ingest"]);
      }
      for (const [e, as] of events) {
        const row = toInsertRow(e, as);
        const r = await insertRow(as === "app_user" ? web : ingest, row);
        expect(r.rowCount, `${e.sourceSystem}/${e.kind}`).toBe(1);
      }
      // The stored row echoes what the library said: verification and contact key.
      const stored = (await ingest.query("SELECT kind, verification_status, verification_method, contact_key_version, length(contact_key_hmac) AS l FROM lead_signal_events WHERE external_event_id = 'w-reply'")).rows[0];
      expect(stored).toMatchObject({ verification_status: "verified", verification_method: "signed_webhook", contact_key_version: 1, l: 64 });
      // app_user cannot set verification columns even if a caller tried: the grant, not the library, is the boundary.
      await web.query("BEGIN");
      await web.query("SAVEPOINT g");
      const denied = await insertRow(web, { ...toInsertRow(events[0]![0], "ingest") }).then(() => "inserted", (e: Error) => e.message);
      await web.query("ROLLBACK");
      expect(denied).toMatch(/permission denied/);
    } finally {
      for (const c of clients) await c.end().catch(() => {});
      await root.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch(() => {});
      await root.end();
    }
  }, 120_000);
});
