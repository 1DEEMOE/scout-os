import { describe, expect, it } from "vitest";
import { loadCostReport, researchSpend, wouldExceedCeiling, MONTHLY_RESEARCH_CEILING_USD } from "../../core/src/discovery";
import { applyFile, withP3Scratch } from "./p3-scratch";

// [S] Empty and synthetic data on a disposable schema. Proves labelling (measured vs not measured) and ceiling arithmetic, not real cost.
describe("cost observability", () => {
  it("pure ceiling arithmetic", () => {
    expect(wouldExceedCeiling({ spentUsd: 0, reservedUsd: 0 }, 0.05)).toBe(false);
    expect(wouldExceedCeiling({ spentUsd: 4.95, reservedUsd: 0 }, 0.05)).toBe(false);
    expect(wouldExceedCeiling({ spentUsd: 4.96, reservedUsd: 0 }, 0.05)).toBe(true);
    expect(wouldExceedCeiling({ spentUsd: 4.96, reservedUsd: 0.01 }, 0.05)).toBe(true);
    expect(wouldExceedCeiling({ spentUsd: 1, reservedUsd: 0 }, 0.05, 1)).toBe(true);
  });
  it("empty workspace: nothing is invented, unmeasured items say so, no ceiling reached", async () => {
    await withP3Scratch(async (e) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined();
      const a = await e.login("app", e.tenantA);
      const r = await loadCostReport(a);
      expect(r.ceilingUsd).toBe(MONTHLY_RESEARCH_CEILING_USD); expect(r.ceilingReached).toBe(false);
      const by = (l: string) => r.metrics.find((m) => m.label === l)!;
      for (const l of ["Cost of scans", "Cost per scan", "Cost per business found", "Cost per researched business", "Cost per relevant opportunity", "Research cache hit rate", "Infrastructure cost for this workspace"]) { expect(by(l).basis).toBe("not_measured"); expect(by(l).value).toBeNull(); }
      expect(by("Communication cost")).toMatchObject({ value: 0, basis: "measured" });
      expect(by("Storage used by discovery data").basis).toBe("estimated");
      expect(await researchSpend(a)).toEqual({ spentUsd: 0, reservedUsd: 0 });
    }, { applyUp: false });
  }, 120_000);
});
