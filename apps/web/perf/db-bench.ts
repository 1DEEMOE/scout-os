import { execFileSync } from "node:child_process";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { closePool, withTenant } from "@wos/db";
import { getPeriodReport, getRadar, getRevenueReport, listOutcomeEntries } from "@wos/core";

/**
 * Service-level timings against a benchmark database (wos_perf_<N>) as the APPLICATION role, so row-level security is on.
 * Prints JSON. Refuses any database that does not carry the perf marker. Methodology: docs/apex/39-batch-g-performance.md.
 */
const url = process.env.DATABASE_URL ?? "";
const dbName = decodeURIComponent(new URL(url).pathname.slice(1));
if (!/^wos_perf_(100|1000|10000)$/.test(dbName)) throw new Error(`refusing to benchmark ${dbName}`);
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../e2e/.seed.json"), "utf8")) as { scoutOrgId: string };
const org = seed.scoutOrgId;
const owner = execFileSync("psql", [`postgres://postgres@127.0.0.1:5432/${dbName}`, "-X", "-tA", "-c", `SELECT shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database'); SELECT user_id FROM organization_members WHERE tenant_id = '${org}' AND role = 'owner' LIMIT 1`]).toString().trim().split("\n");
if (owner[0] !== "nodwright-disposable-perf:v1") throw new Error("perf marker missing");
const actorUserId = owner[1]!;
const RUNS = Number(process.env.RUNS ?? 7);
const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
async function time(label: string, fn: () => Promise<unknown>) {
  const ms: number[] = []; let bytes = 0; const heap0 = process.memoryUsage().heapUsed; let heapPeak = 0;
  for (let i = 0; i < RUNS; i++) { const t = performance.now(); const r = await fn(); ms.push(performance.now() - t); bytes = JSON.stringify(r).length; heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed - heap0); }
  return { label, firstMs: +ms[0]!.toFixed(1), medianMs: +med(ms.slice(1)).toFixed(1), minMs: +Math.min(...ms.slice(1)).toFixed(1), maxMs: +Math.max(...ms.slice(1)).toFixed(1), resultJsonKB: +(bytes / 1024).toFixed(1), heapGrowthMB: +(heapPeak / 1048576).toFixed(1) };
}
const results = [];
const radar = await getRadar({ actorUserId, orgId: org });
results.push(await time("getRadar (default limit 200)", () => getRadar({ actorUserId, orgId: org })));
results.push(await time("listOutcomeEntries (all, unbounded)", () => listOutcomeEntries({ actorUserId, orgId: org })));
results.push(await time("getRevenueReport (all history)", () => getRevenueReport({ actorUserId, orgId: org })));
for (const p of ["all", "month", "ytd", "last30", "prev_month"] as const) results.push(await time(`getPeriodReport ${p}`, () => getPeriodReport({ actorUserId, orgId: org, period: p })));
const counts = await withTenant(org, async (tx) => { const c = async (s: string) => Number((await tx.raw.query(s)).rows[0]!.n); return { accepted: await c("SELECT count(*) n FROM discovered_entities WHERE decision='accepted'"), outcomes: await c("SELECT count(*) n FROM discovery_outcome_events"), research: await c("SELECT count(*) n FROM discovery_research_tasks"), drafts: await c("SELECT count(*) n FROM autopilot_drafts") }; });
await closePool();
console.log(JSON.stringify({ database: dbName, runsPerCase: RUNS, rowsInDatabase: counts, radarItemsReturned: radar.items.length, radarHeadlineCounts: radar.counts, results }, null, 1));
