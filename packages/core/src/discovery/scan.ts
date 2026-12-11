import { normalizePlace } from "./places";
import { dedupeKey, resolveDuplicates } from "./resolve";
import { withinRadius, type DiscoveryPlan } from "./plan";
import { classifyTargets, matchPlace, observedRegistry, resolveTargets, type TaxonomyRegistry } from "./taxonomy";
import type { CategorySchema, DiscoveredPlace, ScanCondition, DiscoveryCandidate, RejectedRecord, RejectReason, ScanCounters, ScanResult, SchemaDiagnostics } from "./types";

const MAX_ROWS = 5_000_000;
export const MAX_REJECTED_PER_REASON = 25;
const MIN_ROWS_FOR_SHARE_CHECKS = 20;
const emptyCounters = (): ScanCounters => ({ rowsRead: 0, malformed: 0, unlicensed: 0, closed: 0, outOfArea: 0, noCategoryMatch: 0, excluded: 0, belowConfidence: 0, duplicates: 0, rememberedRejections: 0, emitted: 0, rowsWithCategoryInfo: 0, legacySchemaRows: 0 });
export interface ScanOptions {
  release: string; now: () => Date;
  /** dedupe keys the owner previously rejected; never shown again */ rejectedKeys?: ReadonlySet<string>;
  /** rows the reader could not parse before reaching us */ readerErrors?: number;
  /** the official taxonomy for a stated release, when the owner supplied the file */ officialTaxonomy?: TaxonomyRegistry;
  /** accept the removed `categories` field (older releases only); default false */ allowLegacySchema?: boolean;
  /** the source could not be read at all (network, access, tool failure). Distinct from an empty extract. */ sourceError?: string;
}
const inc = (m: Record<string, number>, k: string) => { m[k] = (m[k] ?? 0) + 1; };

/**
 * Runs a scan over rows already read from a locally supplied Overture extract. Pure and deterministic.
 * Honest-state rules: zero rows, mostly malformed rows, an incompatible source schema, mostly unlicensable rows, or target categories that exist
 * nowhere in the data are FAILURES, never "succeeded with no results". A correct scan that finds nothing is `succeeded` with `noOpportunitiesFound`.
 */
export function runScan(rows: Iterable<unknown>, plan: DiscoveryPlan, opts: ScanOptions): ScanResult {
  const startedAt = opts.now().toISOString();
  const c = emptyCounters(); const problems: string[] = []; const warnings: string[] = []; const conditions: ScanCondition[] = []; const cond = (x: ScanCondition) => { if (!conditions.includes(x)) conditions.push(x); };
  let hardFail = false; let softPartial = false;
  const rejected: RejectedRecord[] = []; const perReason: Partial<Record<RejectReason, number>> = {};
  const reject = (reason: RejectReason, id: string | null, name: string | null, detail: string | null = null) => {
    const n = (perReason[reason] ?? 0) + 1; perReason[reason] = n;
    if (n <= MAX_REJECTED_PER_REASON) rejected.push({ reason, sourceRecordId: id, name, detail });
  };
  const diag: SchemaDiagnostics = { expected: "taxonomy_v2", rowsByCategorySchema: { taxonomy_v2: 0, legacy_categories: 0, none: 0 }, distinctDatasets: {}, unlicensedDatasets: {}, categoryHistogram: [], targetLabelsNotFound: [], taxonomyNotes: [] };

  // Pass 1: normalize everything.
  const places: DiscoveredPlace[] = []; let truncated = false;
  for (const raw of rows) {
    if (c.rowsRead >= MAX_ROWS) { truncated = true; break; }
    c.rowsRead++;
    const n = normalizePlace(raw);
    if (!n.ok) {
      const o = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
      if (n.reason === "license_unknown") { c.unlicensed++; for (const d of n.datasets ?? ["(none)"]) inc(diag.unlicensedDatasets, d); reject("unlicensed", typeof o?.id === "string" ? o.id : null, null, (n.datasets ?? []).join(",") || "no source dataset"); }
      else { c.malformed++; reject("malformed", typeof o?.id === "string" ? o.id : null, null, n.reason); }
      continue;
    }
    const p = n.place; places.push(p);
    inc(diag.rowsByCategorySchema as Record<string, number>, p.categorySchema);
    for (const d of p.datasets) inc(diag.distinctDatasets, d);
  }
  c.legacySchemaRows = diag.rowsByCategorySchema.legacy_categories;
  c.rowsWithCategoryInfo = diag.rowsByCategorySchema.taxonomy_v2 + (opts.allowLegacySchema ? diag.rowsByCategorySchema.legacy_categories : 0);

  // Source-schema compatibility: never let a provider change look like "no opportunities".
  if (places.length >= 5) {
    const share = c.rowsWithCategoryInfo / places.length;
    if (share < 0.5) {
      const sch = diag.rowsByCategorySchema; hardFail = true; cond("unsupported_schema");
      problems.push(sch.legacy_categories > sch.none
        ? `source schema incompatible: ${sch.legacy_categories} of ${places.length} rows use the removed legacy "categories" field (removed from Overture Places as of the September 2026 release); use a current release or allowLegacySchema`
        : `source schema incompatible: only ${c.rowsWithCategoryInfo} of ${places.length} rows carry basic_category or taxonomy; the provider schema may have changed`);
    }
  }
  if (c.rowsRead >= MIN_ROWS_FOR_SHARE_CHECKS && c.unlicensed / c.rowsRead > 0.5) { hardFail = true; problems.push(`more than half of the rows (${c.unlicensed}) have a source dataset that is not in the licence table: ${Object.keys(diag.unlicensedDatasets).slice(0, 5).join(", ")}`); }
  else if (c.unlicensed > 0 && c.unlicensed / Math.max(1, c.rowsRead) > 0.05) warnings.push(`${c.unlicensed} rows were dropped because their source dataset is not in the licence table: ${Object.keys(diag.unlicensedDatasets).slice(0, 5).join(", ")}`);

  // Taxonomy: owner-chosen exact labels must exist in this data.
  const registry = observedRegistry(places);
  const known = new Set<string>(registry.labels); opts.officialTaxonomy?.labels.forEach((l) => known.add(l));
  const t = classifyTargets(plan.targetCategories, registry.labels, opts.officialTaxonomy, opts.release);
  diag.targetLabelsNotFound = [...t.invalid, ...t.unverifiable].map((u) => u.label); diag.taxonomyNotes.push(...t.notes, ...t.redirected.map((r) => `deprecated label ${r.from} mapped to ${r.to}`));
  const assess = places.length > 0; // with no rows there is nothing to assess labels against
  for (const u of assess ? t.invalid : []) warnings.push(`target category "${u.label}" is not in the official taxonomy${u.suggestions.length ? `; similar: ${u.suggestions.join(", ")}` : ""}`);
  for (const u of assess ? t.unverifiable : []) warnings.push(`target category "${u.label}" does not appear in this data and no official taxonomy was supplied to say whether it is a real label${u.suggestions.length ? `; similar: ${u.suggestions.join(", ")}` : ""}`);
  for (const l of assess ? t.validNoLocal : []) warnings.push(`target category "${l}" is valid but no business in this extract carries it`);
  if (assess && t.invalid.length) cond("invalid_taxonomy_mapping");
  if (assess && t.unverifiable.length) cond("unverifiable_category");
  if (places.length > 0 && t.observedInData.length === 0 && t.validNoLocal.length === 0) {
    if (t.invalid.length > 0) { hardFail = true; problems.push("none of the target categories are in the taxonomy: the strategy mapping is wrong, so an empty result would be meaningless"); }
    else if (t.unverifiable.length > 0) { softPartial = true; problems.push("none of the target categories appear in this data and no official taxonomy was supplied, so this empty result cannot be told apart from a wrong label; supply the taxonomy or choose labels from the category list"); }
  } else if (places.length > 0 && t.observedInData.length === 0 && t.validNoLocal.length > 0 && t.invalid.length === 0) cond("valid_category_no_local_businesses");
  const targets = new Set(t.matchable);
  const ex = resolveTargets(plan.excludeCategories, known, opts.officialTaxonomy, opts.release);
  for (const u of ex.unknown) warnings.push(`exclusion "${u.label}" does not exist in this data`);
  const excludes = new Set(ex.resolved);

  // Pass 2: territory, status, confidence, category.
  const hist = new Map<string, number>();
  const usable: { place: DiscoveredPlace; distance: number; via: ReturnType<typeof matchPlace> }[] = [];
  for (const p of places) {
    if (p.operatingStatus === "permanently_closed" || p.operatingStatus === "temporarily_closed") { c.closed++; reject("closed", p.sourceRecordId, p.name, p.operatingStatus); continue; }
    const d = withinRadius(plan, p); if (d === null) { c.outOfArea++; reject("out_of_area", p.sourceRecordId, p.name); continue; }
    const label = p.taxonomyPrimary ?? p.basicCategory; if (label) hist.set(label, (hist.get(label) ?? 0) + 1);
    if (p.confidence !== null && p.confidence < plan.minConfidence) { c.belowConfidence++; reject("below_confidence", p.sourceRecordId, p.name, String(p.confidence)); continue; }
    if (matchPlace(p, excludes)) { c.excluded++; reject("excluded_category", p.sourceRecordId, p.name); continue; }
    if (p.categorySchema === "legacy_categories" && !opts.allowLegacySchema) { c.noCategoryMatch++; reject("no_category_match", p.sourceRecordId, p.name, "legacy schema row"); continue; }
    const via = matchPlace(p, targets); if (!via) { c.noCategoryMatch++; reject("no_category_match", p.sourceRecordId, p.name, label); continue; }
    usable.push({ place: p, distance: d, via });
  }
  diag.categoryHistogram = [...hist].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).slice(0, 300);

  const meta = new Map(usable.map((u) => [u.place.sourceRecordId, u]));
  const { kept, duplicates, mergedIds } = resolveDuplicates(usable.map((u) => u.place));
  c.duplicates = duplicates;
  for (const [, ids] of mergedIds) for (const id of ids) reject("duplicate", id, null, "merged into a higher-confidence listing");

  const candidates: DiscoveryCandidate[] = [];
  for (const p of kept) {
    const key = dedupeKey(p);
    if (opts.rejectedKeys?.has(key)) { c.rememberedRejections++; reject("previously_rejected", p.sourceRecordId, p.name); continue; }
    const u = meta.get(p.sourceRecordId)!; const via = u.via!; const miles = Math.round(u.distance * 10) / 10;
    candidates.push({
      dedupeKey: key, kind: "organization", name: p.name,
      category: { basic: p.basicCategory, primary: p.taxonomyPrimary, hierarchy: p.taxonomyHierarchy },
      address: { street: p.street, locality: p.locality, region: p.region, postcode: p.postcode },
      lat: p.lat, lon: p.lon, distanceMiles: miles, opportunityType: plan.opportunityType,
      attributes: { industry: plan.industry, customer_category: plan.customerCategory },
      intent: null, phone: p.phone ? { value: p.phone, state: "discovered" } : null, website: p.website,
      evidence: [{ sourceId: p.sourceId, sourceRecordId: p.sourceRecordId, release: opts.release, license: p.license, datasets: p.datasets, sourceConfidence: p.confidence, updateTime: p.updateTime, matchedLabel: via.label, matchedVia: via.via }],
      whyThisMatters: `Listed in Overture Places (${opts.release}) with category "${via.label}" (matched by ${via.via}), ${miles} miles from your territory center. This shows the business exists; it does not show that it needs your service or wants to buy.`,
      unknowns: ["whether the business needs this service", "whether it wants to buy", "contact accuracy", "whether communication is authorized", ...(p.phone ? [] : ["no phone listed"]), ...(p.confidence === null ? ["source existence confidence not stated"] : [])],
    });
  }
  candidates.sort((a, b) => a.distanceMiles - b.distanceMiles || a.name.localeCompare(b.name));
  c.emitted = candidates.length;

  let status: ScanResult["status"] = hardFail ? "failed" : softPartial ? "partial" : "succeeded";
  if (opts.sourceError) { status = "failed"; cond("source_outage"); problems.push(`source unavailable: ${opts.sourceError}`); }
  else if (c.rowsRead === 0) { status = "failed"; cond("empty_extract"); problems.push("no rows were read; an empty input is not a successful scan"); }
  else if (status !== "failed") {
    const bad = c.malformed + (opts.readerErrors ?? 0); const frac = bad / (c.rowsRead + (opts.readerErrors ?? 0));
    if (frac > 0.5) { status = "failed"; problems.push(`more than half of the rows could not be read (${bad})`); }
    else if (frac > 0.05) { status = "partial"; problems.push(`${bad} rows could not be read`); }
  }
  if (truncated) { if (status === "succeeded") status = "partial"; problems.push(`stopped at ${MAX_ROWS} rows`); }
  if (status === "failed") { candidates.length = 0; c.emitted = 0; } // a failed scan reports no results
  return { status, problems, warnings, conditions, noOpportunitiesFound: status === "succeeded" && c.emitted === 0, counters: c, diagnostics: diag, candidates, rejected, release: opts.release, startedAt, finishedAt: opts.now().toISOString() };
}
export type { CategorySchema };
