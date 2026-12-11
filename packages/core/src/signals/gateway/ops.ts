/**
 * Operational visibility for signal ingestion. REAL state only: counters, queue depth, parked reasons, reconciliation lag and dispatch-hold state read from
 * the database for ONE tenant (row-level security scopes every table to the transaction's tenant). Stable reason codes and counts only: no raw
 * customer data, contact values, provider payloads or credentials. When the signal schema is not applied the snapshot says so; it never invents zeros.
 * Unattributed counts (signature failures, unknown endpoints) have no tenant and are visible only to platform operators with owner/reconciler access.
 */
export interface Querier { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> }
export interface SignalOpsSnapshot {
  available: boolean;
  /** Always "database": nothing here is synthetic. */
  source: "database";
  windowHours: number;
  ingest: Record<string, number>;
  queue: { pending: number; leased: number; completed: number; parked: number; oldestPendingSeconds: number | null };
  parkedReasons: Record<string, number>;
  reconciliation: { lastCompleteWindowEnd: string | null; lagSeconds: number | null };
  dispatchHold: string | null;
}
const EMPTY: SignalOpsSnapshot = { available: false, source: "database", windowHours: 24, ingest: {}, queue: { pending: 0, leased: 0, completed: 0, parked: 0, oldestPendingSeconds: null }, parkedReasons: {}, reconciliation: { lastCompleteWindowEnd: null, lagSeconds: null }, dispatchHold: null };

export async function signalOpsSnapshot(q: Querier, hold: () => Promise<string | null>, windowHours = 24): Promise<SignalOpsSnapshot> {
  const dispatchHold = await hold().catch(() => "hold_state_unreadable");
  try {
    const present = (await q.query("SELECT to_regclass('public.signal_processing_state') IS NOT NULL AS ok")).rows[0]?.ok === true;
    if (!present) return { ...EMPTY, dispatchHold, windowHours };
    const hrs = Math.max(1, Math.min(168, Math.floor(windowHours)));
    const ingest: Record<string, number> = {};
    for (const r of (await q.query("SELECT outcome, sum(n)::int AS n FROM signal_ingest_counters WHERE bucket >= now() - make_interval(hours => $1) GROUP BY outcome", [hrs])).rows) ingest[String(r.outcome)] = Number(r.n);
    const queue = { pending: 0, leased: 0, completed: 0, parked: 0, oldestPendingSeconds: null as number | null };
    for (const r of (await q.query("SELECT status, count(*)::int AS n FROM signal_processing_state GROUP BY status")).rows) (queue as Record<string, number | null>)[String(r.status)] = Number(r.n);
    const age = (await q.query("SELECT extract(epoch FROM now() - min(next_attempt_at))::int AS s FROM signal_processing_state WHERE status = 'pending'")).rows[0]?.s;
    queue.oldestPendingSeconds = age === null || age === undefined ? null : Math.max(0, Number(age));
    const parkedReasons: Record<string, number> = {};
    for (const r of (await q.query("SELECT failure_code, count(*)::int AS n FROM signal_processing_state WHERE status = 'parked' GROUP BY failure_code")).rows) parkedReasons[String(r.failure_code ?? "unknown")] = Number(r.n);
    const rec = (await q.query("SELECT max(window_end) AS e FROM signal_reconciliation_runs WHERE status = 'complete'")).rows[0]?.e;
    const end = rec ? new Date(String(rec)) : null;
    return { available: true, source: "database", windowHours: hrs, ingest, queue, parkedReasons, reconciliation: { lastCompleteWindowEnd: end ? end.toISOString() : null, lagSeconds: end ? Math.max(0, Math.floor((Date.now() - end.getTime()) / 1000)) : null }, dispatchHold };
  } catch {
    return { ...EMPTY, dispatchHold, windowHours };
  }
}
