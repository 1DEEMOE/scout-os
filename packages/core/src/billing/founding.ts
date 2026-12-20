import { sql } from "drizzle-orm";
import { webhookEvents } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { logger } from "../logger";
import { inOrg, requireRole } from "../org/access";
import { applyPlan, entitlementsIn } from "./plans";
import { FLAGS, flagOn } from "../flags";
import { FOUNDING_OFFER } from "./commercial-plans";
import { FOUNDING_PROVIDER, foundingEventType } from "./usage-caps";

/**
 * First 10 workspaces: Growth at $49 for 12 months (Growth's features at
 * Starter's price; re-priced 2026-12-04 when Growth's list moved to $149).
 * The seat count is a row in webhook_events (provider wos_founding, event id =
 * the org id). That table is global and already applied. Proposed 0043 has
 * founding_claims for review; this code does not read it.
 * No Stripe call. No card charge.
 */

export async function foundingStatus(input: { actorUserId: string; orgId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ["owner", "admin", "member", "viewer"], "billing.founding.read");
    const seats = await tx.execute(sql`SELECT count(*)::int AS n FROM webhook_events WHERE provider = ${FOUNDING_PROVIDER}`);
    const [mine] = await tx
      .select({ eventType: webhookEvents.eventType, at: webhookEvents.receivedAt })
      .from(webhookEvents)
      .where(sql`${webhookEvents.provider} = ${FOUNDING_PROVIDER} AND ${webhookEvents.eventId} = ${input.orgId}`)
      .limit(1);
    const taken = Number((seats.rows[0] as { n: number } | undefined)?.n ?? 0);
    return {
      enabled: flagOn(FLAGS.publicPricing),
      seats: FOUNDING_OFFER.seats,
      taken,
      remaining: Math.max(0, FOUNDING_OFFER.seats - taken),
      claimed: !!mine,
      expiresAt: mine ? mine.eventType.split("|")[2] ?? null : null,
      priceCents: FOUNDING_OFFER.monthlyCents,
      chargesCard: false as const,
    };
  });
}

export async function claimFoundingOffer(input: { actorUserId: string; orgId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ["owner"], "billing.founding.claim");
    if (!flagOn(FLAGS.publicPricing)) throw new AppError("NOT_FOUND", "The founding offer is not enabled.");
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${FOUNDING_PROVIDER}, 0))`);
    const [mine] = await tx
      .select({ eventType: webhookEvents.eventType })
      .from(webhookEvents)
      .where(sql`${webhookEvents.provider} = ${FOUNDING_PROVIDER} AND ${webhookEvents.eventId} = ${input.orgId}`)
      .limit(1);
    if (mine) return { claimed: true, already: true, charged: false as const };
    const ent = await entitlementsIn(tx, input.orgId);
    if (ent.plan.id === "scout_pro" || ent.plan.id === "enterprise") {
      throw new AppError("CONFLICT", "This workspace is already on a higher plan. The founding offer is Growth, and it does not downgrade you.");
    }
    const count = await tx.execute(sql`SELECT count(*)::int AS n FROM webhook_events WHERE provider = ${FOUNDING_PROVIDER}`);
    const taken = Number((count.rows[0] as { n: number } | undefined)?.n ?? 0);
    if (taken >= FOUNDING_OFFER.seats) throw new AppError("CONFLICT", "The 10 founding seats are taken. No charge was made.");
    const now = new Date();
    await tx.insert(webhookEvents).values({
      provider: FOUNDING_PROVIDER,
      eventId: input.orgId,
      eventType: foundingEventType(now),
    });
    await applyPlan(tx, input.orgId, FOUNDING_OFFER.planId, { type: "system", id: "founding-offer" }, "founding_offer_no_charge");
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "billing.founding.claim",
      target: `organization:${input.orgId}`,
      tier: 3,
      outcome: "success",
      metadata: { priceCents: FOUNDING_OFFER.monthlyCents, months: FOUNDING_OFFER.months, charged: false, plan: FOUNDING_OFFER.planId },
    });
    logger.info({ tenantId: input.orgId, priceCents: FOUNDING_OFFER.monthlyCents }, "founding seat claimed, no charge");
    return { claimed: true, already: false, charged: false as const, plan: FOUNDING_OFFER.planId };
  });
}
