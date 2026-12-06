import type { SqlDb } from "./persist";

/**
 * Cost observability. Every figure says whether it is MEASURED (a number the system recorded), ESTIMATED (computed from stated assumptions) or NOT MEASURED (no source exists yet).
 * Nothing here invents a dollar figure: scan extraction cost is only known when the owner's tool reports it, fetches cost nothing measured, and storage is an estimate from row sizes.
 */
export const MONTHLY_RESEARCH_CEILING_USD = 5; // design default per workspace per month, to be replaced by plan limits once pricing exists
export interface Metric { label: string; value: number | null; unit: "usd" | "count" | "ratio" | "bytes"; basis: "measured" | "estimated" | "not_measured"; note: string }
export interface CostReport { month: string; ceilingUsd: number; reservedUsd: number; metrics: Metric[]; ceilingReached: boolean }
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Dollars already spent this month plus the caps of tasks that could still spend. Used to refuse new research before it starts. */
export async function researchSpend(db: SqlDb): Promise<{ spentUsd: number; reservedUsd: number }> {
  const r = (await db.query(
    `SELECT COALESCE(sum(cost_usd_measured) FILTER (WHERE created_at >= date_trunc('month', now())), 0) AS spent,
            COALESCE(sum(budget_usd_cap) FILTER (WHERE status IN ('queued','running') AND created_at >= date_trunc('month', now())), 0) AS reserved
       FROM discovery_research_tasks`)).rows[0] as { spent: string; reserved: string };
  return { spentUsd: Number(r.spent), reservedUsd: Number(r.reserved) };
}
export const wouldExceedCeiling = (s: { spentUsd: number; reservedUsd: number }, nextCapUsd: number, ceilingUsd = MONTHLY_RESEARCH_CEILING_USD) => s.spentUsd + s.reservedUsd + nextCapUsd > ceilingUsd + 1e-9;

export async function loadCostReport(db: SqlDb): Promise<CostReport> {
  const q = async (sql: string) => (await db.query(sql)).rows[0] as Record<string, unknown>;
  const scans = await q(`SELECT count(*) n, count(*) FILTER (WHERE cost_usd_measured IS NOT NULL) measured_n, COALESCE(sum(cost_usd_measured), 0) measured_usd, COALESCE(sum(candidates), 0) cands, COALESCE(sum(rows_read), 0) rows FROM discovery_scans`);
  const ents = await q(`SELECT count(*) FILTER (WHERE decision = 'accepted') accepted, count(*) FILTER (WHERE decision = 'rejected') rejected FROM discovered_entities`);
  const rt = await q(`SELECT count(*) FILTER (WHERE status = 'done') done, count(*) FILTER (WHERE status IN ('done','failed','skipped_budget')) finished, COALESCE(sum(cost_usd_measured), 0) usd, COALESCE(sum(attempts), 0) attempts FROM discovery_research_tasks`);
  const store = await q(`SELECT (SELECT COALESCE(sum(pg_column_size(t.*)), 0) FROM discovery_scans t) + (SELECT COALESCE(sum(pg_column_size(t.*)), 0) FROM discovered_entities t) + (SELECT COALESCE(sum(pg_column_size(t.*)), 0) FROM discovery_research_tasks t) + (SELECT COALESCE(sum(pg_column_size(t.*)), 0) FROM discovery_outcome_events t) AS bytes`);
  const spend = await researchSpend(db);
  const nScans = Number(scans.n), accepted = Number(ents.accepted), done = Number(rt.done), spentAll = Number(rt.usd), scanUsd = Number(scans.measured_usd);
  const m = (label: string, value: number | null, unit: Metric["unit"], basis: Metric["basis"], note: string): Metric => ({ label, value, unit, basis, note });
  const metrics: Metric[] = [
    m("Scans run", nScans, "count", "measured", "Rows in the scan history."),
    m("Cost of scans", Number(scans.measured_n) > 0 ? scanUsd : null, "usd", Number(scans.measured_n) > 0 ? "measured" : "not_measured", Number(scans.measured_n) > 0 ? `Reported for ${scans.measured_n} of ${nScans} scans.` : "Scans are run on the owner's computer; no cost has been reported."),
    m("Cost per scan", Number(scans.measured_n) > 0 ? scanUsd / Number(scans.measured_n) : null, "usd", Number(scans.measured_n) > 0 ? "measured" : "not_measured", "Average over scans that reported a cost."),
    m("Businesses found (accepted)", accepted, "count", "measured", "Accepted rows across all scans; the same business found twice counts twice."),
    m("Cost per business found", Number(scans.measured_n) > 0 && accepted > 0 ? scanUsd / accepted : null, "usd", Number(scans.measured_n) > 0 && accepted > 0 ? "measured" : "not_measured", "Scan cost divided by businesses found."),
    m("Businesses researched", done, "count", "measured", "Research tasks that finished with a result."),
    m("Research spend (measured)", spentAll, "usd", "measured", "Sum of the model cost reported by the provider. Page fetches add no measured cost here."),
    m("Cost per researched business", done > 0 ? spentAll / done : null, "usd", done > 0 ? "measured" : "not_measured", "Research spend divided by finished research."),
    m("Cost per relevant opportunity", null, "usd", "not_measured", "No opportunity has been confirmed relevant by an owner outcome with revenue; this needs outcome data."),
    m("Research retries", Math.max(0, Number(rt.attempts) - Number(rt.finished)), "count", "measured", "Attempts beyond the first."),
    m("Research cache hit rate", null, "ratio", "not_measured", "Cache statistics are held in memory per run and are not stored yet."),
    m("AI inference cost", spentAll, "usd", "measured", "Same as research spend; no other model use exists in this workflow."),
    m("Storage used by discovery data", Number(store.bytes), "bytes", "estimated", "Sum of row sizes for the discovery tables; excludes indexes and prospects."),
    m("Monitoring cost", 0, "usd", "measured", "Nothing runs between scans; there is no scheduler."),
    m("Communication cost", 0, "usd", "measured", "No message has been sent by this feature."),
    m("Infrastructure cost for this workspace", null, "usd", "not_measured", "Hosting is shared; no per-workspace cost is available without provisioning and metering."),
  ];
  void num;
  return { month: new Date().toISOString().slice(0, 7), ceilingUsd: MONTHLY_RESEARCH_CEILING_USD, reservedUsd: spend.reservedUsd, metrics, ceilingReached: wouldExceedCeiling(spend, 0.0000001) };
}
