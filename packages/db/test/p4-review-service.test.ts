import { randomBytes } from "node:crypto";
import { PgDialect } from "drizzle-orm/pg-core";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { applyDecision, readReviewCases } from "../../core/src/identity/review-service";
import { applyFile, expectPg, withP3Scratch, type P3Env } from "./p3-scratch";

/** The Phase 4 review service against a disposable database through the REAL restricted app_user login (synthetic data only). */
const hex = () => randomBytes(32).toString("hex");
const dialect = new PgDialect();
/** Minimal drizzle-`Tx`-shaped adapter over a pg client so the service's own SQL runs unchanged. */
const asTx = (c: pg.Client) => ({ execute: async (q: Parameters<PgDialect["sqlToQuery"]>[0]) => { const { sql, params } = dialect.sqlToQuery(q); const r = await c.query(sql, params as unknown[]); return { rows: r.rows } as never; } });

async function seed(e: P3Env) {
  expect(await applyFile(e.owner, "0052_identity_resolution.sql")).toBeUndefined();
  await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
  const src = (await e.owner.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES ($1, 'crm_contacts', 's', 'synthetic', 't') RETURNING id", [e.tenantA])).rows[0].id;
  const mk = async (n: string) => (await e.owner.query("INSERT INTO prospects (tenant_id, source_id, name, dedupe_key, retention_until) VALUES ($1, $2, $3, gen_random_uuid()::text, now() + interval '30 days') RETURNING id", [e.tenantA, src, n])).rows[0].id as string;
  for (const [u, role] of [["u_admin", "admin"], ["u_member", "member"]]) {
    await e.owner.query("INSERT INTO users (id, email, name) VALUES ($1, $2, $1) ON CONFLICT DO NOTHING", [u, `${u}@example.test`]);
    await e.owner.query("INSERT INTO organization_members (tenant_id, user_id, role) VALUES ($1, $2, $3)", [e.tenantA, u, role]);
  }
  const [p1, p2] = [await mk("Synthetic One"), await mk("Synthetic Two")];
  const app = await e.login("app", e.tenantA), ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker");
  const h = hex();
  for (const p of [p1, p2]) await app.query("SELECT identity_key_register($1, 'sms', $2, 1::smallint, 'observed', 'crm:row', now() - interval '30 days')", [p, h]);
  const ev = (await ing.query(`INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version)
     VALUES ($1, 'inbound_message', now() - interval '1 minute', 'twilio_sms', 'src', gen_random_uuid()::text, gen_random_uuid()::text, 'verified', 'provider_signature', now(), 'SMx', 'Inbound message received', 'sms', $2, 1) RETURNING id`, [e.tenantA, h])).rows[0].id as string;
  await ing.query("INSERT INTO signal_processing_state (tenant_id, event_id) VALUES ($1, $2)", [e.tenantA, ev]);
  const tok = (await wrk.query("SELECT * FROM signal_processing_claim('w1', 60, 10)")).rows.find((r) => r.event_id === ev).lease_token;
  await wrk.query("SELECT identity_resolve_commit($1,$2,$3,'rules.v1','ambiguous_match',NULL,NULL,'[]'::jsonb,'[]'::jsonb,'multiple_subjects','none',true,NULL,NULL)", [e.tenantA, ev, tok]);
  return { p1, p2, app, ev, h };
}

describe("identity review service", () => {
  it("lists open cases with categorical facts only, then a staff confirmation is labeled staff_confirmed and touches no communication state", async () => {
    await withP3Scratch(async (e) => {
      const { p1, p2, app, ev } = await seed(e);
      const list = await readReviewCases(asTx(app), e.tenantA);
      expect(list.ready).toBe(true); if (!list.ready) return;
      expect(list.cases).toHaveLength(1);
      const c = list.cases[0]!;
      expect(c.reason).toBe("multiple_subjects"); expect(c.event).toMatchObject({ kind: "inbound_message", channel: "sms", providerVerified: true });
      expect(c.candidates.map((x) => x.prospectId).sort()).toEqual([p1, p2].sort());
      expect(c.candidates.every((x) => x.basis === "candidate" && x.relationship === "current")).toBe(true);
      // no invented metric: the shape carries no score/percentage/confidence of any kind
      expect(JSON.stringify(list)).not.toMatch(/confidence|percent|score|probab/i);
      const before = (await e.owner.query("SELECT (SELECT count(*) FROM memory_records) m, (SELECT count(*) FROM suppression_list) s, (SELECT count(*) FROM communication_permissions) p")).rows[0];
      const d = await applyDecision(asTx(app), "u_admin", { caseId: c.id, decision: "confirm", prospectId: p1, reason: "checked the customer file" });
      expect(d.decisionId).toBeTruthy();
      const row = (await e.owner.query("SELECT decision_kind, evidence_class, selected_prospect_id FROM identity_resolution_decisions WHERE id = $1", [d.decisionId])).rows[0];
      expect(row).toMatchObject({ decision_kind: "staff_confirm", evidence_class: "staff_confirmed", selected_prospect_id: p1 });
      expect((await e.owner.query("SELECT prospect_link_basis FROM lead_signal_events WHERE id = $1", [ev])).rows[0].prospect_link_basis).toBe("staff_confirmed");   // never 'verified_contact_match'
      expect((await e.owner.query("SELECT (SELECT count(*) FROM memory_records) m, (SELECT count(*) FROM suppression_list) s, (SELECT count(*) FROM communication_permissions) p")).rows[0]).toEqual(before);
      expect((await readReviewCases(asTx(app), e.tenantA) as { cases: unknown[] }).cases).toHaveLength(0);
    });
  }, 180_000);

  it("validation and authorization: bad ids, short reasons, unknown decisions, non-candidates and non-managers are all refused", async () => {
    await withP3Scratch(async (e) => {
      const { p1, app } = await seed(e);
      const c = ((await readReviewCases(asTx(app), e.tenantA)) as { cases: Array<{ id: string }> }).cases[0]!;
      const bad = (input: unknown, msg: RegExp) => expect(applyDecision(asTx(app), "u_admin", input)).rejects.toThrow(msg);
      await bad({ caseId: "nope", decision: "confirm", prospectId: p1, reason: "checked the file" }, /uuid|invalid/i);
      await bad({ caseId: c.id, decision: "merge", prospectId: p1, reason: "checked the file" }, /invalid/i);
      await bad({ caseId: c.id, decision: "confirm", prospectId: p1, reason: "no" }, /reason/i);
      await bad({ caseId: c.id, decision: "confirm", reason: "checked the file" }, /Choose which customer/);
      await bad({ caseId: c.id, decision: "confirm", prospectId: p1, reason: "checked the file", extra: 1 }, /./);   // strict: unknown keys refused
      await expect(applyDecision(asTx(app), "u_member", { caseId: c.id, decision: "confirm", prospectId: p1, reason: "checked the file" })).rejects.toThrow(/permission/);
      await expect(applyDecision(asTx(app), "ghost", { caseId: c.id, decision: "confirm", prospectId: p1, reason: "checked the file" })).rejects.toThrow(/permission/);
      await expect(applyDecision(asTx(app), "u_admin", { caseId: c.id, decision: "confirm", prospectId: "00000000-0000-4000-8000-000000000999", reason: "checked the file" })).rejects.toThrow(/not available/);
      await applyDecision(asTx(app), "u_admin", { caseId: c.id, decision: "leave_unresolved", reason: "waiting for the customer" });
      expect((await e.owner.query("SELECT count(*)::int n FROM identity_review_cases WHERE status = 'open'")).rows[0].n).toBe(1);   // deferred cases stay visible
      // a contact-confirmed web form is shown as NOT provider-verified
      const ing = await e.login("ingest", e.tenantA);
      const evF = (await ing.query(`INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version)
         VALUES ($1, 'contact_form', now() - interval '1 minute', 'web_form', 'src', gen_random_uuid()::text, gen_random_uuid()::text, 'verified', 'contact_confirmation', now(), 'FRM1', 'Form submitted', 'sms', $2, 1) RETURNING id`, [e.tenantA, hex()])).rows[0].id as string;
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      await e.owner.query("INSERT INTO identity_review_cases (tenant_id, event_id, candidate_ids, reason_code) VALUES ($1, $2, $3::uuid[], 'needs_review')", [e.tenantA, evF, [p1]]);
      const list = (await readReviewCases(asTx(app), e.tenantA)) as { cases: Array<{ event: { id: string; providerVerified: boolean } }> };
      expect(list.cases.find((x) => x.event.id === evF)!.event.providerVerified).toBe(false);
    });
  }, 180_000);

  it("another tenant sees nothing, and without the proposed tables the service reports not-ready instead of failing", async () => {
    await withP3Scratch(async (e) => {
      await seed(e);
      const other = await e.login("app", e.tenantB);
      expect(await readReviewCases(asTx(other), e.tenantB)).toEqual({ ready: true, cases: [] });
      await applyFile(e.owner, "0052_identity_resolution.down.sql");
      expect(await readReviewCases(asTx(await e.login("app", e.tenantA)), e.tenantA)).toEqual({ ready: false });
      await expect(applyDecision(asTx(await e.login("app", e.tenantA)), "u_admin", { caseId: "00000000-0000-4000-8000-000000000001", decision: "leave_unresolved", reason: "just checking" })).rejects.toThrow(/not enabled/);
      void expectPg;
    });
  }, 180_000);
});
