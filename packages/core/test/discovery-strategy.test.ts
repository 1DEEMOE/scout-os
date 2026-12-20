import { describe, expect, it } from "vitest";
import { planDiscovery, proposeStrategy, reviewStrategy, runScan, strategyToProfile, validateAiProposal, detectIndustry, type AcquisitionStrategy } from "../src/discovery";

// [M] The taxonomy below is a SYNTHETIC label set invented to exercise matching, including traps (food delivery, glass shops, cleaning competitors).
// Nothing claims these labels exist in the real Overture taxonomy; the real set is only known from a real extract or the official CSV [B].
const LABELS = new Set(["taxi_service", "limo_service", "courier_service", "delivery_service", "food_delivery_service", "trucking_company", "car_dealer", "used_car_dealer", "car_parts_dealer",
  "car_rental", "equipment_rental", "bus_service", "ambulance_service", "collision_center", "auto_repair", "truck_repair", "auto_glass_shop", "car_wash",
  "property_management_company", "office_space", "dentist", "medical_center", "cleaning_service", "janitorial_service", "apartment_complex", "homeowners_association",
  "hair_salon", "nail_salon", "barber_shop", "wedding_planner", "event_planning_service", "photographer", "bakery"]);
const taxonomy = { labels: LABELS, source: "official_csv" as const, release: "2026-10-21.0" };
const ATL = { center: { lat: 33.749, lon: -84.388 }, radiusMiles: 20 };
const AUTO = "I own a mobile windshield replacement company in Atlanta. I want more commercial customers.";
const get = (s: AcquisitionStrategy, id: string) => s.categories.find((c) => c.categoryId === id)!;

describe("proposeStrategy: auto glass (commercial account model)", () => {
  const s = proposeStrategy({ description: AUTO, territory: ATL, taxonomy });
  it("understands the business and proposes the expected customer categories as potential, not intent", () => {
    expect(s.industryId).toBe("auto_glass"); expect(s.model).toBe("commercial_account"); expect(s.status).toBe("draft");
    for (const id of ["fleets", "dealerships", "rentals", "transportation", "repair_partners", "commercial_vehicle_service", "procurement"]) expect(get(s, id)).toBeTruthy();
    expect(s.categories.every((c) => c.buyingIntent === "none_established" && c.contact.includes("not consent"))).toBe(true);
  });
  it("labels come only from the taxonomy, with trap labels excluded", () => {
    expect(get(s, "fleets").validatedLabels).toEqual(["courier_service", "delivery_service", "limo_service", "taxi_service", "trucking_company"]);
    expect(get(s, "dealerships").validatedLabels).toEqual(["car_dealer", "used_car_dealer"]); // not car_parts_dealer
    expect(get(s, "rentals").validatedLabels).toEqual(["car_rental"]); // not equipment_rental
    expect(get(s, "repair_partners").validatedLabels).not.toContain("auto_glass_shop"); // a competitor
    for (const c of s.categories) for (const l of c.validatedLabels) expect(LABELS.has(l)).toBe(true);
  });
  it("procurement is a separate source needing the owner's key; competitors and consumers are excluded; costs are labelled hypothesis", () => {
    expect(get(s, "procurement")).toMatchObject({ status: "procurement", source: "sam_gov_opportunities", opportunityType: "procurement_opportunity" });
    expect(s.sources.find((x) => x.source === "sam_gov_opportunities") ?? s.sources.find((x) => x.status === "needs_owner_key")).toBeTruthy();
    expect(s.exclusions.join()).toContain("competitors"); expect(s.cost!.basis).toBe("hypothesis"); expect(s.monitoring.map((m) => m.source)).toContain("overture_places");
    expect(s.knowledge).toContain("not yet human-reviewed");
  });
  it("marks a customer category UNAVAILABLE (with alternatives) when no real label verifies, instead of inventing one", () => {
    const thin = proposeStrategy({ description: AUTO, territory: ATL, taxonomy: { ...taxonomy, labels: new Set(["bakery", "taxi_service"]) } });
    expect(get(thin, "dealerships")).toMatchObject({ status: "unavailable", validatedLabels: [], enabled: false }); expect(get(thin, "dealerships").alternatives.length).toBeGreaterThan(0);
    expect(get(thin, "fleets").status).toBe("validated");
  });
  it("without any taxonomy nothing directory-based is validated", () => {
    const none = proposeStrategy({ description: AUTO, territory: ATL });
    expect(get(none, "fleets")).toMatchObject({ status: "needs_taxonomy", validatedLabels: [], enabled: false }); expect(none.taxonomy.source).toBe("none");
  });
  it("asks for a territory when none is given", () => { expect(proposeStrategy({ description: AUTO, taxonomy }).needsClarification.join()).toContain("Where do you serve"); });
});

describe("the strategy changes with the business model, not just the label", () => {
  const clean = proposeStrategy({ description: "We run a commercial cleaning company in Atlanta looking for office contracts", territory: ATL, taxonomy });
  const salon = proposeStrategy({ description: "I own a hair salon in Atlanta and want more regular clients", territory: ATL, taxonomy });
  const auto = proposeStrategy({ description: AUTO, territory: ATL, taxonomy });
  it("three models, three different source plans and monitoring", () => {
    expect([auto.model, clean.model, salon.model]).toEqual(["commercial_account", "contract", "appointment_retention"]);
    expect(new Set([auto, clean, salon].map((s) => s.sources.map((x) => x.source).join()))).toHaveProperty("size", 3);
    expect(salon.monitoring.map((m) => m.source)).not.toContain("overture_places"); expect(clean.monitoring.map((m) => m.source)).toContain("sam_gov_opportunities");
  });
  it("contract model: janitorial NAICS hint (unverified), no cleaning competitors as customers", () => {
    expect(clean.naicsHints[0]).toMatchObject({ code: "561720", verified: false }); expect(get(clean, "property_managers").validatedLabels).not.toContain("cleaning_service");
    expect(get(clean, "property_managers").validatedLabels).toContain("property_management_company");
  });
  it("salon: first-party retention and inbound, NO list of other salons, partners only when asked", () => {
    expect(salon.categories.map((c) => c.categoryId).sort()).toEqual(["inbound", "rebooking", "referrals"]); expect(salon.categories.every((c) => c.source !== "overture_places")).toBe(true);
    expect(salon.exclusions.join()).toContain("other salons");
    const withPartners = proposeStrategy({ description: "I own a hair salon in Atlanta and want event partnerships with wedding businesses", territory: ATL, taxonomy });
    expect(get(withPartners, "event_partners").validatedLabels).toEqual(["event_planning_service", "photographer", "wedding_planner"]); // never hair_salon, nail_salon
  });
  it("an unrecognised business gets questions, not an invented strategy", () => {
    const u = proposeStrategy({ description: "We do stuff", territory: ATL, taxonomy }); expect(u.industryId).toBeNull(); expect(u.categories).toEqual([]); expect(u.needsClarification.length).toBeGreaterThan(0); expect(detectIndustry("We do stuff")).toBeNull();
  });
});

describe("AI proposals are validated, never trusted", () => {
  it("rejects invented labels, unknown groups, and keeps only real labels", () => {
    const r = validateAiProposal({ categories: [
      { id: "a", label: "Taxis", group: "account", proposedLabels: ["taxi_service", "made_up_cab_label"] },
      { id: "b", label: "Ghost", group: "account", proposedLabels: ["totally_invented"] },
      { id: "c", label: "Odd", group: "world_domination", proposedLabels: ["car_dealer"] }] }, LABELS);
    expect(r.accepted).toEqual([{ id: "a", label: "Taxis", group: "account", labels: ["taxi_service"] }]);
    expect(r.rejected.map((x) => x.id)).toEqual(["b", "c"]); expect(r.rejected[0]!.reason).toContain("unavailable");
  });
});

describe("owner review gates activation", () => {
  const draft = proposeStrategy({ description: AUTO, territory: ATL, taxonomy });
  it("a draft cannot drive a scan", () => { expect(strategyToProfile(draft, "Ascend")).toMatchObject({ ok: false }); });
  it("review requires a name; owner may disable categories and add exclusions; cannot add labels outside the taxonomy", () => {
    expect(reviewStrategy(draft, { reviewedBy: " " }, LABELS).ok).toBe(false);
    expect(reviewStrategy(draft, { reviewedBy: "Dee", addLabels: { fleets: ["not_in_taxonomy"] } }, LABELS)).toMatchObject({ ok: false });
    expect(reviewStrategy(draft, { reviewedBy: "Dee", disableCategoryIds: ["nope"] }, LABELS).ok).toBe(false);
    const r = reviewStrategy(draft, { reviewedBy: "Dee", disableCategoryIds: ["rentals", "transportation"], addExclusions: ["government fleets"], addLabels: { fleets: ["bus_service"] } }, LABELS);
    expect(r.ok && get(r.strategy, "rentals").enabled).toBe(false); expect(r.ok && get(r.strategy, "fleets").validatedLabels).toContain("bus_service");
    expect(draft.status).toBe("draft"); // original untouched
  });
  it("END TO END: description -> reviewed strategy -> profile -> plan -> scan -> candidates with no intent", () => {
    const rev = reviewStrategy(draft, { reviewedBy: "Dee", disableCategoryIds: ["transportation"] }, LABELS); if (!rev.ok) throw new Error("x");
    const pr = strategyToProfile(rev.strategy, "Ascend"); if (!pr.ok) throw new Error(pr.errors.join()); const plan = planDiscovery(pr.profile); if (!plan.ok) throw new Error(plan.errors.join());
    expect(pr.profile.targetCategories).toEqual(expect.arrayContaining(["taxi_service", "car_dealer", "car_rental"])); expect(pr.profile.targetCategories).not.toContain("bus_service");
    const row = (id: string, primary: string, dx: number) => ({ id, names: { primary: `Syn ${id}` }, confidence: 0.9, lat: 33.76, lon: -84.38 + dx, basic_category: primary, taxonomy: { primary, hierarchy: [primary] }, operating_status: "open", sources: [{ dataset: "Meta" }], phones: [`+1 404-555-${id.slice(-4).padStart(4, "0")}`] });
    const res = runScan([row("e0001", "taxi_service", 0), row("e0002", "car_dealer", 0.01), row("e0003", "bakery", 0.02), row("e0004", "bus_service", 0.03)], plan.plan, { release: "2026-11-18.0", now: () => new Date("2026-12-06T00:00:00Z"), officialTaxonomy: { source: "official_csv", taxonomyRelease: "2026-10-21.0", labels: LABELS, redirects: new Map() } });
    expect(res.status).toBe("succeeded"); expect(res.candidates.map((c) => c.name).sort()).toEqual(["Syn e0001", "Syn e0002"]); expect(res.candidates.every((c) => c.intent === null)).toBe(true);
  });
  it("a salon strategy cannot become a business-directory scan", () => {
    const sal = proposeStrategy({ description: "I own a hair salon in Atlanta", territory: ATL, taxonomy }); const rev = reviewStrategy(sal, { reviewedBy: "Dee" }, LABELS); if (!rev.ok) throw new Error("x");
    const pr = strategyToProfile(rev.strategy, "Salon"); expect(pr.ok).toBe(false); if (!pr.ok) expect(pr.errors.join()).toContain("first-party");
  });
});
