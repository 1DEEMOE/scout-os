import { z } from "zod";
import type { Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { AppError } from "../errors";
import { ANY_ROLE, inOrg, requireRole } from "../org/access";
import { loadBudget, type BudgetView } from "./budget";
import type { SqlDb } from "./persist";

type User = { actorUserId: string; orgId: string };
const db = (tx: Tx): SqlDb => (tx as unknown as { raw: SqlDb }).raw;
const ADMINS = ["owner", "admin"] as const;

export async function getBudget(input: User): Promise<BudgetView> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "scout.budget");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.budget");
    return loadBudget(db(tx));
  });
}

const money = (max: number) => z.number().finite().min(0).max(max);
const Patch = z.object({ monthlyUsd: money(100000), dailyUsd: money(100000), perScanUsd: money(100000), perOpportunityUsd: money(1000), planAllowanceUsd: money(100000).nullable() }).partial().strict();

/** Owner/admin changes limits. Audited with before and after. */
export async function updateBudget(input: User & { patch: unknown }): Promise<BudgetView> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ADMINS, "scout.budget.update");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.budget.update");
    const p = Patch.safeParse(input.patch); if (!p.success || Object.keys(p.data).length === 0) throw new AppError("VALIDATION", "Budget values are not valid");
    const q = db(tx); const before = await loadBudget(q);
    const col = { monthlyUsd: "monthly_usd", dailyUsd: "daily_usd", perScanUsd: "per_scan_usd", perOpportunityUsd: "per_opportunity_usd", planAllowanceUsd: "plan_allowance_usd" } as const;
    const sets: string[] = []; const vals: unknown[] = [];
    for (const [k, v] of Object.entries(p.data)) { vals.push(v); sets.push(`${col[k as keyof typeof col]} = $${vals.length}`); }
    vals.push(input.actorUserId);
    await q.query(`UPDATE discovery_budgets SET ${sets.join(", ")}, updated_by = $${vals.length}, updated_at = now()`, vals);
    const after = await loadBudget(q);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "scout.budget.update", tier: 2, outcome: "success", metadata: { before: before.limits, after: after.limits } });
    return after;
  });
}

/** Adds extra budget for the CURRENT month only. Append-only, requires a reason, audited. */
export async function grantBudgetOverride(input: User & { extraUsd: number; reason: string }): Promise<BudgetView> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ADMINS, "scout.budget.override");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.budget.override");
    const v = z.object({ extraUsd: z.number().finite().gt(0).max(100000), reason: z.string().trim().min(5).max(300) }).safeParse({ extraUsd: input.extraUsd, reason: input.reason });
    if (!v.success) throw new AppError("VALIDATION", "An override needs an amount and a reason of at least 5 characters");
    const q = db(tx);
    await q.query("INSERT INTO discovery_budgets (tenant_id) VALUES (current_setting('app.tenant_id')::uuid) ON CONFLICT DO NOTHING");
    await q.query("INSERT INTO discovery_budget_overrides (tenant_id, month, extra_usd, reason, granted_by) VALUES (current_setting('app.tenant_id')::uuid, date_trunc('month', now() AT TIME ZONE 'UTC')::date, $1, $2, $3)", [v.data.extraUsd, v.data.reason, input.actorUserId]);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "scout.budget.override", tier: 2, outcome: "success", metadata: { extraUsd: v.data.extraUsd, reason: v.data.reason } });
    return loadBudget(q);
  });
}
