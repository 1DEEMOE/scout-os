import { DemandIndex, type IngestInput } from "../index-store";
import { planSearch } from "../planner";
import { parseSupply } from "../supply";
import { runSearch } from "../results";
import { deriveChecks } from "../verify";
import { EVAL_NOW, EVAL_RECORDS, EVAL_SUPPLIERS, type EvalRecord, type EvalSupplier } from "./dataset";
import type { GeoPoint } from "../types";

const day = (n: number) => new Date(Date.parse(EVAL_NOW) + n * 86_400_000).toISOString();
const POINTS: Record<EvalRecord["where"], GeoPoint | null> = { near: { lat: 33.95, lon: -84.4 }, mid: { lat: 34.05, lon: -84.5 }, far: { lat: 32.08, lon: -81.09 }, unknown: null };
export const toIngest = (r: EvalRecord, tenantId: string): IngestInput => ({
  tenantId, sourceId: r.sourceId, sourceRecordId: r.id, evidenceKind: r.kind, issuerIsIndividual: r.individual, title: r.title, evidenceExcerpt: r.excerpt,
  evidenceUrl: `https://synthetic.invalid/eval/${r.id}`, requestedService: r.service, organizationName: r.org, areaText: r.where === "far" ? "Georgia (far)" : "Metro Atlanta, GA",
  location: POINTS[r.where], publishedAt: day(-r.publishedDaysAgo), expiresAt: r.expiresInDays === null ? null : day(r.expiresInDays), retrievedAt: EVAL_NOW,
  commercial: r.commercial, requiredQualifications: r.quals,
});

export interface SupplierMetrics {
  supplierId: string; split: "all" | "dev" | "heldout"; relevantTotal: number; returned: number; truePositives: number; precision: number; recall: number; f1: number;
  falsePositives: Array<{ id: string; negative: string | undefined; title: string }>; falseNegatives: Array<{ id: string; title: string; reason: string }>;
}
export interface EvalRun { perSupplier: SupplierMetrics[]; micro: Record<"all" | "dev" | "heldout", { precision: number; recall: number; f1: number; tp: number; fp: number; fn: number }>; byNegative: Record<string, { total: number; leaked: number }> }

/** Records that were intentionally not ingested (e.g. individual external posts) or rejected count as "not returned". */
export type View = "active" | "extended";
const EXTENDED_SUFFIX = " including new businesses and potential customers";
const ACTIVE_KINDS = new Set(["public_service_request", "procurement_notice", "quote_request"]);
/** Default search shows active requests only; emerging and strategic records are relevant only to the widened request. */
export const isRelevantIn = (r: EvalRecord, v: View): boolean => r.relevant && (v === "extended" || ACTIVE_KINDS.has(r.kind));
export function runSupplier(s: EvalSupplier, records: EvalRecord[] = EVAL_RECORDS, view: View = "active"): { returnedIds: Set<string>; rejected: Map<string, string>; excluded: Record<string, number>; page: ReturnType<typeof runSearch> } {
  const tenantId = `eval-${s.id}`; const index = new DemandIndex("fixture"); const rejected = new Map<string, string>(); const idToEval = new Map<string, string>();
  for (const r of records.filter((x) => x.supplierId === s.id)) {
    const res = index.ingest(toIngest(r, tenantId));
    if (!res.ok) { rejected.set(r.id, res.reason); continue; }
    idToEval.set(res.record.id, r.id);
    if (r.verified) {
      index.apply(tenantId, res.record.id, { type: "begin_verification" }, EVAL_NOW);
      index.apply(tenantId, res.record.id, { type: "verify", checks: deriveChecks({ sourceKnown: true, sourceUsable: true, evidenceUrlPresentOrNotRequired: true, open: true, serviceMatches: true, withinArea: true, publishedWithinFreshness: true, duplicateOf: null, expired: false, suppressed: false }) }, EVAL_NOW);
    }
    // Compatibility is NOT preset: the matcher must decide it (unlike Wave 1 fixtures).
  }
  const supply = parseSupply(s.supplyText, { center: s.center, confirmedBy: "synthetic-owner" });
  const plan = planSearch(s.request + (view === "extended" ? EXTENDED_SUFFIX : ""), { profile: supply, mode: "fixture", centerFor: () => s.center });
  const page = runSearch(index, tenantId, supply, plan, EVAL_NOW);
  const ids = new Set<string>();
  for (const m of Object.values(page.buckets).flat()) { const e = idToEval.get(m.record.id); if (e) ids.add(e); }
  return { returnedIds: ids, rejected, excluded: page.excluded, page };
}

const prf = (tp: number, fp: number, fn: number) => { const p = tp + fp === 0 ? 1 : tp / (tp + fp); const r = tp + fn === 0 ? 1 : tp / (tp + fn); return { precision: p, recall: r, f1: p + r === 0 ? 0 : (2 * p * r) / (p + r) }; };

export function evaluate(records: EvalRecord[] = EVAL_RECORDS, suppliers: EvalSupplier[] = EVAL_SUPPLIERS, view: View = "active"): EvalRun {
  const perSupplier: SupplierMetrics[] = []; const agg = { all: { tp: 0, fp: 0, fn: 0 }, dev: { tp: 0, fp: 0, fn: 0 }, heldout: { tp: 0, fp: 0, fn: 0 } };
  const byNegative: EvalRun["byNegative"] = {};
  for (const s of suppliers) {
    const { returnedIds } = runSupplier(s, records, view);
    const mine = records.filter((r) => r.supplierId === s.id);
    for (const split of ["all", "dev", "heldout"] as const) {
      const set = mine.filter((r) => split === "all" || r.split === split);
      const relevant = set.filter((r) => isRelevantIn(r, view)); const got = set.filter((r) => returnedIds.has(r.id));
      const tpRecs = got.filter((r) => isRelevantIn(r, view)); const fpRecs = got.filter((r) => !isRelevantIn(r, view)); const fnRecs = relevant.filter((r) => !returnedIds.has(r.id));
      agg[split].tp += tpRecs.length; agg[split].fp += fpRecs.length; agg[split].fn += fnRecs.length;
      perSupplier.push({ supplierId: s.id, split, relevantTotal: relevant.length, returned: got.length, truePositives: tpRecs.length, ...prf(tpRecs.length, fpRecs.length, fnRecs.length),
        falsePositives: fpRecs.map((r) => ({ id: r.id, negative: r.negative, title: r.title })), falseNegatives: fnRecs.map((r) => ({ id: r.id, title: r.title, reason: "not returned" })) });
    }
    for (const r of mine.filter((x) => !isRelevantIn(x, view) && !x.relevant)) { const k = r.negative ?? "unlabeled"; (byNegative[k] ??= { total: 0, leaked: 0 }).total++; if (returnedIds.has(r.id)) byNegative[k]!.leaked++; }
  }
  const micro = Object.fromEntries((["all", "dev", "heldout"] as const).map((k) => [k, { ...agg[k], ...prf(agg[k].tp, agg[k].fp, agg[k].fn) }])) as EvalRun["micro"];
  return { perSupplier, micro, byNegative };
}
