import { execFileSync } from "node:child_process";
import { closePool } from "@wos/db";
import { getBusinessProfile, getDailySummary, getRadar, getRevenueReport, listOpportunities, planSummary } from "@wos/core";

/** Times each call the Command Center makes, one at a time and then together, against a wos_perf_<N> database. Lab only. */
const url = process.env.DATABASE_URL ?? "";
const dbName = decodeURIComponent(new URL(url).pathname.slice(1));
if (!/^wos_perf_(100|1000|10000|50000)$/.test(dbName)) throw new Error(`refusing ${dbName}`);
const SCOUT_ORG = execFileSync("psql", [`postgres://postgres@127.0.0.1:5432/${dbName}`, "-X", "-tA", "-c", "SELECT tenant_id FROM discovered_entities GROUP BY 1 ORDER BY count(*) DESC LIMIT 1"]).toString().trim();
const owner = execFileSync("psql", [`postgres://postgres@127.0.0.1:5432/${dbName}`, "-X", "-tA", "-F", "|", "-c", `SELECT shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database'), (SELECT m.user_id FROM organization_members m WHERE m.tenant_id = '${SCOUT_ORG}' AND m.role='owner' LIMIT 1)`]).toString().trim().split("|");
if (owner[0] !== "nodwright-disposable-perf:v1") throw new Error("perf marker missing");
const who = { actorUserId: owner[1]!, orgId: SCOUT_ORG };
const calls: Record<string, () => Promise<unknown>> = {
  planSummary: () => planSummary(who),
  getBusinessProfile: () => getBusinessProfile(who),
  "listOpportunities(500)": () => listOpportunities({ ...who, limit: 500 }),
  "getRadar(12,visible)": () => getRadar({ ...who, limit: 12, visibleOnly: true }),
  getDailySummary: () => getDailySummary(who),
  getRevenueReport: () => getRevenueReport(who),
};
const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
const out: Record<string, { medianMs: number; kb: number }> = {};
for (const [k, fn] of Object.entries(calls)) {
  const ms: number[] = []; let kb = 0;
  for (let i = 0; i < 6; i++) { const t = performance.now(); const r = await fn(); ms.push(performance.now() - t); kb = Math.round(JSON.stringify(r).length / 1024); }
  out[k] = { medianMs: +med(ms.slice(1)).toFixed(1), kb };
}
console.log(JSON.stringify({ db: dbName, calls: out }, null, 1));
await closePool();
