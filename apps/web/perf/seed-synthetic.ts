import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { checkTarget } from "../e2e/disposable-guard";

/**
 * Creates a DISPOSABLE benchmark database (wos_perf_<N>) by cloning the local e2e database, marks it, and fills the Scout test workspace with N
 * deterministic SYNTHETIC opportunities plus research, outcomes, revenue and drafts. Never touches any other database:
 * the name must be wos_perf_100 / _1000 / _10000 / _50000, the host loopback, and the database must carry the perf marker before anything is written.
 * Deterministic: every value is derived from the row index (no random()); timestamps are relative to the run time.
 * Usage: tsx perf/seed-synthetic.ts <100|1000|10000|50000>
 */
const n = Number(process.argv[2]);
if (![100, 1000, 10000, 50000].includes(n)) throw new Error("scale must be 100, 1000, 10000 or 50000");
const base = process.env.E2E_ADMIN_BASE_URL ?? "postgres://postgres@127.0.0.1:5432";
const name = `wos_perf_${n}`; const url = `${base}/${name}`;
const ALLOWED = /^wos_perf_(100|1000|10000|50000)$/;
checkTarget(url, ALLOWED);
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../e2e/.seed.json"), "utf8")) as { scoutOrgId: string };
const psql = (u: string, sql: string) => execFileSync("psql", [u, "-X", "-q", "-tA", "-v", "ON_ERROR_STOP=1", "-c", sql], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
const MARK = "nodwright-disposable-perf:v1";

psql(`${base}/postgres`, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
psql(`${base}/postgres`, `CREATE DATABASE ${name} TEMPLATE wos_e2e`);
psql(url, `COMMENT ON DATABASE ${name} IS '${MARK}'`);
// Identity is verified from the live server before any row is written.
if (psql(url, `SELECT shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database') = '${MARK}' AND current_database() = '${name}'`) !== "t") throw new Error("perf database identity not verified");

const T = seed.scoutOrgId;
const scan = psql(url, `SELECT id FROM discovery_scans WHERE tenant_id = '${T}' AND status = 'succeeded' ORDER BY started_at DESC LIMIT 1`);
const existing = Number(psql(url, `SELECT count(*) FROM discovered_entities WHERE scan_id = '${scan}' AND decision = 'accepted'`));
const add = Math.max(0, n - existing);
const cats = ["taxi_service", "auto_dealer", "courier", "car_rental", "bus_charter", "limousine", "fleet_leasing", "tow_service", "delivery", "rideshare_fleet", "airport_shuttle", "school_bus"];
const sql = `
INSERT INTO discovered_entities (tenant_id, scan_id, provider_entity_id, dedupe_key, decision, name, category, existence_confidence, operating_status, providers, evidence, retention_until)
SELECT '${T}', '${scan}', 'perf-' || i, 'perf-' || i, 'accepted', 'Perf Business ' || lpad(i::text, 6, '0') || ' (synthetic)', (ARRAY[${cats.map((c) => `'${c}'`).join(",")}])[1 + (i % ${cats.length})],
       0.5 + ((i % 50) / 100.0), 'open', ARRAY['synthetic'], '{}'::jsonb, now() + interval '1 year'
FROM generate_series(1, ${add}) AS i;

-- research for every third business, reusing a real done payload as the representative size and shape
INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, status, budget_usd_cap, cost_usd_measured, result, created_at, updated_at)
SELECT e.tenant_id, e.id, 'perf-v1', 'done', 0.05, 0.01, (SELECT result FROM discovery_research_tasks WHERE status = 'done' AND result IS NOT NULL LIMIT 1), now() - ((rn % 20) || ' days')::interval, now() - ((rn % 20) || ' days')::interval
FROM (SELECT id, tenant_id, row_number() OVER (ORDER BY name) AS rn FROM discovered_entities WHERE tenant_id = '${T}' AND provider_entity_id LIKE 'perf-%') e WHERE e.rn % 3 = 0;

-- outcome history, derived from the row number
WITH e AS (SELECT id, tenant_id, row_number() OVER (ORDER BY name) AS rn FROM discovered_entities WHERE tenant_id = '${T}' AND provider_entity_id LIKE 'perf-%'),
ev(kind, every, ago, cents) AS (VALUES
  ('saved', 3, 40, NULL::bigint), ('authorized_contact', 5, 90, NULL), ('response_received', 10, 80, NULL), ('customer_acquired', 25, 70, NULL),
  ('revenue_collected', 25, 60, 50000), ('refund_issued', 100, 30, 5000))
INSERT INTO discovery_outcome_events (tenant_id, entity_id, kind, actor_id, amount_cents, note, source, occurred_at)
SELECT e.tenant_id, e.id, ev.kind, 'perf', CASE WHEN ev.cents IS NULL THEN NULL ELSE ev.cents + (e.rn % 40) * 2500 END, 'PERF (synthetic)', 'manual',
       now() - (((e.rn * 7) % 300 + ev.ago) || ' days')::interval
FROM e JOIN ev ON e.rn % ev.every = 0;

-- drafts for one business in twenty
INSERT INTO autopilot_drafts (tenant_id, entity_id, kind, recipient, subject, body, evidence, basis_hash, composer, status, prepared_by, prepared_at)
SELECT e.tenant_id, e.id, 'introduction', 'hello@perf' || e.rn || '.example', 'Perf draft ' || e.rn, 'Synthetic draft body for benchmark row ' || e.rn, '[{"quote":"Synthetic page text for the benchmark.","url":"https://perf.example/services"}]'::jsonb, md5('a' || e.rn) || md5('b' || e.rn), 'template (no AI)', 'prepared', 'perf', now() - ((e.rn % 5) || ' days')::interval
FROM (SELECT id, tenant_id, row_number() OVER (ORDER BY name) AS rn FROM discovered_entities WHERE tenant_id = '${T}' AND provider_entity_id LIKE 'perf-%') e WHERE e.rn % 20 = 0;
ANALYZE;`;
psql(url, sql);
const q = (t: string, w = "") => psql(url, `SELECT count(*) FROM ${t} ${w}`);
console.log(JSON.stringify({ database: name, entities: q("discovered_entities", `WHERE tenant_id = '${T}' AND decision = 'accepted'`), research: q("discovery_research_tasks", `WHERE tenant_id = '${T}'`), outcomes: q("discovery_outcome_events", `WHERE tenant_id = '${T}'`), drafts: q("autopilot_drafts", `WHERE tenant_id = '${T}'`) }));
