import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildFormSignalRow, loadContactKeyring, recordFormSignalTx } from "../../core/src/index";
import { expectPg, withP3Scratch } from "./p3-scratch";

const ring = () => loadContactKeyring({ WOS_SIGNAL_KEYRING_CONTACT: JSON.stringify({ active: 1, keys: { "1": randomBytes(32).toString("base64") } }) });
const q = (c: import("pg").Client) => ({ raw: { query: (s: string, p?: unknown[]) => c.query(s, p) } });

describe("website-form signal events (disposable PostgreSQL, real app_user, synthetic data)", () => {
  it("records an UNVERIFIED event with server-receipt provenance and a pending processing row; never fresh intent", async () => {
    await withP3Scratch(async (e) => {
      const app = await e.login("app", e.tenantA);
      const { row } = buildFormSignalRow({ tenantId: e.tenantA, formId: randomUUID(), email: "Pat@Example.TEST", clientClaims: { name: "Pat", message: "Quote please" }, keyring: ring() });
      await app.query("BEGIN");
      const id = await recordFormSignalTx(q(app), row);
      await app.query("COMMIT");
      const r = (await app.query("SELECT e.verification_status, e.verification_method, e.kind, e.source_system, p.provenance, p.fresh_intent_eligible, s.status FROM lead_signal_events e JOIN signal_event_provenance p ON p.event_id = e.id JOIN signal_processing_state s ON s.event_id = e.id WHERE e.id = $1", [id])).rows[0];
      expect(r).toMatchObject({ verification_status: "unverified", verification_method: "tenant_form_token", kind: "contact_form", source_system: "web_form", provenance: "server_receipt", fresh_intent_eligible: false, status: "pending" });
      expect(JSON.stringify((await e.owner.query("SELECT * FROM lead_signal_events")).rows)).not.toMatch(/example\.test|Quote please/i);   // no raw contact or message stored
      // registering twice is idempotent
      await app.query("SELECT signal_register_form_event($1)", [id]);
    });
  }, 120_000);

  it("rejects every client-supplied trust claim; the row carries no verification columns", () => {
    for (const k of ["verified", "verification_status", "tenant_id", "occurred_at", "intent_score", "source", "consent", "hot"]) {
      expect(() => buildFormSignalRow({ tenantId: randomUUID(), formId: randomUUID(), email: "a@example.test", clientClaims: { [k]: "x" }, keyring: ring() }), k).toThrow(/only the server may set/);
    }
    const { row } = buildFormSignalRow({ tenantId: randomUUID(), formId: randomUUID(), email: "a@example.test", clientClaims: {}, keyring: ring() });
    for (const c of ["verification_status", "verification_method", "verified_at"]) expect(Object.keys(row)).not.toContain(c);
  });

  it("app_user cannot forge verified rows or register events it does not own; fails closed without key material", async () => {
    await withP3Scratch(async (e) => {
      const app = await e.login("app", e.tenantA), ing = await e.login("ingest", e.tenantA);
      const { row } = buildFormSignalRow({ tenantId: e.tenantA, formId: randomUUID(), email: "a@example.test", clientClaims: {}, keyring: ring() });
      await expectPg(app, "INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'quote_request', now(), 'twilio_sms', 'x', $2, $2, 'verified', 'provider_signature', now(), 'SMx', 'Inbound', 'sms')", [e.tenantA, randomUUID()], /permission denied|row-level security/);
      // a provider (verified) event cannot be registered through the form function
      const prov = (await ing.query("INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'inbound_message', now(), 'twilio_sms', 'src', $2, $2, 'verified', 'provider_signature', now(), 'SMx', 'Inbound SMS received', 'sms') RETURNING id", [e.tenantA, randomUUID()])).rows[0].id;
      await expectPg(app, "SELECT signal_register_form_event($1)", [prov], /not an unverified form event/);
      // each guard in the function is independently necessary: a VERIFIED event from a form source (contact_confirmation) is refused on status alone
      const verifiedForm = (await ing.query("INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'contact_form', now(), 'web_form', 'src', $2, $2, 'verified', 'contact_confirmation', now(), 'cc1', 'Confirmed contact', 'email') RETURNING id", [e.tenantA, randomUUID()])).rows[0].id;
      await expectPg(app, "SELECT signal_register_form_event($1)", [verifiedForm], /not an unverified form event/);
      // and the source guard is redundant ONLY because 0049 forbids an unverified event from any non-form source (documented equivalent mutant Q12)
      await expectPg(ing, "INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'inbound_message', now(), 'twilio_sms', 'src', $2, $2, 'unverified', 'tenant_form_token', 'SMy', 'Inbound SMS received', 'sms')", [e.tenantA, randomUUID()], /check/);
      // another tenant's form event cannot be registered by tenant B
      await app.query("BEGIN"); const id = await recordFormSignalTx(q(app), row); await app.query("COMMIT");
      const appB = await e.login("app", e.tenantB);
      await expectPg(appB, "SELECT signal_register_form_event($1)", [id], /not an unverified form event/);
      await expectPg(await e.login("noaccess"), "SELECT signal_register_form_event($1)", [id], /permission denied/);
      expect(() => loadContactKeyring({})).toThrow(/not configured/);
    });
  }, 120_000);
});

import { signalOpsSnapshot } from "../../core/src/index";
describe("operational snapshot (real state, tenant-scoped, stable codes only)", () => {
  it("reports real queue/counter/reconciliation state for one tenant and says so when the schema is absent", async () => {
    await withP3Scratch(async (e) => {
      const app = await e.login("app", e.tenantA), ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker"), rec = await e.login("recon");
      const none = await signalOpsSnapshot(app, async () => null);
      expect(none).toMatchObject({ available: true, source: "database", ingest: {}, queue: { pending: 0, parked: 0, oldestPendingSeconds: null }, reconciliation: { lastCompleteWindowEnd: null, lagSeconds: null }, dispatchHold: null });
      for (let i = 0; i < 2; i++) {
        const ev = (await ing.query("INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'inbound_message', now(), 'twilio_sms', 'src', $2, $2, 'verified', 'provider_signature', now(), 'SMx', 'Inbound SMS received', 'sms') RETURNING id", [e.tenantA, randomUUID()])).rows[0].id;
        await ing.query("INSERT INTO signal_processing_state (tenant_id, event_id) VALUES ($1, $2)", [e.tenantA, ev]);
        await ing.query("SELECT signal_count($1, 'twilio_sms', 'accepted')", [e.tenantA]);
      }
      await ing.query("SELECT signal_count($1, 'twilio_sms', 'duplicate')", [e.tenantA]);
      await ing.query("SELECT signal_count(NULL, 'twilio_sms', 'signature_invalid')");
      const w = (await wrk.query("SELECT * FROM signal_processing_claim('w', 60, 1)")).rows[0];
      await wrk.query("SELECT signal_processing_finish($1, $2, $3, 'parked', 'permanent_failure', 0)", [w.tenant_id, w.event_id, w.lease_token]);
      await rec.query("SELECT signal_reconciliation_record($1, 'twilio_sms', 'src', $2, $3, 0, 0, 0, 0, $4, 'c')", [e.tenantA, new Date(Date.now() - 3 * 3_600_000), new Date(Date.now() - 3_600_000), "a".repeat(64)]);
      const s = await signalOpsSnapshot(app, async () => "db:stop_unproven");
      expect(s.ingest).toEqual({ accepted: 2, duplicate: 1 });                      // the unattributed signature_invalid count is NOT visible to the tenant
      expect(s.queue).toMatchObject({ pending: 1, parked: 1 });
      expect(s.parkedReasons).toEqual({ permanent_failure: 1 });
      expect(s.reconciliation.lagSeconds).toBeGreaterThanOrEqual(3_600); expect(s.dispatchHold).toBe("db:stop_unproven");
      expect(JSON.stringify(s)).not.toMatch(/@|\+1\d{10}|SM[0-9a-f]{8}/);        // no contact values or provider ids
      expect(await signalOpsSnapshot(await e.login("app", e.tenantB), async () => null)).toMatchObject({ ingest: {}, queue: { pending: 0, parked: 0 } });
    });
    await withP3Scratch(async (e) => {
      const app = await e.login("app", e.tenantA);
      expect(await signalOpsSnapshot(app, async () => null)).toMatchObject({ available: false, source: "database", ingest: {} });
    }, { applyUp: false });
  }, 120_000);
});
