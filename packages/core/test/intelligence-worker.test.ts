import { describe, expect, it } from "vitest";
import { EvalStoreError, type EvalStore, type EvalWork } from "@wos/db";
import { runEvaluationPass } from "../src/intelligence/worker";

const W: EvalWork = { tenantId: "11111111-1111-4111-8111-111111111111", prospectId: "22222222-2222-4222-8222-222222222222", leaseToken: "33333333-3333-4333-8333-333333333333", requestedSeq: 1, attempts: 0 };
const snapshot = { identity: "verified", latestSeq: 0, prospect: { id: W.prospectId, state: "TX", county: null, lat: null, lon: null, createdAt: "2030-01-01T00:00:00Z", hasAddress: true, demo: false }, profile: null, attributes: [], events: [],
  verification: { email: "unknown", sms: "unknown", voice: "unknown" }, suppression: { email: "none", sms: "none", voice: "none" }, consent: { email: "none", sms: "none", voice: "none" }, terminal: [] };
function store(o: Partial<EvalStore>) {
  const finished: unknown[][] = [];
  const s: EvalStore = { claim: async () => [W], snapshot: async () => snapshot, commit: async () => ({ outcome: "committed", evaluationId: "x", seq: 1 }), finish: async (...a) => { finished.push(a); }, close: async () => undefined, ...o };
  return { s, finished };
}
const run = (s: EvalStore) => runEvaluationPass({ store: s, workerId: "t", now: () => new Date("2030-06-15T16:00:00Z") });

describe("evaluation worker failure classification", () => {
  it("a lost lease is abandoned (never retried with a stable code); the new owner decides", async () => {
    const { s, finished } = store({ commit: async () => { throw new EvalStoreError("stale_lease"); } });
    expect(await run(s)).toMatchObject({ leaseLost: 1, retried: 0, parked: 0 });
    expect(finished).toHaveLength(0);
  });
  it("lock conflicts retry quickly with a stable code; unknown errors retry with a generic code; nothing but a code is passed on", async () => {
    const a = store({ commit: async () => { throw new EvalStoreError("deadlock"); } });
    expect(await run(a.s)).toMatchObject({ retried: 1 }); expect(a.finished[0]!.slice(1)).toEqual(["retry", "deadlock", 2]);
    const b = store({ commit: async () => { throw new Error("password=hunter2 host=db.internal"); } });
    expect(await run(b.s)).toMatchObject({ retried: 1 }); expect(JSON.stringify(b.finished)).not.toMatch(/hunter2|db\.internal/);
  });
  it("invalid snapshots and vanished prospects park (permanent), they are not retried forever", async () => {
    const a = store({ snapshot: async () => ({ ...snapshot, identity: "bogus" }) });
    expect(await run(a.s)).toMatchObject({ parked: 1, retried: 0 }); expect(a.finished[0]!.slice(1, 3)).toEqual(["parked", "invalid_input"]);
    const b = store({ commit: async () => { throw new EvalStoreError("prospect_gone"); } });
    expect(await run(b.s)).toMatchObject({ parked: 1 });
  });
  it("outcomes are counted exactly: committed, duplicate, superseded, stale time", async () => {
    for (const [o, k] of [["committed", "committed"], ["duplicate", "duplicate"], ["superseded", "superseded"], ["stale_time", "staleTime"]] as const) {
      const { s } = store({ commit: async () => ({ outcome: o, evaluationId: null, seq: null }) });
      expect((await run(s))[k]).toBe(1);
    }
  });
});
