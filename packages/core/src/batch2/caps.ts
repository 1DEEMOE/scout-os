import type { Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { currentPeriod, entitlementsIn } from "../billing/plans";
import { logger } from "../logger";
import { MANAGERS, inOrg, requireRole } from "../org/access";
import { isBatch2On } from "./flags";
import { listJson, readJson, writeJson } from "./store";

/**
 * Placeholder allowances. These are not prices and not a published plan.
 * The owner replaces them before telling a customer what they include.
 * null means no cap (enterprise contract).
 */
export const PLACEHOLDER_CAPS = {
  starter: { sms: 100, voiceMinutes: 30 },
  growth: { sms: 500, voiceMinutes: 120 },
  scout_pro: { sms: 2000, voiceMinutes: 600 },
  enterprise: { sms: null as number | null, voiceMinutes: null as number | null },
} as const;

export type CapMetric = "sms" | "voice_minutes";

const USAGE = (metric: CapMetric, period: string) => `batch2:usage:${metric}:${period}`;
const TOPUP = (metric: CapMetric, period: string) => `batch2:topup:${metric}:${period}`;

function capFor(planId: string, metric: CapMetric): number | null {
  const row = PLACEHOLDER_CAPS[planId as keyof typeof PLACEHOLDER_CAPS] ?? PLACEHOLDER_CAPS.starter;
  return metric === "sms" ? row.sms : row.voiceMinutes;
}

async function usedOf(tx: Tx, metric: CapMetric, period: string): Promise<number> {
  const row = await readJson<{ used?: number }>(tx, USAGE(metric, period));
  return row?.used ?? 0;
}

async function topupOf(tx: Tx, metric: CapMetric, period: string): Promise<number> {
  const rows = await listJson<{ units?: number }>(tx, `${TOPUP(metric, period)}:`, 50);
  return rows.reduce((sum, r) => sum + (r.value.units ?? 0), 0);
}

export async function usageSnapshot(tx: Tx, tenantId: string, period = currentPeriod()): Promise<{
  planId: string;
  sms: { used: number; cap: number | null; topup: number };
  voiceMinutes: { used: number; cap: number | null; topup: number };
  placeholder: true;
}> {
  const ent = await entitlementsIn(tx, tenantId);
  const smsCap = capFor(ent.plan.id, "sms");
  const voiceCap = capFor(ent.plan.id, "voice_minutes");
  return {
    planId: ent.plan.id,
    placeholder: true,
    sms: { used: await usedOf(tx, "sms", period), cap: smsCap, topup: await topupOf(tx, "sms", period) },
    voiceMinutes: { used: await usedOf(tx, "voice_minutes", period), cap: voiceCap, topup: await topupOf(tx, "voice_minutes", period) },
  };
}

/**
 * Hard cap. Throws before a send when the flag is on and the allowance
 * (placeholder cap plus owner top-ups) cannot cover `units`. No automatic overage.
 * When the flag is off this does nothing, so existing sends are unchanged.
 */
export async function consumeCap(tx: Tx, tenantId: string, metric: CapMetric, units: number): Promise<{ metered: boolean; used?: number }> {
  if (!(await isBatch2On(tx, "usage_caps"))) return { metered: false };
  if (!Number.isInteger(units) || units < 1) throw new AppError("VALIDATION", "Usage must be a positive whole number.");
  const period = currentPeriod();
  const ent = await entitlementsIn(tx, tenantId);
  const cap = capFor(ent.plan.id, metric);
  const topup = await topupOf(tx, metric, period);
  const limit = cap === null ? null : cap + topup;
  const used = await usedOf(tx, metric, period);
  if (limit !== null && used + units > limit) {
    await recordAudit(tx, {
      tenantId, actorType: "system", actorId: "usage_caps", action: "usage.cap", target: `metric:${metric}`,
      tier: 0, outcome: "denied", metadata: { metric, used, limit, requested: units, period },
    });
    throw new AppError("QUOTA_EXCEEDED", `The ${metric === "sms" ? "text" : "voice"} allowance for this month is used up. An owner can add a top-up. Nothing extra is charged automatically.`, { metric, limit, used });
  }
  await writeJson(tx, tenantId, USAGE(metric, period), { v: 1, used: used + units }, "system:usage");
  logger.info({ tenantId, metric, units, period }, "usage metered");
  return { metered: true, used: used + units };
}

/** Inbound minutes already happened. Record up to the remaining allowance and do not throw. */
export async function meterVoiceMinutes(tx: Tx, tenantId: string, seconds: number): Promise<{ metered: boolean; overflow: number }> {
  if (!(await isBatch2On(tx, "usage_caps"))) return { metered: false, overflow: 0 };
  const minutes = Math.ceil(Math.max(0, seconds) / 60);
  if (minutes === 0) return { metered: true, overflow: 0 };
  try {
    await consumeCap(tx, tenantId, "voice_minutes", minutes);
    return { metered: true, overflow: 0 };
  } catch (err) {
    if (err instanceof AppError && err.code === "QUOTA_EXCEEDED") {
      const period = currentPeriod();
      const snap = await usageSnapshot(tx, tenantId, period);
      const room = snap.voiceMinutes.cap === null ? minutes : Math.max(0, (snap.voiceMinutes.cap + snap.voiceMinutes.topup) - snap.voiceMinutes.used);
      if (room > 0) await consumeCap(tx, tenantId, "voice_minutes", room);
      return { metered: true, overflow: minutes - room };
    }
    throw err;
  }
}

export async function grantUsageTopup(input: { actorUserId: string; orgId: string; metric: CapMetric; units: number }): Promise<{ units: number }> {
  if (input.metric !== "sms" && input.metric !== "voice_minutes") throw new AppError("VALIDATION", "Top-ups cover texts or voice minutes.");
  if (!Number.isInteger(input.units) || input.units < 1 || input.units > 100_000) throw new AppError("VALIDATION", "Enter a top-up between 1 and 100,000.");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "usage.topup");
    if (!(await isBatch2On(tx, "usage_caps"))) throw new AppError("VALIDATION", "Turn on usage caps in Settings before adding a top-up.");
    const period = currentPeriod();
    const id = crypto.randomUUID();
    await writeJson(tx, input.orgId, `${TOPUP(input.metric, period)}:${id}`, { v: 1, units: input.units, metric: input.metric, period }, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "usage.topup",
      target: `metric:${input.metric}`, tier: 3, outcome: "success", metadata: { metric: input.metric, units: input.units, period },
    });
    return { units: input.units };
  });
}

export async function readUsage(input: { actorUserId: string; orgId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "usage.read");
    return usageSnapshot(tx, input.orgId);
  });
}
