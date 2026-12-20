import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { independenceClaim, independentReport, wilson } from "../src/demand/eval/metrics";
import { EVAL_C_RECORDS } from "../src/demand/eval/dataset-c";

/** Set C is a frozen historical holdout. Its first (only untuned) result is stored in blind-c-first-run.json. If this hash changes, Set C was edited and can no longer be called blind. */
const SET_C_SHA256 = "2f39e583ece80e174adf8f7a3980a410af8ed8e3f927a91651b8bbb52736d54e";
describe("Set C remains an unchanged historical holdout", () => {
  it("has the frozen content hash", () => {
    const h = createHash("sha256").update(JSON.stringify(EVAL_C_RECORDS)).digest("hex");
    expect(h).toBe(SET_C_SHA256);
  });
});

describe("independent evaluation metrics", () => {
  it("wilson intervals widen with small samples and handle n=0", () => {
    expect(wilson(0, 0)).toEqual({ value: null, n: 0, lo: null, hi: null });
    const small = wilson(9, 10); const big = wilson(900, 1000);
    expect(small.hi! - small.lo!).toBeGreaterThan(big.hi! - big.lo!);
    expect(small.lo!).toBeLessThan(0.9); expect(big.lo!).toBeGreaterThan(0.87);
  });
  it("computes precision, recall, P@k, direct-demand and geographic accuracy, duplicates and evidence completeness", () => {
    const labels = [
      { id: "a", relevant: true, directDemand: true, inRadius: true }, { id: "b", relevant: true, directDemand: true, inRadius: true },
      { id: "c", relevant: false, directDemand: false, inRadius: false }, { id: "d", relevant: true, directDemand: false, inRadius: true, duplicateGroup: "g1" },
      { id: "e", relevant: true, directDemand: false, inRadius: true, duplicateGroup: "g1" }, { id: "f", relevant: true, directDemand: true, inRadius: true },
    ];
    const ranked = [
      { id: "a", claimedDirect: true, claimedInRadius: true, evidenceComplete: true }, { id: "c", claimedDirect: true, claimedInRadius: true, evidenceComplete: false },
      { id: "d", claimedDirect: false, claimedInRadius: true, evidenceComplete: true }, { id: "e", claimedDirect: false, claimedInRadius: true, evidenceComplete: true },
      { id: "zzz-unlabelled", claimedDirect: true, claimedInRadius: true, evidenceComplete: true },
    ];
    const r = independentReport(labels, ranked);
    expect(r.sample).toEqual({ labelled: 6, relevant: 5, returned: 4 }); // unlabelled output is not scored
    expect(r.precision.value).toBeCloseTo(3 / 4); expect(r.recall.value).toBeCloseTo(3 / 5);
    expect(r.precisionAt10.n).toBe(4); expect(r.duplicateRate.value).toBeCloseTo(1 / 4);
    expect(r.directDemandAccuracy.value).toBeCloseTo(3 / 4); // a right, c wrong (claimed direct, is not), d and e right
    expect(r.geographicAccuracy.value).toBeCloseTo(3 / 4); expect(r.evidenceCompleteness.value).toBeCloseTo(3 / 4);
  });
  it("refuses to call labels independent unless the labeller is another person who attested no access", () => {
    const base = { labelledBy: "Reviewer X", authorOfSystem: "Claude", hadAccessToCode: false, hadAccessToSetAOrBOrC: false, attestedAt: "2026-12-20" };
    expect(independenceClaim(base).independent).toBe(true);
    for (const bad of [{ labelledBy: "Claude" }, { labelledBy: "" }, { hadAccessToCode: true }, { hadAccessToSetAOrBOrC: true }, { attestedAt: null }]) expect(independenceClaim({ ...base, ...bad }).independent, JSON.stringify(bad)).toBe(false);
  });
});
