import { describe, expect, it } from "vitest";
import { buildPlanReview, EMPTY_ANSWERS, normalizeAnswers } from "../src/discovery/acquisition-onboarding";

/**
 * Ascend Auto Glass pilot configuration (Phase 4). These are the exact answers the pilot workspace is set up with. The test proves they
 * validate against the real strategy engine: supported categories only, metro Atlanta placed, plan confirmable, and nothing implies a verified
 * buyer, a connected source or permission to contact. Configuration only: no scan runs, nothing is sent.
 */
export const ASCEND_PILOT_ANSWERS = normalizeAnswers({
  ...EMPTY_ANSWERS,
  businessName: "Ascend Auto Glass",
  description: "Mobile auto glass repair and replacement serving metro Atlanta. I want more commercial customers.",
  services: "windshield repair; windshield replacement; mobile service",
  idealCustomers: "dealerships, fleets, rental companies, repair shops, collision centers, commercial automotive partners",
  objectives: [],
  exclusions: "",
  area: { mode: "radius", city: "Atlanta", state: "GA", radiusMiles: 50 },
});

describe("Ascend Auto Glass pilot configuration", () => {
  const r = buildPlanReview(ASCEND_PILOT_ANSWERS);
  it("uses the real auto glass strategy pack and can be confirmed", () => {
    expect(r.industry.id).toBe("auto_glass");
    expect(r.industry.support).toBe("strategy");
    expect(r.canActivate).toBe(true);
    expect(r.activationBlockers).toEqual([]);
  });
  it("covers metro Atlanta as a placed radius area", () => {
    expect(r.area.ok).toBe(true);
    expect(r.area.label).toMatch(/50 miles around Atlanta, GA/);
  });
  it("lists only categories that exist in the pack, as categories and never as verified buyers", () => {
    const labels = r.targets.map((t) => t.label.toLowerCase()).join(" | ");
    for (const want of ["dealership", "fleet", "rental", "repair", "collision"]) expect(labels, want).toContain(want);
    const text = JSON.stringify(r).toLowerCase();
    expect(text).not.toMatch(/verified buyer|ready to buy|will buy|guaranteed/);
  });
  it("keeps the honest limits: no source, no monitoring, no contact", () => {
    expect(r.limitations.join(" ")).toMatch(/No public listing source is connected/);
    expect(r.capabilities.find((c) => c.area === "Monitoring")?.state).toBe("unavailable");
    expect(r.capabilities.find((c) => c.area === "Business listings")?.state).toBe("requires_authorization");
  });
});
