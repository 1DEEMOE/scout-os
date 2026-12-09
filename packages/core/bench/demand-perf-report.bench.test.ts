// Opt-in measurement harness for the Convergence A+ performance report (pnpm bench). Correctness lives in the functional suite; nothing here gates a release.
// Synthetic, seeded data only. Machine-relative. Reports a JSON line per measurement and writes PERF_OUT when set.
import { writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import { DemandIndex } from "../src/demand/index-store";
import { runSearch } from "../src/demand/results";
import { runAuthorizedSearch } from "../src/demand/authorized-search";
import { planSearch } from "../src/demand/planner";
import { parseSupply } from "../src/demand/supply";
import { ATLANTA, NOW, PLACES, SCENARIOS, backgroundNoise } from "../src/demand/fixtures";
import { runScenario } from "../src/demand/proof";
import type { SuppressionAuthority } from "../src/demand/suppression";
import type { EffectiveState } from "../src/compliance/ledger-state";

const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]!; };
const supply = parseSupply("We do elevator modernization for buildings within 40 miles of Atlanta, GA.", { center: ATLANTA, confirmedBy: "o" });
const plan = planSearch("find elevator modernization requests within 40 miles of Atlanta, GA", { profile: supply, centerFor: () => ATLANTA });
const heapMB = () => { (globalThis as { gc?: () => void }).gc?.(); return process.memoryUsage().heapUsed / 1048576; };
const out: Record<string, unknown>[] = [];
const emit = (r: Record<string, unknown>) => { out.push(r); console.log("PERF " + JSON.stringify(r)); };
const fill = (ix: DemandIndex, tenant: string, n: number, seed: number) => {
  const lat: number[] = []; let ok = 0;
  for (const rec of backgroundNoise(n, seed)) { const s = performance.now(); if (ix.ingest({ ...rec, tenantId: tenant, retrievedAt: NOW }).ok) ok++; lat.push(performance.now() - s); }
  return { ok, lat };
};
const time = (fn: () => unknown, runs: number) => { const xs: number[] = []; for (let i = 0; i < runs; i++) { const s = performance.now(); fn(); xs.push(performance.now() - s); } return { p50: pct(xs, 0.5), p95: pct(xs, 0.95), max: Math.max(...xs) }; };
const timeAsync = async (fn: () => Promise<unknown>, runs: number) => { const xs: number[] = []; for (let i = 0; i < runs; i++) { const s = performance.now(); await fn(); xs.push(performance.now() - s); } return { p50: pct(xs, 0.5), p95: pct(xs, 0.95), max: Math.max(...xs) }; };

describe("performance report harness", () => {
  it("single tenant at 1k / 5k / 20k records: indexing latency, search latency, heap", () => {
    for (const n of [1000, 5000, 20000]) {
      const before = heapMB(); const ix = new DemandIndex(); const f = fill(ix, "t", n, 11); const after = heapMB();
      const s = time(() => runSearch(ix, "t", supply, plan, NOW), 15);
      emit({ kind: "single_tenant", records: f.ok, ingestMsPerRecordP50: +pct(f.lat, 0.5).toFixed(4), ingestMsPerRecordP95: +pct(f.lat, 0.95).toFixed(4), searchP50: +s.p50.toFixed(1), searchP95: +s.p95.toFixed(1), heapDeltaMB: +(after - before).toFixed(1) });
    }
  }, 600_000);

  it("concurrent tenants: one tenant's 2k records searched while N-1 other tenants hold 2k each (is cost proportional to the tenant or to the whole index?)", () => {
    for (const tenants of [1, 5, 10, 25]) {
      const ix = new DemandIndex(); for (let t = 0; t < tenants; t++) fill(ix, `t${t}`, 2000, 100 + t);
      const s = time(() => runSearch(ix, "t0", supply, plan, NOW), 15);
      // interleaved: every tenant searches in turn (a sequential model of concurrent requests; Node serves one CPU-bound search at a time)
      const turn: number[] = []; for (let r = 0; r < 3; r++) for (let t = 0; t < tenants; t++) { const a = performance.now(); runSearch(ix, `t${t}`, supply, plan, NOW); turn.push(performance.now() - a); }
      emit({ kind: "multi_tenant", tenants, recordsPerTenant: 2000, totalRecords: tenants * 2000, tenantSearchP50: +s.p50.toFixed(1), tenantSearchP95: +s.p95.toFixed(1), interleavedP95: +pct(turn, 0.95).toFixed(1), perTenantAloneBaselineNote: "tenants=1" });
    }
  }, 600_000);

  it("suppression resolution overhead on a 5k-noise index with the scenario's real results: ungated vs gated, authority calls per page", async () => {
    const o = runScenario(SCENARIOS[0]!, { noise: 5000 });
    const sp = planSearch(o.scenario.request, { profile: o.supply, centerFor: (p) => PLACES[p.toLowerCase()] ?? null });
    let calls = 0;
    const mk = (suppressed: Set<string>): SuppressionAuthority => ({
      tenantId: o.tenantId, adopted: async () => { calls++; return true; },
      organization: async (k) => { calls++; return suppressed.has(k) ? "suppressed" : "no_record" as EffectiveState; },
      organizationWithContacts: async () => { calls++; return "no_record" as EffectiveState; },
      contact: async () => { calls++; return "no_record" as EffectiveState; },
    });
    const base = time(() => runSearch(o.index, o.tenantId, o.supply, sp, NOW), 15);
    calls = 0; const page = await runAuthorizedSearch(o.index, mk(new Set()), o.tenantId, o.supply, sp, NOW); const callsPerPage = calls;
    const results = Object.values(page.buckets).flat().length;
    const gated = await timeAsync(() => runAuthorizedSearch(o.index, mk(new Set()), o.tenantId, o.supply, sp, NOW), 15);
    emit({ kind: "suppression_overhead", noiseRecords: 5000, returnedResults: results, ungatedP50: +base.p50.toFixed(1), gatedInMemoryP50: +gated.p50.toFixed(1), overheadMsP50: +(gated.p50 - base.p50).toFixed(2), authorityCallsPerPage: callsPerPage, callsPerResult: results ? +(callsPerPage / results).toFixed(2) : null });
  }, 600_000);

  it("writes the report", () => { if (process.env.PERF_OUT) writeFileSync(process.env.PERF_OUT, JSON.stringify({ cpus: process.env.PERF_CPUS, node: process.version, results: out }, null, 2)); });
});
