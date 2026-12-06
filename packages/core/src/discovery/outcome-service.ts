import { z } from "zod";
import type { Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { AppError } from "../errors";
import { ANY_ROLE, inOrg, requireRole, STAFF } from "../org/access";
import { loadRevenueReport, outcomeProblem, OWNER_KINDS, type RevenueReport } from "./outcomes";
import { recordOutcome, type SqlDb } from "./persist";

type User = { actorUserId: string; orgId: string };
const db = (tx: Tx): SqlDb => (tx as unknown as { raw: SqlDb }).raw;

export async function getRevenueReport(input: User): Promise<RevenueReport> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "scout.results");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.results");
    return loadRevenueReport(db(tx));
  });
}

/** Records something that happened, as reported by the owner. Append-only. Order rules keep the funnel honest; none of this contacts anyone. */
export async function recordOutcomeEvent(input: User & { entityId: string; kind: string; amountUsd?: number; note?: string }): Promise<{ ok: true }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "scout.outcome");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.outcome");
    const v = z.object({ entityId: z.uuid(), kind: z.enum(OWNER_KINDS), amountUsd: z.number().finite().positive().max(10_000_000).optional(), note: z.string().trim().max(500).optional() }).safeParse(input);
    if (!v.success) throw new AppError("VALIDATION", "That outcome is not valid");
    const { entityId, kind, amountUsd } = v.data; const note = v.data.note || undefined;
    const q = db(tx);
    if (!(await q.query("SELECT 1 FROM discovered_entities WHERE id = $1 AND decision = 'accepted'", [entityId])).rows[0]) throw new AppError("NOT_FOUND", "Business not found");
    const problem = await outcomeProblem(q, entityId, kind, amountUsd, note); if (problem) throw new AppError(problem.includes("already") ? "CONFLICT" : "VALIDATION", problem);
    await recordOutcome(q, entityId, kind, input.actorUserId, { amountCents: amountUsd === undefined ? undefined : Math.round(amountUsd * 100), note });
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: `scout.outcome.${kind}`, tier: 1, outcome: "success", metadata: { entityId } });
    return { ok: true };
  });
}
