import { ERASURE_ORDER, TABLE_POLICY } from "./registry";

/** The minimal slice of a pg client this needs, so it is testable without importing pg here. */
export interface SqlClient { query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }> }

export interface ErasureResult {
  tenantId: string;
  applied: boolean;
  /** Rows that were (or, in a dry run, would be) deleted per table. */
  deleted: Record<string, number>;
  retained: Record<string, number>;
  organizationAnonymized: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Executes the erasure plan for one tenant. PRIVILEGED: needs a connection that bypasses row-level
 * security and has DELETE (superuser or a reviewed BYPASSRLS role), never app_user. Owner-run only.
 *
 * Refuses unless the audit FK is ON DELETE SET NULL (proposed migration 0030), because otherwise it
 * cannot delete approval_requests while keeping the audit trail (finding 1). Runs in ONE transaction,
 * so any failure leaves the tenant untouched. A dry run (apply=false) counts and changes nothing.
 * The organizations row is anonymized, never deleted (deleting it would cascade into retained tables).
 * NOT covered: Better Auth user rows, backups, Gmail/Stripe/Twilio side data. Tier 4 approval by a second
 * owner must be recorded by the caller BEFORE running with apply=true.
 */
export async function executeErasure(client: SqlClient, tenantId: string, opts: { apply: boolean; /** false only when the caller owns the surrounding transaction (tests). */ manageTransaction?: boolean }): Promise<ErasureResult> {
  if (!UUID.test(tenantId)) throw new Error("tenantId must be a uuid");
  const fk = await client.query(
    "SELECT confdeltype AS t, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'audit_events_tenant_id_approval_request_id_fkey' AND conrelid = 'audit_events'::regclass",
  );
  const def = String(fk.rows[0]?.d ?? "");
  if (fk.rows[0]?.t !== "n" || !/SET NULL \(approval_request_id\)/.test(def)) {
    throw new Error("refusing: audit_events approval FK is not ON DELETE SET NULL (approval_request_id). Apply reviewed migration 0030 first.");
  }
  const org = await client.query("SELECT id FROM organizations WHERE id = $1", [tenantId]);
  if (org.rowCount === 0) throw new Error("no such organization (or this connection cannot see it: it must bypass row-level security)");

  const deleted: Record<string, number> = {};
  const retained: Record<string, number> = {};
  const own = opts.manageTransaction !== false;
  if (own) await client.query("BEGIN");
  try {
    // Pre-step from the registry: break the agents <-> agent_versions cycle.
    await client.query("UPDATE agents SET current_version_id = NULL WHERE tenant_id = $1", [tenantId]);
    for (const table of ERASURE_ORDER) {
      if (TABLE_POLICY[table]?.erase !== "delete") throw new Error(`${table} is in the erasure order but not marked delete`);
      const r = await client.query(`DELETE FROM "${table}" WHERE tenant_id = $1`, [tenantId]);
      deleted[table] = r.rowCount ?? 0;
    }
    for (const [table, p] of Object.entries(TABLE_POLICY)) {
      if (p.erase !== "retain") continue;
      const c = await client.query(`SELECT count(*)::int AS n FROM "${table}" WHERE tenant_id = $1`, [tenantId]);
      retained[table] = Number(c.rows[0]?.n ?? 0);
    }
    // Anonymize, never delete. Suspended + paused so nothing keeps running for an erased workspace.
    await client.query(
      "UPDATE organizations SET name = '[erased workspace]', status = 'suspended', brand_accent = NULL, industry = NULL, timezone = NULL WHERE id = $1",
      [tenantId],
    );
    if (own) await client.query(opts.apply ? "COMMIT" : "ROLLBACK");
  } catch (e) {
    if (own) await client.query("ROLLBACK");
    throw e;
  }
  return { tenantId, applied: opts.apply, deleted, retained, organizationAnonymized: opts.apply };
}
