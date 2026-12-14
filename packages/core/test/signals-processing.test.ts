import { describe, expect, it } from "vitest";
import type { ClaimedWork, WorkerStore } from "@wos/db";
import { processSignalsOnce } from "../src/signals/gateway/processing";

const W = (n: number): ClaimedWork => ({ tenantId: "00000000-0000-4000-8000-000000000001", eventId: `00000000-0000-4000-8000-00000000000${n}`, leaseToken: `tok${n}`, attempts: 1, evaluationTime: new Date(0) });
function store(work: ClaimedWork[], finish?: WorkerStore["finish"]) {
  const calls: unknown[][] = [];
  const s: WorkerStore = { claim: async () => work, finish: finish ?? (async (...a) => { calls.push(a); }), close: async () => undefined };
  return { s, calls };
}
describe("signal processing loop (mocked store; lease fencing itself is proven against PostgreSQL)", () => {
  it("completes, retries transient failures, parks permanent ones, with stable codes only", async () => {
    const { s, calls } = store([W(1), W(2), W(3), W(4)]);
    const r = await processSignalsOnce(s, async (w) => {
      if (w.eventId.endsWith("1")) return { kind: "completed" };
      if (w.eventId.endsWith("2")) return { kind: "retry", code: "provider_unavailable", delaySeconds: 30 };
      if (w.eventId.endsWith("3")) return { kind: "parked", code: "permanent_failure" };
      throw new Error("raw message with +15555550199 and secrets must not be stored");
    }, { workerId: "w" });
    expect(r).toEqual({ claimed: 4, completed: 1, retried: 2, parked: 1, leaseLost: 0 });
    expect(calls.map((c) => [c[1], c[2]])).toEqual([["completed", null], ["retry", "provider_unavailable"], ["parked", "permanent_failure"], ["retry", "handler_error"]]);
    expect(JSON.stringify(calls)).not.toMatch(/5555550199|secrets/);
  });
  it("an unstable failure code is parked, never stored verbatim", async () => {
    const { s, calls } = store([W(1)]);
    await processSignalsOnce(s, async () => ({ kind: "retry", code: "Has Spaces And PII a@b.test", delaySeconds: 1 }), { workerId: "w" });
    expect(calls[0]!.slice(1, 3)).toEqual(["parked", "invalid_failure_code"]);
  });
  it("a stale-lease commit is counted as lost and never retried with another token", async () => {
    let n = 0;
    const { s } = store([W(1), W(2)], async () => { n++; throw new Error("stale_lease"); });
    const r = await processSignalsOnce(s, async () => ({ kind: "completed" }), { workerId: "w" });
    expect(r.leaseLost).toBe(2); expect(r.completed).toBe(0); expect(n).toBe(2);
  });
  it("claims nothing when nothing is claimable; retry delay is bounded", async () => {
    expect(await processSignalsOnce(store([]).s, async () => ({ kind: "completed" }), { workerId: "w" })).toMatchObject({ claimed: 0 });
    const { s, calls } = store([W(1)]);
    await processSignalsOnce(s, async () => ({ kind: "retry", code: "x", delaySeconds: 10_000_000 }), { workerId: "w" });
    expect(calls[0]![3]).toBe(86_400);
  });
});
