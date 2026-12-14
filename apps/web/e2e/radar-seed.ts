import { readFileSync } from "node:fs";
import path from "node:path";
import { closePool, withTenant } from "@wos/db";
import { persistScan, planDiscovery, researchBusiness, proposeStrategy, recordOutcome, reviewStrategy, runScan, strategyToProfile, summarizeStrategy } from "../../../packages/core/src/discovery";
import { ownerQuery } from "../../../packages/db/test/helpers";
import { statements } from "../../../packages/db/test/proposed-sql";

/**
 * Seeds the Radar for the browser test. SYNTHETIC places in the current Overture shape; every name says "(synthetic)".
 * Applies PROPOSED 0056, 0057, 0058 and 0059 to the DISPOSABLE e2e database only (never a real one). Idempotent for the schema.
 */
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; scoutOrgId: string };
process.env.DATABASE_URL_OWNER = process.env.E2E_OWNER_DATABASE_URL ?? process.env.DATABASE_URL_OWNER ?? "postgres://wos_owner:owner_dev_pw@localhost:5432/wos_e2e";
if (!/\/wos_e2e(\?|$)/.test(process.env.DATABASE_URL_OWNER)) throw new Error("refusing to apply a proposed migration anywhere but the disposable e2e database");
const have = (await ownerQuery<{ ok: boolean }>("SELECT to_regclass('public.discovery_scans') IS NOT NULL AS ok"))[0]!.ok;
const current = (await ownerQuery<{ ok: boolean }>("SELECT to_regclass('public.discovery_attribution_policies') IS NOT NULL AS ok"))[0]!.ok;
if (have && !current) throw new Error("the disposable e2e database has an older 0056. Reset it: sudo -u postgres psql -d wos_e2e -f e2e/reset-discovery.sql");
if (!have) for (const s of statements("0056_discovery_persistence.sql")) await ownerQuery(s);
const haveBudget = (await ownerQuery<{ ok: boolean }>("SELECT to_regclass('public.discovery_budgets') IS NOT NULL AS ok"))[0]!.ok;
if (!haveBudget) for (const s of statements("0057_discovery_budget.sql")) await ownerQuery(s);
const haveSched = (await ownerQuery<{ ok: boolean }>("SELECT to_regclass('public.discovery_schedules') IS NOT NULL AS ok"))[0]!.ok;
if (!haveSched) for (const s of statements("0058_discovery_continuous.sql")) await ownerQuery(s);
const haveAuto = (await ownerQuery<{ ok: boolean }>("SELECT to_regclass('public.autopilot_settings') IS NOT NULL AS ok"))[0]!.ok;
if (!haveAuto) for (const s of statements("0059_discovery_autopilot.sql")) await ownerQuery(s);

const LABELS = new Set(["taxi_service", "courier_service", "car_dealer", "car_rental", "bakery"]);
const mk = (id: string, name: string, cat: string, dx: number, dy = 0) => ({ id, names: { primary: `${name} (synthetic)` }, confidence: 0.82, lat: 33.76 + dy, lon: -84.38 + dx, basic_category: cat, taxonomy: { primary: cat, hierarchy: [cat] }, operating_status: "open", sources: [{ dataset: "Meta" }], phones: ["+1 404-555-0100"], addresses: [{ freeform: "100 Synthetic Way", locality: "Atlanta", region: "GA", postcode: "30303", country: "US" }] });
const R1 = [mk("s1", "Peachtree Cab Co", "taxi_service", 0), mk("s2", "Midtown Courier Group", "courier_service", 0.02), mk("s3", "Metro Auto Sales", "car_dealer", 0.03), mk("s4", "Fulton Car Rental", "car_rental", 0.05), mk("s5", "Sweet Corner Bakery", "bakery", 0.06)];
const R2 = [...R1, mk("s6", "Buckhead Limo Services", "taxi_service", 0.07, 0.01)];
const strat = proposeStrategy({ description: "I own a mobile windshield replacement company in Atlanta. I want more commercial customers.", territory: { center: { lat: 33.749, lon: -84.388 }, radiusMiles: 20 }, taxonomy: { labels: LABELS, source: "official_csv", release: "2026-10-21.0" } });
const rev = reviewStrategy(strat, { reviewedBy: "Dee" }, LABELS); if (!rev.ok) throw new Error(rev.errors.join());
const prof = strategyToProfile(rev.strategy, "Ascend Auto Glass (synthetic)"); if (!prof.ok) throw new Error(prof.errors.join());
const plan = planDiscovery(prof.profile); if (!plan.ok) throw new Error(plan.errors.join());
const run = (rows: unknown[], release: string, t: string) => runScan(rows, plan.plan, { release, now: () => new Date(t), officialTaxonomy: { source: "official_csv", taxonomyRelease: "2026-10-21.0", labels: LABELS, redirects: new Map() } });
const summary = { ...summarizeStrategy(rev.strategy), business: "Mobile auto glass (synthetic example)" };

async function source(orgId: string) {
  return withTenant(orgId, async (tx) => (await tx.raw.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES (current_setting('app.tenant_id')::uuid, 'overture_places', 'Overture Maps places (synthetic seed)', 'Synthetic e2e data', 'e2e') RETURNING id")).rows[0].id as string);
}
const base = (sourceId: string) => ({ sourceId, strategy: rev.strategy, strategySummary: summary, reviewedBy: "Dee", scopeKey: "metro:atl", retentionDays: 365 });

// intel org: two successful scans (the second adds one new business), one saved, one dismissed
{
  const sid = await source(seed.intelOrgId);
  await withTenant(seed.intelOrgId, async (tx) => {
    await persistScan(tx.raw, { ...base(sid), idempotencyKey: "e2e:scan:1", result: run(R1, "2026-11-18.0", "2026-12-01T12:00:00Z"), now: () => new Date("2026-12-01T12:00:00Z") });
    await persistScan(tx.raw, { ...base(sid), idempotencyKey: "e2e:scan:2", result: run(R2, "2026-12-17.0", "2026-12-17T12:00:00Z"), now: () => new Date("2026-12-17T12:00:00Z") });
    const ents = (await tx.raw.query("SELECT e.id, e.name FROM discovered_entities e JOIN discovery_scans s ON s.id = e.scan_id WHERE s.idempotency_key = 'e2e:scan:2' AND e.decision = 'accepted'")).rows as { id: string; name: string }[];
    await recordOutcome(tx.raw, ents.find((e) => e.name.startsWith("Midtown"))!.id, "saved", "e2e");
    await recordOutcome(tx.raw, ents.find((e) => e.name.startsWith("Fulton"))!.id, "dismissed", "e2e");
    // Research states, all SYNTHETIC: one completed (real engine over a fake synthetic page), one incomplete (page says the shop closed), one queued, one failed.
    const page = (body: string, title: string) => `<html><head><title>${title}</title></head><body>${body}</body></html>`;
    const fake = (html: string) => ({ resolve: async () => ["93.184.216.34"], now: () => new Date(), http: async (u: string) => { const b = new URL(u).pathname === "/" ? html : ""; return { status: b ? 200 : 404, headers: { "content-type": "text/html" }, body: b, bytes: b.length }; } });
    const put = async (entityId: string, status: string, result: unknown, note: string | null) => tx.raw.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap, status, result, failure_note, attempts) VALUES (current_setting('app.tenant_id')::uuid, $1, 'r2-e2e', 0.05, $2, $3::jsonb, $4, 1) ON CONFLICT DO NOTHING", [entityId, status, result === null ? null : JSON.stringify(result), note]);
    const id = (n: string) => ents.find((e) => e.name.startsWith(n))!.id;
    const done = await researchBusiness({ business: "Metro Auto Sales (synthetic)", website: "https://metro-auto.example", strategy: "mobile auto glass", locality: "Atlanta", industry: "auto_glass" }, fake(page("<p>Metro Auto Sales (synthetic) is a dealership group serving commercial fleet customers across Atlanta.</p><p>We are seeking qualified vendors for windshield replacement at our Atlanta dealerships.</p><p>Call (404) 555-0142 or email fleet@metro-auto.example.</p>", "Metro Auto Sales (synthetic) | Atlanta")));
    await put(id("Metro"), "done", { ...done, entityId: id("Metro") }, null);
    const bad = await researchBusiness({ business: "Peachtree Cab Co (synthetic)", website: "https://peachtree-cab.example", strategy: "x", locality: "Atlanta", industry: "auto_glass" }, fake(page("<p>Peachtree Cab Co (synthetic) runs a commercial taxi fleet in Atlanta.</p><p>Peachtree Cab Co (synthetic) has permanently closed its Atlanta office.</p>", "Peachtree Cab Co (synthetic) Atlanta")));
    await put(id("Peachtree"), "done", { ...bad, entityId: id("Peachtree") }, null);
    await tx.raw.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap, status) VALUES (current_setting('app.tenant_id')::uuid, $1, 'r2-e2e', 0.05, 'queued') ON CONFLICT DO NOTHING", [id("Buckhead")]);
  });
}
// scout org: one good scan, then the latest scan fails
{
  const sid = await source(seed.scoutOrgId);
  await withTenant(seed.scoutOrgId, async (tx) => {
    await persistScan(tx.raw, { ...base(sid), idempotencyKey: "e2e:scan:1", result: run(R1, "2026-11-18.0", "2026-12-01T12:00:00Z"), now: () => new Date("2026-12-01T12:00:00Z") });
    await persistScan(tx.raw, { ...base(sid), idempotencyKey: "e2e:scan:2", result: runScan([], plan.plan, { release: "2026-12-17.0", sourceError: "unreachable", now: () => new Date("2026-12-17T12:00:00Z") }), now: () => new Date("2026-12-17T12:00:00Z") });
  });
}
await closePool();
console.log("radar seeded");
