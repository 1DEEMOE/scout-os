import { normalizePlace } from "./places";
import { dedupeKey, resolveDuplicates } from "./resolve";
import { withinRadius, type DiscoveryPlan } from "./plan";
import type { DiscoveredPlace, DiscoveryCandidate, ScanCounters, ScanResult } from "./types";

const emptyCounters = (): ScanCounters => ({ rowsRead: 0, malformed: 0, unlicensed: 0, closed: 0, outOfArea: 0, noCategoryMatch: 0, excluded: 0, belowConfidence: 0, duplicates: 0, rememberedRejections: 0, emitted: 0 });
const MAX_ROWS = 5_000_000;
export interface ScanOptions { release: string; now: () => Date; /** dedupe keys the owner previously rejected; never shown again */ rejectedKeys?: ReadonlySet<string>; /** rows the reader could not parse before reaching us */ readerErrors?: number }

const labelHit = (labels: readonly string[], tokens: readonly string[]): string | null => {
  for (const l of labels) for (const t of tokens) if (l.includes(t)) return l;
  return null;
};

/**
 * Runs a scan over rows already read from a locally supplied Overture extract. Pure and deterministic.
 * Honest-state rules: zero rows, or a mostly malformed input, is a failure, never "succeeded with no results".
 * A correct scan that finds nothing is `succeeded` with `noOpportunitiesFound` true.
 */
export function runScan(rows: Iterable<unknown>, plan: DiscoveryPlan, opts: ScanOptions): ScanResult {
  const startedAt = opts.now().toISOString();
  const c = emptyCounters(); const problems: string[] = [];
  const usable: { place: DiscoveredPlace; distance: number; matched: string }[] = [];
  let truncated = false;
  for (const raw of rows) {
    if (c.rowsRead >= MAX_ROWS) { truncated = true; break; }
    c.rowsRead++;
    const n = normalizePlace(raw);
    if (!n.ok) { if (n.reason === "license_unknown") c.unlicensed++; else c.malformed++; continue; }
    const p = n.place;
    if (p.operatingStatus !== null && p.operatingStatus !== "open") { c.closed++; continue; }
    const d = withinRadius(plan, p); if (d === null) { c.outOfArea++; continue; }
    if (p.confidence !== null && p.confidence < plan.minConfidence) { c.belowConfidence++; continue; }
    if (labelHit(p.categoryLabels, plan.excludeLabelTokens)) { c.excluded++; continue; }
    const hit = labelHit(p.categoryLabels, plan.targetLabelTokens); if (!hit) { c.noCategoryMatch++; continue; }
    usable.push({ place: p, distance: d, matched: hit });
  }
  const meta = new Map(usable.map((u) => [u.place.sourceRecordId, u]));
  const { kept, duplicates } = resolveDuplicates(usable.map((u) => u.place));
  c.duplicates = duplicates;

  const candidates: DiscoveryCandidate[] = [];
  for (const p of kept) {
    const key = dedupeKey(p);
    if (opts.rejectedKeys?.has(key)) { c.rememberedRejections++; continue; }
    const u = meta.get(p.sourceRecordId)!;
    candidates.push({
      dedupeKey: key, kind: "organization", name: p.name,
      address: { street: p.street, locality: p.locality, region: p.region, postcode: p.postcode },
      lat: p.lat, lon: p.lon, distanceMiles: Math.round(u.distance * 10) / 10,
      opportunityType: plan.opportunityType,
      attributes: { industry: plan.industry, customer_category: plan.customerCategory },
      intent: null,
      phone: p.phone ? { value: p.phone, state: "discovered" } : null,
      website: p.website,
      evidence: [{ sourceId: p.sourceId, sourceRecordId: p.sourceRecordId, release: opts.release, license: p.license, datasets: p.datasets, sourceConfidence: p.confidence, updateTime: p.updateTime, matchedLabel: u.matched }],
      whyThisMatters: `Listed in Overture Places (${opts.release}) as "${u.matched}", ${Math.round(u.distance * 10) / 10} miles from your territory center. This shows the business exists; it does not show that it wants to buy.`,
      unknowns: ["whether the business wants this service", "contact accuracy", ...(p.phone ? [] : ["no phone listed"]), ...(p.confidence === null ? ["source confidence not stated"] : [])],
    });
  }
  candidates.sort((a, b) => a.distanceMiles - b.distanceMiles || a.name.localeCompare(b.name));
  c.emitted = candidates.length;

  let status: ScanResult["status"] = "succeeded";
  if (c.rowsRead === 0) { status = "failed"; problems.push("no rows were read; an empty input is not a successful scan"); }
  else {
    const bad = c.malformed + (opts.readerErrors ?? 0);
    if (bad / (c.rowsRead + (opts.readerErrors ?? 0)) > 0.5) { status = "failed"; problems.push(`more than half of the rows could not be read (${bad})`); }
    else if (bad > 0 && c.rowsRead > 0 && bad / (c.rowsRead + (opts.readerErrors ?? 0)) > 0.05) { status = "partial"; problems.push(`${bad} rows could not be read`); }
  }
  if (truncated) { if (status === "succeeded") status = "partial"; problems.push(`stopped at ${MAX_ROWS} rows`); }
  return { status, problems, noOpportunitiesFound: status === "succeeded" && c.emitted === 0, counters: c, candidates, release: opts.release, startedAt, finishedAt: opts.now().toISOString() };
}
