// Restricted INTELLIGENCE READINESS verification (OWNER-RUN or run by Claude with URLs held in the owner's environment; never prints a URL or password).
//   APP_DATABASE_URL='<runtime app_user url>' WORKER_DATABASE_URL='<nodwright_signal_worker url>' INGEST_DATABASE_URL='<nodwright_signal_ingest url>' \
//   npx tsx scripts/staging-readiness.ts
// Each login is checked AS ITSELF (what it can see and execute is what the service can do). At least one URL is required. Exit 0 only if every
// supplied login passes every check; any error, timeout or empty answer is UNVERIFIED and fails (never treated as success).
import { createRequire } from "node:module";
import { intelligenceReadiness, type RoleKind } from "../packages/db/src/intelligence-readiness.ts";
const require = createRequire(new URL("../packages/db/package.json", import.meta.url));
const pg = require("pg");
const targets: [RoleKind, string | undefined][] = [["app", process.env.APP_DATABASE_URL], ["worker", process.env.WORKER_DATABASE_URL], ["ingest", process.env.INGEST_DATABASE_URL]];
const supplied = targets.filter(([, u]) => u);
if (!supplied.length) { console.error("Provide at least one of APP_DATABASE_URL, WORKER_DATABASE_URL, INGEST_DATABASE_URL"); process.exit(2); }
let failed = false;
for (const [kind, url] of supplied) {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15_000, statement_timeout: 15_000 });
  let res;
  try { await c.connect(); res = await intelligenceReadiness((s: string, p?: unknown[]) => c.query(s, p), kind); }
  catch (e) { res = { ready: false, role: null, checks: [{ id: "connected", ok: false, detail: `UNVERIFIED: could not connect (${(e as Error).message?.replace(/\/\/[^@\s]*@/g, "//***@")})` }] }; }
  finally { await c.end().catch(() => {}); }
  console.log(`\n== ${kind} login${res.role ? ` (${res.role})` : ""}: ${res.ready ? "READY" : "NOT READY"}`);
  for (const k of res.checks) console.log(`  ${k.ok ? "PASS" : "FAIL"}  ${k.id}: ${k.detail}`);
  if (!res.ready) failed = true;
}
console.log(failed ? "\nNOT READY: do not resume the worker or claim the intelligence engine is operational." : "\nREADY: every supplied login holds exactly its expected privileges and 0049-0055 are in place.");
process.exit(failed ? 1 : 0);
