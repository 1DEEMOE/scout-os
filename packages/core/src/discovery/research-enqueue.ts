import { DENIAL_TEXT, reserveBudget } from "./budget";
import type { SqlDb } from "./persist";

export const RESEARCH_BUDGET_USD = 0.05;
export type EnqueueResult = "queued" | "skipped_budget" | "already_requested";

/**
 * The ONLY way research work enters the queue (owner request, scheduled refresh). It reserves budget atomically before the task can be claimed; a denial parks the task as skipped_budget with the reason.
 * A new research version (a new month) is a new task; the same version never queues twice.
 */
export async function enqueueResearch(q: SqlDb, entityId: string, version: string): Promise<EnqueueResult> {
  const ins = await q.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3) ON CONFLICT (tenant_id, entity_id, research_version) DO UPDATE SET status = 'queued', failure_note = NULL, updated_at = now() WHERE discovery_research_tasks.status = 'skipped_budget' AND NOT EXISTS (SELECT 1 FROM discovery_budget_reservations r WHERE r.tenant_id = discovery_research_tasks.tenant_id AND r.task_id = discovery_research_tasks.id) RETURNING id", [entityId, version, RESEARCH_BUDGET_USD]);
  if ((ins.rowCount ?? 0) === 0) return "already_requested";
  const taskId = String(ins.rows[0]!.id);
  const scan = (await q.query("SELECT scan_id FROM discovered_entities WHERE id = $1", [entityId])).rows[0]?.scan_id ?? null;
  const r = await reserveBudget(q, taskId, scan ? String(scan) : null, RESEARCH_BUDGET_USD);
  if (r === "reserved" || r === "already") return "queued";
  await q.query("UPDATE discovery_research_tasks SET status = 'skipped_budget', failure_note = $2, updated_at = now() WHERE id = $1", [taskId, DENIAL_TEXT[r]]);
  return "skipped_budget";
}
