import { sql } from "drizzle-orm";
import { organizations, webhookEvents, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { putOrgMemory, readOrgMemory } from "../batch2/memory";
import { AppError } from "../errors";
import { logger } from "../logger";
import { ANY_ROLE, inOrg, requireRole, STAFF } from "../org/access";
import { currentPeriod, entitlementsIn } from "./plans";
import { FLAGS, flagOn } from "../flags";
import { FOUNDING_OFFER, USAGE_WARN_RATIO, capsForPlan, commercialPlan, type UsageCaps } from "./commercial-plans";

/**
 * Voice minutes, SMS segments, and AI actions.
 * Stored in memory_records (`usagecap:YYYY-MM`) because usage_counters only
 * allows the metrics in migration 0013. Proposed 0043 adds the three metrics
 * and is not applied, so this file does not write them.
 * A transaction advisory lock keeps two callers from both passing a full cap.
 */

export type CapMetric = "voice" | "sms" | "ai";

interface Bucket {
  v: 1;
  voice: number;
  sms: number;
  ai: number;
  warned: Record<CapMetric, boolean>;
}

const blank = (): Bucket => ({ v: 1, voice: 0, sms: 0, ai: 0, warned: { voice: false, sms: false, ai: false } });
const scope = (period: string) => `usagecap:${period}`;

export function smsSegmentCount(body: string): number {
  const chars = [...body].length;
  return Math.max(1, Math.ceil(chars / 160));
}

export interface CapResult {
  enforced: boolean;
  metric: CapMetric;
  used: number;
  limit: number | null;
  warning: boolean;
}

function limitOf(caps: UsageCaps | null, metric: CapMetric): number | null {
  if (!caps) return null;
  if (metric === "voice") return caps.voiceMinutes;
  if (metric === "sms") return caps.smsSegments;
  return caps.aiActions;
}

/** Growth caps while a founding claim is still inside its 12 months. */
export async function effectiveCaps(tx: Tx, tenantId: string): Promise<{ planId: string; caps: UsageCaps | null; founding: boolean }> {
  const ent = await entitlementsIn(tx, tenantId);
  const [claim] = await tx
    .select({ eventType: webhookEvents.eventType })
    .from(webhookEvents)
    .where(sql`${webhookEvents.provider} = 'wos_founding' AND ${webhookEvents.eventId} = ${tenantId}`)
    .limit(1);
  if (claim?.eventType) {
    const expires = claim.eventType.split("|")[2];
    if (expires && Date.parse(expires) > Date.now()) {
      return { planId: "growth", caps: commercialPlan("growth").caps, founding: true };
    }
  }
  return { planId: ent.plan.id, caps: capsForPlan(ent.plan.id), founding: false };
}

/**
 * Adds `n` to this month's bucket. Flag off: no write, no block.
 * At 100 percent the add is refused and the bucket stays put.
 * At 80 percent the result says warning. The first crossing is audited.
 */
export async function consumeCapped(tx: Tx, tenantId: string, metric: CapMetric, n: number, actorId: string): Promise<CapResult> {
  if (!flagOn(FLAGS.usageCaps)) return { enforced: false, metric, used: 0, limit: null, warning: false };
  if (!Number.isInteger(n) || n < 1) throw new AppError("VALIDATION", "Usage amount must be a positive whole number.");
  const period = currentPeriod();
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`usagecap:${tenantId}:${period}`}, 0))`);
  const { caps, planId } = await effectiveCaps(tx, tenantId);
  const limit = limitOf(caps, metric);
  const stored = (await readOrgMemory<Bucket>(tx, tenantId, scope(period))) ?? blank();
  const used = stored[metric] ?? 0;
  if (limit !== null && used + n > limit) {
    await recordAudit(tx, {
      tenantId,
      actorType: "system",
      actorId: "usage-caps",
      action: "quota.exceeded",
      tier: 0,
      outcome: "denied",
      metadata: { metric, limit, used, requested: n, period, planId },
    });
    logger.info({ tenantId, metric, used, limit, planId }, "usage cap reached");
    const noun = metric === "voice" ? "voice minutes" : metric === "sms" ? "text segments" : "AI actions";
    throw new AppError(
      "QUOTA_EXCEEDED",
      `This month's ${noun} on the ${commercialPlan(planId).label} plan are used up (${used.toLocaleString("en-US")} of ${limit.toLocaleString("en-US")}). An owner can move to a higher plan. This does not charge a card.`,
      { metric, limit, used },
    );
  }
  const nextUsed = used + n;
  const warning = limit !== null && nextUsed / limit >= USAGE_WARN_RATIO;
  const next: Bucket = { ...stored, v: 1, [metric]: nextUsed, warned: { ...stored.warned } };
  if (warning && !stored.warned[metric]) {
    next.warned[metric] = true;
    await recordAudit(tx, {
      tenantId,
      actorType: "system",
      actorId: "usage-caps",
      action: "quota.warning",
      tier: 0,
      outcome: "success",
      metadata: { metric, limit, used: nextUsed, period, planId, at: "80_percent" },
    });
    logger.info({ tenantId, metric, used: nextUsed, limit }, "usage cap warning");
  }
  await putOrgMemory(tx, tenantId, actorId, scope(period), next, "user");
  return { enforced: true, metric, used: nextUsed, limit, warning };
}

export async function usageCapSummary(input: { actorUserId: string; orgId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "billing.usage.read");
    const enforced = flagOn(FLAGS.usageCaps);
    const period = currentPeriod();
    const { caps, planId, founding } = await effectiveCaps(tx, input.orgId);
    const bucket = (await readOrgMemory<Bucket>(tx, input.orgId, scope(period))) ?? blank();
    const line = (metric: CapMetric, limit: number | null) => {
      const used = bucket[metric] ?? 0;
      const ratio = limit ? used / limit : 0;
      return { used, limit, warning: limit !== null && ratio >= USAGE_WARN_RATIO, stopped: limit !== null && used >= limit };
    };
    return {
      enforced,
      period,
      planId,
      founding,
      voice: line("voice", limitOf(caps, "voice")),
      sms: line("sms", limitOf(caps, "sms")),
      ai: line("ai", limitOf(caps, "ai")),
    };
  });
}

/** Records minutes a voice provider reported. This product does not place the call. */
export async function recordVoiceMinutes(input: { actorUserId: string; orgId: string; minutes: number }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "billing.voice.record");
    if (!flagOn(FLAGS.usageCaps)) throw new AppError("NOT_FOUND", "Usage caps are not enabled.");
    const result = await consumeCapped(tx, input.orgId, "voice", input.minutes, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "billing.voice.record",
      tier: 0,
      outcome: "success",
      metadata: { minutes: input.minutes, used: result.used, limit: result.limit, placed: false },
    });
    return { ...result, placed: false as const };
  });
}

/** Owner asks to move up. Records the ask. Does not change the plan and does not charge. */
export async function requestPlanUpgrade(input: { actorUserId: string; orgId: string; planId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ["owner"], "billing.upgrade.request");
    if (!flagOn(FLAGS.usageCaps)) throw new AppError("NOT_FOUND", "Usage caps are not enabled.");
    const plan = commercialPlan(input.planId);
    if (plan.id !== input.planId) throw new AppError("VALIDATION", "Unknown plan.");
    const [org] = await tx.select({ plan: organizations.plan }).from(organizations).where(sql`${organizations.id} = ${input.orgId}`);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "billing.upgrade.requested",
      target: `organization:${input.orgId}`,
      tier: 3,
      outcome: "success",
      metadata: { from: org?.plan ?? "starter", requested: plan.id, charged: false },
    });
    logger.info({ tenantId: input.orgId, requested: plan.id }, "plan upgrade requested, no charge");
    return { charged: false, changed: false, requested: plan.id };
  });
}

export const FOUNDING_PROVIDER = "wos_founding";

export function foundingEventType(claimedAt: Date): string {
  const expires = new Date(claimedAt);
  expires.setUTCMonth(expires.getUTCMonth() + FOUNDING_OFFER.months);
  return `growth|${FOUNDING_OFFER.monthlyCents}|${expires.toISOString()}`;
}
