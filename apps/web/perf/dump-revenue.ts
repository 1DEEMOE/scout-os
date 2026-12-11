import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { closePool, withTenant, type Tx } from "@wos/db";
import { loadRevenueReport } from "../../../packages/core/src/discovery";

/** Writes the full revenue report for a benchmark database so two implementations can be compared byte for byte. Usage: dump-revenue.ts <out.json> */
const url = process.env.DATABASE_URL ?? "";
const dbName = decodeURIComponent(new URL(url).pathname.slice(1));
if (!/^wos_perf_(100|1000|10000|50000)$/.test(dbName)) throw new Error(`refusing ${dbName}`);
const org = execFileSync("psql", [`postgres://postgres@127.0.0.1:5432/${dbName}`, "-X", "-tA", "-c", "SELECT tenant_id FROM discovered_entities GROUP BY 1 ORDER BY count(*) DESC LIMIT 1"]).toString().trim();
const report = await withTenant(org, async (tx: Tx) => loadRevenueReport((tx as unknown as { raw: never }).raw));
writeFileSync(process.argv[2]!, JSON.stringify(report, null, 1));
await closePool();
