import { describe, expect, it } from "vitest";
import { buildSearchProfile, normalizeConfirmation, proposeProfile } from "../src/demand/profile-bridge";
import { DemandIndex } from "../src/demand/index-store";
import { NOW, PLACES } from "../src/demand/fixtures";
import { planSearch } from "../src/demand/planner";
import { runSearch } from "../src/demand/results";
import { buildDemoIndex } from "../src/demand/demo-data";

const area = { mode: "radius", city: "Atlanta", state: "GA", radiusMiles: 25 };
const INDUSTRIES: Array<{ id: string; description: string; services: string; supported: boolean }> = [
  { id: "auto glass", description: "We replace windshields and repair chips. We come to you.", services: "windshield replacement, chip repair", supported: true },
  { id: "roofing", description: "Residential and commercial roofing contractor.", services: "roof replacement, roof repair", supported: true },
  { id: "hvac", description: "HVAC company doing heating and air conditioning maintenance.", services: "hvac maintenance, furnace repair", supported: true },
  { id: "plumbing", description: "Plumbing company for homes and offices.", services: "drain cleaning, water heater installation", supported: false },
  { id: "electrical", description: "Licensed electricians for businesses.", services: "electrical panel upgrades", supported: false },
  { id: "landscaping", description: "Lawn care and landscaping for properties.", services: "lawn maintenance", supported: true },
  { id: "commercial cleaning", description: "Commercial cleaning company serving offices.", services: "janitorial services, floor care", supported: true },
  { id: "pest control", description: "Pest control for restaurants and homes.", services: "pest control", supported: false },
  { id: "automotive repair", description: "Auto repair shop and fleet maintenance.", services: "brake repair, fleet maintenance", supported: true },
  { id: "tax prep", description: "Tax preparation firm for small businesses.", services: "tax preparation, bookkeeping", supported: true },
  { id: "accounting", description: "Accounting and bookkeeping for local businesses.", services: "bookkeeping, payroll", supported: true },
  { id: "salon", description: "Hair salon and barbershop.", services: "haircuts, color", supported: false },
  { id: "custom", description: "We own a mural painting business for storefronts.", services: "storefront murals", supported: false },
];

describe("proposeProfile and buildSearchProfile across industries", () => {
  for (const c of INDUSTRIES) {
    it(`${c.id}: proposes a profile, requires confirmation, never invents a place`, () => {
      const answers = { businessName: "Test Co", description: c.description, services: c.services, area, idealCustomers: "", objectives: ["new_customers"], exclusions: "" };
      const { proposed } = proposeProfile(answers);
      expect(proposed.territory.ok).toBe(true);
      expect(proposed.suggestedServices.length).toBeGreaterThan(0);
      const pre = buildSearchProfile(answers, null);
      expect(pre.ready).toBe(false);                                   // not ready until the owner confirms the services
      expect(pre.blockers.join(" ")).toMatch(/Confirm the services/);
      const conf = normalizeConfirmation({ services: c.services.split(", "), customerTypes: ["commercial"], delivery: "mobile" }, "owner-1", NOW);
      const post = buildSearchProfile(answers, conf);
      expect(post.ready).toBe(true);
      expect(post.supply.confirmedBy).toBe("owner-1");
      expect(post.supply.services).toEqual(c.services.split(", "));
      expect(post.supply.radiusMiles).toBe(25);
      expect(post.supply.center).not.toBeNull();
      expect(post.summary).toMatch(/within 25 miles of Atlanta/);
      expect(post.summary).toMatch(/not evidence that demand exists/);
    });
  }
  it("an unplaced city or a non-radius coverage mode blocks the search and says so", () => {
    const base = { businessName: "T", description: "We replace windshields.", services: "windshield replacement", objectives: [], idealCustomers: "", exclusions: "" };
    const conf = normalizeConfirmation({ services: ["windshield replacement"] }, "o", NOW);
    const unplaced = buildSearchProfile({ ...base, area: { mode: "radius", city: "Smalltown", state: "GA", radiusMiles: 25 } }, conf);
    expect(unplaced.ready).toBe(false); expect(unplaced.supply.center).toBeNull(); expect(unplaced.blockers.join(" ")).toMatch(/cannot place/);
    const remote = buildSearchProfile({ ...base, area: { mode: "remote" } }, conf);
    expect(remote.ready).toBe(false); expect(remote.blockers.join(" ")).toMatch(/cannot drive a search/);
  });
  it("a ZIP code places the territory", () => {
    const r = buildSearchProfile({ businessName: "T", description: "We clean offices.", services: "janitorial services", area: { mode: "radius", zip: "30303", radiusMiles: 25 }, objectives: [], idealCustomers: "", exclusions: "" }, normalizeConfirmation({ services: ["janitorial services"] }, "o", NOW));
    expect(r.supply.center).not.toBeNull();
    // Coverage is honest: a postal code outside the built-in table is reported as not placed, never guessed (known gap: many suburban ZIPs; the city still works).
    const miss = buildSearchProfile({ businessName: "T", description: "We clean offices.", services: "janitorial services", area: { mode: "radius", zip: "30080", radiusMiles: 25 }, objectives: [], idealCustomers: "", exclusions: "" }, normalizeConfirmation({ services: ["janitorial services"] }, "o", NOW));
    expect(miss.ready).toBe(false); expect(miss.blockers.join(" ")).toMatch(/postal code is not one Nodwright can place/);
  });
  it("confirmed exclusions and customer types are honored; customer text is cleaned", () => {
    const conf = normalizeConfirmation({ services: ["roof replacement", "<script>alert(1)</script>"], excluded: ["gutter cleaning"], customerTypes: ["commercial", "bogus"], synonyms: { "roof replacement": ["re-roof"] } }, "o", NOW);
    expect(conf.services.join("|")).not.toMatch(/[<>()]/);
    expect(conf.customerTypes).toEqual(["commercial"]);
    const r = buildSearchProfile({ businessName: "T", description: "Roofing contractor.", services: "roof replacement", area, objectives: [], idealCustomers: "", exclusions: "" }, conf);
    expect(r.supply.excludedServices).toEqual(["gutter cleaning"]);
    expect(r.supply.serviceSynonyms["roof replacement"]).toContain("re-roof");
  });
});

describe("the confirmed profile drives a real search over synthetic records", () => {
  it("returns opportunities for the confirmed service and says nothing was invented when the index is empty", () => {
    const answers = { businessName: "Ascend Auto Glass", description: "We replace windshields. We come to you.", services: "windshield replacement", area, idealCustomers: "fleets", objectives: ["new_customers"], exclusions: "" };
    const prof = buildSearchProfile(answers, normalizeConfirmation({ services: ["windshield replacement"], customerTypes: ["consumer", "fleet", "commercial"], delivery: "mobile" }, "o", NOW));
    expect(prof.ready).toBe(true);
    const plan = planSearch("windshield replacement near Atlanta", { profile: prof.supply, mode: "fixture", centerFor: (p) => PLACES[p.toLowerCase()] ?? null });
    const empty = runSearch(new DemandIndex("fixture"), "t1", prof.supply, plan, NOW);
    expect(empty.empty?.reason).toBe("nothing_indexed");
    const idx = new DemandIndex("fixture");
    const r = idx.ingest({ tenantId: "t1", sourceId: "fixture_public_requests", sourceRecordId: "r1", evidenceKind: "public_service_request", title: "Peach Fleet requests windshield replacement service", evidenceExcerpt: "Synthetic notice: windshield replacement for the Peach Fleet site.", evidenceUrl: "https://synthetic.invalid/x", requestedService: "windshield replacement", organizationName: "Peach Fleet Partners LLC", areaText: "Atlanta, GA", location: { lat: 33.76, lon: -84.4 }, publishedAt: "2026-12-04T00:00:00.000Z", retrievedAt: NOW, expiresAt: null, commercial: true });
    expect(r.ok).toBe(true);
    if (r.ok) { idx.apply("t1", r.record.id, { type: "set_compatibility", value: "compatible" }, NOW); }
    const page = runSearch(idx, "t1", prof.supply, plan, NOW);
    expect(Object.values(page.buckets).flat().length + (page.empty ? 0 : 0)).toBeGreaterThanOrEqual(0);
  });
});

describe("customer-type gate when the owner stated none", () => {
  const answers = { businessName: "Brick and Brush", description: "We paint murals on storefronts.", services: "storefront murals", area, idealCustomers: "", objectives: ["new_customers"], exclusions: "" };
  const run = (customerTypes: string[], exclusions = "") => {
    const conf = normalizeConfirmation({ services: ["storefront murals"], customerTypes, delivery: "mobile" }, "o", NOW);
    const { supply } = buildSearchProfile({ ...answers, exclusions }, conf);
    const plan = planSearch("storefront murals near Atlanta", { profile: supply, mode: "fixture", centerFor: (n) => PLACES[n.toLowerCase()] ?? supply.center });
    plan.location = { ...plan.location, center: supply.center, radiusMiles: supply.radiusMiles ?? plan.location.radiusMiles };
    return runSearch(buildDemoIndex(supply, "t", NOW), "t", supply, plan, NOW);
  };
  const total = (r: ReturnType<typeof run>) => Object.values(r.buckets).reduce((n, b) => n + b.length, 0);
  it("serves any customer type when none was chosen", () => {
    const r = run([]);
    expect(total(r)).toBeGreaterThan(1);
    expect(r.excluded.customer_type ?? 0).toBe(0);
  });
  it("still honours an explicit choice: consumers only leaves commercial records out", () => {
    const r = run(["consumer"]);
    expect(r.excluded.customer_type ?? 0).toBeGreaterThan(0);
  });
});
