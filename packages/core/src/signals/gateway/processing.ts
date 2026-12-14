import type { ClaimedWork, WorkerStore } from "@wos/db";

/**
 * Lease-fenced processing loop. It never invents prospects: the handler is injected (the identity worker is Phase 4), and with no
 * handler nothing is claimed. Fencing is enforced by the database (token + unexpired lease): a worker that lost its lease cannot
 * commit, and `finish` rejecting a stale token is treated as "lost the lease", never retried with another token.
 */
/** `committed`: the handler's database commit ALREADY completed the row atomically (identity worker), so the queue must not finish it again. `lease_lost`: the fence rejected the handler; never retried here. */
export type Outcome = { kind: "completed" } | { kind: "committed" } | { kind: "lease_lost" } | { kind: "retry"; code: string; delaySeconds: number } | { kind: "parked"; code: string };
export type Handler = (work: ClaimedWork) => Promise<Outcome>;
export interface PassResult { claimed: number; completed: number; retried: number; parked: number; leaseLost: number }

const CODE = /^[a-z0-9_]{1,40}$/;
export async function processSignalsOnce(store: WorkerStore, handler: Handler, o: { workerId: string; leaseSeconds?: number; limit?: number }): Promise<PassResult> {
  const out: PassResult = { claimed: 0, completed: 0, retried: 0, parked: 0, leaseLost: 0 };
  const work = await store.claim(o.workerId, o.leaseSeconds ?? 60, o.limit ?? 10);
  out.claimed = work.length;
  for (const w of work) {
    let outcome: Outcome;
    try { outcome = await handler(w); } catch { outcome = { kind: "retry", code: "handler_error", delaySeconds: 60 }; } // a thrown handler is transient; never leaks its message
    if ((outcome.kind === "retry" || outcome.kind === "parked") && !CODE.test(outcome.code)) outcome = { kind: "parked", code: "invalid_failure_code" };
    if (outcome.kind === "committed") { out.completed++; continue; }
    if (outcome.kind === "lease_lost") { out.leaseLost++; continue; }
    try {
      if (outcome.kind === "completed") { await store.finish(w, "completed", null, 0); out.completed++; }
      else if (outcome.kind === "retry") { await store.finish(w, "retry", outcome.code, Math.max(0, Math.min(86_400, Math.floor(outcome.delaySeconds)))); out.retried++; }
      else { await store.finish(w, "parked", outcome.code, 0); out.parked++; }
    } catch { out.leaseLost++; }
  }
  return out;
}
