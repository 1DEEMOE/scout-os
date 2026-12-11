import type { SqlDb } from "./persist";

/**
 * Research budgets. Limits are per-workspace data (table discovery_budgets), enforced atomically in the database by discovery_reserve_budget (0057).
 * Three different numbers are never mixed: ESTIMATED = the cap a task was given when queued (what it reserves), RESERVED = caps still held by queued/running work,
 * ACTUAL = the provider-reported cost of finished work. Defaults are development defaults, not pricing.
 */
export type ReserveResult = "reserved" | "already" | "denied_per_opportunity" | "denied_per_scan" | "denied_daily" | "denied_monthly";
export const DENIAL_TEXT: Record<Exclude<ReserveResult, "reserved" | "already">, string> = {
  denied_per_opportunity: "This research is larger than the per-business limit.",
  denied_per_scan: "This scan has reached its research budget.",
  denied_daily: "Today's research budget is used up. It resets at midnight UTC.",
  denied_monthly: "This month's research budget is used up. It resets on the 1st (UTC), or a workspace admin can add an audited override.",
};
export interface BudgetLimits { monthlyUsd: number; dailyUsd: number; perScanUsd: number; perOpportunityUsd: number; planAllowanceUsd: number | null }
export interface BudgetView {
  limits: BudgetLimits; effectiveMonthlyUsd: number; overridesThisMonthUsd: number;
  month: { actualUsd: number; reservedUsd: number; remainingUsd: number }; day: { actualUsd: number; reservedUsd: number; remainingUsd: number };
  note: string;
}
const n = (v: unknown) => Number(v ?? 0);

export async function reserveBudget(db: SqlDb, taskId: string, scanId: string | null, amountUsd: number, now: Date = new Date()): Promise<ReserveResult> {
  const r = await db.query("SELECT discovery_reserve_budget($1::uuid, $2::uuid, $3::numeric, $4::timestamptz) AS r", [taskId, scanId, amountUsd, now.toISOString()]);
  return String(r.rows[0]!.r) as ReserveResult;
}

export async function loadBudget(db: SqlDb, now: Date = new Date()): Promise<BudgetView> {
  const iso = now.toISOString();
  await db.query("INSERT INTO discovery_budgets (tenant_id) VALUES (current_setting('app.tenant_id')::uuid) ON CONFLICT DO NOTHING");
  const b = (await db.query("SELECT * FROM discovery_budgets")).rows[0] as Record<string, unknown>;
  const w = (await db.query(
    `SELECT date_trunc('day', $1::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS d0, date_trunc('month', $1::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS m0,
            (date_trunc('month', $1::timestamptz AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC' AS m1`, [iso])).rows[0] as { d0: Date; m0: Date; m1: Date };
  const sum = async (from: Date, to: Date) => (await db.query(
    `SELECT COALESCE(sum(actual_usd) FILTER (WHERE state <> 'reserved'), 0) AS actual, COALESCE(sum(reserved_usd) FILTER (WHERE state = 'reserved'), 0) AS reserved
       FROM discovery_budget_reservations WHERE created_at >= $1 AND created_at < $2`, [from, to])).rows[0] as { actual: string; reserved: string };
  const m = await sum(w.m0, w.m1); const d = await sum(w.d0, new Date(w.d0.getTime() + 86_400_000));
  const extra = n((await db.query("SELECT COALESCE(sum(extra_usd), 0) AS x FROM discovery_budget_overrides WHERE month = ($1::timestamptz AT TIME ZONE 'UTC')::date - (extract(day FROM $1::timestamptz AT TIME ZONE 'UTC')::int - 1)", [iso])).rows[0]!.x);
  const limits: BudgetLimits = { monthlyUsd: n(b.monthly_usd), dailyUsd: n(b.daily_usd), perScanUsd: n(b.per_scan_usd), perOpportunityUsd: n(b.per_opportunity_usd), planAllowanceUsd: b.plan_allowance_usd === null ? null : n(b.plan_allowance_usd) };
  const eff = Math.min(limits.monthlyUsd, limits.planAllowanceUsd ?? limits.monthlyUsd) + extra;
  const rem = (cap: number, x: { actual: string; reserved: string }) => Math.max(0, cap - n(x.actual) - n(x.reserved));
  return { limits, effectiveMonthlyUsd: eff, overridesThisMonthUsd: extra,
    month: { actualUsd: n(m.actual), reservedUsd: n(m.reserved), remainingUsd: rem(eff, m) }, day: { actualUsd: n(d.actual), reservedUsd: n(d.reserved), remainingUsd: rem(limits.dailyUsd, d) },
    note: "Actual is the cost the provider reported for finished work. Reserved is held for queued or running work and is released or settled when it ends. Limits reset by UTC day and month. Defaults are development settings, not a price." };
}
