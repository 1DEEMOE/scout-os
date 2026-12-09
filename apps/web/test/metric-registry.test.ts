import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FINANCIAL_METRICS, type Surface } from "../../../packages/core/src/discovery/metric-registry";
import { DEFAULT_POLICY, effective, money } from "../../../packages/core/src/discovery/outcomes";
import { periodTotals } from "../../../packages/core/src/discovery/period-report";

const org = path.resolve(import.meta.dirname, "../src/app/orgs/[orgId]");
const FILE: Record<Surface, string> = {
  command_center: "page.tsx", results: "scout/results/page.tsx", results_period: "scout/results/period-section.tsx", autopilot: "scout/autopilot/page.tsx", finance: "finance/page.tsx", billing: "billing/page.tsx",
};

describe("metric registry", () => {
  it("defines every field for every metric, with unique keys", () => {
    expect(new Set(FINANCIAL_METRICS.map((m) => m.key)).size).toBe(FINANCIAL_METRICS.length);
    for (const m of FINANCIAL_METRICS) for (const f of ["name", "definition", "source", "calculation", "period", "attribution", "currency", "costCoverage", "permissions", "limitations"] as const) expect(m[f].trim().length, `${m.key}.${f}`).toBeGreaterThanOrEqual(4);
  });
  it("every surface still shows the label the registry says it shows", () => {
    for (const m of FINANCIAL_METRICS) for (const [surface, label] of Object.entries(m.labels) as [Surface, string][]) {
      expect(readFileSync(path.join(org, FILE[surface]), "utf8"), `${m.key} on ${surface}`).toContain(label);
    }
  });
  it("never claims more than the data supports", () => {
    const text = JSON.stringify(FINANCIAL_METRICS).toLowerCase();
    expect(text).not.toMatch(/guaranteed|proves|caused by nodwright|(?<!not )incremental revenue/);
    const assisted = FINANCIAL_METRICS.find((m) => m.key === "assisted_net")!;
    expect(assisted.attribution).toContain("does not mean Nodwright caused");
    expect(FINANCIAL_METRICS.find((m) => m.key === "provider_spend")!.costCoverage).toContain("not the total cost");
    expect(FINANCIAL_METRICS.find((m) => m.key === "roi")!.costCoverage).toContain("Withheld");
  });
  it("lifetime and period figures are not mixed: the lifetime metric says it is not a month figure", () => {
    expect(FINANCIAL_METRICS.find((m) => m.key === "net_collected")!.limitations).toContain("not a current-month figure");
  });
});

describe("the lifetime figure and the all-history period figure are one number", () => {
  const e = (kind: string, at: string, c: number | null = null, correctsId?: string, id?: string) => ({ id: id ?? `${kind}${at}${c}`, kind, at: new Date(at), amountCents: c, source: "manual", correctsId: correctsId ?? null });
  const world = new Map([
    ["a", [e("revenue_collected", "2026-10-02T12:00:00Z", 125_00, undefined, "p1"), e("refund_issued", "2026-11-03T12:00:00Z", 30_00), e("revenue_collected", "2026-11-04T12:00:00Z", 9_99_99)]],
    ["b", [e("revenue_collected", "2026-09-02T12:00:00Z", 70_00, undefined, "p2"), e("outcome_corrected", "2026-09-03T12:00:00Z", null, "p2", "c")]],
    ["c", [e("revenue_collected", "2026-11-20T12:00:00Z", 40_000_00)]],
  ]);
  it("net collected (lifetime, by business) equals net recorded for all history", () => {
    const lifetime = [...world.values()].reduce((n, evs) => n + money(effective(evs as never)).netCollectedCents, 0);
    expect(periodTotals(world as never, DEFAULT_POLICY, null, Date.parse("2026-12-07T12:00:00Z")).netRecordedCents).toBe(lifetime);
    expect(lifetime).toBe(125_00 - 30_00 + 9_99_99 + 40_000_00);   // by hand: 12,500 − 3,000 + 99,999 + 4,000,000 = 4,109,499 cents; the voided $70.00 is excluded
  });
});
