import type { DemandIndex, SearchHit, SearchQuery } from "./index-store";
import { matchRecord, tierRankOf, type MatchResult } from "./match";
import type { SearchPlan } from "./planner";
import { validatePlan } from "./planner";
import { bucketFor } from "./taxonomy";
import type { DemandBucket, SupplyProfile } from "./types";

export interface ResultsPage {
  buckets: Record<DemandBucket, MatchResult[]>;
  /** Why records were left out: counts by first failing gate. Nothing is hidden silently. */
  excluded: Record<string, number>;
  empty: { reason: string; detail: string } | null;
  planErrors: string[];
  notes: string[];
}
const EMPTY = (): Record<DemandBucket, MatchResult[]> => ({ requesting_customer: [], active_commercial: [], emerging_demand: [], potential_customer: [], referral_partner: [] });

/**
 * Run a validated plan against the index for one tenant. Returns only matches that pass every hard gate, grouped by what they really are.
 * Never pads results: an empty page says why it is empty.
 */
/** Anything that can answer a tenant-scoped candidate query: the in-memory index, or the PostgreSQL repository (sql-repository.ts). */
export interface DemandSource {
  search(q: SearchQuery): SearchHit[] | Promise<SearchHit[]>;
  size(tenantId: string): number | Promise<number>;
}

function queryFor(tenantId: string, plan: SearchPlan, now: string): SearchQuery {
  return { tenantId, now, serviceTokens: plan.service.synonyms.flatMap((s) => s.split(/\s+/)), tiers: plan.tiers, center: plan.location.center, radiusMiles: plan.location.radiusMiles, freshnessDays: plan.freshnessDays, includeClosed: true, limit: 5000 };
}
/** Plan checks shared by the sync and async paths. A returned page means the search must not run. */
function refuse(plan: SearchPlan): ResultsPage | null {
  const buckets = EMPTY(); const excluded: Record<string, number> = {};
  const v = validatePlan(plan);
  if (!v.ok) return { buckets, excluded, empty: { reason: "invalid_plan", detail: v.errors.join("; ") }, planErrors: v.errors, notes: plan.notes };
  if (!plan.executable) return { buckets, excluded, empty: { reason: "no_usable_source", detail: `No approved source can run in ${plan.mode} mode. ${plan.blockedSources.map((b) => `${b.id}: ${b.reason}`).join(" | ")}` }, planErrors: [], notes: plan.notes };
  return null;
}
/** Hard gates, ranking, bucketing and honest empty states over candidate hits. Pure. */
function assemble(hits: SearchHit[], indexSize: number, supply: SupplyProfile, plan: SearchPlan, now: string): ResultsPage {
  const buckets = EMPTY(); const excluded: Record<string, number> = {};
  const allowed = new Set(plan.sources.map((s) => s.id));
  let considered = 0;
  const matches: MatchResult[] = [];
  for (const h of hits) {
    if (!allowed.has(h.record.sourceId)) { excluded.source_not_in_plan = (excluded.source_not_in_plan ?? 0) + 1; continue; }
    considered++;
    const m = matchRecord(h.record, supply, { now, mode: plan.mode, negativeKeywords: plan.negativeKeywords, freshnessDays: plan.freshnessDays });
    if (!m.eligible) { const g = m.gates.find((x) => !x.pass)?.gate ?? "ineligible"; excluded[g] = (excluded[g] ?? 0) + 1; continue; }
    matches.push(m);
  }
  matches.sort((a, b) => tierRankOf(b.record.tier) - tierRankOf(a.record.tier) || b.rank - a.rank || a.record.id.localeCompare(b.record.id));
  for (const m of matches.slice(0, plan.budget.maxResults)) {
    const b = bucketFor(m.record.tier, { commercial: m.record.commercial, relationship: m.record.requestedService.toLowerCase().includes("referral") ? "referral_partner" : "customer" });
    if (b) buckets[b].push(m);
  }
  const total = Object.values(buckets).reduce((n, l) => n + l.length, 0);
  let empty: ResultsPage["empty"] = null;
  if (total === 0) {
    empty = indexSize === 0
      ? { reason: "nothing_indexed", detail: "No demand has been discovered yet for this workspace. Nothing was invented to fill the page." }
      : considered === 0 ? { reason: "no_candidates", detail: "Nothing in the index matched this search (service, area, freshness or source)." }
        : { reason: "all_excluded", detail: `${considered} candidate(s) were found but none met your requirements: ${Object.entries(excluded).map(([k, n]) => `${n} failed ${k}`).join(", ")}.` };
  }
  return { buckets, excluded, empty, planErrors: [], notes: plan.notes };
}

/**
 * Run a validated plan against the index for one tenant. Returns only matches that pass every hard gate, grouped by what they really are.
 * Never pads results: an empty page says why it is empty.
 */
export function runSearch(index: DemandIndex, tenantId: string, supply: SupplyProfile, plan: SearchPlan, now: string): ResultsPage {
  const r = refuse(plan); if (r) return r;
  return assemble(index.search(queryFor(tenantId, plan, now)), index.size(tenantId), supply, plan, now);
}
/** The same pipeline over any DemandSource (in-memory or PostgreSQL). Identical gates, ranking and empty states. */
export async function runSearchOver(source: DemandSource, tenantId: string, supply: SupplyProfile, plan: SearchPlan, now: string): Promise<ResultsPage> {
  const r = refuse(plan); if (r) return r;
  const hits = await source.search(queryFor(tenantId, plan, now));
  return assemble(hits, hits.length === 0 ? await source.size(tenantId) : 1, supply, plan, now);
}
