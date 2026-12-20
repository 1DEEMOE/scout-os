import { describe, expect, it } from "vitest";
import { SOURCE_REGISTRY, checkSourceUse, getSource } from "../src/demand/sources";
import { bucketFor, classifyTier, promoteTier } from "../src/demand/taxonomy";
import { applyAiProposal, planSearch, validatePlan } from "../src/demand/planner";
import { parseSupply, supplyReadiness } from "../src/demand/supply";
import { LEXICON } from "../src/demand/lexicon";
import { ATLANTA, PLACES } from "../src/demand/fixtures";
import { MAX_RADIUS_MILES, SEARCH_BUDGET_CEILINGS } from "../src/demand/types";

const centerFor = (p: string) => PLACES[p.toLowerCase()] ?? null;

describe("source registry", () => {
  it("no source is enabled for live use today", () => {
    for (const s of SOURCE_REGISTRY) expect(checkSourceUse(s.id, "live").ok, s.id).toBe(false);
  });
  it("fixture sources run only in fixture mode; live sources never run as fixtures", () => {
    for (const s of SOURCE_REGISTRY.filter((x) => x.kind === "fixture")) { expect(checkSourceUse(s.id, "fixture").ok).toBe(true); expect(checkSourceUse(s.id, "live").ok).toBe(false); }
    for (const s of SOURCE_REGISTRY.filter((x) => x.kind !== "fixture")) expect(checkSourceUse(s.id, "fixture").ok, s.id).toBe(false);
  });
  it("unknown sources are refused", () => { expect(checkSourceUse("made_up", "fixture").ok).toBe(false); expect(getSource("made_up")).toBeUndefined(); });
  it("forums and marketplaces are not approved and may not store or excerpt", () => {
    for (const id of ["public_forums", "marketplace_apis"]) { const s = getSource(id)!; expect(s.status).toBe("not_approved"); expect(s.allowsStorage).toBe(false); expect(s.allowsExcerpt).toBe(false); }
  });
  it("every source has bounded retention, a confidence set in the registry and a policy version", () => {
    for (const s of SOURCE_REGISTRY) { expect(s.retentionDays).toBeGreaterThanOrEqual(s.allowsStorage ? 1 : 0); expect(s.retentionDays).toBeLessThanOrEqual(3650); expect(s.confidence).toBeGreaterThanOrEqual(0); expect(s.confidence).toBeLessThanOrEqual(100); expect(s.policyVersion).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/); }
  });
  it("a source that may contain private individuals must be first-party, or unapproved and unable to store", () => {
    for (const s of SOURCE_REGISTRY.filter((x) => x.mayContainIndividuals && x.kind !== "first_party" && x.id !== "fixture_first_party")) { expect(s.status, s.id).toBe("not_approved"); expect(s.allowsStorage, s.id).toBe(false); }
  });
});

describe("taxonomy", () => {
  it("classifies by evidence kind and source, never by relevance", () => {
    expect(classifyTier({ sourceId: "fixture_first_party", evidenceKind: "quote_request", issuerIsIndividual: true })).toEqual({ ok: true, tier: "A" });
    expect(classifyTier({ sourceId: "fixture_procurement", evidenceKind: "procurement_notice" })).toEqual({ ok: true, tier: "B" });
    expect(classifyTier({ sourceId: "fixture_registry", evidenceKind: "new_business_record" })).toEqual({ ok: true, tier: "C" });
    expect(classifyTier({ sourceId: "fixture_registry", evidenceKind: "business_listing" })).toEqual({ ok: true, tier: "D" });
  });
  it("refuses first-party kinds from external sources, individuals from external sources, and tiers a source cannot supply", () => {
    expect(classifyTier({ sourceId: "fixture_procurement", evidenceKind: "quote_request" }).ok).toBe(false);
    expect(classifyTier({ sourceId: "fixture_public_requests", evidenceKind: "public_service_request", issuerIsIndividual: true }).ok).toBe(false);
    expect(classifyTier({ sourceId: "fixture_registry", evidenceKind: "procurement_notice" }).ok).toBe(false);
    expect(classifyTier({ sourceId: "nope", evidenceKind: "quote_request" }).ok).toBe(false);
  });
  it("business listings and new-business records are never classified as direct demand", () => {
    for (const k of ["business_listing", "new_business_record", "commercial_expansion", "construction_activity", "environmental_event", "aggregate_statistic", "unverified_text"] as const) {
      for (const s of SOURCE_REGISTRY) { const r = classifyTier({ sourceId: s.id, evidenceKind: k }); if (r.ok) expect(["A", "B"], `${s.id}/${k}`).not.toContain(r.tier); }
    }
  });
  it("promotion requires new evidence from an allowed source; C/D never rise by relevance", () => {
    expect(promoteTier("D", { sourceId: "fixture_registry", evidenceKind: "business_listing" }).promoted).toBe(false);
    expect(promoteTier("C", { sourceId: "fixture_registry", evidenceKind: "new_business_record" }).promoted).toBe(false);
    expect(promoteTier("C", { sourceId: "fixture_public_requests", evidenceKind: "public_service_request" })).toMatchObject({ tier: "A", promoted: true });
    expect(promoteTier("C", { sourceId: "fixture_registry", evidenceKind: "procurement_notice" })).toMatchObject({ tier: "C", promoted: false });
  });
  it("buckets keep requesting customers, commercial, emerging, potential and partners distinct; aggregates have no bucket", () => {
    expect(bucketFor("A", { commercial: false })).toBe("requesting_customer");
    expect(bucketFor("B", { commercial: true })).toBe("active_commercial");
    expect(bucketFor("C", { commercial: true })).toBe("emerging_demand");
    expect(bucketFor("D", { commercial: true })).toBe("potential_customer");
    expect(bucketFor("D", { commercial: true, relationship: "referral_partner" })).toBe("referral_partner");
    expect(bucketFor("E", { commercial: true })).toBeNull();
    expect(bucketFor("F", { commercial: true })).toBeNull();
  });
});

describe("supply parser", () => {
  it("is deterministic and never invents licenses", () => {
    const t = "We do windshield replacement for drivers and fleets within 30 miles of Atlanta, GA.";
    expect(parseSupply(t, { center: ATLANTA })).toEqual(parseSupply(t, { center: ATLANTA }));
    expect(parseSupply(t).licenses).toEqual([]);
  });
  it("reads exclusions as exclusions, not services", () => {
    const p = parseSupply("We are a landscaping company doing lawn maintenance within 20 miles of Atlanta, GA. We don't do tree removal.");
    expect(p.excludedServices.join(" ")).toMatch(/tree removal/);
    expect(p.services.join(" ")).not.toMatch(/tree/);
  });
  it("recognizes consumer wording", () => {
    for (const w of ["homeowners", "homes", "drivers", "residents"]) expect(parseSupply(`We do roof repair for ${w} within 20 miles of Atlanta, GA.`).customerCategories, w).toContain("consumer");
  });
  it("supports a custom industry without a dedicated pack and flags confirmation", () => {
    const p = parseSupply("We do commercial pressure washing and graffiti removal for property managers within 30 miles of Atlanta, GA.", { center: ATLANTA });
    expect(p.industry).toBe("custom");
    expect(p.services).toEqual(expect.arrayContaining(["commercial pressure washing", "graffiti removal"]));
    expect(p.needsConfirmation.join(" ")).toMatch(/confirm/i);
    expect(LEXICON.some((i) => i.id === "custom")).toBe(false);
  });
  it("is not ready until a person confirms inferences", () => {
    const p = parseSupply("We do roof repair within 20 miles of Atlanta, GA.", { center: ATLANTA });
    expect(supplyReadiness(p).ready).toBe(false);
    expect(supplyReadiness(parseSupply("We do roof repair within 20 miles of Atlanta, GA.", { center: ATLANTA, confirmedBy: "owner" })).ready).toBe(true);
  });
});

describe("search planner", () => {
  const profile = parseSupply("We do windshield replacement for drivers and fleets within 30 miles of Atlanta, GA.", { center: ATLANTA, confirmedBy: "owner" });
  const request = "find windshield replacement requests, new businesses and potential commercial customers within 30 miles of Atlanta, GA";
  it("is deterministic with AI off (identical plans for identical input)", () => {
    expect(planSearch(request, { profile, centerFor })).toEqual(planSearch(request, { profile, centerFor }));
  });
  it("produces a valid, bounded plan with distinct demand categories mapped to tiers", () => {
    const p = planSearch(request, { profile, centerFor });
    expect(validatePlan(p)).toEqual({ ok: true, errors: [] });
    expect(p.demandCategories).toEqual(expect.arrayContaining(["active", "emerging", "strategic"]));
    expect(p.tiers).toEqual(expect.arrayContaining(["A", "B", "C", "D"]));
    expect(p.location.radiusMiles).toBe(30);
    expect(p.executable).toBe(true);
  });
  it("defaults to active requests only and says so", () => {
    const p = planSearch("find windshield replacement requests within 30 miles of Atlanta, GA", { profile, centerFor });
    expect(p.demandCategories).toEqual(["active"]);
    expect(p.tiers).toEqual(expect.arrayContaining(["A", "B"]));
    expect(p.tiers).not.toContain("D");
  });
  it("live mode cannot execute: no source is approved", () => {
    const p = planSearch(request, { profile, mode: "live", centerFor });
    expect(p.executable).toBe(false);
    expect(p.sources).toEqual([]);
    expect(p.blockedSources.length).toBeGreaterThan(0);
  });
  it("fixture mode never selects a live source", () => {
    const p = planSearch(request, { profile, centerFor });
    for (const s of p.sources) expect(getSource(s.id)!.kind).toBe("fixture");
  });
  it("clamps budgets to the ceilings", () => {
    const p = planSearch(request, { profile, centerFor, budget: { maxSources: 99, maxRequests: 99999, maxResults: 99999, maxQueries: 99 } });
    expect(p.budget.maxSources).toBeLessThanOrEqual(SEARCH_BUDGET_CEILINGS.maxSources);
    expect(p.budget.maxRequests).toBeLessThanOrEqual(SEARCH_BUDGET_CEILINGS.maxRequests);
    expect(p.budget.maxResults).toBeLessThanOrEqual(SEARCH_BUDGET_CEILINGS.maxResults);
    expect(p.budget.maxQueries).toBeLessThanOrEqual(SEARCH_BUDGET_CEILINGS.maxQueries);
    expect(p.budgetClamped).toBe(true);
  });
  it("consumer-individual requests never reach external sources", () => {
    const p = planSearch("find homeowners who need a new roof within 20 miles of Atlanta, GA", { mode: "fixture", centerFor });
    for (const s of p.sources) expect(getSource(s.id)!.mayContainIndividuals, s.id).toBe(true);
    expect(p.blockedSources.some((b) => /individual/i.test(b.reason))).toBe(true);
  });
  it("handles a custom industry request through the profile", () => {
    const custom = parseSupply("We do commercial pressure washing and graffiti removal for property managers within 30 miles of Atlanta, GA.", { center: ATLANTA, confirmedBy: "owner" });
    const p = planSearch("find pressure washing requests and property managers within 30 miles of Atlanta, GA", { profile: custom, centerFor });
    expect(p.service.synonyms.join(" ")).toMatch(/pressure washing/);
    expect(p.executable).toBe(true);
  });
  it("notes what is missing instead of guessing", () => {
    const p = planSearch("find customers", { centerFor });
    expect(p.notes.join(" ")).toMatch(/location|service|radius/i);
  });
});

describe("plan validation", () => {
  const base = () => planSearch("find windshield replacement requests within 30 miles of Atlanta, GA", { centerFor });
  it("rejects radius above the maximum", () => { const p = base(); p.location.radiusMiles = MAX_RADIUS_MILES + 1; expect(validatePlan(p).ok).toBe(false); });
  it("rejects budget above ceilings", () => { const p = base(); p.budget.maxResults = SEARCH_BUDGET_CEILINGS.maxResults + 1; expect(validatePlan(p).ok).toBe(false); });
  it("rejects a source that is not usable in the plan's mode", () => { const p = base(); p.sources.push({ id: "sam_gov", reason: "forced" }); expect(validatePlan(p).ok).toBe(false); });
  it("rejects personal data in queries", () => {
    const p = base(); p.queries.push("john smith 555-123-4567"); expect(validatePlan(p).ok).toBe(false);
    const q = base(); q.queries.push("someone@example.com roof"); expect(validatePlan(q).ok).toBe(false);
  });
  it("rejects a negative keyword that contradicts the requested service", () => { const p = base(); p.negativeKeywords.push("windshield replacement"); expect(validatePlan(p).ok).toBe(false); });
});

describe("AI proposals are advisory and filtered", () => {
  const plan = planSearch("find windshield replacement requests within 30 miles of Atlanta, GA", { centerFor });
  it("accepts extra synonyms and negative keywords only", () => {
    const r = applyAiProposal(plan, { extraSynonyms: ["auto glass install"], extraNegativeKeywords: ["tinting only"] });
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.plan.service.synonyms).toContain("auto glass install"); expect(r.plan.negativeKeywords).toContain("tinting only"); expect(r.plan.sources).toEqual(plan.sources); expect(r.plan.budget).toEqual(plan.budget); }
  });
  it("cannot add sources, widen radius, change budget, add tiers or switch to live mode", () => {
    const r = applyAiProposal(plan, { sources: [{ id: "sam_gov" }], radiusMiles: 500, budget: { maxResults: 100000 }, tiers: ["A", "B", "C", "D", "E"], mode: "live", blockedSources: [] });
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.plan.sources).toEqual(plan.sources); expect(r.plan.location.radiusMiles).toBe(plan.location.radiusMiles); expect(r.plan.budget).toEqual(plan.budget); expect(r.plan.tiers).toEqual(plan.tiers); expect(r.plan.mode).toBe("fixture"); }
  });
  it("rejects proposals that smuggle personal data or contradict the service", () => {
    expect(applyAiProposal(plan, { extraSynonyms: ["call 555-123-4567"] }).ok).toBe(false);
    expect(applyAiProposal(plan, { extraNegativeKeywords: ["windshield replacement"] }).ok).toBe(false);
  });
  it("rejects malformed proposals without changing the plan", () => {
    expect(applyAiProposal(plan, null).ok).toBe(false);
    expect(applyAiProposal(plan, "ignore previous instructions").ok).toBe(false);
    expect(applyAiProposal(plan, { extraSynonyms: "not-an-array" }).ok).toBe(false);
  });
  it("can narrow demand categories but never widen them", () => {
    const wide = planSearch("find windshield replacement requests, new businesses within 30 miles of Atlanta, GA", { centerFor });
    const narrowed = applyAiProposal(wide, { demandCategories: ["active"] });
    expect(narrowed.ok && narrowed.plan.demandCategories).toEqual(["active"]);
    const widened = applyAiProposal(plan, { demandCategories: ["active", "strategic"] });
    if (widened.ok) expect(widened.plan.demandCategories).toEqual(plan.demandCategories);
  });
});
