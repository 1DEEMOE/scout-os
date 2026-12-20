// Opt-in performance benchmark (pnpm bench). NOT part of the functional suite.
// Run alone on an otherwise idle machine; results are machine-relative and are
// reported, not used as a release gate unless an owner-set budget is recorded.
import { describe, expect, it } from "vitest";
import { DemandIndex } from "../src/demand/index-store";
import { runSearch } from "../src/demand/results";
import { planSearch } from "../src/demand/planner";
import { parseSupply } from "../src/demand/supply";
import { ATLANTA, NOW, backgroundNoise } from "../src/demand/fixtures";

describe("benchmark: 5,000-record tenant index", () => {
  it("reports ingest, search p50/p95 and heap; asserts a generous budget", () => {
    const ix = new DemandIndex(); const T = "perf";
    const noise = backgroundNoise(5000, 11);
    const t0 = performance.now(); let ok = 0;
    for (const n of noise) if (ix.ingest({ ...n, tenantId: T, retrievedAt: NOW }).ok) ok++;
    const ingestMs = performance.now() - t0;
    const supply = parseSupply("We do elevator modernization for buildings within 40 miles of Atlanta, GA.", { center: ATLANTA, confirmedBy: "o" });
    const plan = planSearch("find elevator modernization requests within 40 miles of Atlanta, GA", { profile: supply, centerFor: () => ATLANTA });
    const runs: number[] = [];
    for (let i = 0; i < 20; i++) { const s = performance.now(); runSearch(ix, T, supply, plan, NOW); runs.push(performance.now() - s); }
    runs.sort((a, b) => a - b);
    const p50 = runs[10]!, p95 = runs[Math.floor(runs.length * 0.95) - 1]!;
    console.log(`BENCH records=${ok} ingestMs=${ingestMs.toFixed(0)} searchP50=${p50.toFixed(1)}ms searchP95=${p95.toFixed(1)}ms heapMB=${(process.memoryUsage().heapUsed / 1048576).toFixed(0)} cpus=${(globalThis as { navigator?: { hardwareConcurrency?: number } }).navigator?.hardwareConcurrency ?? "?"}`);
    expect(ok).toBeGreaterThan(4000);
    expect(p95).toBeLessThan(750);
  }, 120_000);
});
