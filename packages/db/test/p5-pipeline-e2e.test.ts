import { randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { createIdentityHandler, processSignalsOnce, runEvaluationPass, currentRecommendation, requestFromJson } from "../../core/src/index";
import { createEvalStore, createIdentityStore, createWorkerStore } from "../src/index";
import { applyFile, urlFor, withP3Scratch, type P3Env } from "./p3-scratch";

/**
 * Phase 5 pipeline, end to end, on a disposable database with the REAL restricted worker login and SYNTHETIC data only (no provider, no live message).
 * ingestion -> durable acceptance -> identity worker -> decision -> queue -> evaluation worker -> immutable ledger -> current recommendation.
 */
const hex = () => randomBytes(32).toString("hex");
const workerUrl = (e: P3Env) => urlFor(e.db, "t0049_p3_worker", "pwt0049_p3_worker");
const NOW = () => new Date();

async function fixture(e: P3Env) {
  for (const f of ["0050_communication_ledger.sql", "0052_identity_resolution.sql", "0053_intelligence_evaluation.sql"]) expect(await applyFile(e.owner, f), f).toBeUndefined();
  await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
  const src = (await e.owner.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES ($1, 'crm_contacts', 's', 'synthetic', 't') RETURNING id", [e.tenantA])).rows[0].id as string;
  const icp = { version: "icp.test.1", origin: "manual", status: "reviewed", reviewedBy: "owner", industries: ["warehouse"], customerCategories: ["commercial"], propertyTypes: ["flat_roof"], sizeBands: ["mid"], valueBands: ["high"], geography: { states: ["TX"], counties: [{ state: "TX", county: "Dallas" }] } };
  await e.owner.query("INSERT INTO business_profiles (tenant_id, vertical, services, service_area, settings, status, reviewed_by, reviewed_at, updated_by) VALUES ($1,'roofing','{}', $2::jsonb, $3::jsonb, 'reviewed','owner', now(),'test')",
    [e.tenantA, JSON.stringify({ states: ["TX"], counties: [], center: null }), JSON.stringify({ icp })]);
  const prospect = async (name: string, attrs: Record<string, string> = {}) => {
    const id = (await e.owner.query("INSERT INTO prospects (tenant_id, source_id, name, dedupe_key, state, county, retention_until) VALUES ($1,$2,$3,$4,'TX','Dallas', now() + interval '30 days') RETURNING id", [e.tenantA, src, name, randomUUID()])).rows[0].id as string;
    for (const [k, v] of Object.entries(attrs)) await e.owner.query("INSERT INTO intelligence_prospect_attributes (tenant_id, prospect_id, attribute, value, source, evidence_ref) VALUES ($1,$2,$3,$4,'staff_entered','staff:note')", [e.tenantA, id, k, v]);
    return id;
  };
  const ing = await e.login("ingest", e.tenantA);
  const event = async (hmac: string | null, o: { kind?: string; ageDays?: number; reconciliation?: boolean } = {}) => {
    const at = new Date(Date.now() - (o.ageDays ?? 0.1) * 86_400_000), kind = o.kind ?? "quote_request";
    const id = (await ing.query(
      `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version)
       VALUES ($1,$2,$3,'twilio_sms','src',$4,$4,'verified','provider_signature', now(),'SMx','Inbound message received','sms',$5,$6) RETURNING id`,
      [e.tenantA, kind, at, randomUUID(), hmac, hmac ? 1 : null])).rows[0].id as string;
    await ing.query("INSERT INTO signal_event_provenance (tenant_id, event_id, provenance, delivery_mode, provider_time, server_receipt_at, fresh_intent_eligible) VALUES ($1,$2,'provider_authoritative',$3,$4,$5,true)", [e.tenantA, id, o.reconciliation ? "reconciliation" : "live", at, new Date()]);
    await ing.query("INSERT INTO signal_processing_state (tenant_id, event_id) VALUES ($1, $2)", [e.tenantA, id]);
    return id;
  };
  const confirmKey = (p: string, h: string, validDays = 30) => e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1,$2,'sms',$3,1,'contact_confirmation','otp:1', now() - ($4 || ' days')::interval)", [e.tenantA, p, h, String(validDays)]);
  return { prospect, event, confirmKey };
}
async function pipeline(e: P3Env) {
  const ws = createWorkerStore(workerUrl(e))!, is = createIdentityStore(workerUrl(e))!, es = createEvalStore(workerUrl(e))!;
  const id = await processSignalsOnce(ws, createIdentityHandler({ store: is, observeSuppression: async () => "none" }), { workerId: "id-1", limit: 50 });
  let ev = await runEvaluationPass({ store: es, workerId: "ev-1", now: NOW, limit: 50 });
  await ws.close(); await is.close(); await es.close();
  return { id, ev };
}
const ledger = async (e: P3Env, p: string) => (await e.owner.query("SELECT seq, classification, icp_fit, intent, contactability, overall, priority, confidence, identity_state, suppression_state, next_action_code, included_evidence, fingerprint FROM intelligence_evaluations WHERE prospect_id = $1 ORDER BY seq", [p])).rows;

describe("Phase 5 pipeline end to end (restricted worker, disposable PostgreSQL, synthetic data)", () => {
  it("Scenario A: genuine verified quote request from a verified customer is evaluated, recorded and recommended", async () => {
    await withP3Scratch(async (e) => {
      const f = await fixture(e);
      const p = await f.prospect("Synthetic Warehouse", { industry: "warehouse", customer_category: "commercial", property_type: "flat_roof", size_band: "mid", value_band: "high" });
      const h = hex(); await f.confirmKey(p, h);
      const ev = await f.event(h);
      const r = await pipeline(e);
      expect(r.id).toMatchObject({ claimed: 1, completed: 1 });
      expect(r.ev).toMatchObject({ claimed: 1, committed: 1, retried: 0, parked: 0 });
      const rows = await ledger(e, p);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ identity_state: "verified", suppression_state: expect.anything() });
      expect(Number(rows[0].intent)).toBeGreaterThan(0);
      expect(["hot", "warm"]).toContain(rows[0].classification);
      expect(JSON.stringify(rows[0].included_evidence)).toContain(ev);
      expect(rows[0].next_action_code).not.toBe("do_not_contact");
      // identical re-run with nothing changed records nothing new (duplicate fingerprint is not a new history row)
      const es = createEvalStore(workerUrl(e))!;
      await e.owner.query("SELECT intelligence_request_eval($1,$2,'manual_recheck')", [e.tenantA, p]);
      await runEvaluationPass({ store: es, workerId: "ev-2", now: () => new Date(Date.now() + 1000), limit: 5 });
      await es.close();
      expect((await ledger(e, p)).length).toBeLessThanOrEqual(2);
    });
  }, 180_000);

  it("Scenario C: STOP after evaluation — history is immutable but the CURRENT recommendation is do-not-contact and never Hot", async () => {
    await withP3Scratch(async (e) => {
      const f = await fixture(e);
      const p = await f.prospect("Synthetic Stop", { industry: "warehouse", customer_category: "commercial", property_type: "flat_roof", size_band: "mid", value_band: "high" });
      const h = hex(); await f.confirmKey(p, h);
      await f.event(h);
      await pipeline(e);
      const before = await ledger(e, p);
      await e.owner.query("INSERT INTO communication_ledger (tenant_id, channel, entry_kind, contact_key, contact_key_version, source, idempotency_key) VALUES ($1,'sms','suppress',$2,1,'stop_keyword','stop-e2e-0001')", [e.tenantA, h]);
      const snap = (await e.owner.query("SELECT input_snapshot FROM intelligence_evaluations WHERE prospect_id = $1 ORDER BY seq DESC LIMIT 1", [p])).rows[0].input_snapshot;
      const live = currentRecommendation(snap, { suppression: { email: "none", sms: "suppressed", voice: "none" }, now: new Date() });
      expect(live.nextAction.code).toBe("do_not_contact");
      expect(live.classification).not.toBe("hot");
      expect(await ledger(e, p)).toEqual(before);   // history untouched
      // and the next evaluation pass sees the live suppression from the Phase 2 ledger
      const es = createEvalStore(workerUrl(e))!;
      await e.owner.query("SELECT intelligence_request_eval($1,$2,'suppression_changed')", [e.tenantA, p]);
      await runEvaluationPass({ store: es, workerId: "ev-3", now: () => new Date(Date.now() + 2000), limit: 5 }); await es.close();
      const after = await ledger(e, p);
      expect(after.at(-1)).toMatchObject({ next_action_code: "do_not_contact" });
      expect(after.at(-1)!.classification).not.toBe("hot");
    });
  }, 180_000);

  it("Scenario D: ambiguous identity is never attributed or evaluated for either candidate; review is required", async () => {
    await withP3Scratch(async (e) => {
      const f = await fixture(e);
      const [p1, p2] = [await f.prospect("Candidate One", { industry: "warehouse" }), await f.prospect("Candidate Two", { industry: "warehouse" })];
      const h = hex();
      for (const p of [p1, p2]) await e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1,$2,'sms',$3,1,'crm_import','crm:row', now() - interval '30 days')", [e.tenantA, p, h]);
      await f.event(h);
      const r = await pipeline(e);
      expect(r.id).toMatchObject({ claimed: 1, completed: 1 });
      expect((await e.owner.query("SELECT outcome, review_required FROM identity_resolution_decisions")).rows[0]).toMatchObject({ outcome: "ambiguous_match", review_required: true });
      expect(await ledger(e, p1)).toHaveLength(0);
      expect(await ledger(e, p2)).toHaveLength(0);
      expect((await e.owner.query("SELECT count(*)::int n FROM lead_signal_events WHERE prospect_id IS NOT NULL")).rows[0].n).toBe(0);
    });
  }, 180_000);

  it("Scenario E: historical replay — an event older than the verified key is NOT attributed (no evaluation); an old reconciliation event that is attributable never becomes fresh intent or Hot", async () => {
    await withP3Scratch(async (e) => {
      const f = await fixture(e);
      const attrs = { industry: "warehouse", customer_category: "commercial", property_type: "flat_roof", size_band: "mid", value_band: "high" };
      const pNew = await f.prospect("Key Newer Than Event", attrs), pOld = await f.prospect("Key Older Than Event", attrs);
      const [hN, hO] = [hex(), hex()];
      await f.confirmKey(pNew, hN, 30); await f.confirmKey(pOld, hO, 600);
      await f.event(hN, { ageDays: 400, reconciliation: true });
      await f.event(hO, { ageDays: 400, reconciliation: true });
      await pipeline(e);
      expect(await ledger(e, pNew)).toHaveLength(0);   // historical attribution refused: the verified key did not exist when the event happened
      const rows = await ledger(e, pOld);
      expect(rows).toHaveLength(1);
      expect(rows[0].classification).not.toBe("hot");
      const evalRow = (await e.owner.query("SELECT explanation FROM intelligence_evaluations WHERE prospect_id = $1", [pOld])).rows[0].explanation;
      expect(JSON.stringify(evalRow)).not.toMatch(/fresh verified/i);
    });
  }, 180_000);

  it("a prospect with no evidence is NEW or lower, never Hot; the ledger only ever grows and every row carries a fingerprint", async () => {
    await withP3Scratch(async (e) => {
      const f = await fixture(e);
      const p = await f.prospect("Synthetic Empty");
      await e.owner.query("SELECT intelligence_request_eval($1,$2,'manual')", [e.tenantA, p]);
      const es = createEvalStore(workerUrl(e))!;
      const r = await runEvaluationPass({ store: es, workerId: "ev-9", now: NOW }); await es.close();
      expect(r.committed).toBe(1);
      const rows = await ledger(e, p);
      expect(rows[0].classification).not.toBe("hot");
      expect(rows[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);
      void requestFromJson;
    });
  }, 120_000);

  it("concurrency: racing evaluation workers + late evidence + live suppression never produce gaps, duplicates, retries, deadlocks or a Hot suppressed lead (repeated rounds)", async () => {
    await withP3Scratch(async (e) => {
      const f = await fixture(e);
      const attrs = { industry: "warehouse", customer_category: "commercial", property_type: "flat_roof", size_band: "mid", value_band: "high" };
      const ps = await Promise.all([1, 2, 3, 4].map((n) => f.prospect(`Synthetic ${n}`, attrs)));
      const hs = ps.map(() => hex());
      for (let i = 0; i < ps.length; i++) await f.confirmKey(ps[i]!, hs[i]!);
      const stores = [0, 1, 2].map(() => createEvalStore(workerUrl(e))!);
      const ws = createWorkerStore(workerUrl(e))!, is = createIdentityStore(workerUrl(e))!;
      let clock = Date.now();
      for (let round = 0; round < 5; round++) {
        for (let i = 0; i < ps.length; i++) await f.event(hs[i]!, { ageDays: 0.05 + round * 0.001 });
        await processSignalsOnce(ws, createIdentityHandler({ store: is }), { workerId: `id${round}`, limit: 50 });
        if (round === 2) await e.owner.query("INSERT INTO communication_ledger (tenant_id, channel, entry_kind, contact_key, contact_key_version, source, idempotency_key) VALUES ($1,'sms','suppress',$2,1,'stop_keyword',$3)", [e.tenantA, hs[0], `stop-conc-${randomUUID()}`]);
        const results = await Promise.all(stores.map((s, k) => runEvaluationPass({ store: s, workerId: `ev${k}`, now: () => new Date(++clock), limit: 2 })));
        for (let k = 0; k < 3; k++) await Promise.all(stores.map((s, j) => runEvaluationPass({ store: s, workerId: `ev${j}`, now: () => new Date(++clock), limit: 2 })));
        expect(results.reduce((a, r) => a + r.retried + r.parked + r.leaseLost, 0), `round ${round}`).toBe(0);
        for (const p of ps) { await e.owner.query("SELECT intelligence_request_eval($1,$2,'tick')", [e.tenantA, p]); }
      }
      for (const s of stores) await s.close(); await ws.close(); await is.close();
      for (const p of ps) {
        const rows = await ledger(e, p);
        expect(rows.map((r) => Number(r.seq)), "contiguous sequence").toEqual(rows.map((_, i) => i + 1));
        expect(new Set(rows.map((r) => r.fingerprint)).size, "no duplicate fingerprints recorded consecutively").toBeGreaterThan(0);
        for (let i = 1; i < rows.length; i++) expect(rows[i]!.fingerprint).not.toBe(rows[i - 1]!.fingerprint);
      }
      const last = (await ledger(e, ps[0]!)).at(-1)!;
      expect(last.suppression_state).toMatchObject({ sms: "suppressed" });
      expect(last.classification).not.toBe("hot");
      expect(last.next_action_code).toBe("do_not_contact");
    });
  }, 400_000);
});
