import { describe, expect, it } from "vitest";
import {
  classifyDemand,
  DEMAND_CLASSES,
  qualifyEngineOpportunity,
  readQualification,
  SCORE_WEIGHTS,
  scoreDimensions,
  TEMPERATURES,
  temperatureOf,
  type QualifyInput,
} from "../src/lead-engine/qualify";

/**
 * The §9/§12/§13 intelligence layer. These tests pin the hard rules: a
 * directory listing is never demand, fit without intent is never hot, and
 * the blend uses the documented weights — so nobody can inflate a lead.
 */

const BASE: QualifyInput = {
  signalKinds: ["hail"],
  engaged: false,
  canContact: false,
  suppressed: false,
  reliability: "import_with_coordinates",
  hasExactLocation: true,
  freshnessDays: 3,
  signalRelevanceRatio: 0.9,
};

describe("demand classification (§9)", () => {
  it("a directory listing is never demand: county-only + no engagement is unverified", () => {
    const r = classifyDemand({ ...BASE, reliability: "import_county_only", hasExactLocation: false, signalRelevanceRatio: 1 });
    expect(r.class).toBe("unverified");
    expect(r.basis).toMatch(/insufficient/i);
  });

  it("credible signal evidence without a confirmed request is emerging demand", () => {
    expect(classifyDemand(BASE).class).toBe("emerging_demand");
  });

  it("recorded contact inside a live signal window is direct demand", () => {
    expect(classifyDemand({ ...BASE, engaged: true }).class).toBe("direct_demand");
  });

  it("stale engagement (signal older than 30d) is not direct demand", () => {
    expect(classifyDemand({ ...BASE, engaged: true, freshnessDays: 45 }).class).toBe("emerging_demand");
  });

  it("reactivation alone is strategic, never direct (P1-2); fresh engagement with a live signal still is", () => {
    expect(classifyDemand({ ...BASE, signalKinds: ["reactivation"], engaged: true }).class).toBe("strategic");
    expect(classifyDemand({ ...BASE, signalKinds: ["reactivation"] }).class).toBe("strategic");
    expect(classifyDemand({ ...BASE, signalKinds: ["reactivation", "hail"], engaged: true }).class).toBe("direct_demand");
  });

  it("suppression and disqualification are terminal", () => {
    expect(classifyDemand({ ...BASE, suppressed: true, engaged: true }).class).toBe("unverified");
    expect(classifyDemand({ ...BASE, disqualified: true, engaged: true }).class).toBe("unverified");
  });
});

describe("three-dimension scoring (§12)", () => {
  it("blends with the documented 40/45/15 weights", () => {
    const d = scoreDimensions({ ...BASE, engaged: true, canContact: true }, "direct_demand");
    const expected = Math.round(SCORE_WEIGHTS.icpFit * d.icpFit + SCORE_WEIGHTS.buyingIntent * d.buyingIntent + SCORE_WEIGHTS.contactability * d.contactability);
    expect(d.overall).toBe(expected);
    expect(d.icpFit).toBeGreaterThan(0);
    expect(d.buyingIntent).toBe(100); // direct (80) + fresh ≤7d (20)
    expect(d.contactability).toBe(90);
  });

  it("suppression zeroes contactability whatever else is true", () => {
    const d = scoreDimensions({ ...BASE, suppressed: true, engaged: true, canContact: true }, "unverified");
    expect(d.contactability).toBe(0);
  });

  it("fresh intent beats stale intent", () => {
    const fresh = scoreDimensions({ ...BASE, freshnessDays: 2 }, "emerging_demand");
    const stale = scoreDimensions({ ...BASE, freshnessDays: 120 }, "emerging_demand");
    expect(fresh.buyingIntent).toBeGreaterThan(stale.buyingIntent);
  });

  it("priority stays in 1..10 at the extremes", () => {
    const low = scoreDimensions({ ...BASE, signalRelevanceRatio: 0, freshnessDays: 400, reliability: "import_county_only", hasExactLocation: false }, "unverified");
    const high = scoreDimensions({ ...BASE, engaged: true, canContact: true }, "direct_demand");
    expect(low.priority).toBe(1);
    expect(high.priority).toBeGreaterThanOrEqual(9);
    expect(high.priority).toBeLessThanOrEqual(10);
  });
});

describe("temperature (§13)", () => {
  it("fit without intent is NURTURE, never HOT — the spec's hard rule", () => {
    const dims = scoreDimensions({ ...BASE, signalKinds: ["reactivation"], freshnessDays: 100 }, "strategic");
    const t = temperatureOf("strategic", dims);
    expect(dims.icpFit).toBeGreaterThanOrEqual(60);
    expect(t.temperature).toBe("nurture");
  });

  it("hot needs verified demand AND fresh intent AND contactability", () => {
    const dims = scoreDimensions({ ...BASE, engaged: true, canContact: true }, "direct_demand");
    expect(temperatureOf("direct_demand", dims).temperature).toBe("hot");
    // Same intent, no permitted channel → not hot.
    const noChannel = scoreDimensions({ ...BASE, engaged: true, canContact: false }, "direct_demand");
    expect(temperatureOf("direct_demand", noChannel).temperature).not.toBe("hot");
  });

  it("unverified and disqualified are unqualified", () => {
    const dims = scoreDimensions(BASE, "emerging_demand");
    expect(temperatureOf("unverified", dims).temperature).toBe("unqualified");
    expect(temperatureOf("emerging_demand", dims, true).temperature).toBe("unqualified");
  });
});

describe("qualifyEngineOpportunity + readQualification", () => {
  it("produces a versioned payload with a plain-language basis", () => {
    const q = qualifyEngineOpportunity({ ...BASE, engaged: true, canContact: true }, new Date("2026-12-12T12:00:00Z"));
    expect(q.v).toBe(1);
    expect(q.class).toBe("direct_demand");
    expect(q.temperature).toBe("hot");
    expect(q.basis.length).toBe(2);
    expect(q.basis.every((b) => b.length > 10)).toBe(true);
    // Round-trips through the explanation envelope.
    expect(readQualification({ qualification: q })).toEqual(q);
  });

  it("readQualification refuses junk", () => {
    expect(readQualification(null)).toBeNull();
    expect(readQualification({})).toBeNull();
    expect(readQualification({ qualification: { v: 2 } })).toBeNull();
    expect(readQualification({ qualification: { v: 1, class: "hot_lead", temperature: "hot", dims: {} } })).toBeNull();
  });

  it("every class and temperature has a display label", () => {
    expect(DEMAND_CLASSES).toHaveLength(7);
    expect(TEMPERATURES).toHaveLength(5);
  });
});
