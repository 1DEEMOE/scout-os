import { describe, expect, it } from "vitest";
import { distanceMiles } from "../src/intelligence/icp";
import {
  normalizePlace, planDiscovery, planStrategy, runScan, dedupeKey, resolveDuplicates, observedRegistry, parseTaxonomyCsv, resolveTargets, matchPlace,
  MAX_REJECTED_PER_REASON, type DiscoveryProfile,
} from "../src/discovery";

// [M] Every record below is SYNTHETIC. Names, ids, phones, coordinates and the category labels used as *examples* are invented to exercise logic.
// STRUCTURE follows the official Overture schema source (OvertureMaps/schema @ 4a2b2f0): basic_category, taxonomy{primary,hierarchy,alternates},
// operating_status, confidence, sources[{property,dataset,license?,update_time?}], addresses, phones, websites, emails, socials.
// Whether these category labels exist in a real release is NOT claimed.
const ATL = { lat: 33.75, lon: -84.39 }, SLC = { lat: 40.76, lon: -111.89 };
let n = 0;
const rec = (o: Record<string, unknown> = {}) => ({
  id: `syn-${++n}`, names: { primary: `Synthetic Co ${n}` }, confidence: 0.9, geometry: { type: "Point", coordinates: [ATL.lon + 0.01, ATL.lat + 0.01] },
  basic_category: "ground_transportation", taxonomy: { primary: "taxi_service", hierarchy: ["transportation", "ground_transportation", "taxi_service"], alternates: ["car_service"] },
  addresses: [{ freeform: "1 Test St", locality: "Atlanta", region: "US-GA", postcode: "30303", country: "US" }],
  phones: ["+1 404-555-0101"], websites: ["https://example.test"], emails: ["secret@example.test"], socials: ["https://social.test/x"],
  operating_status: "open", sources: [{ property: "", dataset: "Foursquare", update_time: "2026-10-01" }], ...o,
});
const fleetP: DiscoveryProfile = { businessName: "Synthetic Glass", targetDescription: "taxi fleets", acquisitionModel: "commercial_account", center: ATL, radiusMiles: 10, targetCategories: ["taxi_service"], customerCategory: "fleet", industry: "auto_glass", reviewedBy: "owner" };
const plan = (p: DiscoveryProfile) => { const r = planDiscovery(p); if (!r.ok) throw new Error(r.errors.join()); return r.plan; };
const opts = { release: "2026-11-18.0", now: () => new Date("2026-12-06T12:00:00Z") };
const many = (k: number, f: (i: number) => Record<string, unknown> = () => ({})) => Array.from({ length: k }, (_, i) => rec({ names: { primary: `Cab ${i}` }, phones: [`+1 404-555-${String(1000 + i)}`], ...f(i) }));

describe("normalizePlace: current official schema", () => {
  it("reads taxonomy v2, drops emails and socials, keeps existence confidence separate", () => {
    const r = normalizePlace(rec()); expect(r.ok).toBe(true); if (!r.ok) return;
    expect(r.place).toMatchObject({ categorySchema: "taxonomy_v2", basicCategory: "ground_transportation", taxonomyPrimary: "taxi_service", taxonomyAlternates: ["car_service"], confidence: 0.9, license: "Apache-2.0" });
    expect(r.place.taxonomyHierarchy).toEqual(["transportation", "ground_transportation", "taxi_service"]);
    expect(JSON.stringify(r.place)).not.toContain("secret@"); expect(JSON.stringify(r.place)).not.toContain("social.test");
  });
  it("accepts the docs spelling `alternate` as well as the schema's `alternates`", () => {
    const r = normalizePlace(rec({ taxonomy: { primary: "taxi_service", hierarchy: ["taxi_service"], alternate: ["limo_service"] } })); expect(r.ok && r.place.taxonomyAlternates).toEqual(["limo_service"]);
  });
  it("accepts the GeoJSON Feature shape used by the official examples", () => {
    const feature = { id: "overture:places:place:77", type: "Feature", geometry: { type: "Point", coordinates: [ATL.lon, ATL.lat] }, properties: { ...rec(), id: undefined, geometry: undefined } };
    const r = normalizePlace(feature); expect(r.ok).toBe(true); if (r.ok) { expect(r.place.sourceRecordId).toBe("overture:places:place:77"); expect(r.place.lat).toBe(ATL.lat); }
  });
  it("reads a point from bbox when no lat/lon/geometry is exported", () => {
    const r = normalizePlace(rec({ geometry: undefined, bbox: { xmin: ATL.lon, xmax: ATL.lon, ymin: ATL.lat, ymax: ATL.lat } })); expect(r.ok && r.place.lat).toBe(ATL.lat);
    expect(normalizePlace(rec({ geometry: undefined, bbox: { xmin: 1, xmax: 2, ymin: 1, ymax: 1 } }))).toEqual({ ok: false, reason: "bad_coordinates" });
  });
  it("treats a missing operating_status as unknown, not closed", () => { const r = normalizePlace(rec({ operating_status: undefined })); expect(r.ok && r.place.operatingStatus).toBeNull(); });
  it("detects the removed legacy `categories` field and the absence of any category info", () => {
    const legacy = normalizePlace(rec({ taxonomy: undefined, basic_category: undefined, categories: { primary: "taxi_service" } })); expect(legacy.ok && legacy.place.categorySchema).toBe("legacy_categories");
    const none = normalizePlace(rec({ taxonomy: undefined, basic_category: undefined })); expect(none.ok && none.place.categorySchema).toBe("none");
  });
  it("rejects bad input instead of inventing values", () => {
    expect(normalizePlace(null)).toEqual({ ok: false, reason: "not_an_object" });
    expect(normalizePlace(rec({ id: "" }))).toEqual({ ok: false, reason: "missing_id" });
    expect(normalizePlace(rec({ names: {} }))).toEqual({ ok: false, reason: "missing_name" });
    expect(normalizePlace(rec({ geometry: { type: "Point", coordinates: [0, 0] } }))).toEqual({ ok: false, reason: "bad_coordinates" });
    expect(normalizePlace(rec({ geometry: { type: "Point", coordinates: [500, 20] } }))).toEqual({ ok: false, reason: "bad_coordinates" });
  });
  it("resolves licences from the provider table and explicit SPDX ids; unknown or share-alike is unusable", () => {
    const lic = (sources: unknown[]) => { const r = normalizePlace(rec({ sources })); return r.ok ? r.place.license : r.reason; };
    expect(lic([{ property: "", dataset: "Meta" }])).toBe("CDLA-Permissive-2.0");
    expect(lic([{ property: "", dataset: "AllThePlaces" }])).toBe("CC0-1.0");
    expect(lic([{ property: "", dataset: "Foursquare" }])).toBe("Apache-2.0");
    expect(lic([{ property: "", dataset: "x", license: "CDLA-Permissive-2.0" }])).toBe("CDLA-Permissive-2.0");
    expect(lic([{ property: "", dataset: "Meta", license: "ODbL-1.0" }])).toBe("license_unknown");
    expect(lic([{ property: "", dataset: "SomeNewProvider" }])).toBe("license_unknown");
    expect(lic([{ property: "", dataset: "Meta" }, { property: "/names", dataset: "SomeNewProvider" }])).toBe("license_unknown");
    expect(lic([])).toBe("license_unknown");
  });
  it("neutralises control characters and caps length", () => {
    const r = normalizePlace(rec({ names: { primary: "A\u0000B‮C" + "x".repeat(500) } })); expect(r.ok).toBe(true);
    // eslint-disable-next-line no-control-regex
    if (r.ok) { expect(r.place.name).not.toMatch(/[\u0000‮]/); expect(r.place.name.length).toBeLessThanOrEqual(200); }
  });
});

describe("taxonomy registry", () => {
  const places = [rec(), rec({ taxonomy: { primary: "limo_service", hierarchy: ["transportation", "ground_transportation", "limo_service"] } })].map((x) => { const r = normalizePlace(x); if (!r.ok) throw new Error("fixture"); return r.place; });
  const known = observedRegistry(places).labels;
  it("collects every label seen in the data", () => { for (const l of ["transportation", "ground_transportation", "taxi_service", "limo_service", "car_service"]) expect(known.has(l)).toBe(true); });
  it("matches exactly, by hierarchy parent, and by alternate; never by substring", () => {
    expect(matchPlace(places[0]!, new Set(["taxi_service"]))).toEqual({ label: "taxi_service", via: "primary" });
    expect(matchPlace(places[0]!, new Set(["transportation"]))).toEqual({ label: "transportation", via: "hierarchy" });
    expect(matchPlace(places[0]!, new Set(["car_service"]))).toEqual({ label: "car_service", via: "alternate" });
    expect(matchPlace(places[0]!, new Set(["taxi"]))).toBeNull();
    expect(matchPlace(places[0]!, new Set(["service"]))).toBeNull();
  });
  it("reports unknown labels with suggestions instead of pretending", () => {
    const r = resolveTargets(["taxi_service", "taxi_cab"], known); expect(r.resolved).toEqual(["taxi_service"]); expect(r.unknown[0]!.label).toBe("taxi_cab"); expect(r.unknown[0]!.suggestions).toContain("taxi_service");
  });
  it("maps deprecated labels and flags taxonomy/data release mismatch and labels missing from the official file", () => {
    const official = { source: "official_csv" as const, taxonomyRelease: "2026-10-21.0", labels: new Set(["taxi_service"]), redirects: new Map([["old_cab", "taxi_service"]]) };
    const r = resolveTargets(["old_cab", "limo_service"], known, official, "2026-11-18.0");
    expect(r.redirected).toEqual([{ from: "old_cab", to: "taxi_service" }]); expect(r.resolved).toEqual(["taxi_service", "limo_service"]);
    expect(r.notes.join("|")).toContain("differs from data release"); expect(r.notes.join("|")).toContain('"limo_service" appears in the data but not in taxonomy');
  });
  it("parses a plausible taxonomy CSV and REFUSES an unrecognised one [format assumed: the real header was not seen]", () => {
    const ok = parseTaxonomyCsv("label,hierarchy\ntaxi_service,transportation > taxi_service\nlimo_service,transportation > limo_service\n", "2026-10-21.0");
    expect(ok.ok && ok.registry.labels.has("transportation")).toBe(true);
    expect(parseTaxonomyCsv("foo,bar\n1,2\n", null).ok).toBe(false);
    expect(parseTaxonomyCsv("label\nNot A Label\nAlso bad!\n", null).ok).toBe(false);
    expect(parseTaxonomyCsv("label\n", null).ok).toBe(false);
  });
});

describe("planDiscovery and acquisition models", () => {
  it("refuses an unreviewed profile and bad territory", () => {
    expect(planDiscovery({ ...fleetP, reviewedBy: null }).ok).toBe(false);
    expect(planDiscovery({ ...fleetP, radiusMiles: 0 }).ok).toBe(false); expect(planDiscovery({ ...fleetP, radiusMiles: 500 }).ok).toBe(false);
    expect(planDiscovery({ ...fleetP, center: { lat: 0, lon: 0 } }).ok).toBe(false); expect(planDiscovery({ ...fleetP, targetCategories: [] }).ok).toBe(false);
  });
  it("requires exact lowercase labels, not free text", () => { expect(planDiscovery({ ...fleetP, targetCategories: ["Taxi Service"] }).ok).toBe(false); expect(planDiscovery({ ...fleetP, targetCategories: ["taxi; DROP"] }).ok).toBe(false); });
  it("an appointment-retention business does not get a list of competitors [Model C]", () => {
    const salon: DiscoveryProfile = { ...fleetP, acquisitionModel: "appointment_retention", targetCategories: ["hair_salon"], industry: "beauty" };
    const r = planDiscovery(salon); expect(r.ok).toBe(false); if (!r.ok) expect(r.errors.join()).toContain("individual consumers");
    const partner = planDiscovery({ ...salon, seeksBusinessPartners: true, targetCategories: ["corporate_office"] }); expect(partner.ok && partner.plan.opportunityType).toBe("partnership_candidate");
  });
  it("the three models produce genuinely different strategies, not different labels [A8]", () => {
    const a = planStrategy({ acquisitionModel: "commercial_account" }), b = planStrategy({ acquisitionModel: "contract" }), c = planStrategy({ acquisitionModel: "appointment_retention" });
    expect(new Set([a, b, c].map((s) => s.steps.map((x) => x.source).join()))).toHaveProperty("size", 3);
    expect(b.steps.find((s) => s.source === "sam_gov_opportunities")!.status).toBe("needs_owner_key");
    expect(c.steps[0]!.source).toBe("first_party_customer_records"); expect(c.steps.find((s) => s.source === "overture_places")!.status).toBe("not_applicable");
  });
});

describe("runScan", () => {
  it("emits candidates with provenance, no intent, only 'discovered' contacts [A1,A4,A7]", () => {
    const r = runScan([rec(), rec({ names: { primary: "Other Cabs" }, phones: [] })], plan(fleetP), opts);
    expect(r.status).toBe("succeeded"); expect(r.candidates).toHaveLength(2);
    for (const c of r.candidates) { expect(c.intent).toBeNull(); expect(c.evidence[0]).toMatchObject({ release: "2026-11-18.0", license: "Apache-2.0", matchedVia: "primary" }); expect(c.phone === null || c.phone.state === "discovered").toBe(true); expect(c.whyThisMatters).toContain("does not show"); }
    expect(r.candidates.find((c) => c.name === "Other Cabs")!.unknowns).toContain("no phone listed");
  });
  it("existence confidence never becomes fit, intent or contact accuracy", () => {
    const r = runScan([rec({ confidence: 0.99 })], plan(fleetP), opts); const c = r.candidates[0]!;
    expect(c.intent).toBeNull(); expect(c.evidence[0]!.sourceConfidence).toBe(0.99); expect(c.unknowns).toContain("contact accuracy"); expect(c.unknowns).toContain("whether the business needs this service");
    expect(JSON.stringify(Object.keys(c))).not.toMatch(/score|probab|intent_/);
  });
  it("every emitted coordinate is inside the radius, recomputed from coordinates [A3]", () => {
    const rows = many(200, (i) => ({ geometry: { type: "Point", coordinates: [ATL.lon + (i - 100) * 0.01, ATL.lat + ((i * 7) % 50) * 0.01] } }));
    const r = runScan(rows, plan(fleetP), opts); expect(r.candidates.length).toBeGreaterThan(0);
    expect(r.candidates.every((c) => distanceMiles(ATL, c) <= 10 && c.distanceMiles <= 10)).toBe(true); expect(r.counters.outOfArea).toBeGreaterThan(0);
  });
  it("filters closed (permanent and temporary), low-confidence, excluded and off-category places and counts each", () => {
    const rows = [rec({ operating_status: "permanently_closed" }), rec({ operating_status: "temporarily_closed" }), rec({ confidence: 0.2 }),
      rec({ taxonomy: { primary: "funeral_limo", hierarchy: ["transportation", "funeral_limo"] } }), rec({ taxonomy: { primary: "bakery", hierarchy: ["food_and_drink", "bakery"] }, basic_category: "bakery" }), rec(), rec({ operating_status: undefined, names: { primary: "Unknown Status Cab" }, phones: ["+1 404-555-7777"] })];
    const r = runScan(rows, plan({ ...fleetP, targetCategories: ["taxi_service", "funeral_limo"], excludeCategories: ["funeral_limo"] }), opts);
    expect(r.counters).toMatchObject({ closed: 2, belowConfidence: 1, excluded: 1, noCategoryMatch: 1, emitted: 2 });
  });
  it("a parent label finds everything beneath it", () => {
    const rows = [rec(), rec({ taxonomy: { primary: "limo_service", hierarchy: ["transportation", "ground_transportation", "limo_service"] }, phones: ["+1 404-555-8888"], names: { primary: "Limo One" } })];
    const r = runScan(rows, plan({ ...fleetP, targetCategories: ["transportation"] }), opts); expect(r.candidates).toHaveLength(2); expect(r.candidates.every((c) => c.evidence[0]!.matchedVia === "hierarchy")).toBe(true);
  });
  it("two unlike businesses find different candidates from the same data [A8]", () => {
    const rows = [rec(), rec({ geometry: { type: "Point", coordinates: [SLC.lon, SLC.lat] }, taxonomy: { primary: "hair_salon", hierarchy: ["personal_care", "hair_salon"] }, basic_category: "hair_salon", names: { primary: "Synthetic Salon" } })];
    const b = runScan(rows, plan({ ...fleetP, center: SLC, radiusMiles: 8, acquisitionModel: "appointment_retention", seeksBusinessPartners: true, targetCategories: ["hair_salon"], customerCategory: "partner", industry: "beauty" }), opts);
    const a = runScan(rows, plan(fleetP), opts);
    expect(a.candidates.map((c) => c.name)).not.toEqual(b.candidates.map((c) => c.name)); expect(b.candidates[0]!.opportunityType).toBe("partnership_candidate");
  });
  it("collapses duplicate listings [A5]", () => {
    const r = runScan([rec({ names: { primary: "Peach Cab Co." } }), rec({ names: { primary: "PEACH CAB CO" }, confidence: 0.6, phones: [] })], plan(fleetP), opts); expect(r.candidates).toHaveLength(1); expect(r.counters.duplicates).toBe(1);
  });
  it("merges the same-named business ~0.05 mile apart with different phones, but not 2 miles apart", () => {
    const dup = (dx: number) => runScan([rec({ names: { primary: "Dup Cab" } }), rec({ names: { primary: "Dup Cab" }, phones: ["+1 404-555-0777"], addresses: [{ postcode: "30399" }], geometry: { type: "Point", coordinates: [ATL.lon + 0.01 + dx, ATL.lat + 0.01] } })], plan(fleetP), opts).candidates.length;
    expect(dup(0.0007)).toBe(1); expect(dup(0.04)).toBe(2);
  });
  it("does not merge different businesses at the same address", () => {
    expect(runScan([rec({ names: { primary: "Alpha Cabs" } }), rec({ names: { primary: "Beta Limo" }, phones: ["+1 404-555-0999"] })], plan(fleetP), opts).candidates).toHaveLength(2);
  });
  it("never shows a previously rejected business again", () => {
    const row = rec(); const first = runScan([row], plan(fleetP), opts);
    const again = runScan([row], plan(fleetP), { ...opts, rejectedKeys: new Set([first.candidates[0]!.dedupeKey]) });
    expect(again.candidates).toHaveLength(0); expect(again.counters.rememberedRejections).toBe(1);
  });
  it("empty input is a failure, never success [A2]", () => { const r = runScan([], plan(fleetP), opts); expect(r.status).toBe("failed"); expect(r.noOpportunitiesFound).toBe(false); });
  it("mostly malformed input fails; some malformed input is partial [A2]", () => {
    expect(runScan([null, "x", 3, rec()], plan(fleetP), opts).status).toBe("failed");
    expect(runScan([...many(30), null, null], plan(fleetP), opts).status).toBe("partial");
    const failed = runScan(many(30), plan(fleetP), { ...opts, readerErrors: 40 }); expect(failed.status).toBe("failed"); expect(failed.candidates).toHaveLength(0); expect(failed.counters.emitted).toBe(0);
  });
  it("a correct scan that finds nothing says so, as success", () => {
    const r = runScan([rec(), rec({ geometry: { type: "Point", coordinates: [ATL.lon + 5, ATL.lat] } })], plan(fleetP), opts);
    expect(r.status).toBe("succeeded"); expect(r.candidates).toHaveLength(1);
    const none = runScan(many(10, () => ({ geometry: { type: "Point", coordinates: [ATL.lon + 5, ATL.lat] } })), plan(fleetP), opts); expect(none.status).toBe("succeeded"); expect(none.noOpportunitiesFound).toBe(true);
  });
  it("FAILS on a provider schema change instead of silently returning nothing", () => {
    const legacy = many(30, () => ({ taxonomy: undefined, basic_category: undefined, categories: { primary: "taxi_service" } }));
    const r = runScan(legacy, plan(fleetP), opts); expect(r.status).toBe("failed"); expect(r.problems.join()).toContain("legacy"); expect(r.noOpportunitiesFound).toBe(false); expect(r.candidates).toHaveLength(0);
    const nocat = runScan(many(30, () => ({ taxonomy: undefined, basic_category: undefined })), plan(fleetP), opts); expect(nocat.status).toBe("failed"); expect(nocat.problems.join()).toContain("schema incompatible");
    expect(runScan(legacy, plan(fleetP), { ...opts, allowLegacySchema: true }).problems.join()).not.toContain("schema incompatible");
  });
  it("warns, without failing, when only some target labels are unverifiable", () => {
    const some = runScan(many(10), plan({ ...fleetP, targetCategories: ["taxi_service", "nope_label"] }), opts); expect(some.status).toBe("succeeded"); expect(some.warnings.join()).toContain("nope_label");
    expect(some.warnings.join()).toContain("no official taxonomy was supplied");
  });
});

describe("distinct scan conditions: each is a different thing and is reported as such", () => {
  const official = (labels: string[]) => ({ source: "official_csv" as const, taxonomyRelease: "2026-11-18.0", labels: new Set(labels), redirects: new Map<string, string>() });
  it("invalid taxonomy mapping: the label is in no taxonomy, so the scan FAILS with suggestions", () => {
    const r = runScan(many(10), plan({ ...fleetP, targetCategories: ["taxi_cab_company"] }), { ...opts, officialTaxonomy: official(["taxi_service", "limo_service"]) });
    expect(r.status).toBe("failed"); expect(r.conditions).toEqual(["invalid_taxonomy_mapping"]); expect(r.warnings.join()).toContain("taxi_service"); expect(r.candidates).toHaveLength(0);
  });
  it("valid category with no local businesses is a legitimate SUCCESS with an empty result, not a failure", () => {
    const r = runScan(many(10), plan({ ...fleetP, targetCategories: ["limo_service"] }), { ...opts, officialTaxonomy: official(["taxi_service", "limo_service"]) });
    expect(r.status).toBe("succeeded"); expect(r.noOpportunitiesFound).toBe(true); expect(r.conditions).toEqual(["valid_category_no_local_businesses"]); expect(r.warnings.join()).toContain("valid but no business");
  });
  it("unverifiable category: absent from data and no official taxonomy, so it is PARTIAL (cannot tell wrong from empty)", () => {
    const r = runScan(many(10), plan({ ...fleetP, targetCategories: ["taxi_cab_company"] }), opts);
    expect(r.status).toBe("partial"); expect(r.conditions).toEqual(["unverifiable_category"]); expect(r.noOpportunitiesFound).toBe(false); expect(r.warnings.join()).toContain("taxi_service");
  });
  it("source outage is not an empty extract", () => {
    const r = runScan([], plan(fleetP), { ...opts, sourceError: "HTTP 503 from the dataset host" });
    expect(r.status).toBe("failed"); expect(r.conditions).toEqual(["source_outage"]); expect(r.problems.join()).toContain("503");
  });
  it("empty extract is not a source outage", () => {
    const r = runScan([], plan(fleetP), opts); expect(r.status).toBe("failed"); expect(r.conditions).toEqual(["empty_extract"]);
  });
  it("unsupported schema is its own condition", () => {
    const r = runScan(many(30, () => ({ taxonomy: undefined, basic_category: undefined, categories: { primary: "taxi_service" } })), plan(fleetP), opts);
    expect(r.status).toBe("failed"); expect(r.conditions).toContain("unsupported_schema");
  });
  it("a deprecated label is mapped to its replacement and still matches", () => {
    const off = { ...official(["taxi_service"]), redirects: new Map([["old_cab", "taxi_service"]]) };
    const r = runScan(many(5), plan({ ...fleetP, targetCategories: ["old_cab"] }), { ...opts, officialTaxonomy: off }); expect(r.status).toBe("succeeded"); expect(r.candidates).toHaveLength(5); expect(r.diagnostics.taxonomyNotes.join()).toContain("deprecated label old_cab");
  });
  it("FAILS when most rows come from datasets the licence table does not know; reports which", () => {
    const r = runScan(many(30, () => ({ sources: [{ property: "", dataset: "BrandNewProvider" }] })), plan(fleetP), opts);
    expect(r.status).toBe("failed"); expect(r.diagnostics.unlicensedDatasets).toHaveProperty("BrandNewProvider"); expect(r.problems.join()).toContain("licence table");
  });
  it("keeps a capped, reasoned sample of rejected records and an in-territory category histogram", () => {
    const rows = [...many(100, () => ({ operating_status: "permanently_closed" })), ...many(5), rec({ taxonomy: { primary: "bakery", hierarchy: ["bakery"] }, basic_category: "bakery" })];
    const r = runScan(rows, plan(fleetP), opts);
    expect(r.counters.closed).toBe(100); expect(r.rejected.filter((x) => x.reason === "closed")).toHaveLength(MAX_REJECTED_PER_REASON);
    expect(r.rejected.some((x) => x.reason === "no_category_match")).toBe(true); expect(r.diagnostics.categoryHistogram.map((h) => h.label)).toEqual(expect.arrayContaining(["taxi_service", "bakery"]));
  });
  it("is deterministic regardless of row order", () => {
    const rows = many(30); const a = runScan(rows, plan(fleetP), opts), b = runScan([...rows].reverse(), plan(fleetP), opts);
    expect(a.candidates.map((c) => c.dedupeKey)).toEqual(b.candidates.map((c) => c.dedupeKey));
  });
  it("traces every output field to an input field [A1]", () => {
    const c = runScan([rec({ names: { primary: "Trace Cab" } })], plan(fleetP), opts).candidates[0]!;
    expect(c.name).toBe("Trace Cab"); expect(c.address.postcode).toBe("30303"); expect(c.phone!.value).toBe("+1 404-555-0101"); expect(c.website).toBe("https://example.test");
    expect(Object.keys(c).sort()).toEqual(["address", "attributes", "category", "dedupeKey", "distanceMiles", "evidence", "intent", "kind", "lat", "lon", "name", "opportunityType", "phone", "unknowns", "website", "whyThisMatters"]);
  });
});

describe("dedupe helpers", () => {
  it("key is stable and ignores case and company suffixes", () => {
    const a = normalizePlace(rec({ names: { primary: "Acme Cab, LLC" } })), b = normalizePlace(rec({ names: { primary: "ACME CAB" } }));
    if (!a.ok || !b.ok) throw new Error("x"); expect(dedupeKey(a.place)).toBe(dedupeKey(b.place)); expect(resolveDuplicates([a.place, b.place]).kept).toHaveLength(1);
  });
});
