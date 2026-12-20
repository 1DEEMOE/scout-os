import { randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { expectPg, withP3Scratch, applyFile, type P3Env } from "./p3-scratch";

/** Phase 5 (proposed 0053) against a disposable database with REAL restricted logins and synthetic data only. */
const hex = () => randomBytes(32).toString("hex");
const FILES = ["0050_communication_ledger.sql", "0052_identity_resolution.sql", "0053_intelligence_evaluation.sql"];
async function setup(e: P3Env) {
  for (const f of FILES) expect(await applyFile(e.owner, f), f).toBeUndefined();
  await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
  const src = (await e.owner.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES ($1, 'crm_contacts', 'synthetic', 'synthetic fixture', 'test') RETURNING id", [e.tenantA])).rows[0].id as string;
  const prospect = async (name: string, extra = "") => (await e.owner.query(`INSERT INTO prospects (tenant_id, source_id, name, dedupe_key, retention_until${extra ? ", " + extra.split("|")[0] : ""}) VALUES ($1, $2, $3, $4, now() + interval '30 days'${extra ? ", " + extra.split("|")[1] : ""}) RETURNING id`, [e.tenantA, src, name, `${name}-${randomUUID()}`])).rows[0].id as string;
  return { p1: await prospect("Synthetic One", "state, county|'TX', 'Dallas'"), p2: await prospect("Synthetic Two") };
}
const result = (o: Record<string, unknown> = {}) => JSON.stringify({ icpFit: 70, intent: 55, contactability: 40, opportunity: 56.5, classification: "warm", priority: 7, confidence: "medium", dataCoverage: 60, identity: "verified",
  suppression: { email: "none", sms: "none", voice: "none" }, nextAction: { code: "request_information" }, includedEvidence: [{ id: "e1" }], excludedEvidence: [], explanation: { classification: "synthetic" }, ...o });
const request = (e: P3Env, p: string, reason = "identity_decision") => e.owner.query("SELECT intelligence_request_eval($1, $2, $3)", [e.tenantA, p, reason]);
const claim = async (w: pg.Client, n = 10) => (await w.query("SELECT * FROM intelligence_eval_claim('w1', 60, $1)", [n])).rows as { tenant_id: string; prospect_id: string; lease_token: string; requested_seq: string }[];
const commit = (w: pg.Client, e: P3Env, p: string, tok: string, o: { req?: number; expected?: number; asof?: Date; fp?: string; result?: string } = {}) =>
  w.query("SELECT * FROM intelligence_eval_commit($1,$2,$3,$4,$5,$6,$7,1::smallint,'intel.model.v1','intel.config.v1',$8,$9::jsonb,'{\"snapshot\":true}'::jsonb,'worker:test')",
    [e.tenantA, p, tok, o.req ?? 1, o.expected ?? 0, o.asof ?? new Date(), o.fp ?? hex(), "c".repeat(64), o.result ?? result()]);
const rows = async (e: P3Env, p: string) => (await e.owner.query("SELECT seq, fingerprint, classification FROM intelligence_evaluations WHERE tenant_id = $1 AND prospect_id = $2 ORDER BY seq", [e.tenantA, p])).rows;

describe("0053 evaluation ledger, queue and fenced commit (restricted logins, disposable PG)", () => {
  it("applies, rolls back and re-applies cleanly (up/down/up)", async () => {
    await withP3Scratch(async (e) => {
      await setup(e);
      for (let i = 0; i < 2; i++) {
        expect(await applyFile(e.owner, "0053_intelligence_evaluation.down.sql")).toBeUndefined();
        expect((await e.owner.query("SELECT to_regclass('public.intelligence_evaluations') t")).rows[0].t).toBeNull();
        expect(await applyFile(e.owner, "0053_intelligence_evaluation.sql")).toBeUndefined();
      }
    });
  });

  it("an identity decision enqueues atomically; requests coalesce into one row; only the worker can claim, snapshot, commit or finish", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      await e.owner.query(`INSERT INTO identity_resolution_decisions (tenant_id, event_id, rule_version, decision_kind, outcome, evidence_class, selected_prospect_id, event_occurred_at, actor_ref)
        VALUES ($1, gen_random_uuid(), 'rules.v1', 'system', 'candidate_match', 'observed', $2, now(), 'worker:t')`, [e.tenantA, p1]);
      await request(e, p1);
      await request(e, p1);
      const q = (await e.owner.query("SELECT requested_seq, status FROM intelligence_eval_queue")).rows;
      expect(q).toEqual([{ requested_seq: "3", status: "pending" }]);   // one row, three requests
      for (const who of ["app", "ingest", "recon", "noaccess"] as const) {
        const c = await e.login(who, e.tenantA);
        await expectPg(c, "SELECT * FROM intelligence_eval_claim('x', 60, 1)", [], /permission denied|42501/);
        await expectPg(c, "SELECT intelligence_eval_snapshot($1,$2,gen_random_uuid())", [e.tenantA, p1], /permission denied|42501/);
        await expectPg(c, "SELECT intelligence_request_eval($1,$2,'x')", [e.tenantA, p1], /permission denied|42501/);
        await c.end();
      }
      const w = await e.login("worker");
      const got = await claim(w);
      expect(got).toHaveLength(1);
      expect(await claim(w)).toHaveLength(0);   // leased: not claimable again
      await w.end();
    });
  });

  it("snapshot is lease-gated, tenant-bound and never returns raw contact values", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      await e.owner.query("UPDATE prospects SET email = 'someone@example.test', phone = '5551230000' WHERE id = $1", [p1]);
      await request(e, p1);
      const w = await e.login("worker");
      const [c] = await claim(w);
      const snap = (await w.query("SELECT intelligence_eval_snapshot($1,$2,$3) s", [e.tenantA, p1, c!.lease_token])).rows[0].s as Record<string, unknown>;
      const text = JSON.stringify(snap);
      expect(text).not.toMatch(/someone@example|5551230000/);
      expect(snap).toMatchObject({ identity: "unresolved", latestSeq: 0, prospect: { state: "TX", county: "Dallas" }, verification: { email: "unverified", sms: "unverified", voice: "unverified" }, suppression: { email: "none" } });
      await expectPg(w, "SELECT intelligence_eval_snapshot($1,$2,gen_random_uuid())", [e.tenantA, p1], /stale_lease|SG001/);          // wrong token
      await expectPg(w, "SELECT intelligence_eval_snapshot($1,$2,$3)", [e.tenantB, p1, c!.lease_token], /stale_lease|SG001/);        // another tenant
      await w.end();
    });
  });

  it("snapshot reports LIVE suppression from the Phase 2 ledger and a verified channel only from a verified key basis", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      const h = hex();
      await e.owner.query("SELECT identity_key_upsert($1,$2,'sms',$3,1::smallint,'contact_confirmation','crm:row1', now() - interval '1 day','test')", [e.tenantA, p1, h]);
      await e.owner.query("INSERT INTO communication_ledger (tenant_id, channel, entry_kind, contact_key, contact_key_version, source, idempotency_key) VALUES ($1,'sms','suppress',$2,1,'stop_keyword','stop-test-0001')", [e.tenantA, h]);
      await request(e, p1);
      const w = await e.login("worker");
      const [c] = await claim(w);
      const snap = (await w.query("SELECT intelligence_eval_snapshot($1,$2,$3) s", [e.tenantA, p1, c!.lease_token])).rows[0].s;
      expect(snap).toMatchObject({ identity: "verified", verification: { sms: "verified" }, suppression: { sms: "suppressed" } });
      await w.end();
    });
  });

  it("fenced commit: commit, duplicate fingerprint records nothing, stale expected sequence is superseded, older evaluation time is refused", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      const w = await e.login("worker");
      await request(e, p1);
      let [c] = await claim(w);
      const fp = hex();
      expect((await commit(w, e, p1, c!.lease_token, { fp })).rows[0]).toMatchObject({ outcome: "committed", evaluation_seq: "1" });
      expect(await rows(e, p1)).toHaveLength(1);
      // identical fingerprint: no new row
      await request(e, p1); [c] = await claim(w);
      expect((await commit(w, e, p1, c!.lease_token, { req: 2, expected: 1, fp })).rows[0]).toMatchObject({ outcome: "duplicate" });
      expect(await rows(e, p1)).toHaveLength(1);
      // a worker that read an older state (expected 0 but latest is 1) cannot replace the newer result
      await request(e, p1); [c] = await claim(w);
      expect((await commit(w, e, p1, c!.lease_token, { req: 3, expected: 0 })).rows[0]).toMatchObject({ outcome: "superseded" });
      expect(await rows(e, p1)).toHaveLength(1);
      expect((await e.owner.query("SELECT status FROM intelligence_eval_queue")).rows[0].status).toBe("pending");   // left pending for re-evaluation
      // an evaluation older than the newest is refused
      [c] = await claim(w);
      expect((await commit(w, e, p1, c!.lease_token, { req: 3, expected: 1, asof: new Date(Date.now() - 86_400_000) })).rows[0]).toMatchObject({ outcome: "stale_time" });
      expect(await rows(e, p1)).toHaveLength(1);
      // a fresh, newer evaluation commits as sequence 2
      [c] = await claim(w);
      expect((await commit(w, e, p1, c!.lease_token, { req: 3, expected: 1 })).rows[0]).toMatchObject({ outcome: "committed", evaluation_seq: "2" });
      expect((await rows(e, p1)).map((r) => r.seq)).toEqual(["1", "2"]);
      await w.end();
    });
  });

  it("stale or expired leases cannot commit; a request that arrives during an evaluation stays pending afterwards (late evidence is not lost)", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      const w = await e.login("worker");
      await request(e, p1);
      const [c] = await claim(w);
      await expectPg(w, "SELECT * FROM intelligence_eval_commit($1,$2,gen_random_uuid(),1,0,now(),$3,1::smallint,'m','c',$4,$5::jsonb,'{}'::jsonb,'worker:t')", [e.tenantA, p1, hex(), "c".repeat(64), result()], /stale_lease|SG001/);
      await request(e, p1);    // late evidence arrives while leased
      expect((await e.owner.query("SELECT status, requested_seq FROM intelligence_eval_queue")).rows[0]).toMatchObject({ status: "leased", requested_seq: "2" });
      expect((await commit(w, e, p1, c!.lease_token, { req: 1 })).rows[0].outcome).toBe("committed");
      expect((await e.owner.query("SELECT status, requested_seq, done_seq FROM intelligence_eval_queue")).rows[0]).toMatchObject({ status: "pending", requested_seq: "2", done_seq: "1" });
      // expiry: a lease that expires cannot commit, and another worker may claim it
      const [c2] = await claim(w);
      await e.owner.query("UPDATE intelligence_eval_queue SET lease_expires_at = clock_timestamp() - interval '1 second'");
      await expectPg(w, "SELECT * FROM intelligence_eval_commit($1,$2,$3,2,1,now(),$4,1::smallint,'m','c',$5,$6::jsonb,'{}'::jsonb,'worker:t')", [e.tenantA, p1, c2!.lease_token, hex(), "c".repeat(64), result()], /stale_lease|SG001/);
      const [c3] = await claim(w);
      expect(c3!.lease_token).not.toBe(c2!.lease_token);
      await expectPg(w, "SELECT * FROM intelligence_eval_commit($1,$2,$3,2,1,now(),$4,1::smallint,'m','c',$5,$6::jsonb,'{}'::jsonb,'worker:t')", [e.tenantA, p1, c2!.lease_token, hex(), "c".repeat(64), result()], /stale_lease|SG001/);
      expect((await commit(w, e, p1, c3!.lease_token, { req: 2, expected: 1 })).rows[0].outcome).toBe("committed");
      await w.end();
    });
  });

  it("transient failures retry with a bounded count, permanent failures park, and new evidence un-parks", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      const w = await e.login("worker");
      await request(e, p1);
      let [c] = await claim(w);
      await w.query("SELECT intelligence_eval_finish($1,$2,$3,'retry','transient_error',0)", [e.tenantA, p1, c!.lease_token]);
      expect((await e.owner.query("SELECT status, attempts, failure_code FROM intelligence_eval_queue")).rows[0]).toMatchObject({ status: "pending", attempts: 1, failure_code: "transient_error" });
      await expectPg(w, "SELECT intelligence_eval_finish($1,$2,$3,'retry','transient_error',0)", [e.tenantA, p1, c!.lease_token], /stale_lease|SG001/);   // old token
      await expectPg(w, "SELECT intelligence_eval_finish($1,$2,gen_random_uuid(),'bad_outcome','x',0)", [e.tenantA, p1], /invalid_outcome/);
      for (let i = 0; i < 4; i++) { [c] = await claim(w); await w.query("SELECT intelligence_eval_finish($1,$2,$3,'retry','transient_error',0)", [e.tenantA, p1, c!.lease_token]); }
      expect(await claim(w)).toHaveLength(0);   // 5 attempts used: parked, never retried forever
      expect((await e.owner.query("SELECT status, failure_code FROM intelligence_eval_queue")).rows[0]).toMatchObject({ status: "parked", failure_code: "max_attempts" });
      await request(e, p1);
      expect((await e.owner.query("SELECT status, attempts FROM intelligence_eval_queue")).rows[0]).toMatchObject({ status: "pending", attempts: 0 });
      [c] = await claim(w);
      await w.query("SELECT intelligence_eval_finish($1,$2,$3,'parked','permanent_error',0)", [e.tenantA, p1, c!.lease_token]);
      expect((await e.owner.query("SELECT status FROM intelligence_eval_queue")).rows[0].status).toBe("parked");
      await w.end();
    });
  });

  it("the ledger is append-only; a session setting never authorizes; erasure is owner-only, clears content and linkage, and is audited", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      const w = await e.login("worker");
      await request(e, p1);
      const [c] = await claim(w);
      await commit(w, e, p1, c!.lease_token);
      for (const who of ["app", "ingest", "worker", "recon", "noaccess"] as const) {
        const x = await e.login(who, e.tenantA);
        await x.query("SET wos.intelligence_redaction = 'on'");
        for (const stmt of ["UPDATE intelligence_evaluations SET intent = 99", "DELETE FROM intelligence_evaluations", "TRUNCATE intelligence_evaluations", "SELECT intelligence_redact_subject(gen_random_uuid(), gen_random_uuid(), 'forged')"]) {
          const err = await x.query(stmt).then(() => null, (er) => er as { code?: string });
          expect(err?.code, `${who}: ${stmt}`).toMatch(/^(42501|42P01)$/);
          await x.query("ROLLBACK").catch(() => undefined);
        }
        await x.end();
      }
      await expectPg(e.owner, "UPDATE intelligence_evaluations SET intent = 99", [], /append-only/);
      await expectPg(e.owner, "DELETE FROM intelligence_evaluations", [], /append-only/);
      // Boundary (documented): the table owner / migration role is trusted (it can DISABLE TRIGGER outright); the marker is bound to that role, so no restricted login benefits from setting it.
      const n = (await e.owner.query("SELECT intelligence_redact_subject($1,$2,'subject erasure test') n", [e.tenantA, p1])).rows[0].n;
      expect(n).toBe(1);
      const r = (await e.owner.query("SELECT prospect_id, redacted_at, input_snapshot, explanation, fingerprint FROM intelligence_evaluations")).rows[0];
      expect(r.prospect_id).toBeNull(); expect(r.redacted_at).not.toBeNull(); expect(r.input_snapshot).toEqual({}); expect(r.explanation).toEqual({}); expect(r.fingerprint).toBe("0".repeat(64));
      expect((await e.owner.query("SELECT count(*)::int n FROM identity_redaction_log WHERE reason = 'subject erasure test'")).rows[0].n).toBe(1);
      expect((await e.owner.query("SELECT count(*)::int n FROM intelligence_eval_queue")).rows[0].n).toBe(0);
      await w.end();
    });
  });

  it("attributes are insert-only and tenant-scoped; restricted logins cannot write evaluations or the queue; tenants cannot read each other's", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      const app = await e.login("app", e.tenantA);
      await app.query("INSERT INTO intelligence_prospect_attributes (tenant_id, prospect_id, attribute, value, source, evidence_ref) VALUES ($1,$2,'industry','warehouse','staff_entered','staff:note1')", [e.tenantA, p1]);
      await expectPg(app, "INSERT INTO intelligence_prospect_attributes (tenant_id, prospect_id, attribute, value, source, evidence_ref) VALUES ($1,$2,'industry','x y','staff_entered','e')", [e.tenantA, p1], /check|violates/);
      await expectPg(app, "UPDATE intelligence_prospect_attributes SET value = 'other'", [], /permission denied|append|insert-only/);
      await expectPg(app, "DELETE FROM intelligence_prospect_attributes", [], /permission denied|insert-only/);
      await expectPg(app, "INSERT INTO intelligence_evaluations (tenant_id, seq, evaluated_at) VALUES ($1,1,now())", [e.tenantA], /permission denied/);
      await expectPg(app, "INSERT INTO intelligence_eval_queue (tenant_id, prospect_id, reason) VALUES ($1,$2,'x')", [e.tenantA, p1], /permission denied/);
      await app.end();
      const b = await e.login("app", e.tenantB);
      expect((await b.query("SELECT count(*)::int n FROM intelligence_prospect_attributes")).rows[0].n).toBe(0);
      await expectPg(b, "INSERT INTO intelligence_prospect_attributes (tenant_id, prospect_id, attribute, value, source, evidence_ref) VALUES ($1,$2,'industry','warehouse','staff_entered','e')", [e.tenantA, p1], /row-level security|violates|foreign key/);
      await b.end();
    });
  });

  it("concurrent claims never hand the same prospect to two workers; concurrent requests coalesce without loss", async () => {
    await withP3Scratch(async (e) => {
      const { p1, p2 } = await setup(e);
      await Promise.all([request(e, p1), request(e, p2), request(e, p1), request(e, p2), request(e, p1)]);
      expect((await e.owner.query("SELECT prospect_id, requested_seq FROM intelligence_eval_queue ORDER BY requested_seq DESC")).rows.map((r) => r.requested_seq)).toEqual(["3", "2"]);
      const [w1, w2, w3] = await Promise.all([e.login("worker"), e.login("worker"), e.login("worker")]);
      const all = (await Promise.all([claim(w1, 1), claim(w2, 1), claim(w3, 1)])).flat();
      expect(all.length).toBe(2);
      expect(new Set(all.map((x) => x.prospect_id)).size).toBe(2);
      await Promise.all([w1.end(), w2.end(), w3.end()]);
    });
  });

  it("defense in depth: with a mistaken UPDATE grant and the marker on, an ordinary role still cannot redact; every new SECURITY DEFINER function has a pinned path, non-superuser owner and no PUBLIC execute", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      const w = await e.login("worker"); await request(e, p1); const [c] = await claim(w); await commit(w, e, p1, c!.lease_token); await w.end();
      await e.owner.query("GRANT UPDATE ON intelligence_evaluations TO app_user");
      const app = await e.login("app", e.tenantA); await app.query("SET wos.intelligence_redaction = 'on'");
      await expectPg(app, "UPDATE intelligence_evaluations SET redacted_at = now(), prospect_id = NULL, input_snapshot = '{}', explanation = '{}', included_evidence = '[]', excluded_evidence = '[]'", [], /append-only/);
      await app.end();
      expect((await e.owner.query("SELECT redacted_at FROM intelligence_evaluations")).rows[0].redacted_at).toBeNull();
      const fns = (await e.owner.query(`SELECT p.proname, p.proconfig, r.rolsuper, has_function_privilege('public', p.oid, 'EXECUTE') AS pub FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
        WHERE p.prosecdef AND p.proname LIKE 'intelligence\\_%' OR p.proname = 'identity_decisions_request_eval'`)).rows;
      expect(fns.length).toBeGreaterThanOrEqual(7);
      for (const f of fns) { expect(JSON.stringify(f.proconfig), f.proname).toMatch(/search_path=pg_catalog, public/); expect(f.rolsuper, f.proname).toBe(false); expect(f.pub, f.proname).toBe(false); }
    });
  });

  it("the under-lock lease re-check holds even when the lease expires or is replaced while the commit waits for the prospect lock (race)", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      for (const mode of ["expires", "replaced"] as const) {
        await request(e, p1);
        const w = await e.login("worker"); const [c] = await claim(w);
        // hold the prospect row lock so the commit passes its fast pre-check, then blocks on the lock
        await e.owner.query("BEGIN"); await e.owner.query("SELECT 1 FROM prospects WHERE id = $1 FOR UPDATE", [p1]);
        const pending = commit(w, e, p1, c!.lease_token, { req: Number(c!.requested_seq), expected: (await rows(e, p1)).length }).then(() => "committed", (er: { code?: string }) => er.code ?? "error");
        await new Promise((r) => setTimeout(r, 400));
        if (mode === "expires") await e.owner.query("UPDATE intelligence_eval_queue SET lease_expires_at = clock_timestamp() - interval '1 second'");
        else await e.owner.query("UPDATE intelligence_eval_queue SET lease_token = gen_random_uuid()");
        await e.owner.query("COMMIT");
        expect(await pending, mode).toBe("SG001");
        await w.end();
        await e.owner.query("UPDATE intelligence_eval_queue SET status = 'idle', lease_token = NULL, lease_expires_at = NULL, lease_owner = NULL");
      }
      expect(await rows(e, p1)).toHaveLength(0);
    });
  });

  it("only a verified key basis makes a channel verified; an imported contact is merely unverified; FORCE row-level security is on for every new table", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      await e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1,$2,'sms',$3,1,'crm_import','crm:r', now() - interval '1 day')", [e.tenantA, p1, hex()]);
      await request(e, p1);
      const w = await e.login("worker"); const [c] = await claim(w);
      const snap = (await w.query("SELECT intelligence_eval_snapshot($1,$2,$3) s", [e.tenantA, p1, c!.lease_token])).rows[0].s;
      expect(snap.verification.sms).toBe("unverified");
      await w.end();
      const rls = (await e.owner.query("SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('intelligence_prospect_attributes','intelligence_evaluations','intelligence_eval_queue')")).rows;
      expect(rls).toHaveLength(3); for (const r of rls) expect(r, r.relname).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    });
  });
});
