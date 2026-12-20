import { describe, expect, it } from "vitest";
import { observe, MIN_OUTCOMES } from "../src/discovery/observations";
import { rate, type Group } from "../src/discovery/outcomes";

// [S] Synthetic group counts. Proves the observation rules; says nothing about real performance.
const g = (label: string, found: number, resp: number, cust = 0): Group => ({ label, discovered: found, researched: found, responded: rate(resp, found), customers: rate(cust, found) });
const none: Group[] = [];

describe("strategy observations", () => {
  it("says nothing when groups are below the 30-business floor", () => {
    expect(observe({ byCategory: [g("a", 20, 10), g("b", 20, 1)], byIndustry: none, bySource: none })).toEqual([]);
  });
  it("says nothing when too few outcomes stand behind the comparison", () => {
    expect(observe({ byCategory: [g("a", 40, 4), g("b", 40, 0)], byIndustry: none, bySource: none })).toEqual([]);   // 4 total outcomes < 5
    expect(MIN_OUTCOMES).toBe(5);
  });
  it("reports a clearly higher group with numerator, denominator, overall rate and caveats, and changes nothing", () => {
    const o = observe({ byCategory: [g("taxi_service", 40, 16), g("bakery", 40, 2), g("car_rental", 40, 4)], byIndustry: none, bySource: none });
    const hi = o.find((x) => x.group === "taxi_service" && x.metric === "responded")!;
    expect(hi.direction).toBe("higher"); expect(hi).toMatchObject({ groupCount: 16, groupOf: 40, overallCount: 22, overallOf: 120, changesNothing: true });
    expect(hi.statement).toMatch(/16 of 40/); expect(hi.statement).toMatch(/22 of 120/); expect(hi.caveats.join(" ")).toMatch(/selected sample/); expect(hi.caveats.join(" ")).toMatch(/No confidence interval/);
    expect(hi.reviewHint).toMatch(/Nothing was changed/); expect(JSON.stringify(o)).not.toMatch(/caused|proves|will respond|guarantee/i);
  });
  it("reports a clearly lower group only when the others supply enough outcomes", () => {
    const o = observe({ byCategory: [g("a", 40, 12), g("b", 40, 12), g("c", 40, 1)], byIndustry: none, bySource: none });
    expect(o.some((x) => x.group === "c" && x.direction === "lower")).toBe(true);
  });
  it("ignores unremarkable gaps", () => {
    expect(observe({ byCategory: [g("a", 40, 10), g("b", 40, 12), g("c", 40, 11)], byIndustry: none, bySource: none })).toEqual([]);
  });
});
