import { describe, expect, it } from "vitest";
import { distanceMiles } from "../src/intelligence/icp";
import { normalizePlace, planDiscovery, runScan, dedupeKey, resolveDuplicates, type DiscoveryProfile } from "../src/discovery";

// [M] Every record below is SYNTHETIC. Names, ids, phones and coordinates are invented to exercise logic; none is a real business.
const ATL = { lat: 33.75, lon: -84.39 }, SLC = { lat: 40.76, lon: -111.89 };
let n = 0;
const rec = (o: Record<string, unknown> = {}) => ({
  id: `syn-${++n}`, names: { primary: `Synthetic Co ${n}` }, confidence: 0.9, geometry: { type: "Point", coordinates: [ATL.lon + 0.01, ATL.lat + 0.01] },
  taxonomy: { primary: "taxi_service", hierarchy: ["automotive", "taxi_service"], alternate: [] }, addresses: [{ freeform: "1 Test St", locality: "Atlanta", region: "GA", postcode: "30303", country: "US" }],
  phones: ["+1 404 555 0101"], websites: ["https://example.test"], emails: ["secret@example.test"], socials: ["https://social.test/x"],
  operating_status: "open", sources: [{ dataset: "Foursquare", license: "Apache-2.0", update_time: "2026-10-01" }], ...o,
});
const fleet: DiscoveryProfile = { businessName: "Synthetic Glass", targetDescription: "taxi fleets", center: ATL, radiusMiles: 10, targetLabelTokens: ["taxi", "limo"], customerCategory: "fleet", industry: "auto_glass", reviewedBy: "owner" };
const salon: DiscoveryProfile = { businessName: "Synthetic Cleaning", targetDescription: "hair salons", center: SLC, radiusMiles: 8, targetLabelTokens: ["hair_salon", "barber"], customerCategory: "salon", industry: "commercial_cleaning", reviewedBy: "owner" };
const plan = (p: DiscoveryProfile) => { const r = planDiscovery(p); if (!r.ok) throw new Error(r.errors.join()); return r.plan; };
const opts = { release: "2026-11-18.0", now: () => new Date("2026-12-06T12:00:00Z") };

describe("normalizePlace", () => {
  it("copies only what the source says and drops emails and socials", () => {
    const r = normalizePlace(rec()); expect(r.ok).toBe(true); if (!r.ok) return;
    expect(JSON.stringify(r.place)).not.toContain("secret@"); expect(JSON.stringify(r.place)).not.toContain("social.test");
    expect(r.place.license).toBe("Apache-2.0"); expect(r.place.phone).toBe("+1 404 555 0101");
  });
  it("rejects bad input instead of inventing values", () => {
    expect(normalizePlace(null)).toEqual({ ok: false, reason: "not_an_object" });
    expect(normalizePlace(rec({ id: "" }))).toEqual({ ok: false, reason: "missing_id" });
    expect(normalizePlace(rec({ names: {} }))).toEqual({ ok: false, reason: "missing_name" });
    expect(normalizePlace(rec({ geometry: { type: "Point", coordinates: [0, 0] } }))).toEqual({ ok: false, reason: "bad_coordinates" });
    expect(normalizePlace(rec({ geometry: { type: "Point", coordinates: [500, 20] } }))).toEqual({ ok: false, reason: "bad_coordinates" });
  });
  it("treats unknown or share-alike licences as unusable", () => {
    expect(normalizePlace(rec({ sources: [{ dataset: "x", license: "ODbL-1.0" }] }))).toEqual({ ok: false, reason: "license_unknown" });
    expect(normalizePlace(rec({ sources: [] }))).toEqual({ ok: false, reason: "license_unknown" });
    expect(normalizePlace(rec({ sources: [{ dataset: "Foursquare", license: "Apache-2.0" }, { dataset: "x", license: "ODbL-1.0" }] }))).toEqual({ ok: false, reason: "license_unknown" });
  });
  it("neutralises control characters and caps length", () => {
    const r = normalizePlace(rec({ names: { primary: "A\u0000B‮C" + "x".repeat(500) } })); expect(r.ok).toBe(true);
    // eslint-disable-next-line no-control-regex
    if (r.ok) { expect(r.place.name).not.toMatch(/[\u0000‮]/); expect(r.place.name.length).toBeLessThanOrEqual(200); }
  });
  it("accepts the legacy categories field", () => {
    const r = normalizePlace(rec({ taxonomy: undefined, categories: { primary: "taxi_service" } })); expect(r.ok && r.place.categoryPrimary).toBe("taxi_service");
  });
});

describe("planDiscovery", () => {
  it("refuses an unreviewed profile", () => { expect(planDiscovery({ ...fleet, reviewedBy: null })).toMatchObject({ ok: false }); });
  it("rejects bad territory and tokens", () => {
    expect(planDiscovery({ ...fleet, radiusMiles: 0 }).ok).toBe(false); expect(planDiscovery({ ...fleet, radiusMiles: 500 }).ok).toBe(false);
    expect(planDiscovery({ ...fleet, center: { lat: 0, lon: 0 } }).ok).toBe(false); expect(planDiscovery({ ...fleet, targetLabelTokens: [] }).ok).toBe(false);
    expect(planDiscovery({ ...fleet, targetLabelTokens: ["Taxi; DROP"] }).ok).toBe(false);
  });
  it("two unlike businesses get different plans [A8]", () => {
    const a = plan(fleet), b = plan(salon);
    expect(a.targetLabelTokens).not.toEqual(b.targetLabelTokens); expect(a.center).not.toEqual(b.center); expect(a.customerCategory).not.toBe(b.customerCategory);
  });
});

describe("runScan", () => {
  it("emits candidates with provenance, no intent, only 'discovered' contacts [A1,A4,A7]", () => {
    const r = runScan([rec(), rec({ names: { primary: "Other Cabs" }, phones: [] })], plan(fleet), opts);
    expect(r.status).toBe("succeeded"); expect(r.candidates).toHaveLength(2);
    for (const c of r.candidates) { expect(c.intent).toBeNull(); expect(c.evidence[0]).toMatchObject({ release: "2026-11-18.0", license: "Apache-2.0" }); expect(c.phone === null || c.phone.state === "discovered").toBe(true); expect(c.whyThisMatters).toContain("does not show"); }
    expect(r.candidates.find((c) => c.name === "Other Cabs")!.unknowns).toContain("no phone listed");
  });
  it("every emitted coordinate is inside the radius [A3]", () => {
    const rows = Array.from({ length: 200 }, (_, i) => rec({ geometry: { type: "Point", coordinates: [ATL.lon + (i - 100) * 0.01, ATL.lat + ((i * 7) % 50) * 0.01] } }));
    const r = runScan(rows, plan(fleet), opts); expect(r.candidates.length).toBeGreaterThan(0);
    expect(r.candidates.every((c) => distanceMiles(ATL, c) <= 10 && c.distanceMiles <= 10)).toBe(true); expect(r.counters.outOfArea).toBeGreaterThan(0);
  });
  it("filters closed, low-confidence, excluded and off-category places and counts each", () => {
    const rows = [rec({ operating_status: "permanently_closed" }), rec({ confidence: 0.2 }), rec({ taxonomy: { primary: "limo_service_for_funerals" } }), rec({ taxonomy: { primary: "bakery" } }), rec()];
    const r = runScan(rows, plan({ ...fleet, excludeLabelTokens: ["funeral"] }), opts);
    expect(r.counters).toMatchObject({ closed: 1, belowConfidence: 1, excluded: 1, noCategoryMatch: 1, emitted: 1 });
  });
  it("two unlike businesses find different candidates from the same data [A8]", () => {
    const rows = [rec(), rec({ geometry: { type: "Point", coordinates: [SLC.lon, SLC.lat] }, taxonomy: { primary: "hair_salon" }, names: { primary: "Synthetic Salon" } })];
    const a = runScan(rows, plan(fleet), opts), b = runScan(rows, plan(salon), opts);
    expect(a.candidates.map((c) => c.name)).not.toEqual(b.candidates.map((c) => c.name)); expect(b.candidates[0]!.attributes.customer_category).toBe("salon");
  });
  it("collapses duplicate listings [A5]", () => {
    const a = rec({ names: { primary: "Peach Cab Co." } }), b = rec({ names: { primary: "PEACH CAB CO" }, confidence: 0.6, phones: [] });
    const r = runScan([a, b], plan(fleet), opts); expect(r.candidates).toHaveLength(1); expect(r.counters.duplicates).toBe(1);
  });
  it("merges the same-named business listed ~0.05 mile apart with different phones, but not 2 miles apart", () => {
    const near = runScan([rec({ names: { primary: "Dup Cab" } }), rec({ names: { primary: "Dup Cab" }, phones: ["+1 404 555 0777"], addresses: [{ postcode: "30399" }], geometry: { type: "Point", coordinates: [ATL.lon + 0.01 + 0.0007, ATL.lat + 0.01] } })], plan(fleet), opts);
    expect(near.candidates).toHaveLength(1);
    const far = runScan([rec({ names: { primary: "Dup Cab" } }), rec({ names: { primary: "Dup Cab" }, phones: ["+1 404 555 0777"], addresses: [{ postcode: "30399" }], geometry: { type: "Point", coordinates: [ATL.lon + 0.04, ATL.lat + 0.01] } })], plan(fleet), opts);
    expect(far.candidates).toHaveLength(2);
  });
  it("does not merge different businesses at the same address", () => {
    const r = runScan([rec({ names: { primary: "Alpha Cabs" } }), rec({ names: { primary: "Beta Limo" }, phones: ["+1 404 555 0999"] })], plan(fleet), opts); expect(r.candidates).toHaveLength(2);
  });
  it("never shows a previously rejected business again", () => {
    const row = rec(); const first = runScan([row], plan(fleet), opts);
    const again = runScan([row], plan(fleet), { ...opts, rejectedKeys: new Set([first.candidates[0]!.dedupeKey]) });
    expect(again.candidates).toHaveLength(0); expect(again.counters.rememberedRejections).toBe(1);
  });
  it("empty input is a failure, never success [A2]", () => { const r = runScan([], plan(fleet), opts); expect(r.status).toBe("failed"); expect(r.noOpportunitiesFound).toBe(false); expect(r.problems.length).toBeGreaterThan(0); });
  it("mostly malformed input fails; some malformed input is partial [A2]", () => {
    expect(runScan([null, "x", 3, rec()], plan(fleet), opts).status).toBe("failed");
    expect(runScan([...Array.from({ length: 30 }, () => rec()), null, null], plan(fleet), opts).status).toBe("partial");
    expect(runScan(Array.from({ length: 30 }, () => rec()), plan(fleet), { ...opts, readerErrors: 40 }).status).toBe("failed");
  });
  it("a correct scan that finds nothing says so, as success", () => {
    const r = runScan([rec({ taxonomy: { primary: "bakery" } })], plan(fleet), opts); expect(r.status).toBe("succeeded"); expect(r.noOpportunitiesFound).toBe(true);
  });
  it("is deterministic regardless of row order", () => {
    const rows = Array.from({ length: 30 }, (_, i) => rec({ names: { primary: `Cab ${i}` }, phones: [`+1 404 555 ${String(1000 + i)}`] }));
    const a = runScan(rows, plan(fleet), opts), b = runScan([...rows].reverse(), plan(fleet), opts);
    expect(a.candidates.map((c) => c.dedupeKey)).toEqual(b.candidates.map((c) => c.dedupeKey));
  });
  it("traces every output field to an input field [A1]", () => {
    const row = rec({ names: { primary: "Trace Cab" } }); const r = runScan([row], plan(fleet), opts); const c = r.candidates[0]!;
    expect(c.name).toBe("Trace Cab"); expect(c.address.postcode).toBe("30303"); expect(c.phone!.value).toBe("+1 404 555 0101"); expect(c.website).toBe("https://example.test");
    expect(Object.keys(c).sort()).toEqual(["address", "attributes", "dedupeKey", "distanceMiles", "evidence", "intent", "kind", "lat", "lon", "name", "opportunityType", "phone", "unknowns", "website", "whyThisMatters"]);
  });
});

describe("dedupe helpers", () => {
  it("key is stable and ignores case and company suffixes", () => {
    const a = normalizePlace(rec({ names: { primary: "Acme Cab, LLC" } })), b = normalizePlace(rec({ names: { primary: "ACME CAB" } }));
    if (!a.ok || !b.ok) throw new Error("x"); expect(dedupeKey(a.place)).toBe(dedupeKey(b.place));
    expect(resolveDuplicates([a.place, b.place]).kept).toHaveLength(1);
  });
});
