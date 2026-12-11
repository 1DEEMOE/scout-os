/* eslint-disable @typescript-eslint/no-explicit-any -- benchmark harness reads untyped EXPLAIN JSON and pg rows */
import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { DemandIndex, dedupeKey, type IngestInput } from "../../core/src/demand/index-store";
import { LEXICON } from "../../core/src/demand/lexicon";
import { tokens } from "../../core/src/demand/index-store";
import { SqlDemandRepository } from "../../core/src/demand/sql-repository";

/**
 * SQL index validation for PROPOSED migration 0060 on a DISPOSABLE database (create it from a template, apply 0060, drop it afterwards).
 * Skipped unless DEMAND_BENCH=1. Synthetic, seeded data only. Measures one machine; nothing here is a production capacity claim.
 *   DEMAND_BENCH=1 BENCH_DB=scratch_demand_perf BENCH_OUT=/tmp/bench.json npx vitest run test/proposed-0060-bench.test.ts
 */
const ON = process.env.DEMAND_BENCH === "1";
const DB = process.env.BENCH_DB ?? "scratch_demand_perf";
const ADMIN = `postgres://postgres@127.0.0.1:5432/${DB}`;
const APP = `postgres://app_user:app_dev_pw@127.0.0.1:5432/${DB}`;
const NOW = "2026-12-09T12:00:00.000Z";
const ATL = { lat: 33.749, lon: -84.388 };

const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]!; };

const PHRASES = LEXICON.flatMap((i) => i.services.flatMap((s) => s.synonyms)).filter((s) => !s.includes("-"));
const NOISE = ["office furniture delivery", "catering for staff event", "software license renewal", "uniform supply", "website redesign", "printing services", "pest control for kitchen", "security guard services", "elevator maintenance", "fence installation", "signage fabrication", "event tent rental"];
const KIND = { A: ["public_service_request", "fixture_public_requests"], B: ["procurement_notice", "fixture_procurement"], C: ["new_business_record", "fixture_registry"], D: ["business_listing", "fixture_registry"] } as const;

function gen(n: number, tenants: string[], seed: number, startIdx = 0): IngestInput[] {
  const r = rng(seed); const out: IngestInput[] = [];
  for (let i = 0; i < n; i++) {
    const tier = (["A", "A", "B", "B", "B", "C", "C", "D"] as const)[Math.floor(r() * 8)]!; const [kind, source] = KIND[tier];
    const svc = r() < 0.7 ? PHRASES[Math.floor(r() * PHRASES.length)]! : NOISE[Math.floor(r() * NOISE.length)]!;
    const idx = startIdx + i; const ref = `x${idx.toString(36)}`; const age = Math.floor(r() * 300);
    const published = new Date(Date.parse(NOW) - age * 86_400_000).toISOString();
    out.push({ tenantId: tenants[idx % tenants.length]!, sourceId: source, sourceRecordId: `r${idx}`, evidenceKind: kind as IngestInput["evidenceKind"], title: `${svc} ${tier === "B" ? "solicitation" : "request"} ${ref}`,
      evidenceExcerpt: `Synthetic notice ${ref}: ${svc} needed at a site in the metro area; vendors are invited to respond with pricing and availability.`, requestedService: svc, organizationName: `Synthetic Org ${ref}`,
      areaText: "Metro Atlanta, GA", location: r() < 0.9 ? { lat: ATL.lat + (r() - 0.5) * 1.2, lon: ATL.lon + (r() - 0.5) * 1.4 } : null, publishedAt: published,
      expiresAt: tier === "A" || tier === "B" ? new Date(Date.parse(published) + (10 + Math.floor(r() * 120)) * 86_400_000).toISOString() : null, retrievedAt: NOW, commercial: true });
  }
  return out;
}
const COLS = ["id", "tenant_id", "source_id", "source_record_id", "source_policy_version", "synthetic", "evidence_kind", "tier", "title", "evidence_excerpt", "requested_service", "organization_name", "area_text", "lat", "lon", "published_at", "retrieved_at", "expires_at", "retain_until", "source_confidence", "commercial", "dedupe_key", "verification"] as const;
const TIER_OF = (k: string) => (k === "public_service_request" || k === "quote_request" ? "A" : k === "procurement_notice" ? "B" : k === "new_business_record" ? "C" : "D");
const row = (i: IngestInput) => [`dm_${sha(`${i.tenantId}|${i.sourceId}|${i.sourceRecordId}`).slice(0, 24)}`, i.tenantId, i.sourceId, i.sourceRecordId, "2026-12-01.1", true, i.evidenceKind, TIER_OF(i.evidenceKind), i.title, i.evidenceExcerpt, i.requestedService, i.organizationName, i.areaText, i.location?.lat ?? null, i.location?.lon ?? null, i.publishedAt, i.retrievedAt, i.expiresAt, new Date(Date.parse(i.publishedAt ?? NOW) + 365 * 86_400_000).toISOString(), 70, true, dedupeKey(i), "verified"];
async function insertRows(c: pg.Client | pg.PoolClient, rows: IngestInput[], conflict = false): Promise<number> {
  let n = 0;
  for (let b = 0; b < rows.length; b += 1500) {
    const slice = rows.slice(b, b + 1500); const params: unknown[] = []; const vals = slice.map((r, k) => { params.push(...row(r)); return `(${COLS.map((_, j) => `$${k * COLS.length + j + 1}`).join(",")})`; });
    const res = await c.query(`INSERT INTO demand_records (${COLS.join(",")}) VALUES ${vals.join(",")}${conflict ? " ON CONFLICT DO NOTHING" : ""}`, params); n += res.rowCount ?? 0;
  }
  return n;
}

const SEARCH = `
SELECT r.id, r.tenant_id, r.tier, ts_rank(r.search_vector, qq.q) AS rank, demand_distance_miles($3::float8, $4::float8, r.lat, r.lon) AS dist
FROM demand_records r, (SELECT to_tsquery('english', $1) AS q) qq
WHERE r.tenant_id = $2::uuid AND r.availability = 'open' AND NOT r.suppressed AND r.tier IN ('A','B')
  AND (r.expires_at IS NULL OR r.expires_at > $6::timestamptz)
  AND coalesce(r.published_at, r.retrieved_at) >= CASE r.tier WHEN 'A' THEN $6::timestamptz - interval '14 days' ELSE $6::timestamptz - interval '90 days' END
  AND r.lat BETWEEN $3::float8 - $7::float8 AND $3::float8 + $7::float8 AND r.lon BETWEEN $4::float8 - $8::float8 AND $4::float8 + $8::float8
  AND demand_distance_miles($3::float8, $4::float8, r.lat, r.lon) <= $5::float8
  AND r.search_vector @@ qq.q
ORDER BY rank DESC, r.id LIMIT $9`;
const tsq = (words: string[]) => words.map((w) => w.replace(/[^a-z0-9]/g, "")).filter(Boolean).join(" | ");
const QUERIES = LEXICON.map((i) => tsq([...new Set(i.services.flatMap((s) => s.synonyms).flatMap((s) => s.toLowerCase().split(/\s+/)).filter((w) => w.length > 3 && (process.env.BENCH_KEEP_STOP === "1" || tokens(w).length > 0)))].slice(0, 12)));
const RADIUS = 30; const dLat = RADIUS / 69; const dLon = RADIUS / (69 * Math.cos((ATL.lat * Math.PI) / 180));
const args = (t: string, qi: number, limit = 50) => [QUERIES[qi % QUERIES.length], t, ATL.lat, ATL.lon, RADIUS, NOW, dLat, dLon, limit];
async function asTenant<T>(c: pg.PoolClient | pg.Client, tenant: string, f: () => Promise<T>): Promise<T> { await c.query("BEGIN"); try { await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]); const v = await f(); await c.query("COMMIT"); return v; } catch (e) { await c.query("ROLLBACK"); throw e; } }
function planSummary(node: any, acc: { nodes: string[]; indexes: string[] } = { nodes: [], indexes: [] }) { acc.nodes.push(node["Node Type"]); if (node["Index Name"]) acc.indexes.push(node["Index Name"]); for (const c of node.Plans ?? []) planSummary(c, acc); return acc; }

describe.skipIf(!ON)("0060 on a disposable database", () => {
  it("correctness parity, latency at 5k/25k/100k, plans, sizes, concurrency", async () => {
    const admin = new pg.Client({ connectionString: ADMIN }); await admin.connect();
    const pool = new pg.Pool({ connectionString: APP, max: 10 });
    const out: Record<string, unknown> = { env: {}, sizes: {}, parity: {}, concurrency: {} };
    try {
      const env = (await admin.query("select version() v, current_setting('shared_buffers') sb, current_setting('work_mem') wm, current_setting('max_parallel_workers_per_gather') pw")).rows[0]; out.env = { ...env, db: DB, cpus: (await import("node:os")).cpus().length, ramGB: Math.round((await import("node:os")).totalmem() / 2 ** 30) };
      expect((await admin.query("select to_regclass('public.demand_records') t")).rows[0].t).toBe("demand_records");
      const tenants = Array.from({ length: 20 }, () => randomUUID());
      await admin.query(`INSERT INTO organizations (id, name) SELECT unnest($1::uuid[]), 'bench'`, [tenants]);
      const T0 = tenants[0]!;

      // ---- parity: identical records in SQL and in the in-memory index, one tenant, 5,000 records
      await admin.query("TRUNCATE demand_records, demand_suppressions, demand_events");
      const par = gen(5000, [T0], 11); const mem = new DemandIndex("fixture"); let memOk = 0;
      for (const p of par) { const r = mem.ingest(p); if (r.ok) memOk++; }
      await insertRows(admin, par, true); await admin.query("ANALYZE demand_records");
      const parityRows: Array<{ q: number; sql: number; mem: number; both: number; sqlOnly: number; memOnly: number }> = [];
      for (let qi = 0; qi < LEXICON.length; qi++) {
        const c = await pool.connect(); let ids: string[];
        try { ids = await asTenant(c, T0, async () => (await c.query(SEARCH, args(T0, qi, 100000))).rows.map((x) => x.id as string)); } finally { c.release(); }
        const svcTokens = QUERIES[qi]!.split(" | ");
        const hits = mem.search({ tenantId: T0, now: NOW, serviceTokens: svcTokens, tiers: ["A", "B"], center: ATL, radiusMiles: RADIUS, freshnessDays: { A: 14, B: 90 }, limit: 100000 });
        const memIds = new Set(hits.map((h) => h.record.id)); const sqlSet = new Set(ids);
        const both = [...sqlSet].filter((x) => memIds.has(x)).length;
        if (sqlSet.size !== both) { const extra = [...sqlSet].filter((x) => !memIds.has(x)).slice(0, 3); const rr = (await admin.query("select requested_service, title from demand_records where id = any($1)", [extra])).rows; (out as any).paritySample = [...((out as any).paritySample ?? []), { q: qi, query: QUERIES[qi], extra: rr }]; }
        parityRows.push({ q: qi, sql: sqlSet.size, mem: memIds.size, both, sqlOnly: sqlSet.size - both, memOnly: memIds.size - both });
      }
      out.parity = { records: par.length, memIngested: memOk, perQuery: parityRows, totals: parityRows.reduce((a, r) => ({ sql: a.sql + r.sql, mem: a.mem + r.mem, both: a.both + r.both }), { sql: 0, mem: 0, both: 0 }) };

      // ---- scale: multi-tenant latency, plans, sizes
      for (const cfg of [{ size: 5000, single: false }, { size: 25000, single: false }, { size: 100000, single: false }, { size: 100000, single: true }]) {
        const size = cfg.size; const label = cfg.single ? `${size}-one-tenant` : String(size); const tset = cfg.single ? [T0] : tenants;
        await admin.query("TRUNCATE demand_records CASCADE");
        const t0 = performance.now(); let loaded = 0;
        for (let b = 0; b < size; b += 10000) loaded += await insertRows(admin, gen(Math.min(10000, size - b), tset, 100 + b, b), true);
        const loadMs = performance.now() - t0; await admin.query("ANALYZE demand_records");
        const lat: number[] = []; let returned = 0;
        const c = await pool.connect();
        try {
          for (let i = 0; i < 130; i++) { const t = performance.now(); const rows = await asTenant(c, T0, async () => (await c.query(SEARCH, args(T0, i, 50))).rows); const d = performance.now() - t; if (i >= 30) { lat.push(d); returned += rows.length; } for (const r of rows) expect(r.tenant_id).toBe(T0); }
          // The application path: SqlDemandRepository.search (same statement shape the product uses), tenant context set per call, bounded to 50 results.
          const repo = new SqlDemandRepository(async (text, params) => { await c.query("SELECT set_config('app.tenant_id', $1, false)", [T0]); return { rows: (await c.query(text, params as unknown[])).rows }; }, "fixture");
          const repoLat: number[] = [];
          for (let i = 0; i < 130; i++) { const t = performance.now(); const hits = await repo.search({ tenantId: T0, now: NOW, serviceTokens: QUERIES[i % QUERIES.length]!.split(" | "), tiers: ["A", "B"], center: ATL, radiusMiles: RADIUS, freshnessDays: { A: 14, B: 90 }, limit: 50 }); const d = performance.now() - t; if (i >= 30) repoLat.push(d); for (const h of hits) expect(h.record.tenantId).toBe(T0); }
          const plan = await asTenant(c, T0, async () => (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${SEARCH}`, args(T0, 0, 50))).rows[0]["QUERY PLAN"][0]);
          const ps = planSummary(plan.Plan);
          const sz = (await admin.query(`select pg_total_relation_size('demand_records')::bigint total, pg_relation_size('demand_records')::bigint heap, (select json_object_agg(indexrelname, pg_relation_size(indexrelid)) from pg_stat_user_indexes where relname='demand_records') idx`)).rows[0];
          (out.sizes as any)[label] = { repoSearch: { medianMs: +q(repoLat, 0.5).toFixed(2), p95Ms: +q(repoLat, 0.95).toFixed(2), samples: repoLat.length }, loaded, loadMs: Math.round(loadMs), loadRowsPerSec: Math.round(loaded / (loadMs / 1000)), tenantRows: (await admin.query("select count(*)::int n from demand_records where tenant_id=$1", [T0])).rows[0].n, searches: lat.length, medianMs: +q(lat, 0.5).toFixed(2), p95Ms: +q(lat, 0.95).toFixed(2), maxMs: +Math.max(...lat).toFixed(2), avgReturned: +(returned / lat.length).toFixed(1), planExecMs: plan["Execution Time"], planningMs: plan["Planning Time"], planNodes: [...new Set(ps.nodes)], planIndexes: [...new Set(ps.indexes)], sharedHit: plan.Plan["Shared Hit Blocks"], sharedRead: plan.Plan["Shared Read Blocks"], totalMB: +(Number(sz.total) / 2 ** 20).toFixed(1), heapMB: +(Number(sz.heap) / 2 ** 20).toFixed(1), indexMB: Object.fromEntries(Object.entries(sz.idx as Record<string, number>).map(([k, v]) => [k, +(Number(v) / 2 ** 20).toFixed(2)])) };
        } finally { c.release(); }
      }

      // ---- concurrency at 100k: parallel searches while ingesting, withdrawing and double-ingesting the same record
      const errors: string[] = []; let searches = 0; let leaks = 0; const lat: number[] = [];
      const searcher = async (w: number) => { const c = await pool.connect(); try { for (let i = 0; i < 40; i++) { const tenant = tenants[(w + i) % 3]!; const t = performance.now(); const rows = await asTenant(c, tenant, async () => (await c.query(SEARCH, args(tenant, i + w, 50))).rows); lat.push(performance.now() - t); searches++; for (const r of rows) if (r.tenant_id !== tenant) leaks++; } } catch (e) { errors.push(`search ${w}: ${(e as Error).message}`); } finally { c.release(); } };
      const ingester = async (w: number) => { try { for (let b = 0; b < 4; b++) await insertRows(admin, gen(300, tenants, 900 + w * 50 + b, 1_000_000 + w * 100_000 + b * 1000), true); } catch (e) { errors.push(`ingest ${w}: ${(e as Error).message}`); } };
      const withdrawer = async () => { const c = new pg.Client({ connectionString: ADMIN }); await c.connect(); try { for (let i = 0; i < 20; i++) await c.query("UPDATE demand_records SET availability='withdrawn', communication='not_permitted' WHERE id IN (SELECT id FROM demand_records WHERE tenant_id=$1 AND availability='open' ORDER BY id LIMIT 25)", [T0]); } catch (e) { errors.push(`withdraw: ${(e as Error).message}`); } finally { await c.end(); } };
      const dup = gen(1, [T0], 777, 5_000_000)[0]!; const dupClient = async () => { const c = new pg.Client({ connectionString: ADMIN }); await c.connect(); try { return await insertRows(c, [dup], true); } finally { await c.end(); } };
      const wall0 = performance.now();
      const results = await Promise.all([searcher(0), searcher(1), searcher(2), searcher(3), searcher(4), searcher(5), searcher(6), searcher(7), ingester(1), ingester(2), withdrawer(), Promise.all(Array.from({ length: 6 }, dupClient))]);
      const dupResults = results[results.length - 1] as number[];
      const wallMs = performance.now() - wall0;
      const dupWinners = dupResults.reduce((a, b) => a + b, 0);
      const stillOpenWithdrawn = (await admin.query("select count(*)::int n from demand_records where availability='withdrawn' and communication <> 'not_permitted'")).rows[0].n;
      out.concurrency = { searchers: 8, searchesRun: searches, searchMedianMs: +q(lat, 0.5).toFixed(2), searchP95Ms: +q(lat, 0.95).toFixed(2), wallMs: Math.round(wallMs), errors, crossTenantLeaks: leaks, sameRecordInsertedByConcurrentWriters: dupWinners, withdrawnButContactable: stillOpenWithdrawn };
      expect(errors).toEqual([]); expect(leaks).toBe(0); expect(dupWinners).toBe(1); expect(stillOpenWithdrawn).toBe(0);
    } finally {
      if (process.env.BENCH_OUT) writeFileSync(process.env.BENCH_OUT, JSON.stringify(out, null, 1));
      await pool.end(); await admin.end();
    }
  }, 900_000);
});
