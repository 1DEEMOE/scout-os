import { DemandIndex } from "./index-store";
import { NOW, PLACES, SCENARIOS, backgroundNoise, type Scenario } from "./fixtures";
import { planSearch } from "./planner";
import { parseSupply } from "./supply";
import { runSearch, type ResultsPage } from "./results";
import { deriveChecks } from "./verify";
import type { SupplyProfile } from "./types";

export interface ScenarioOutcome {
  scenario: Scenario; supply: SupplyProfile; page: ResultsPage; index: DemandIndex; tenantId: string;
  idOf: Record<string, string>; rejected: Array<{ ref: string; reason: string }>; returnedRefs: string[];
  precision: number; recall: number; ndcg: number; mrr: number; latencyMs: number;
}
const refOf = (id: string, idOf: Record<string, string>) => Object.keys(idOf).find((k) => idOf[k] === id) ?? id;

export function runScenario(s: Scenario, opts: { tenantId?: string; noise?: number; supplyOverride?: SupplyProfile } = {}): ScenarioOutcome {
  const tenantId = opts.tenantId ?? `tenant-${s.id}`;
  const index = new DemandIndex("fixture");
  const idOf: Record<string, string> = {}; const rejected: Array<{ ref: string; reason: string }> = [];
  for (const f of s.records) {
    const r = index.ingest({ ...f.input, tenantId, retrievedAt: NOW });
    if (!r.ok) { rejected.push({ ref: f.input.sourceRecordId, reason: r.reason }); continue; }
    idOf[f.input.sourceRecordId] = r.record.id;
    if (f.verify) {
      index.apply(tenantId, r.record.id, { type: "begin_verification" }, NOW);
      index.apply(tenantId, r.record.id, { type: "verify", checks: deriveChecks({ sourceKnown: true, sourceUsable: true, evidenceUrlPresentOrNotRequired: true, open: true, serviceMatches: true, withinArea: true, publishedWithinFreshness: true, duplicateOf: null, expired: false, suppressed: false }) }, NOW);
    }
    index.apply(tenantId, r.record.id, { type: "set_compatibility", value: "compatible" }, NOW);
    if (f.withdrawAfterIngest) index.withdraw(tenantId, f.input.sourceId, f.input.sourceRecordId, NOW);
  }
  for (const n of backgroundNoise(opts.noise ?? s.backgroundNoise)) index.ingest({ ...n, tenantId, retrievedAt: NOW });

  const supply = opts.supplyOverride ?? parseSupply(s.supplyText, { center: s.center, confirmedBy: "synthetic-owner" });
  const plan = planSearch(s.request, { profile: supply, mode: "fixture", centerFor: (p) => PLACES[p.toLowerCase()] ?? null });
  const t0 = performance.now();
  const page = runSearch(index, tenantId, supply, plan, NOW);
  const latencyMs = performance.now() - t0;

  const returned = Object.values(page.buckets).flat();
  const returnedRefs = returned.map((m) => refOf(m.record.id, idOf));
  const relevant = new Map(s.records.filter((f) => f.label === "relevant").map((f) => [f.input.sourceRecordId, f.grade]));
  const tp = returnedRefs.filter((r) => relevant.has(r)).length;
  const precision = returnedRefs.length === 0 ? 1 : tp / returnedRefs.length;
  const recall = relevant.size === 0 ? 1 : tp / relevant.size;
  const dcg = (grades: number[]) => grades.reduce((sum, g, i) => sum + (2 ** g - 1) / Math.log2(i + 2), 0);
  const got = returnedRefs.map((r) => relevant.get(r) ?? 0);
  const ideal = [...relevant.values()].sort((a, b) => b - a);
  const ndcg = ideal.length ? dcg(got) / dcg(ideal) : 1;
  const first = returnedRefs.findIndex((r) => relevant.has(r));
  const mrr = first < 0 ? 0 : 1 / (first + 1);
  return { scenario: s, supply, page, index, tenantId, idOf, rejected, returnedRefs, precision, recall, ndcg, mrr, latencyMs };
}
export const runAll = () => SCENARIOS.map((s) => runScenario(s));
