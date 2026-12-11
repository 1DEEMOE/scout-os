import { describe, expect, it } from "vitest";
import { bandOf, leadTemperature } from "../src/lead-engine/temperature";

const bd = (o: { rel?: number; fresh?: number; geo?: number; eng?: number }) => ({
  signalRelevance: { points: o.rel ?? 0, max: 30, why: "trigger" },
  freshness: { points: o.fresh ?? 0, max: 20, why: "recent" },
  geographicFit: { points: o.geo ?? 0, max: 20, why: "close" },
  dataReliability: { points: 10, max: 15, why: "import" },
  verifiedEngagement: { points: o.eng ?? 0, max: 15, why: "in touch" },
});

describe("leadTemperature", () => {
  it("bands: 8-10 hot, 5-7 warm, 1-4 cold", () => {
    expect([bandOf(10), bandOf(8), bandOf(7), bandOf(5), bandOf(4), bandOf(1)]).toEqual(["hot", "hot", "warm", "warm", "cold", "cold"]);
  });
  it("engaged, fresh, close, qualified lead is hot with reasons and an action", () => {
    const t = leadTemperature({ score: 90, breakdown: bd({ rel: 28, fresh: 20, geo: 18, eng: 15 }), stage: "qualified" });
    expect(t.band).toBe("hot");
    expect(t.rating).toBe(10);
    expect(t.reasons.length).toBeGreaterThan(2);
    expect(t.nextAction).toMatch(/today/i);
  });
  it("good fit with no contact and a stale trigger cannot be hot", () => {
    const t = leadTemperature({ score: 78, breakdown: bd({ rel: 28, fresh: 2, geo: 18 }), stage: "prospect" });
    expect(t.band).not.toBe("hot");
    expect(t.rating).toBeLessThanOrEqual(6);
  });
  it("fit with some freshness but no contact or stage is capped at warm", () => {
    const t = leadTemperature({ score: 85, breakdown: bd({ rel: 28, fresh: 10, geo: 18 }), stage: "prospect" });
    expect(t.rating).toBeLessThanOrEqual(7);
  });
  it("low score is cold but still rated 1-10", () => {
    const t = leadTemperature({ score: 12, breakdown: bd({}), stage: "prospect" });
    expect(t).toMatchObject({ band: "cold", rating: 1 });
  });
  it("disqualified is always cold 1", () => {
    expect(leadTemperature({ score: 95, breakdown: bd({ fresh: 20, eng: 15 }), stage: "disqualified" })).toMatchObject({ rating: 1, band: "cold" });
  });
  it("clamps bad scores and tolerates an empty breakdown", () => {
    expect(leadTemperature({ score: 400, breakdown: {}, stage: "opportunity" }).rating).toBeLessThanOrEqual(10);
    expect(leadTemperature({ score: -5, breakdown: {}, stage: "prospect" }).rating).toBe(1);
  });
  it("is monotonic in score for the same evidence", () => {
    let prev = 0;
    for (let s = 0; s <= 100; s += 10) {
      const r = leadTemperature({ score: s, breakdown: bd({ fresh: 20, eng: 15, geo: 20, rel: 30 }), stage: "engaged" }).rating;
      expect(r).toBeGreaterThanOrEqual(prev);
      prev = r;
    }
  });
});
