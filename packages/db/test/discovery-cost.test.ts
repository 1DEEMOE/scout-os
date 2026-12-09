import { describe, expect, it } from "vitest";
import { loadCostReport } from "../../core/src/discovery";
import { applyFile, withP3Scratch } from "./p3-scratch";

// [S] Empty and synthetic data on a disposable schema. Proves labelling (measured vs not measured), not real cost.
describe("cost observability", () => {
  it("empty workspace: nothing is invented, unmeasured items say so, no ceiling reached", async () => {
    await withP3Scratch(async (e) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined(); expect(await applyFile(e.owner, "0057_discovery_budget.sql")).toBeUndefined();
      const a = await e.login("app", e.tenantA);
      const r = await loadCostReport(a);
      expect(r.monthlyBudgetUsd).toBeGreaterThan(0); expect(r.budgetExhausted).toBe(false); expect(r.remainingUsd).toBe(r.monthlyBudgetUsd);
      const by = (l: string) => r.metrics.find((m) => m.label === l)!;
      for (const l of ["Cost of scans", "Cost per scan", "Cost per business found", "Cost per researched business", "Cost per relevant opportunity", "Research cache hit rate", "Infrastructure cost for this workspace"]) { expect(by(l).basis).toBe("not_measured"); expect(by(l).value).toBeNull(); }
      expect(by("Communication cost")).toMatchObject({ value: 0, basis: "measured" });
      expect(by("Storage used by discovery data").basis).toBe("estimated");
    }, { applyUp: false });
  }, 120_000);
});
