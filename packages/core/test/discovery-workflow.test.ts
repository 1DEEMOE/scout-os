import { describe, expect, it } from "vitest";
import { buildExtractSql, buildReviewReport, inspectExtract, searchCategories, planDiscovery, reviewCsv, runScan, CONTACT_AUTH_STATUS, type DiscoveryProfile } from "../src/discovery";

// [M] Synthetic records in the official Place shape; labels are invented examples, not claims about the real taxonomy.
const ATL = { lat: 33.75, lon: -84.39 };
let n = 0;
const rec = (o: Record<string, unknown> = {}) => ({ id: `w-${++n}`, names: { primary: `Biz ${n}` }, confidence: 0.9, lat: ATL.lat + 0.01, lon: ATL.lon + 0.01, basic_category: "ground_transportation",
  taxonomy: { primary: "taxi_service", hierarchy: ["transportation", "ground_transportation", "taxi_service"] }, operating_status: "open", phones: [`+1 404-555-${1000 + n}`],
  sources: [{ property: "", dataset: "Meta" }], ...o });
const profile: DiscoveryProfile = { businessName: "Synthetic", targetDescription: "t", acquisitionModel: "commercial_account", center: ATL, radiusMiles: 10, targetCategories: ["taxi_service"], customerCategory: "fleet", industry: "auto_glass", reviewedBy: "owner" };
const plan = (() => { const r = planDiscovery(profile); if (!r.ok) throw new Error("x"); return r.plan; })();
const opts = { release: "2026-11-18.0", now: () => new Date("2026-12-06T12:00:00Z") };

describe("buildExtractSql", () => {
  it("selects only needed columns (no emails, socials, name translations) and only the territory box", () => {
    const r = buildExtractSql(plan, "2026-11-18.0", "C:/out/places.ndjson"); expect(r.ok).toBe(true); if (!r.ok) return;
    expect(r.sql).not.toMatch(/emails|socials|common/); expect(r.sql).toContain("bbox.xmin BETWEEN"); expect(r.sql).toContain("s3://overturemaps-us-west-2/release/2026-11-18.0/theme=places/type=place/*"); expect(r.sql).toContain("LOAD httpfs");
  });
  it("rejects a malformed release, escapes quotes, and skips the network extension for a local source", () => {
    expect(buildExtractSql(plan, "latest", "x").ok).toBe(false); expect(buildExtractSql(plan, "2026-11-18.0; DROP", "x").ok).toBe(false);
    const q = buildExtractSql(plan, "2026-11-18.0", "o'q.json", "/tmp/a'b.parquet"); expect(q.ok && q.sql).toContain("'o''q.json'"); expect(q.ok && q.sql).not.toContain("httpfs");
    expect(buildExtractSql(plan, "2026-11-18.0", "x\ny").ok).toBe(false);
  });
});

describe("inspectExtract", () => {
  const rows = [rec(), rec(), rec({ taxonomy: { primary: "car_dealer", hierarchy: ["automotive", "car_dealer"] } }), rec({ operating_status: "permanently_closed" }), rec({ lat: 40, lon: -111 }), rec({ sources: [{ dataset: "Nope" }] }), null];
  const ins = inspectExtract(rows, plan);
  it("counts only in-territory open or unknown places by label, with hierarchy paths, and reports licence gaps", () => {
    expect(ins.categories.map((c) => [c.label, c.count])).toEqual([["taxi_service", 2], ["car_dealer", 1]]); expect(ins.categories[1]!.path).toEqual(["automotive", "car_dealer"]);
    expect(ins.closedInTerritory).toBe(1); expect(ins.unlicensedDatasets).toEqual({ Nope: 1 }); expect(ins.inTerritory).toBe(4);
  });
  it("keyword search is a suggestion over labels and paths", () => {
    expect(searchCategories(ins, ["AUTO"]).map((c) => c.label)).toEqual(["car_dealer"]); expect(searchCategories(ins, ["zzz"])).toEqual([]);
  });
});

describe("buildReviewReport", () => {
  it("lists every required review field, marks contact authorization, and leaves relevance to the owner", () => {
    const res = runScan([rec(), rec()], plan, opts); const rep = buildReviewReport(res, plan, { title: "T" });
    expect(rep.rows).toHaveLength(2); const r = rep.rows[0]!;
    for (const k of ["name", "category", "location", "distanceMiles", "source", "evidence", "relevance", "opportunityType", "contactChannels", "contactAuthorization", "unknowns", "recommendedNextAction"] as const) expect(String(r[k]).length).toBeGreaterThan(0);
    expect(r.contactAuthorization).toBe(CONTACT_AUTH_STATUS); expect(rep.measured).toMatchObject({ geographicRelevancePct: 100, provenanceCompletenessPct: 100, candidatesWithIntent: 0, ownerRelevancePct: "PENDING OWNER REVIEW" });
    expect(rep.markdown).toContain("Nothing here is a buying signal"); expect(reviewCsv(rep.rows).split("\n")[0]).toContain("owner_relevant");
  });
  it("a failed scan lists no businesses and says it failed, not that nothing matched", () => {
    const res = runScan([], plan, opts); const rep = buildReviewReport(res, plan, { title: "T" });
    expect(rep.rows).toHaveLength(0); expect(rep.markdown).toContain("FAILED"); expect(rep.markdown).toContain("not an empty result"); expect(rep.markdown).not.toContain("no business matched");
  });
  it("an honest empty success says so", () => {
    const res = runScan([rec({ lat: 40, lon: -111 }), rec({ lat: 41, lon: -111 })], plan, opts); expect(buildReviewReport(res, plan, { title: "T" }).markdown).toContain("no business matched");
  });
  it("escapes CSV cells containing commas, quotes and newlines", () => {
    const res = runScan([rec({ names: { primary: 'Quote "Co", Inc\nline' } })], plan, opts); const csv = reviewCsv(buildReviewReport(res, plan, { title: "T" }).rows);
    expect(csv).toContain('"Quote ""Co"", Inc line"');
  });
});
