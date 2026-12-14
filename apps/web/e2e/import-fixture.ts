import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { planDiscovery, proposeStrategy, reviewStrategy, runScan, strategyToProfile } from "../../../packages/core/src/discovery";

/** [S] Writes SYNTHETIC import files (strategy, scan result, provenance) exactly as the owner extraction script lays them out. Usage: tsx import-fixture.ts <outDir> */
const out = process.argv[2]; if (!out) throw new Error("outDir required");
const LABELS = new Set(["taxi_service", "courier_service", "car_dealer", "car_rental", "bakery"]);
const row = (id: string, cat: string, dx: number) => ({ id, names: { primary: `Import ${id} (synthetic)` }, confidence: 0.9, lat: 33.76, lon: -84.38 + dx, basic_category: cat, taxonomy: { primary: cat, hierarchy: [cat] }, operating_status: "open", sources: [{ dataset: "Meta" }], phones: [], addresses: [{ freeform: "1 Peachtree St", locality: "Atlanta", region: "GA", postcode: "30303", country: "US" }] });
const strat = proposeStrategy({ description: "I own a mobile windshield replacement company in Atlanta. I want more commercial customers.", territory: { center: { lat: 33.749, lon: -84.388 }, radiusMiles: 20 }, taxonomy: { labels: LABELS, source: "official_csv", release: "2026-10-21.0" } });
const rev = reviewStrategy(strat, { reviewedBy: "Dee" }, LABELS); if (!rev.ok) throw new Error(rev.errors.join());
const prof = strategyToProfile(rev.strategy, "Ascend"); if (!prof.ok) throw new Error(prof.errors.join()); const plan = planDiscovery(prof.profile); if (!plan.ok) throw new Error(plan.errors.join());
const result = runScan([row("i0001", "taxi_service", 0), row("i0002", "car_dealer", 0.01), row("i0003", "bakery", 0.02)], plan.plan, { release: "2026-11-18.0", now: () => new Date("2026-12-06T00:00:00Z"), officialTaxonomy: { source: "official_csv", taxonomyRelease: "2026-10-21.0", labels: LABELS, redirects: new Map() } });
const prov = { tool: "nodwright discovery-run", startedAt: "2026-12-06T00:00:00Z", release: "2026-11-18.0", input: { path: "places.ndjson", bytes: 4096, sha256: "ab".repeat(32) }, plan: plan.plan, synthetic: true };
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, "strategy.json"), JSON.stringify(rev.strategy)); writeFileSync(path.join(out, "scan.json"), JSON.stringify(result)); writeFileSync(path.join(out, "prov.json"), JSON.stringify(prov));
writeFileSync(path.join(out, "bad-prov.json"), "{ not json");
