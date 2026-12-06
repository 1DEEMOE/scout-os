import { z } from "zod";
import type { Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { AppError } from "../errors";
import { ANY_ROLE, inOrg, requireRole, STAFF } from "../org/access";
import { DENIAL_TEXT, reserveBudget } from "./budget";
import { loadRadar, researchVersionFor, type RadarState } from "./radar";
import { recordOutcome, type SqlDb } from "./persist";

type User = { actorUserId: string; orgId: string };
const db = (tx: Tx): SqlDb => (tx as unknown as { raw: SqlDb }).raw;
export const RESEARCH_BUDGET_USD = 0.05;

export async function getRadar(input: User): Promise<RadarState> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "scout.radar");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.radar");
    return loadRadar(db(tx));
  });
}

const ACTIONS = ["saved", "dismissed", "monitoring", "research_requested"] as const;
export type RadarActionName = (typeof ACTIONS)[number];

/** Records an owner action on one discovered business. Never contacts anyone. Research requests are queued within the monthly limit. */
export async function radarAct(input: User & { entityId: string; action: string }): Promise<{ ok: true; research?: "queued" | "skipped_budget" | "already_requested" }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "scout.radar.act");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.radar.act");
    const id = z.uuid().safeParse(input.entityId); const action = z.enum(ACTIONS).safeParse(input.action);
    if (!id.success) throw new AppError("NOT_FOUND", "Business not found");
    if (!action.success) throw new AppError("VALIDATION", "Unknown action");
    const q = db(tx);
    const found = (await q.query("SELECT id FROM discovered_entities WHERE id = $1 AND decision = 'accepted'", [id.data])).rows[0];   // RLS: another workspace's id is simply not found
    if (!found) throw new AppError("NOT_FOUND", "Business not found");
    let research: "queued" | "skipped_budget" | "already_requested" | undefined;
    if (action.data === "research_requested") {
      const ins = await q.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3) ON CONFLICT (tenant_id, entity_id, research_version) DO UPDATE SET status = 'queued', failure_note = NULL, updated_at = now() WHERE discovery_research_tasks.status = 'skipped_budget' AND NOT EXISTS (SELECT 1 FROM discovery_budget_reservations r WHERE r.tenant_id = discovery_research_tasks.tenant_id AND r.task_id = discovery_research_tasks.id) RETURNING id", [id.data, researchVersionFor(), RESEARCH_BUDGET_USD]);
      let status: "queued" | "skipped_budget" = "queued";
      if ((ins.rowCount ?? 0) === 1) {
        const taskId = String(ins.rows[0]!.id);
        const scan = (await q.query("SELECT scan_id FROM discovered_entities WHERE id = $1", [id.data])).rows[0]?.scan_id ?? null;
        const r = await reserveBudget(q, taskId, scan ? String(scan) : null, RESEARCH_BUDGET_USD);
        if (r !== "reserved" && r !== "already") { status = "skipped_budget"; await q.query("UPDATE discovery_research_tasks SET status = 'skipped_budget', failure_note = $2, updated_at = now() WHERE id = $1", [taskId, DENIAL_TEXT[r]]); }
      }
      research = (ins.rowCount ?? 0) === 0 ? "already_requested" : status;
    }
    await recordOutcome(q, id.data, action.data, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: `scout.radar.${action.data}`, tier: 1, outcome: "success", metadata: { entityId: id.data } });
    return { ok: true, research };
  });
}
