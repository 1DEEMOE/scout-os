import pg from "pg";

/**
 * Restricted signal-ingestion connections (proposed migrations 0049/0051). Each principal has its OWN connection string and pool:
 *   SIGNAL_INGEST_DATABASE_URL      login that is a member of exactly wos_signal_ingest
 *   SIGNAL_WORKER_DATABASE_URL      member of exactly wos_signal_worker
 *   SIGNAL_RECONCILER_DATABASE_URL  member of exactly wos_signal_reconciler
 * None of them is the ordinary application login or the migration owner. A missing URL means the capability is OFF (the factory
 * returns null); it never falls back to DATABASE_URL, because that would hand ingestion the broader privileges this split removes.
 * Connection errors carry no detail beyond a fixed code (messages can contain connection strings).
 */
export type EndpointVerdict = "ok" | "unknown" | "inactive" | "ambiguous" | "no_owner_at_time";
export interface ResolvedEndpoint { verdict: EndpointVerdict; tenantId: string | null; generation: number | null; sourceRef: string | null }
export type CounterOutcome = "accepted" | "duplicate" | "replay_conflict" | "signature_invalid" | "account_mismatch" | "destination_mismatch" | "tenant_unattributed" | "endpoint_ambiguous" | "endpoint_inactive" | "malformed" | "time_untrusted" | "stop_failed" | "acceptance_failed" | "quarantined";
export interface AcceptInput {
  tenantId: string; generation: number; sourceSystem: string;
  replayHmacs: readonly string[]; replayKeyVersion: number; bodyFingerprint: string;
  /** Column values for lead_signal_events as shaped by toInsertRow(event, "ingest"). */
  row: Record<string, unknown>;
  provenance: { provenance: string; deliveryMode: "live" | "reconciliation"; providerTime: Date | null; serverReceiptAt: Date; freshIntentEligible: boolean };
}
export type AcceptResult = { outcome: "accepted"; eventId: string } | { outcome: "duplicate" } | { outcome: "conflict" };
export interface IngestStore {
  resolveEndpoint(provider: string, accountRef: string, hmacs: readonly string[], at: Date | null): Promise<ResolvedEndpoint>;
  /** ONE transaction: replay claim, event row, provenance, processing state, counter. Returns only after COMMIT. Throws on any failure (nothing is kept). */
  accept(i: AcceptInput): Promise<AcceptResult>;
  count(tenantId: string | null, sourceSystem: string, outcome: CounterOutcome): Promise<void>;
  close(): Promise<void>;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COLS = /^[a-z_]{1,40}$/;

function pool(url: string): pg.Pool {
  const p = new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 5_000 });
  p.on("error", () => { /* dead idle client discarded; next checkout reconnects */ });
  return p;
}
async function tx<T>(p: pg.Pool, tenantId: string | null, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await p.connect();
  let broken = false;
  const onErr = () => { broken = true; };
  c.on("error", onErr);
  try {
    await c.query("BEGIN");
    if (tenantId !== null) await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => { broken = true; });
    throw e;
  } finally { c.off("error", onErr); c.release(broken); }
}

export function createIngestStore(url: string | undefined = process.env.SIGNAL_INGEST_DATABASE_URL): IngestStore | null {
  if (!url) return null;
  const p = pool(url);
  return {
    async resolveEndpoint(provider, accountRef, hmacs, at) {
      const r = await p.query("SELECT tenant_id, generation, source_ref, verdict FROM signal_resolve_endpoint($1, $2, $3, $4)", [provider, accountRef, [...hmacs], at]);
      const row = r.rows[0];
      if (!row) return { verdict: "unknown", tenantId: null, generation: null, sourceRef: null };
      return { verdict: row.verdict as EndpointVerdict, tenantId: row.tenant_id ?? null, generation: row.generation ?? null, sourceRef: row.source_ref ?? null };
    },
    async accept(i) {
      if (!UUID.test(i.tenantId)) throw new Error("invalid_tenant");
      const cols = Object.keys(i.row);
      for (const k of cols) if (!COLS.test(k)) throw new Error("invalid_column");
      if (i.row.tenant_id !== i.tenantId) throw new Error("tenant_mismatch"); // the event row must name the tenant the endpoint resolved to
      return tx(p, i.tenantId, async (c) => {
        const verdict = (await c.query("SELECT signal_replay_claim($1, $2, $3, $4, $5::smallint, $6, $7) v", [i.tenantId, i.sourceSystem, i.generation, [...i.replayHmacs], i.replayKeyVersion, i.bodyFingerprint, i.row.occurred_at])).rows[0].v as string;
        if (verdict !== "new") {
          await c.query("SELECT signal_count($1, $2, $3)", [i.tenantId, i.sourceSystem, verdict === "duplicate" ? "duplicate" : "replay_conflict"]);
          return verdict === "duplicate" ? { outcome: "duplicate" as const } : { outcome: "conflict" as const };
        }
        const ins = await c.query(`INSERT INTO lead_signal_events (${cols.join(", ")}) VALUES (${cols.map((_, n) => `$${n + 1}`).join(", ")}) RETURNING id`, cols.map((k) => i.row[k]));
        const eventId = ins.rows[0].id as string;
        const pv = i.provenance;
        await c.query("INSERT INTO signal_event_provenance (tenant_id, event_id, provenance, delivery_mode, provider_time, server_receipt_at, fresh_intent_eligible) VALUES ($1, $2, $3, $4, $5, $6, $7)",
          [i.tenantId, eventId, pv.provenance, pv.deliveryMode, pv.providerTime, pv.serverReceiptAt, pv.freshIntentEligible]);
        await c.query("INSERT INTO signal_processing_state (tenant_id, event_id) VALUES ($1, $2)", [i.tenantId, eventId]);
        await c.query("SELECT signal_count($1, $2, 'accepted')", [i.tenantId, i.sourceSystem]);
        return { outcome: "accepted" as const, eventId };
      });
    },
    async count(tenantId, sourceSystem, outcome) {
      if (tenantId !== null && !UUID.test(tenantId)) return;
      await p.query("SELECT signal_count($1, $2, $3)", [tenantId, sourceSystem, outcome]);
    },
    async close() { await p.end(); },
  };
}

export interface ClaimedWork { tenantId: string; eventId: string; leaseToken: string; attempts: number; evaluationTime: Date }
export interface WorkerStore {
  claim(workerId: string, leaseSeconds: number, limit: number): Promise<ClaimedWork[]>;
  finish(w: Pick<ClaimedWork, "tenantId" | "eventId" | "leaseToken">, outcome: "completed" | "retry" | "parked", code: string | null, delaySeconds: number): Promise<void>;
  close(): Promise<void>;
}
export function createWorkerStore(url: string | undefined = process.env.SIGNAL_WORKER_DATABASE_URL): WorkerStore | null {
  if (!url) return null;
  const p = pool(url);
  return {
    async claim(workerId, leaseSeconds, limit) {
      const r = await p.query("SELECT tenant_id, event_id, lease_token, attempts, evaluation_time FROM signal_processing_claim($1, $2, $3)", [workerId, leaseSeconds, limit]);
      return r.rows.map((x) => ({ tenantId: x.tenant_id, eventId: x.event_id, leaseToken: x.lease_token, attempts: x.attempts, evaluationTime: x.evaluation_time }));
    },
    async finish(w, outcome, code, delaySeconds) { await p.query("SELECT signal_processing_finish($1, $2, $3, $4, $5, $6)", [w.tenantId, w.eventId, w.leaseToken, outcome, code, delaySeconds]); },
    async close() { await p.end(); },
  };
}

export interface ReconcileRunInput { tenantId: string; sourceSystem: string; sourceRef: string; windowStart: Date; windowEnd: Date; listed: number; matched: number; recovered: number; uncertain: number; listingDigest: string; cursor: string }
export interface ReconcilerStore {
  resolveEndpoint(provider: string, accountRef: string, hmacs: readonly string[], at: Date | null): Promise<ResolvedEndpoint>;
  record(r: ReconcileRunInput): Promise<string>;
  decide(runId: string, deliveryRef: string, decision: "accepted_by_provider" | "not_accepted_by_provider" | "unresolved", providerRef: string | null): Promise<void>;
  covers(tenantId: string, sourceSystem: string, since: Date, until: Date): Promise<boolean>;
  uncoveredTenants(since: Date, until: Date): Promise<number>;
  close(): Promise<void>;
}
export function createReconcilerStore(url: string | undefined = process.env.SIGNAL_RECONCILER_DATABASE_URL): ReconcilerStore | null {
  if (!url) return null;
  const p = pool(url);
  return {
    async resolveEndpoint(provider, accountRef, hmacs, at) {
      const r = await p.query("SELECT tenant_id, generation, source_ref, verdict FROM signal_resolve_endpoint($1, $2, $3, $4)", [provider, accountRef, [...hmacs], at]);
      const row = r.rows[0];
      if (!row) return { verdict: "unknown", tenantId: null, generation: null, sourceRef: null };
      return { verdict: row.verdict as EndpointVerdict, tenantId: row.tenant_id ?? null, generation: row.generation ?? null, sourceRef: row.source_ref ?? null };
    },
    async record(r) {
      const q = await p.query("SELECT signal_reconciliation_record($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) id", [r.tenantId, r.sourceSystem, r.sourceRef, r.windowStart, r.windowEnd, r.listed, r.matched, r.recovered, r.uncertain, r.listingDigest, r.cursor]);
      return q.rows[0].id as string;
    },
    async decide(runId, deliveryRef, decision, providerRef) { await p.query("SELECT signal_reconciliation_decide($1, $2, $3, $4)", [runId, deliveryRef, decision, providerRef]); },
    async covers(tenantId, sourceSystem, since, until) { return (await p.query("SELECT signal_reconciliation_covers($1, $2, $3, $4) v", [tenantId, sourceSystem, since, until])).rows[0].v === true; },
    async uncoveredTenants(since, until) { return Number((await p.query("SELECT signal_reconciliation_uncovered_tenants($1, $2) n", [since, until])).rows[0].n); },
    async close() { await p.end(); },
  };
}
