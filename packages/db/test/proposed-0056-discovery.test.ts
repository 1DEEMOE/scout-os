import { randomUUID } from "node:crypto";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { applyFile, expectPg, hex, withP3Scratch, type P3Env } from "./p3-scratch";

/** Proposed 0056 on a disposable clone of the applied schema, driven through the REAL restricted app_user login. Synthetic data only. */
const H = hex("a");
const rows = async (c: pg.Client, q: string, p: unknown[] = []) => (await c.query(q, p)).rows;
async function source(c: pg.Client, kind = "overture_places") {
  return (await rows(c, "INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES (current_setting('app.tenant_id')::uuid, $1, 'Overture', 'CDLA-Permissive-2.0 and per-provider licences', 'test') RETURNING id", [kind]))[0].id as string;
}
const scan = (c: pg.Client, src: string, key = `scan:${randomUUID()}`, hash = H) =>
  rows(c, "INSERT INTO discovery_scans (tenant_id, source_id, idempotency_key, strategy_hash, reviewed_by) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, 'Dee') RETURNING id", [src, key, hash]).then((r) => r[0].id as string);
const entity = (c: pg.Client, scanId: string, o: Record<string, unknown> = {}) => {
  const e = { provider_entity_id: `e-${randomUUID()}`, dedupe_key: `dk-${randomUUID()}`, decision: "accepted", name: "Synthetic Fleet Co", category: "taxi_service", existence_confidence: 0.9, retention_until: new Date(Date.now() + 86400000 * 365), ...o };
  const cols = Object.keys(e);
  return rows(c, `INSERT INTO discovered_entities (tenant_id, scan_id, ${cols.join(", ")}) VALUES (current_setting('app.tenant_id')::uuid, $1, ${cols.map((_, i) => `$${i + 2}`).join(", ")}) RETURNING id`, [scanId, ...cols.map((k) => (e as Record<string, unknown>)[k])]).then((r) => r[0].id as string);
};
const finish = (c: pg.Client, id: string, status: string, extra = "") => c.query(`UPDATE discovery_scans SET status = $2, finished_at = now() ${extra} WHERE id = $1`, [id, status]);

describe("proposed 0056 discovery persistence (disposable PostgreSQL, real app_user)", () => {
  it("applies, is dependency-checked, and rolls back cleanly; rollback refuses to cascade-delete prospects", async () => {
    await withP3Scratch(async (e: P3Env) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined();
      const app = await e.login("app", e.tenantA);
      const src = await source(app); await scan(app, src);
      const refused = await applyFile(e.owner, "0056_discovery_persistence.down.sql");
      expect(refused).toMatch(/rollback refused/);
      expect(await rows(e.owner, "SELECT to_regclass('public.discovery_scans') IS NOT NULL AS ok")).toEqual([{ ok: true }]); // nothing half-rolled-back
      await app.query("RESET app.tenant_id"); await app.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      await app.query("DELETE FROM discovery_scans"); await app.query("DELETE FROM intelligence_sources WHERE kind = 'overture_places'");
      expect(await applyFile(e.owner, "0056_discovery_persistence.down.sql")).toBeUndefined();
      expect((await rows(e.owner, "SELECT to_regclass('public.discovery_scans') AS t"))[0].t).toBeNull();
      await expectPg(app, "INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES ($1, 'overture_places', 'x', 'y', 'z')", [e.tenantA], /check|violates/i); // constraint restored
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined(); // up/down/up
    }, { applyUp: false });
  }, 120_000);

  it("refuses to apply without its dependency", async () => {
    await withP3Scratch(async (e: P3Env) => {
      await e.owner.query("DROP TABLE prospects CASCADE");
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toMatch(/requires 0011/);
    }, { applyUp: false });
  }, 120_000);

  it("invariants: no intent, no consent, failed scans have no candidates, rejections keep no business details, finished scans are immutable", async () => {
    await withP3Scratch(async (e: P3Env) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined();
      const app = await e.login("app", e.tenantA); const src = await source(app); const s = await scan(app, src);
      await expectPg(app, "INSERT INTO discovered_entities (tenant_id, scan_id, provider_entity_id, dedupe_key, decision, name, buying_intent, retention_until) VALUES ($1,$2,'p','d','accepted','N','verified_intent', now())", [e.tenantA, s], /check/i);
      await expectPg(app, "INSERT INTO discovered_entities (tenant_id, scan_id, provider_entity_id, dedupe_key, decision, name, contact_state, retention_until) VALUES ($1,$2,'p','d','accepted','N','authorized', now())", [e.tenantA, s], /check/i);
      await expectPg(app, "INSERT INTO discovered_entities (tenant_id, scan_id, provider_entity_id, dedupe_key, decision, name, retention_until) VALUES ($1,$2,'p','d','rejected','Leaky Name', now())", [e.tenantA, s], /check/i);
      await entity(app, s, { provider_entity_id: "rej1", decision: "rejected", reject_reason: "outside_territory", name: null, category: "bakery" });
      await expectPg(app, "INSERT INTO discovered_entities (tenant_id, scan_id, provider_entity_id, dedupe_key, decision, retention_until) VALUES ($1,$2,'p2','d2','accepted', now())", [e.tenantA, s], /check/i); // accepted needs a name
      await expectPg(app, "UPDATE discovery_scans SET status = 'failed', finished_at = now(), candidates = 3 WHERE id = $1", [s], /check/i);
      await expectPg(app, "UPDATE discovery_scans SET status = 'succeeded', conditions = ARRAY['source_outage'], finished_at = now() WHERE id = $1", [s], /check/i);
      await expectPg(app, "UPDATE discovery_scans SET conditions = ARRAY['made_up'] WHERE id = $1", [s], /check/i);
      await expectPg(app, "UPDATE discovery_scans SET strategy_hash = $2 WHERE id = $1", [s, hex("b")], /immutable|permission denied/);
      await finish(app, s, "partial", ", conditions = ARRAY['unverifiable_category'], candidates = 2");
      await expectPg(app, "UPDATE discovery_scans SET status = 'succeeded', candidates = 9 WHERE id = $1", [s], /cannot be changed/);
      const s2 = await scan(app, src); await finish(app, s2, "succeeded", ", conditions = ARRAY['valid_category_no_local_businesses'], candidates = 0"); // valid, empty, NOT a failure
      expect((await rows(app, "SELECT status FROM discovery_scans WHERE id = $1", [s2]))[0].status).toBe("succeeded");
    }, { applyUp: false });
  }, 120_000);

  it("idempotency and concurrency: duplicate key refused; one running scan per strategy; concurrent inserts yield exactly one winner", async () => {
    await withP3Scratch(async (e: P3Env) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined();
      const a = await e.login("app", e.tenantA), b = await e.login("app", e.tenantA); const src = await source(a);
      await scan(a, src, "scan:same-key-1", hex("1"));
      await expectPg(a, "INSERT INTO discovery_scans (tenant_id, source_id, idempotency_key, strategy_hash, reviewed_by) VALUES ($1,$2,'scan:same-key-1',$3,'Dee')", [e.tenantA, src, hex("2")], /unique|duplicate/i);
      await expectPg(a, "INSERT INTO discovery_scans (tenant_id, source_id, idempotency_key, strategy_hash, reviewed_by) VALUES ($1,$2,'scan:other-key-2',$3,'Dee')", [e.tenantA, src, hex("1")], /unique|duplicate/i); // second running scan, same strategy
      const results = await Promise.allSettled([scan(a, src, "scan:race-aaaa", hex("3")), scan(b, src, "scan:race-bbbb", hex("3"))]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const s = await scan(a, src, "scan:ent-1111", hex("4")); const id = { provider_entity_id: "same", dedupe_key: "k" };
      await entity(a, s, id); await expectPg(a, "INSERT INTO discovered_entities (tenant_id, scan_id, provider_entity_id, dedupe_key, decision, name, retention_until) VALUES ($1,$2,'same','k','accepted','N', now())", [e.tenantA, s], /unique|duplicate/i);
      await finish(a, s, "succeeded", ", candidates = 1"); const s5 = await scan(a, src, "scan:next-0000", hex("4")); await entity(a, s5, id); // same entity in a later scan: history, allowed
      expect(await rows(a, "SELECT count(*)::int n FROM discovered_entities WHERE dedupe_key = 'k'")).toEqual([{ n: 2 }]);
    }, { applyUp: false });
  }, 120_000);

  it("tenant isolation and role privileges: tenant B sees nothing and cannot write into A; no-access role is denied; columns are limited", async () => {
    await withP3Scratch(async (e: P3Env) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined();
      const a = await e.login("app", e.tenantA), bC = await e.login("app", e.tenantB), none = await e.login("noaccess");
      const src = await source(a); const s = await scan(a, src); const ent = await entity(a, s);
      await a.query("INSERT INTO discovery_checkpoints (tenant_id, source_id, scope_key, dataset_release, last_success_scan_id, last_success_at) VALUES ($1,$2,'metro:atl','2026-11-18.0',$3, now())", [e.tenantA, src, s]);
      await a.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap) VALUES ($1,$2,'r1', 0.05)", [e.tenantA, ent]);
      for (const t of ["discovery_scans", "discovered_entities", "discovery_checkpoints", "discovery_research_tasks"]) {
        expect(await rows(bC, `SELECT count(*)::int n FROM ${t}`)).toEqual([{ n: 0 }]);
        await expectPg(none, `SELECT 1 FROM ${t}`, [], /permission denied/);
      }
      await expectPg(bC, "INSERT INTO discovery_scans (tenant_id, source_id, idempotency_key, strategy_hash, reviewed_by) VALUES ($1,$2,'scan:xtenant-1',$3,'x')", [e.tenantA, src, H], /row-level security|foreign key/i);
      await expectPg(bC, "INSERT INTO discovered_entities (tenant_id, scan_id, provider_entity_id, dedupe_key, decision, name, retention_until) VALUES ($1,$2,'x','x','accepted','N', now())", [e.tenantA, s], /row-level security/i);
      expect(await rows(bC, "DELETE FROM discovered_entities RETURNING 1")).toEqual([]); // RLS hides, so deletes nothing
      expect(await rows(a, "SELECT count(*)::int n FROM discovered_entities")).toEqual([{ n: 1 }]);
      await expectPg(a, "UPDATE discovered_entities SET name = 'Renamed'", [], /permission denied/);
      await expectPg(a, "UPDATE discovered_entities SET buying_intent = 'x'", [], /permission denied/);
      await expectPg(a, "DELETE FROM discovery_checkpoints", [], /permission denied/);
      await expectPg(a, "UPDATE discovery_research_tasks SET budget_usd_cap = 999", [], /permission denied/); // a worker cannot raise its own budget
    }, { applyUp: false });
  }, 120_000);

  it("checkpoints, research state, retention and erasure: prospect erasure detaches the entity; tenant erasure cascades everything", async () => {
    await withP3Scratch(async (e: P3Env) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined();
      const a = await e.login("app", e.tenantA); const src = await source(a); const s = await scan(a, src);
      const pid = (await rows(a, "INSERT INTO prospects (tenant_id, source_id, kind, name, dedupe_key, retention_until) VALUES ($1,$2,'organization','Synthetic Fleet Co','dk-1', now() + interval '1 year') RETURNING id", [e.tenantA, src]))[0].id;
      const ent = await entity(a, s, { prospect_id: pid, dedupe_key: "dk-1" });
      await finish(a, s, "succeeded", ", candidates = 1, rows_read = 10");
      // checkpoint upsert moves forward
      const up = (rel: string) => a.query("INSERT INTO discovery_checkpoints (tenant_id, source_id, scope_key, dataset_release, last_success_scan_id, last_success_at) VALUES ($1,$2,'metro:atl',$3,$4, now()) ON CONFLICT (tenant_id, source_id, scope_key) DO UPDATE SET dataset_release = EXCLUDED.dataset_release, last_success_at = EXCLUDED.last_success_at", [e.tenantA, src, rel, s]);
      await up("2026-11-18.0"); await up("2026-12-17.0"); expect(await rows(a, "SELECT dataset_release FROM discovery_checkpoints")).toEqual([{ dataset_release: "2026-12-17.0" }]);
      // research: one task per entity+version; done needs a result; running needs a lease; a failed task can be retried by update
      await a.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap) VALUES ($1,$2,'r1', 0.05)", [e.tenantA, ent]);
      await expectPg(a, "INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap) VALUES ($1,$2,'r1', 0.05)", [e.tenantA, ent], /unique|duplicate/i);
      await expectPg(a, "UPDATE discovery_research_tasks SET status = 'done'", [], /check/i); await expectPg(a, "UPDATE discovery_research_tasks SET status = 'running'", [], /check/i);
      await a.query("UPDATE discovery_research_tasks SET status = 'failed', attempts = attempts + 1"); await a.query("UPDATE discovery_research_tasks SET status = 'done', result = '{\"facts\":[]}'::jsonb");
      // erasing the prospect detaches the entity but keeps the audit row; the entity can then be deleted for the subject
      await a.query("DELETE FROM prospects WHERE id = $1", [pid]);
      expect(await rows(a, "SELECT prospect_id FROM discovered_entities WHERE id = $1", [ent])).toEqual([{ prospect_id: null }]);
      await a.query("DELETE FROM discovered_entities WHERE id = $1", [ent]);
      expect(await rows(a, "SELECT count(*)::int n FROM discovery_research_tasks")).toEqual([{ n: 0 }]); // research output goes with the entity
      // retention purge by date
      await entity(a, s, { retention_until: new Date(Date.now() - 1000) }); await entity(a, s);
      expect(await rows(a, "DELETE FROM discovered_entities WHERE retention_until < now() RETURNING 1")).toHaveLength(1);
      // tenant erasure cascades everything, other tenant untouched
      const b = await e.login("app", e.tenantB); const sb = await source(b); await scan(b, sb);
      await e.root.query(`DELETE FROM organizations WHERE id = '${e.tenantA}'`).catch(async () => { /* root may lack the DB; use owner */ await e.owner.query("DELETE FROM organizations WHERE id = $1", [e.tenantA]); });
      for (const t of ["discovery_scans", "discovered_entities", "discovery_checkpoints", "discovery_research_tasks"]) expect((await rows(e.owner, `SELECT count(*)::int n FROM ${t} WHERE tenant_id = $1`, [e.tenantA]))[0].n).toBe(0);
    }, { applyUp: false });
  }, 120_000);
});
