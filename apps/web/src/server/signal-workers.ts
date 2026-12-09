import { createEvalStore, createIdentityStore, createWorkerStore } from "@wos/db";
import { createIdentityHandler, processSignalsOnce, runEvaluationPass, type PassResult as EvalPass } from "@wos/core";

/**
 * Optional background loops for the Phase 3-5 pipeline. BOTH are OFF unless their own flag is exactly "on", and both need SIGNAL_WORKER_DATABASE_URL
 * (the restricted wos_signal_worker principal; there is NO fallback to DATABASE_URL). The proposed migrations are not applied anywhere, so the defaults
 * keep today's behavior unchanged.
 *   WOS_SIGNAL_WORKER=on        identity resolution on the durable signal queue (claim -> lease check -> resolve -> associate -> record decision)
 *   WOS_INTELLIGENCE_WORKER=on  evaluation of prospects whose identity/evidence changed (claim -> snapshot -> evaluate -> fenced commit)
 * Health is exposed as counters only (no identifiers, no contact data).
 */
export interface LoopHealth { enabled: boolean; running: boolean; passes: number; lastPassAt: string | null; lastError: string | null; totals: Record<string, number> }
export const flags = (env: Record<string, string | undefined> = process.env) => ({ signal: env.WOS_SIGNAL_WORKER === "on", intelligence: env.WOS_INTELLIGENCE_WORKER === "on", url: !!env.SIGNAL_WORKER_DATABASE_URL });
const health: Record<"identity" | "evaluation", LoopHealth> = {
  identity: { enabled: false, running: false, passes: 0, lastPassAt: null, lastError: null, totals: {} },
  evaluation: { enabled: false, running: false, passes: 0, lastPassAt: null, lastError: null, totals: {} },
};
export const workerHealth = () => structuredClone(health);
const add = (h: LoopHealth, r: object) => { h.passes++; h.lastPassAt = new Date().toISOString(); h.lastError = null; for (const [k, v] of Object.entries(r)) if (typeof v === "number") h.totals[k] = (h.totals[k] ?? 0) + v; };

export function startSignalWorkers(env: Record<string, string | undefined> = process.env, log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void } = { info: () => undefined, warn: () => undefined }): () => Promise<void> {
  const f = flags(env); const timers: ReturnType<typeof setInterval>[] = []; const closers: (() => Promise<void>)[] = [];
  if (!f.signal && !f.intelligence) return async () => undefined;
  if (!f.url) { log.warn({}, "signal/intelligence workers requested but SIGNAL_WORKER_DATABASE_URL is not set: staying off"); return async () => undefined; }
  const secs = Math.max(5, Number(env.WOS_SIGNAL_WORKER_SECONDS ?? "15")); const every = Number.isFinite(secs) ? secs * 1000 : 15_000;
  if (f.signal) {
    const ws = createWorkerStore(env.SIGNAL_WORKER_DATABASE_URL), is = createIdentityStore(env.SIGNAL_WORKER_DATABASE_URL);
    if (ws && is) {
      health.identity.enabled = true; closers.push(() => ws.close(), () => is.close());
      let busy = false;
      timers.push(setInterval(async () => {
        if (busy) return; busy = true; health.identity.running = true;
        try { add(health.identity, await processSignalsOnce(ws, createIdentityHandler({ store: is }), { workerId: `web-id-${process.pid}`, limit: 20 })); }
        catch { health.identity.lastError = "pass_failed"; } finally { busy = false; health.identity.running = false; }
      }, every));
      log.info({ everySeconds: every / 1000 }, "identity worker loop started");
    }
  }
  if (f.intelligence) {
    const es = createEvalStore(env.SIGNAL_WORKER_DATABASE_URL);
    if (es) {
      health.evaluation.enabled = true; closers.push(() => es.close());
      let busy = false;
      timers.push(setInterval(async () => {
        if (busy) return; busy = true; health.evaluation.running = true;
        try { const r: EvalPass = await runEvaluationPass({ store: es, workerId: `web-ev-${process.pid}`, now: () => new Date(), limit: 20 }); add(health.evaluation, r); }
        catch { health.evaluation.lastError = "pass_failed"; } finally { busy = false; health.evaluation.running = false; }
      }, every));
      log.info({ everySeconds: every / 1000 }, "evaluation worker loop started");
    }
  }
  return async () => { for (const t of timers) clearInterval(t); for (const c of closers) await c().catch(() => undefined); };
}
