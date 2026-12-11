import pg from "pg";

/**
 * Intelligence evaluation store (proposed 0053). Runs on the SIGNAL_WORKER_DATABASE_URL principal (wos_signal_worker): it can only call the
 * lease-gated claim / snapshot / fenced commit / finish functions. A missing URL means the capability is off; there is no fallback to DATABASE_URL.
 * Every call is its own transaction (the commit is atomic inside the database). Error text is reduced to a fixed code.
 */
export interface EvalWork { tenantId: string; prospectId: string; leaseToken: string; requestedSeq: number; attempts: number }
export interface EvalCommitInput {
  work: EvalWork; expectedSeq: number; asOf: Date; fingerprint: string; fingerprintSchema: number; modelVersion: string; configVersion: string; configHash: string;
  result: unknown; snapshot: unknown; actorRef: string;
}
export type EvalCommitOutcome = "committed" | "duplicate" | "superseded" | "stale_time";
export type EvalFailure = "stale_lease" | "prospect_gone" | "deadlock" | "serialization" | "database_error";
export class EvalStoreError extends Error { constructor(readonly code: EvalFailure) { super(code); this.name = "EvalStoreError"; } }
export interface EvalStore {
  claim(workerId: string, leaseSeconds: number, limit: number): Promise<EvalWork[]>;
  snapshot(w: EvalWork): Promise<Record<string, unknown>>;
  commit(i: EvalCommitInput): Promise<{ outcome: EvalCommitOutcome; evaluationId: string | null; seq: number | null }>;
  finish(w: EvalWork, outcome: "retry" | "parked", code: string, delaySeconds: number): Promise<void>;
  close(): Promise<void>;
}
function classify(e: unknown): EvalStoreError {
  const err = e as { code?: string; message?: string };
  if (err.code === "SG001" || /stale_lease/.test(err.message ?? "")) return new EvalStoreError("stale_lease");
  if (/prospect_gone/.test(err.message ?? "")) return new EvalStoreError("prospect_gone");
  if (err.code === "40P01") return new EvalStoreError("deadlock");
  if (err.code === "40001") return new EvalStoreError("serialization");
  return new EvalStoreError("database_error");
}
export function createEvalStore(url: string | undefined = process.env.SIGNAL_WORKER_DATABASE_URL): EvalStore | null {
  if (!url) return null;
  const p = new pg.Pool({ connectionString: url, max: 4 });
  p.on("error", () => undefined);
  return {
    async claim(workerId, leaseSeconds, limit) {
      try {
        const r = await p.query("SELECT tenant_id, prospect_id, lease_token, requested_seq, attempts FROM intelligence_eval_claim($1, $2, $3)", [workerId, leaseSeconds, limit]);
        return r.rows.map((x) => ({ tenantId: x.tenant_id, prospectId: x.prospect_id, leaseToken: x.lease_token, requestedSeq: Number(x.requested_seq), attempts: x.attempts }));
      } catch (e) { throw classify(e); }
    },
    async snapshot(w) {
      try { return (await p.query("SELECT intelligence_eval_snapshot($1, $2, $3) s", [w.tenantId, w.prospectId, w.leaseToken])).rows[0].s as Record<string, unknown>; } catch (e) { throw classify(e); }
    },
    async commit(i) {
      try {
        const r = (await p.query("SELECT outcome, evaluation_id, evaluation_seq FROM intelligence_eval_commit($1,$2,$3,$4,$5,$6,$7,$8::smallint,$9,$10,$11,$12::jsonb,$13::jsonb,$14)", [
          i.work.tenantId, i.work.prospectId, i.work.leaseToken, i.work.requestedSeq, i.expectedSeq, i.asOf, i.fingerprint, i.fingerprintSchema, i.modelVersion, i.configVersion, i.configHash,
          JSON.stringify(i.result), JSON.stringify(i.snapshot), i.actorRef])).rows[0];
        return { outcome: r.outcome as EvalCommitOutcome, evaluationId: r.evaluation_id ?? null, seq: r.evaluation_seq === null ? null : Number(r.evaluation_seq) };
      } catch (e) { throw classify(e); }
    },
    async finish(w, outcome, code, delaySeconds) {
      try { await p.query("SELECT intelligence_eval_finish($1, $2, $3, $4, $5, $6)", [w.tenantId, w.prospectId, w.leaseToken, outcome, code, delaySeconds]); } catch (e) { throw classify(e); }
    },
    async close() { await p.end(); },
  };
}
