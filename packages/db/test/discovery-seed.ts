import type pg from "pg";
import { persistScan, planDiscovery, proposeStrategy, reviewStrategy, runScan, strategyToProfile } from "../../core/src/discovery";


// [S] Shared synthetic seed for discovery DB tests (disposable schema only).
export const LABELS_SEED = new Set(["taxi_service", "car_dealer"]);
const row = (id: string, cat: string, dx: number) => ({ id, names: { primary: `Syn ${id}` }, confidence: 0.9, lat: 33.76, lon: -84.38 + dx, basic_category: cat, taxonomy: { primary: cat, hierarchy: [cat] }, operating_status: "open", sources: [{ dataset: "Meta" }], phones: [], addresses: [{ freeform: "1 Peachtree St", locality: "Atlanta", region: "GA", postcode: "30303", country: "US" }] });
const plannedStrategy = () => {
  const strat = proposeStrategy({ description: "I own a mobile windshield replacement company in Atlanta. I want more commercial customers.", territory: { center: { lat: 33.749, lon: -84.388 }, radiusMiles: 20 }, taxonomy: { labels: LABELS_SEED, source: "official_csv", release: "r1" } });
  const rev = reviewStrategy(strat, { reviewedBy: "Dee" }, LABELS_SEED); if (!rev.ok) throw new Error(rev.errors.join());
  const prof = strategyToProfile(rev.strategy, "Ascend"); if (!prof.ok) throw new Error(prof.errors.join()); const plan = planDiscovery(prof.profile); if (!plan.ok) throw new Error(plan.errors.join());
  return { strategy: rev.strategy, plan: plan.plan };
};
const scanResult = (ids: string[], status = "open") => { const { plan } = plannedStrategy(); return runScan(ids.map((id, i) => ({ ...row(id, i % 2 ? "car_dealer" : "taxi_service", i * 0.001), operating_status: status })), plan, { release: "2026-11-18.0", now: () => new Date("2026-12-06T00:00:00Z"), officialTaxonomy: { source: "official_csv", taxonomyRelease: "r1", labels: LABELS_SEED, redirects: new Map() } }); };
export async function seedFull(owner: pg.Client, a: pg.Client, ids: string[]) {
  const { strategy } = plannedStrategy(); const result = scanResult(ids);
  const sid = (await a.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES (current_setting('app.tenant_id')::uuid, 'overture_places', 'Overture', 'CDLA', 'test') RETURNING id")).rows[0].id as string;
  await persistScan(a, { sourceId: sid, idempotencyKey: `scan:${ids.join("").slice(0, 20)}:1`, strategy, reviewedBy: "Dee", scopeKey: "m", result, retentionDays: 365 });
  await owner.query("UPDATE discovered_entities SET evidence = evidence || '{\"website\":\"https://acmefleet.example\"}'::jsonb WHERE decision = 'accepted'");
  return { ids: (await a.query("SELECT id FROM discovered_entities WHERE decision = 'accepted' ORDER BY name")).rows.map((r) => r.id as string), sourceId: sid };
}
export const seed = async (owner: pg.Client, a: pg.Client, ids: string[]) => (await seedFull(owner, a, ids)).ids;
/** A further synthetic scan of the same strategy and source, as a scan source would produce. `status` is the operating status every row reports. */
export async function seedMoreScan(a: pg.Client, sourceId: string, ids: string[], key: string, status = "open"): Promise<string> {
  const { strategy } = plannedStrategy();
  return (await persistScan(a, { sourceId, idempotencyKey: key, strategy, reviewedBy: "Dee", scopeKey: "m", result: scanResult(ids, status), retentionDays: 365 })).scanId;
}
export const queue = (c: pg.Client, ent: string, v = "r1", cap = 0.05) => c.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3) ON CONFLICT (tenant_id, entity_id, research_version) DO NOTHING", [ent, v, cap]);
