import { randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { createIdentityHandler, processSignalsOnce, resolveIdentity, type CandidateRel } from "../../core/src/index";
import { createIdentityStore, createWorkerStore } from "../src/index";
import { applyFile, urlFor, withP3Scratch, type P3Env } from "./p3-scratch";

/** Identity worker end-to-end against a disposable database with the REAL wos_signal_worker login (synthetic data, no provider). */
const hex = () => randomBytes(32).toString("hex");
const workerUrl = (e: P3Env) => urlFor(e.db, "t0049_p3_worker", "pwt0049_p3_worker");

async function fixture(e: P3Env) {
  expect(await applyFile(e.owner, "0052_identity_resolution.sql")).toBeUndefined();
  await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
  const src = (await e.owner.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES ($1, 'crm_contacts', 's', 'synthetic', 't') RETURNING id", [e.tenantA])).rows[0].id as string;
  const mk = async (n: string) => (await e.owner.query("INSERT INTO prospects (tenant_id, source_id, name, dedupe_key, retention_until) VALUES ($1, $2, $3, $4, now() + interval '30 days') RETURNING id", [e.tenantA, src, n, randomUUID()])).rows[0].id as string;
  const ing = await e.login("ingest", e.tenantA), app = await e.login("app", e.tenantA), wrkSeed = await e.login("worker");
  const event = async (hmac: string | null, o: { source?: string; at?: Date } = {}) => {
    const source = o.source ?? "twilio_sms", verified = source !== "web_form";
    const id = (await ing.query(
      `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version)
       VALUES ($1, $8, $2, $3, 'src', $4, $4, $5, $6, ${verified ? "now()" : "NULL"}, 'SMx', 'Inbound message received', 'sms', $7, $9) RETURNING id`,
      [e.tenantA, o.at ?? new Date(Date.now() - 60_000), source, randomUUID(), verified ? "verified" : "unverified", verified ? "provider_signature" : "tenant_form_token", hmac, verified ? "inbound_message" : "contact_form", hmac ? 1 : null])).rows[0].id as string;
    await ing.query("INSERT INTO signal_processing_state (tenant_id, event_id) VALUES ($1, $2)", [e.tenantA, id]);
    return id;
  };
  const reg = async (c: pg.Client, p: string, hmac: string, basis: string) => (await c.query("SELECT identity_key_register($1, 'sms', $2, 1::smallint, $3, 'crm:row', now() - interval '30 days') id", [p, hmac, basis])).rows[0].id as string;
  return { mk, event, reg, app, wrk: wrkSeed, ing };
}
const state = async (e: P3Env, id: string) => (await e.owner.query("SELECT s.status, s.attempts, s.failure_code, ev.prospect_id, ev.prospect_link_basis, (SELECT count(*)::int FROM identity_resolution_decisions d WHERE d.event_id = s.event_id) AS decisions FROM signal_processing_state s JOIN lead_signal_events ev ON ev.id = s.event_id WHERE s.event_id = $1", [id])).rows[0];

describe("identity worker on the durable queue (restricted worker login, disposable PostgreSQL)", () => {
  it("processes every outcome end to end, atomically, with the restricted principal only", async () => {
    await withP3Scratch(async (e) => {
      const f = await fixture(e); const [p1, p2] = [await f.mk("One"), await f.mk("Two")];
      const hV = hex(), hO = hex(), hA = hex(), hU = hex();
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      // the worker has no ambient tenant: register the trusted basis through the owner path of the test fixture (an owner-run import), candidates through app_user
      await e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1, $2, 'sms', $3, 1, 'contact_confirmation', 'otp:1', now() - interval '30 days') ON CONFLICT DO NOTHING", [e.tenantA, p1, hV]);
      await f.reg(f.app, p1, hO, "observed"); await f.reg(f.app, p1, hA, "observed"); await f.reg(f.app, p2, hA, "crm_import");
      const evs = { verified: await f.event(hV), candidate: await f.event(hO), ambiguous: await f.event(hA), unmatched: await f.event(hU), invalid: await f.event(null), form: await f.event(hV, { source: "web_form" }) };
      const ws = createWorkerStore(workerUrl(e))!, is = createIdentityStore(workerUrl(e))!;
      const res = await processSignalsOnce(ws, createIdentityHandler({ store: is, observeSuppression: async () => "none" }), { workerId: "id-1", limit: 20 });
      expect(res).toMatchObject({ claimed: 6, completed: 6, leaseLost: 0, retried: 0, parked: 0 });
      const got = Object.fromEntries(await Promise.all(Object.entries(evs).map(async ([k, id]) => [k, await state(e, id)])));
      expect(got.verified).toMatchObject({ status: "completed", prospect_id: p1, prospect_link_basis: "verified_contact_match", decisions: 1 });
      for (const k of ["candidate", "ambiguous", "unmatched", "invalid", "form"]) expect(got[k], k).toMatchObject({ status: "completed", prospect_id: null, decisions: 1 });   // nothing invented, no arbitrary pick, form never verified
      const outcomes = Object.fromEntries((await e.owner.query("SELECT event_id, outcome, review_required FROM identity_resolution_decisions")).rows.map((r) => [r.event_id, r]));
      expect(outcomes[evs.ambiguous]).toMatchObject({ outcome: "ambiguous_match", review_required: true });
      expect(outcomes[evs.form].outcome).toBe("candidate_match"); expect(outcomes[evs.invalid].outcome).toBe("invalid_contact"); expect(outcomes[evs.unmatched].outcome).toBe("unmatched");
      expect((await e.owner.query("SELECT count(*)::int n FROM identity_review_cases WHERE status = 'open'")).rows[0].n).toBe(1);
      await ws.close(); await is.close();
    });
  }, 180_000);

  it("concurrent workers never process an event twice; concurrent events for one customer all resolve consistently; repeated runs show no deadlock", async () => {
    await withP3Scratch(async (e) => {
      const f = await fixture(e); const p1 = await f.mk("One"); const h = hex();
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      await e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1, $2, 'sms', $3, 1, 'contact_confirmation', 'otp:1', now() - interval '30 days')", [e.tenantA, p1, h]);
      for (let round = 0; round < 4; round++) {
        const ids = await Promise.all(Array.from({ length: 12 }, () => f.event(h)));
        const stores = [0, 1, 2].map(() => ({ ws: createWorkerStore(workerUrl(e))!, is: createIdentityStore(workerUrl(e))! }));
        const results = await Promise.all(stores.map((s, i) => processSignalsOnce(s.ws, createIdentityHandler({ store: s.is }), { workerId: `w${i}`, limit: 6 })));
        // drain whatever the first pass left (SKIP LOCKED partitions the queue)
        for (let k = 0; k < 3; k++) await Promise.all(stores.map((s, i) => processSignalsOnce(s.ws, createIdentityHandler({ store: s.is }), { workerId: `w${i}`, limit: 6 })));
        for (const s of stores) { await s.ws.close(); await s.is.close(); }
        for (const id of ids) expect(await state(e, id), `round ${round}`).toMatchObject({ status: "completed", prospect_id: p1, decisions: 1 });   // exactly one decision per event
        expect(results.reduce((a, r) => a + r.leaseLost, 0)).toBe(0);
        expect(results.reduce((a, r) => a + r.retried, 0)).toBe(0);                                                                                        // no deadlock / serialization retries
      }
    });
  }, 300_000);

  it("stale workers cannot commit: an expired lease reassigned to another worker fences the first one", async () => {
    await withP3Scratch(async (e) => {
      const f = await fixture(e); const p1 = await f.mk("One"); const h = hex();
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      await e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1, $2, 'sms', $3, 1, 'contact_confirmation', 'otp:1', now() - interval '30 days')", [e.tenantA, p1, h]);
      const id = await f.event(h);
      const ws1 = createWorkerStore(workerUrl(e))!, ws2 = createWorkerStore(workerUrl(e))!, is1 = createIdentityStore(workerUrl(e))!, is2 = createIdentityStore(workerUrl(e))!;
      const [w1] = await ws1.claim("slow", 60, 5);
      expect(w1!.eventId).toBe(id);
      // worker 1 stalls (terminated mid-flight): its lease expires and worker 2 takes over
      await e.owner.query("UPDATE signal_processing_state SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE event_id = $1", [id]);
      const [w2] = await ws2.claim("fast", 60, 5);
      expect(w2!.leaseToken).not.toBe(w1!.leaseToken);
      // the stale worker wakes up and tries to commit: fenced, nothing changes
      await expect(is1.commit({ work: w1!, ruleVersion: "x", outcome: "unmatched", selectedProspectId: null, selectedKeyId: null, candidateRefs: [], ownership: [], conflictReason: null, suppression: "none", reviewRequired: false, opportunityRef: null, opportunityDisposition: null })).rejects.toMatchObject({ code: "stale_lease" });
      await expect(is1.candidates(w1!)).rejects.toMatchObject({ code: "stale_lease" });
      expect(await state(e, id)).toMatchObject({ status: "leased", prospect_id: null, decisions: 0 });
      // worker 2 completes
      await createIdentityHandler({ store: is2 })(w2!);
      expect(await state(e, id)).toMatchObject({ status: "completed", prospect_id: p1, decisions: 1 });
      // and the first worker's token still cannot do anything after completion
      await expect(is1.commit({ work: w1!, ruleVersion: "x", outcome: "unmatched", selectedProspectId: null, selectedKeyId: null, candidateRefs: [], ownership: [], conflictReason: null, suppression: "none", reviewRequired: false, opportunityRef: null, opportunityDisposition: null })).rejects.toMatchObject({ code: "stale_lease" });
      expect((await state(e, id)).decisions).toBe(1);
      for (const s of [ws1, ws2, is1, is2]) await s.close();
    });
  }, 180_000);

  it("database rollback: a failing commit leaves no decision, no link and the lease intact for a bounded retry", async () => {
    await withP3Scratch(async (e) => {
      const f = await fixture(e); const p1 = await f.mk("One"); const h = hex();
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      await e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1, $2, 'sms', $3, 1, 'contact_confirmation', 'otp:1', now() - interval '30 days')", [e.tenantA, p1, h]);
      const id = await f.event(h);
      // inject a failure at the last step of the commit (decision insert): everything earlier in the same transaction, including the link, must roll back
      await e.owner.query("CREATE FUNCTION p4_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$");
      await e.owner.query("CREATE TRIGGER p4_fail BEFORE INSERT ON identity_resolution_decisions FOR EACH ROW EXECUTE FUNCTION p4_fail()");
      const ws = createWorkerStore(workerUrl(e))!, is = createIdentityStore(workerUrl(e))!;
      const r1 = await processSignalsOnce(ws, createIdentityHandler({ store: is }), { workerId: "w" });
      expect(r1).toMatchObject({ claimed: 1, retried: 1, completed: 0 });
      expect(await state(e, id)).toMatchObject({ status: "pending", prospect_id: null, prospect_link_basis: null, decisions: 0, failure_code: "identity_store_error" });
      await e.owner.query("DROP TRIGGER p4_fail ON identity_resolution_decisions");
      await e.owner.query("UPDATE signal_processing_state SET next_attempt_at = now() WHERE event_id = $1", [id]);
      expect(await processSignalsOnce(ws, createIdentityHandler({ store: is }), { workerId: "w" })).toMatchObject({ completed: 1 });
      expect(await state(e, id)).toMatchObject({ status: "completed", prospect_id: p1, decisions: 1 });
      await ws.close(); await is.close();
    });
  }, 180_000);

  it("staff decisions and worker commits serialize on the contact key: concurrent confirm + new events end consistent", async () => {
    await withP3Scratch(async (e) => {
      const f = await fixture(e); const [p1, p2] = [await f.mk("One"), await f.mk("Two")]; const h = hex();
      await f.reg(f.app, p1, h, "observed"); await f.reg(f.app, p2, h, "observed");
      const ws = createWorkerStore(workerUrl(e))!, is = createIdentityStore(workerUrl(e))!, h1 = createIdentityHandler({ store: is });
      const first = await f.event(h); await processSignalsOnce(ws, h1, { workerId: "w" });
      const caseId = (await f.app.query("SELECT id FROM identity_review_cases WHERE status = 'open'")).rows[0].id as string;
      await e.owner.query("INSERT INTO users (id, email, name) VALUES ('u_admin', 'a@example.test', 'a') ON CONFLICT DO NOTHING"); await e.owner.query("INSERT INTO organization_members (tenant_id, user_id, role) VALUES ($1, 'u_admin', 'admin') ON CONFLICT DO NOTHING", [e.tenantA]);
      const more = await Promise.all([f.event(h), f.event(h), f.event(h)]);
      const staff = await e.login("app", e.tenantA);
      const [dec] = await Promise.allSettled([staff.query("SELECT identity_review_decide($1, 'confirm', $2, 'verified by call', 'u_admin')", [caseId, p1]), ...[0, 1].map((i) => processSignalsOnce(ws, h1, { workerId: `w${i}` }))]);
      expect(dec.status).toBe("fulfilled");
      for (let k = 0; k < 4; k++) await processSignalsOnce(ws, h1, { workerId: "w" });
      // After the staff confirmation the contact still has TWO current subjects (p2 was never rejected): events keep resolving to ambiguity, never to an arbitrary winner.
      for (const id of more) expect((await state(e, id)).prospect_id, "no arbitrary selection").toBeNull();
      expect((await state(e, first)).prospect_id).toBe(p1);                                                    // only the reviewed event was linked
      // Every event has completed exactly once with a decision of the outcome the evidence supports at the time it committed (retries only on changed evidence).
      for (const id of [first, ...more]) expect((await state(e, id)).status).toBe("completed");
      await ws.close(); await is.close();
    });
  }, 180_000);
});

describe("TypeScript resolver / SQL commit parity (the database refuses any decision the evidence does not support)", () => {
  it("every scenario: the resolver's outcome is accepted by the database and any other outcome is refused", async () => {
    await withP3Scratch(async (e) => {
      const f = await fixture(e);
      const prospects = [await f.mk("A"), await f.mk("B"), await f.mk("C")];
      const wrk = await e.login("worker");
      const basisSets: Array<Array<{ basis: CandidateRel["basis"]; state: "current" | "ended" | "not_yet"; p: number; rej?: boolean }>> = [
        [], [{ basis: "observed", state: "current", p: 0 }], [{ basis: "contact_confirmation", state: "current", p: 0 }], [{ basis: "staff_confirmed", state: "current", p: 1 }],
        [{ basis: "observed", state: "current", p: 0 }, { basis: "crm_import", state: "current", p: 1 }],
        [{ basis: "contact_confirmation", state: "current", p: 0 }, { basis: "observed", state: "current", p: 1 }],
        [{ basis: "contact_confirmation", state: "current", p: 0 }, { basis: "staff_confirmed", state: "current", p: 1 }],
        [{ basis: "contact_confirmation", state: "ended", p: 0 }], [{ basis: "contact_confirmation", state: "not_yet", p: 0 }],
        [{ basis: "contact_confirmation", state: "ended", p: 0 }, { basis: "contact_confirmation", state: "current", p: 1 }],
        [{ basis: "contact_confirmation", state: "current", p: 0, rej: true }], [{ basis: "observed", state: "current", p: 0, rej: true }, { basis: "staff_confirmed", state: "current", p: 2 }],
        [{ basis: "observed", state: "current", p: 0 }, { basis: "observed", state: "current", p: 1 }, { basis: "observed", state: "current", p: 2 }],
      ];
      const ALL = ["verified_match", "candidate_match", "ambiguous_match", "conflicting_match", "unmatched", "invalid_contact"];
      let checked = 0;
      for (const authentic of [true, false]) for (const set of basisSets) {
        const h = hex(); const occurred = new Date(Date.now() - 3_600_000);
        const keyIds: string[] = [];
        await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
        for (const c of set) {
          const from = c.state === "not_yet" ? new Date(Date.now() - 60_000) : new Date(Date.now() - 86_400_000 * 5);
          const to = c.state === "ended" ? new Date(Date.now() - 86_400_000 * 2) : null;
          const k = (await e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from, valid_to, ended_reason) VALUES ($1, $2, 'sms', $3, 1, $4, 'x', $5, $6, $7) RETURNING id", [e.tenantA, prospects[c.p], h, c.basis, from, to, to ? "reassigned" : null])).rows[0].id as string;
          keyIds.push(k);
          if (c.rej) await e.owner.query("INSERT INTO identity_candidate_rejections (tenant_id, channel, key_hmac, key_version, prospect_id, rejected_by) VALUES ($1, 'sms', $2, 1, $3, 'staff:t')", [e.tenantA, h, prospects[c.p]]);
        }
        const rels: CandidateRel[] = set.map((c, i) => ({ keyId: keyIds[i]!, prospectId: prospects[c.p]!, basis: c.basis, intervalState: c.state, endedReason: c.state === "ended" ? "reassigned" : null, rejected: !!c.rej }));
        const want = resolveIdentity(rels, { hasContactKey: true, authentic, suppression: "none" });
        for (const outcome of ALL) {
          if (outcome === "invalid_contact") continue;                                    // needs a key-less event; covered by the end-to-end test
          const ev = await f.event(h, { source: authentic ? "twilio_sms" : "web_form", at: occurred });
          const [lw] = (await wrk.query("SELECT * FROM signal_processing_claim('p', 60, 100)")).rows.filter((x) => x.event_id === ev);
          const sel = outcome === "verified_match" ? [want.selectedProspectId, want.selectedKeyId] : [null, null];
          const q = wrk.query("SELECT identity_resolve_commit($1,$2,$3,'r',$4,$5,$6,'[]','[]',NULL,'none',$7,NULL,NULL)", [e.tenantA, ev, lw.lease_token, outcome, sel[0], sel[1], outcome === "ambiguous_match" || outcome === "conflicting_match"]);
          if (outcome === want.outcome) await q; else await expect(q, `${outcome} vs ${want.outcome}`).rejects.toThrow(/evidence_changed|a review case needs candidates|only a verified/);
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(100);
    });
  }, 300_000);
});
