import { execFileSync } from "node:child_process";
import { closePool, withTenant, type Tx } from "@wos/db";
import { attribute, DEFAULT_POLICY, effective, loadEvents, loadRevenueReport } from "../../../packages/core/src/discovery";

/**
 * Where the revenue report's time goes, step by step, against a wos_perf_<N> database as the application role (row-level security on).
 * Laboratory measurement. Methodology: docs/apex/39-batch-g-performance.md. Prints JSON.
 */
const url = process.env.DATABASE_URL ?? "";
const dbName = decodeURIComponent(new URL(url).pathname.slice(1));
if (!/^wos_perf_(100|1000|10000|50000)$/.test(dbName)) throw new Error(`refusing ${dbName}`);
const admin = (sql: string) => execFileSync("psql", [`postgres://postgres@127.0.0.1:5432/${dbName}`, "-X", "-tA", "-c", sql]).toString().trim();
if (admin("SELECT shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')") !== "nodwright-disposable-perf:v1") throw new Error("perf marker missing");
const org = admin("SELECT tenant_id FROM discovered_entities GROUP BY 1 ORDER BY count(*) DESC LIMIT 1");
const RUNS = 7, med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1]!;
type Raw = { query: (sql: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };
const raw = (tx: Tx) => (tx as unknown as { raw: Raw }).raw;
const steps: Record<string, number[]> = {}; let eventCount = 0, eventBytes = 0, entityCount = 0, memMB = 0;
const lap = (k: string, t: number) => { (steps[k] ??= []).push(performance.now() - t); };
for (let i = 0; i < RUNS; i++) {
  await withTenant(org, async (tx) => {
    const q = raw(tx); let t = performance.now();
    const ents = (await q.query("SELECT e.id, e.category, e.providers[1] AS src, sc.strategy_summary ->> 'industryId' AS industry FROM discovered_entities e JOIN discovery_scans sc ON sc.tenant_id = e.tenant_id AND sc.id = e.scan_id WHERE e.decision = 'accepted'")).rows; lap("1 entities query", t);
    t = performance.now(); const rows = (await q.query("SELECT id, entity_id, kind, occurred_at, amount_cents, source, corrects_event_id FROM discovery_outcome_events ORDER BY occurred_at, id")).rows; lap("2 events query (all rows)", t);
    eventCount = rows.length; eventBytes = JSON.stringify(rows).length; entityCount = ents.length;
    t = performance.now(); const byEnt = await loadEvents(q as never); lap("3 events query + build per-business lists", t);
    t = performance.now(); for (const e of ents) effective(byEnt.get(String(e.id)) ?? []); lap("4 corrections: effective() once per business", t);
    t = performance.now(); for (const e of ents) attribute(byEnt.get(String(e.id)) ?? [], DEFAULT_POLICY); lap("5 attribution + money per business", t);
    t = performance.now(); for (let k = 0; k < 8; k++) for (const e of ents) effective(byEnt.get(String(e.id)) ?? []); lap("6 repeated: effective() 8x per business (what count() does today)", t);
    t = performance.now(); await q.query("SELECT entity_id FROM discovery_research_tasks WHERE status = 'done'"); await q.query("SELECT count(*) FROM discovery_scans"); lap("7 small side queries", t);
    memMB = Math.max(memMB, process.memoryUsage().heapUsed / 1048576);
  });
  const t = performance.now(); await withTenant(org, async (tx) => loadRevenueReport(raw(tx) as never)); lap("TOTAL loadRevenueReport", t);
}
console.log(JSON.stringify({ db: dbName, businesses: entityCount, events: eventCount, eventsJsonKB: Math.round(eventBytes / 1024), peakHeapMB: Math.round(memMB), medianMs: Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, +med(v.slice(1)).toFixed(1)])) }, null, 1));
await closePool();
