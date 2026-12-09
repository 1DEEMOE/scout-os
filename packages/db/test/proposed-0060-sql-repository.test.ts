import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DemandIndex } from "../../core/src/demand/index-store";
import { NOW, PLACES, SCENARIOS, backgroundNoise, type Scenario } from "../../core/src/demand/fixtures";
import { planSearch } from "../../core/src/demand/planner";
import { parseSupply } from "../../core/src/demand/supply";
import { runSearch, runSearchOver, type ResultsPage } from "../../core/src/demand/results";
import { deriveChecks } from "../../core/src/demand/verify";
import { SqlDemandRepository, type Run } from "../../core/src/demand/sql-repository";

/**
 * SQL repository parity on a DISPOSABLE database (proposed 0060 applied to a throw-away DB, dropped afterwards; no persistent migration is applied anywhere).
 * Opt-in: DEMAND_SQL=1 npx vitest run packages/db/test/proposed-0060-sql-repository.test.ts
 * For every industry scenario the SQL path must return the same opportunities, in the same buckets and order, as the in-memory path.
 */
const ON = process.env.DEMAND_SQL === "1";
const DB = "scratch_demand_sqlrepo";
const base = (db: string, user = "postgres", pw = "") => `postgres://${user}${pw ? ":" + pw : ""}@127.0.0.1:${process.env.PGPORT_TEST ?? "5432"}/${db}`;
const d = ON ? describe : describe.skip;

let admin: pg.Client, scratch: pg.Client, app: pg.Client;
const tenantA = randomUUID(), tenantB = randomUUID();

const runFor = (tenant: string): Run => async (text, params) => {
  await app.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]);
  const r = await app.query(text, params as unknown[]);
  return { rows: r.rows };
};
const ids = (p: ResultsPage) => Object.entries(p.buckets).map(([b, l]) => `${b}:${l.map((m) => m.record.id).join(",")}`);

async function load(s: Scenario, tenant: string, repo: SqlDemandRepository, mem: DemandIndex): Promise<void> {
  const noise = backgroundNoise(s.backgroundNoise);
  for (const f of [...s.records.map((x) => x.input), ...noise]) {
    const input = { ...f, tenantId: tenant, retrievedAt: NOW };
    const a = mem.ingest(input);
    const b = await repo.ingest(input);
    expect(b.ok, `${f.sourceRecordId}: memory=${a.ok} sql=${b.ok}`).toBe(a.ok);
  }
  const checks = deriveChecks({ sourceKnown: true, sourceUsable: true, evidenceUrlPresentOrNotRequired: true, open: true, serviceMatches: true, withinArea: true, publishedWithinFreshness: true, duplicateOf: null, expired: false, suppressed: false });
  for (const f of s.records) {
    const id = DemandIndex.recordId(tenant, f.input.sourceId, f.input.sourceRecordId);
    if (!mem.get(tenant, id)) continue;
    if (f.verify) {
      for (const e of [{ type: "begin_verification" }, { type: "verify", checks }] as const) { mem.apply(tenant, id, e, NOW); await repo.apply(tenant, id, e, NOW, "test"); }
    }
    const c = { type: "set_compatibility", value: "compatible" } as const;
    mem.apply(tenant, id, c, NOW); await repo.apply(tenant, id, c, NOW, "test");
    if (f.withdrawAfterIngest) { mem.withdraw(tenant, f.input.sourceId, f.input.sourceRecordId, NOW); await repo.apply(tenant, id, { type: "withdraw" }, NOW, "test"); }
  }
}

d("SqlDemandRepository on proposed 0060 (disposable database)", () => {
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: base("postgres") }); await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`);
    const adm = new pg.Client({ connectionString: base(DB) }); await adm.connect(); scratch = adm;
    await adm.query("CREATE TABLE organizations (id uuid PRIMARY KEY)");
    await adm.query(`INSERT INTO organizations VALUES ('${tenantA}'), ('${tenantB}')`);
    await adm.query("CREATE FUNCTION app_current_tenant() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$");
    await adm.query("GRANT SELECT ON organizations TO app_user");
    await adm.query(readFileSync(path.resolve(import.meta.dirname, "../proposed/0060_demand_index.sql"), "utf8"));
    app = new pg.Client({ connectionString: base(DB, "app_user", "app_dev_pw") }); await app.connect();
  }, 60_000);
  afterAll(async () => { await app?.end(); await scratch?.end(); await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.end(); });

  it("is installed and inert-detectable", async () => { expect(await new SqlDemandRepository(runFor(tenantA)).installed()).toBe(true); });

  for (const s of SCENARIOS) {
    it(`parity with the in-memory path: ${s.id}`, async () => {
      const mem = new DemandIndex("fixture");
      const t = randomUUID(); await scratch.query("INSERT INTO organizations VALUES ($1)", [t]); // a fresh tenant per scenario keeps scenarios independent
      const r2 = new SqlDemandRepository(runFor(t), "fixture");
      await load(s, t, r2, mem);
      const supply = parseSupply(s.supplyText, { center: s.center, confirmedBy: "synthetic-owner" });
      const plan = planSearch(s.request, { profile: supply, mode: "fixture", centerFor: (p) => PLACES[p.toLowerCase()] ?? null });
      const m = runSearch(mem, t, supply, plan, NOW);
      const q = await runSearchOver(r2, t, supply, plan, NOW);
      expect(ids(q)).toEqual(ids(m));
      expect(Object.values(q.buckets).flat().length).toBeGreaterThan(0);
    }, 60_000);
  }

  const mk = (tenant: string, ref: string, over: Record<string, unknown> = {}) => ({ tenantId: tenant, sourceId: "fixture_public_requests", sourceRecordId: ref, evidenceKind: "public_service_request" as const, title: "Windshield replacement needed", evidenceExcerpt: "Synthetic notice for windshield replacement.", evidenceUrl: "https://synthetic.invalid/x", requestedService: "windshield replacement", organizationName: `Org ${ref}`, areaText: "Atlanta, GA", location: { lat: 33.75, lon: -84.39 }, publishedAt: "2026-12-05T00:00:00.000Z", retrievedAt: NOW, expiresAt: null, commercial: true, ...over });
  const q = (tenant: string) => ({ tenantId: tenant, now: NOW, serviceTokens: ["windshield", "replacement"], center: { lat: 33.749, lon: -84.388 }, radiusMiles: 30, includeClosed: true, limit: 5000 });

  it("tenant isolation: another tenant's rows are invisible, even when asked for by id or tenant", async () => {
    const t1 = randomUUID(), t2 = randomUUID();
    for (const t of [t1, t2]) await scratch.query("INSERT INTO organizations VALUES ($1)", [t]);
    const r1 = new SqlDemandRepository(runFor(t1), "fixture"), r2 = new SqlDemandRepository(runFor(t2), "fixture");
    const a = await r1.ingest(mk(t1, "iso-1")); expect(a.ok).toBe(true);
    expect((await r1.search(q(t1))).length).toBe(1);
    expect((await r2.search(q(t2))).length).toBe(0);
    expect((await r2.search(q(t1))).length).toBe(0);        // wrong tenant id under another tenant's context: RLS yields nothing
    if (a.ok) expect(await r2.get(t1, a.record.id)).toBeNull();
    expect(await r2.size(t1)).toBe(0);
  });
  it("duplicates are never inserted twice", async () => {
    const t = randomUUID(); await scratch.query("INSERT INTO organizations VALUES ($1)", [t]);
    const r = new SqlDemandRepository(runFor(t), "fixture");
    expect((await r.ingest(mk(t, "dup-1"))).ok).toBe(true);
    const again = await r.ingest(mk(t, "dup-1")); expect(again.ok && again.action).toBe("unchanged");
    const syndicated = await r.ingest(mk(t, "dup-2", { organizationName: "Org dup-1" })); expect(syndicated.ok).toBe(false);
    expect(await r.size(t)).toBe(1);
  });
  it("suppressed, withdrawn and expired records are not retrieved", async () => {
    const t = randomUUID(); await scratch.query("INSERT INTO organizations VALUES ($1)", [t]);
    const r = new SqlDemandRepository(runFor(t), "fixture");
    const ids2: string[] = [];
    for (const ref of ["s1", "s2", "s3", "s4"]) { const x = await r.ingest(mk(t, ref, ref === "s3" ? { publishedAt: "2026-11-20T00:00:00.000Z", expiresAt: "2026-12-01T00:00:00.000Z" } : {})); if (x.ok) ids2.push(x.record.id); }
    expect((await r.search(q(t))).length).toBe(3);   // the already-expired one is not offered
    await r.apply(t, ids2[0]!, { type: "suppress" }, NOW, "test");
    await r.apply(t, ids2[1]!, { type: "withdraw" }, NOW, "test");
    const left = await r.search(q(t));
    expect(left.map((h) => h.record.id)).toEqual([ids2[3]]);
  });
  it("suppression cannot be undone in the database and the lifecycle guard rejects illegal reopening", async () => {
    const t = randomUUID(); await scratch.query("INSERT INTO organizations VALUES ($1)", [t]);
    const r = new SqlDemandRepository(runFor(t), "fixture");
    const x = await r.ingest(mk(t, "g1")); if (!x.ok) throw new Error("setup");
    await r.apply(t, x.record.id, { type: "suppress" }, NOW, "test");
    await expect(runFor(t)("UPDATE demand_records SET suppressed = false WHERE tenant_id = $1 AND id = $2", [t, x.record.id])).rejects.toThrow(/suppression is permanent/);
  });
  it("stable ranking and a bounded limit: repeated queries return the same order", async () => {
    const t = randomUUID(); await scratch.query("INSERT INTO organizations VALUES ($1)", [t]);
    const r = new SqlDemandRepository(runFor(t), "fixture");
    for (let i = 0; i < 30; i++) await r.ingest(mk(t, `p${i}`));
    const a = await r.search({ ...q(t), limit: 10 }), b = await r.search({ ...q(t), limit: 10 });
    expect(a.length).toBe(10);
    expect(a.map((h) => h.record.id)).toEqual(b.map((h) => h.record.id));
  });
  it("concurrent ingestion and retrieval do not error or return another tenant's rows", async () => {
    const t = randomUUID(); await scratch.query("INSERT INTO organizations VALUES ($1)", [t]);
    const pool = new pg.Pool({ connectionString: base(DB, "app_user", "app_dev_pw"), max: 6 });
    const runPool = (tenant: string): Run => async (text, params) => { const c = await pool.connect(); try { await c.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]); const r = await c.query(text, params as unknown[]); return { rows: r.rows }; } finally { c.release(); } };
    const repo = new SqlDemandRepository(runPool(t), "fixture");
    const writes = Array.from({ length: 40 }, (_, i) => repo.ingest(mk(t, `c${i}`)));
    const reads = Array.from({ length: 40 }, () => repo.search(q(t)));
    const out = await Promise.all([...writes, ...reads]);
    expect(out.slice(0, 40).every((x) => (x as { ok: boolean }).ok)).toBe(true);
    for (const h of out.slice(40) as Array<Array<{ record: { tenantId: string } }>>) for (const x of h) expect(x.record.tenantId).toBe(t);
    expect((await repo.search(q(t))).length).toBe(40);
    await pool.end();
  }, 60_000);
});
