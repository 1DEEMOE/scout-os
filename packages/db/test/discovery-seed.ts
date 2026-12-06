import type pg from "pg";
import { persistScan, planDiscovery, proposeStrategy, reviewStrategy, runScan, strategyToProfile } from "../../core/src/discovery";


// [S] Shared synthetic seed for discovery DB tests (disposable schema only).
export const LABELS_SEED = new Set(["taxi_service", "car_dealer"]);
const row = (id: string, cat: string, dx: number) => ({ id, names: { primary: `Syn ${id}` }, confidence: 0.9, lat: 33.76, lon: -84.38 + dx, basic_category: cat, taxonomy: { primary: cat, hierarchy: [cat] }, operating_status: "open", sources: [{ dataset: "Meta" }], phones: [], addresses: [{ freeform: "1 Peachtree St", locality: "Atlanta", region: "GA", postcode: "30303", country: "US" }] });
export async function seed(owner: pg.Client, a: pg.Client, ids: string[]) {
  const strat = proposeStrategy({ description: "I own a mobile windshield replacement company in Atlanta. I want more commercial customers.", territory: { center: { lat: 33.749, lon: -84.388 }, radiusMiles: 20 }, taxonomy: { labels: LABELS_SEED, source: "official_csv", release: "r1" } });
  const rev = reviewStrategy(strat, { reviewedBy: "Dee" }, LABELS_SEED); if (!rev.ok) throw new Error(rev.errors.join());
  const prof = strategyToProfile(rev.strategy, "Ascend"); if (!prof.ok) throw new Error(prof.errors.join()); const plan = planDiscovery(prof.profile); if (!plan.ok) throw new Error(plan.errors.join());
  const result = runScan(ids.map((id, i) => row(id, i % 2 ? "car_dealer" : "taxi_service", i * 0.001)), plan.plan, { release: "2026-11-18.0", now: () => new Date("2026-12-06T00:00:00Z"), officialTaxonomy: { source: "official_csv", taxonomyRelease: "r1", labels: LABELS_SEED, redirects: new Map() } });
  const sid = (await a.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES (current_setting('app.tenant_id')::uuid, 'overture_places', 'Overture', 'CDLA', 'test') RETURNING id")).rows[0].id as string;
  await persistScan(a, { sourceId: sid, idempotencyKey: `scan:${ids.join("").slice(0, 20)}:1`, strategy: rev.strategy, reviewedBy: "Dee", scopeKey: "m", result, retentionDays: 365 });
  await owner.query("UPDATE discovered_entities SET evidence = evidence || '{\"website\":\"https://acmefleet.example\"}'::jsonb WHERE decision = 'accepted'");
  return (await a.query("SELECT id FROM discovered_entities WHERE decision = 'accepted' ORDER BY name")).rows.map((r) => r.id as string);
}
export const queue = (c: pg.Client, ent: string, v = "r1", cap = 0.05) => c.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3) ON CONFLICT (tenant_id, entity_id, research_version) DO NOTHING", [ent, v, cap]);
