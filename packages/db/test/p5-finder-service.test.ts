import { randomBytes, randomUUID } from "node:crypto";
import { PgDialect } from "drizzle-orm/pg-core";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { readEvaluationDetail, readEvaluations, runEvaluationPass } from "../../core/src/index";
import { createEvalStore } from "../src/index";
import { applyFile, urlFor, withP3Scratch, type P3Env } from "./p3-scratch";

/** Lead Finder read model through the REAL restricted app_user login on a disposable database (synthetic data only). */
const hex = () => randomBytes(32).toString("hex");
const dialect = new PgDialect();
const asTx = (c: pg.Client) => ({ execute: async (q: Parameters<PgDialect["sqlToQuery"]>[0]) => { const { sql, params } = dialect.sqlToQuery(q); const r = await c.query(sql, params as unknown[]); return { rows: r.rows }; } });
const workerUrl = (e: P3Env) => urlFor(e.db, "t0049_p3_worker", "pwt0049_p3_worker");

async function seed(e: P3Env) {
  for (const f of ["0050_communication_ledger.sql", "0052_identity_resolution.sql", "0053_intelligence_evaluation.sql"]) expect(await applyFile(e.owner, f), f).toBeUndefined();
  await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
  const src = (await e.owner.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES ($1,'crm_contacts','s','synthetic','t') RETURNING id", [e.tenantA])).rows[0].id as string;
  const ids: string[] = [];
  for (let i = 0; i < 7; i++) {
    const p = (await e.owner.query("INSERT INTO prospects (tenant_id, source_id, name, dedupe_key, state, county, retention_until) VALUES ($1,$2,$3,$4,'TX','Dallas', now() + interval '30 days') RETURNING id", [e.tenantA, src, i === 0 ? "Per%cent_Name" : `Synthetic ${i}`, randomUUID()])).rows[0].id as string;
    ids.push(p);
    if (i < 4) await e.owner.query("INSERT INTO intelligence_prospect_attributes (tenant_id, prospect_id, attribute, value, source, evidence_ref) VALUES ($1,$2,'industry','warehouse','staff_entered','staff:n')", [e.tenantA, p]);
    await e.owner.query("SELECT intelligence_request_eval($1,$2,'seed')", [e.tenantA, p]);
  }
  const es = createEvalStore(workerUrl(e))!;
  await runEvaluationPass({ store: es, workerId: "f1", now: () => new Date(), limit: 50 }); await es.close();
  return ids;
}
describe("Lead Finder read model (restricted app_user, disposable PG)", () => {
  it("lists with search, filter, sort and pagination; search wildcards are literal; no invented rows", async () => {
    await withP3Scratch(async (e) => {
      const ids = await seed(e); const app = await e.login("app", e.tenantA);
      const all = await readEvaluations(asTx(app), e.tenantA, { pageSize: 5 });
      expect(all).toMatchObject({ ready: true, total: 7, page: 1, pageSize: 5 });
      if (!all.ready) throw new Error("not ready");
      expect(all.items).toHaveLength(5);
      const p2 = await readEvaluations(asTx(app), e.tenantA, { pageSize: 5, page: 2 });
      if (!p2.ready) throw new Error("not ready");
      expect(p2.items).toHaveLength(2);
      expect(new Set([...all.items, ...p2.items].map((r) => r.prospectId)).size).toBe(7);
      for (const r of [...all.items, ...p2.items]) { expect(["hot", "warm", "nurture", "new", "unqualified"]).toContain(r.classification); expect(r.priority).toBeGreaterThanOrEqual(1); expect(r.priority).toBeLessThanOrEqual(10); }
      const pri = all.items.map((r) => r.priority); expect([...pri].sort((a, b) => b - a)).toEqual(pri);
      const lit = await readEvaluations(asTx(app), e.tenantA, { q: "Per%cent" });
      if (!lit.ready) throw new Error("not ready"); expect(lit.items.map((r) => r.prospectId)).toEqual([ids[0]]);
      expect((await readEvaluations(asTx(app), e.tenantA, { q: "%" }) as { total: number }).total).toBe(1);   // % is literal, not "match everything"
      expect((await readEvaluations(asTx(app), e.tenantA, { classification: "hot" }) as { total: number }).total).toBe(0);   // synthetic data has no verified intent: nothing is Hot
      await expect(readEvaluations(asTx(app), e.tenantA, { sort: "bogus" as never })).rejects.toThrow();
      await expect(readEvaluations(asTx(app), e.tenantA, { pageSize: 5000 })).rejects.toThrow();
      await app.end();
    });
  }, 180_000);

  it("tenant isolation: another tenant sees nothing and cannot load detail; detail recomputes the CURRENT recommendation against live suppression", async () => {
    await withP3Scratch(async (e) => {
      const ids = await seed(e); const a = await e.login("app", e.tenantA), b = await e.login("app", e.tenantB);
      expect(await readEvaluations(asTx(b), e.tenantB, {})).toMatchObject({ ready: true, total: 0, items: [] });
      expect(await readEvaluationDetail(asTx(b), e.tenantB, ids[1]!, new Date())).toEqual({ ready: true, found: false });
      expect(await readEvaluationDetail(asTx(b), e.tenantA, ids[1]!, new Date())).toEqual({ ready: true, found: false });   // even naming tenant A: RLS hides it
      const d = await readEvaluationDetail(asTx(a), e.tenantA, ids[1]!, new Date());
      if (!d.ready || !d.found) throw new Error("expected detail");
      expect(d.history.length).toBeGreaterThanOrEqual(1);
      expect(d.evaluation.fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(d.current.suppression).toEqual({ email: "none", sms: "none", voice: "none" });
      expect(d.current.changedSinceStored).toBe(false);   // nothing changed since the evaluation: no false "rules changed" notice (key order of stored jsonb must not matter)
      expect(JSON.stringify(d)).not.toMatch(/@|\b\d{10}\b/);   // no raw contact values
      // a STOP recorded after the evaluation is reflected immediately in the current recommendation
      const h = hex();
      await e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1,$2,'sms',$3,1,'crm_import','crm:r', now() - interval '1 day')", [e.tenantA, ids[1], h]);
      await e.owner.query("INSERT INTO communication_ledger (tenant_id, channel, entry_kind, contact_key, contact_key_version, source, idempotency_key) VALUES ($1,'sms','suppress',$2,1,'stop_keyword','stop-fn-0001')", [e.tenantA, h]);
      const d2 = await readEvaluationDetail(asTx(a), e.tenantA, ids[1]!, new Date());
      if (!d2.ready || !d2.found) throw new Error("expected detail");
      expect(d2.current.suppression.sms).toBe("suppressed");
      expect(d2.current.nextAction.code).toBe("do_not_contact");
      expect(d2.current.nextAction.authorized).toBe(false);
      expect(d2.current.changedSinceStored).toBe(true);
      await expect(readEvaluationDetail(asTx(a), e.tenantA, "not-a-uuid", new Date())).rejects.toThrow();
      await a.end(); await b.end();
    });
  }, 180_000);

  it("reports not-ready (never creates schema) when 0053 is not installed", async () => {
    await withP3Scratch(async (e) => {
      const app = await e.login("app", e.tenantA);
      expect(await readEvaluations(asTx(app), e.tenantA, {})).toEqual({ ready: false });
      expect(await readEvaluationDetail(asTx(app), e.tenantA, randomUUID(), new Date())).toEqual({ ready: false });
      await app.end();
    });
  }, 120_000);
});
