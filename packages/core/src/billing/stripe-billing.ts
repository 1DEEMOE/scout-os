import Stripe from "stripe";
import { and, desc, eq, sql } from "drizzle-orm";
import { billingLedger, isUuid, memoryRecords, organizations, subscriptions, webhookEvents, withGlobal, withTenant } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { logger } from "../logger";
import { ANY_ROLE, inOrg, requireRole } from "../org/access";
import { periodOf } from "./metering";
import { applyPlan, planForSubscription, planSpec } from "./plans";
import { checkoutPriceForPlan, checkoutRenewalDisclosure } from "./pricing";

const OPEN_CHECKOUT = "billing:open-checkout";
const BLOCKING_SUBSCRIPTION = new Set(["active", "trialing", "past_due"]);

/** One in-flight checkout per org+price+day, so two clicks share one Stripe call. */
const inflightCheckout = new Map<string, Promise<{ url: string }>>();

let stripeOverride: Stripe | null = null;

/** Tests inject a fake. Production uses STRIPE_SECRET_KEY. */
export function setStripeForTests(client: Stripe | null): void {
  stripeOverride = client;
  inflightCheckout.clear();
}

/**
 * Platform billing: the SaaS charging its customers (not a tenant's own
 * Stripe). UNVERIFIED against Stripe: no platform key was available. Webhook
 * signature checks use Stripe's own library and are tested offline.
 * Env: STRIPE_SECRET_KEY, STRIPE_PRICE_ID (plan price, an owner decision),
 * STRIPE_WEBHOOK_SECRET.
 */
function platformStripe(): Stripe {
  if (stripeOverride) return stripeOverride;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new AppError("NOT_FOUND", "Billing is not configured on this server");
  return new Stripe(key, { maxNetworkRetries: 2 });
}

/**
 * Starts Stripe Checkout for a plan. Owners only. `plan` picks the Stripe
 * price via STRIPE_PRICE_PLAN_MAP and the plan's configured trial; without it
 * the legacy single STRIPE_PRICE_ID is used. Unknown/unmapped plans are
 * refused before any Stripe call.
 */
export async function createCheckout(input: { actorUserId: string; orgId: string; returnUrl: string; plan?: string }): Promise<{ url: string }> {
  await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ["owner"], "billing.checkout");
    const [sub] = await tx.select({ status: subscriptions.status }).from(subscriptions).orderBy(desc(subscriptions.updatedAt)).limit(1);
    if (sub && BLOCKING_SUBSCRIPTION.has(sub.status)) {
      throw new AppError("CONFLICT", "This workspace already has a subscription. Manage it from Billing instead of starting another checkout.");
    }
  });
  // Price mapping is checked after authorization, and still before any Stripe call.
  const { priceId, trialDays } = checkoutPriceForPlan(input.plan);
  const day = new Date().toISOString().slice(0, 10);
  const idempotencyKey = `checkout:${input.orgId}:${priceId}:${day}`;
  const pending = inflightCheckout.get(idempotencyKey);
  if (pending) return pending;
  const created = openCheckout(input, priceId, trialDays, idempotencyKey);
  inflightCheckout.set(idempotencyKey, created);
  void created.finally(() => {
    if (inflightCheckout.get(idempotencyKey) === created) inflightCheckout.delete(idempotencyKey);
  }).catch(() => undefined);
  return created;
}

async function openCheckout(input: { actorUserId: string; orgId: string; returnUrl: string; plan?: string }, priceId: string, trialDays: number, idempotencyKey: string): Promise<{ url: string }> {
  const stripe = platformStripe();
  const stored = await inOrg(input.orgId, async (tx) => {
    const [row] = await tx.select({ content: memoryRecords.content }).from(memoryRecords).where(and(eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, `${OPEN_CHECKOUT}:${priceId}`)));
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.content) as { sessionId?: string };
      return parsed.sessionId ?? null;
    } catch {
      return null;
    }
  });
  if (stored) {
    try {
      const existing = await stripe.checkout.sessions.retrieve(stored);
      if (existing.status === "open" && existing.url) return { url: existing.url };
    } catch (err) {
      logger.warn({ err, orgId: input.orgId }, "stored checkout session could not be reused");
    }
  }
  const disclosure = checkoutRenewalDisclosure(trialDays);
  const session = await stripe.checkout.sessions.create(
    {
      mode: "subscription",
      line_items: [{ price: priceId, quantity: 1 }],
      client_reference_id: input.orgId,
      metadata: { tenantId: input.orgId, renewalDisclosure: "auto-renew-until-cancel" },
      subscription_data: { metadata: { tenantId: input.orgId }, ...(trialDays > 0 ? { trial_period_days: trialDays } : {}) },
      custom_text: { submit: { message: disclosure.slice(0, 1200) } },
      success_url: `${input.returnUrl}?checkout=success`,
      cancel_url: `${input.returnUrl}?checkout=cancelled`,
    },
    { idempotencyKey },
  );
  if (!session.url) throw new AppError("NOT_FOUND", "Stripe did not return a checkout URL");
  const sessionId = session.id;
  await inOrg(input.orgId, async (tx) => {
    await tx.delete(memoryRecords).where(and(eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, `${OPEN_CHECKOUT}:${priceId}`)));
    await tx.insert(memoryRecords).values({
      tenantId: input.orgId,
      layer: "org",
      scopeRef: `${OPEN_CHECKOUT}:${priceId}`,
      content: JSON.stringify({ sessionId, priceId, plan: input.plan ?? null }),
      trust: "user",
      createdByUser: input.actorUserId,
    });
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "billing.checkout.started",
      target: `checkout:${sessionId}`,
      tier: 3,
      outcome: "success",
      metadata: { priceId, plan: input.plan ?? null, trialDays, renewalDisclosure: "auto-renew-until-cancel", label: planSpec(input.plan).label },
    });
  });
  return { url: session.url };
}

/** Stripe Customer Portal: cancel, payment method, and invoices. Owners only. */
export async function createBillingPortal(input: { actorUserId: string; orgId: string; returnUrl: string }): Promise<{ url: string }> {
  const customerId = await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ["owner"], "billing.portal");
    const [sub] = await tx.select({ stripeCustomerId: subscriptions.stripeCustomerId }).from(subscriptions).orderBy(desc(subscriptions.updatedAt)).limit(1);
    return sub?.stripeCustomerId ?? null;
  });
  if (!customerId) throw new AppError("NOT_FOUND", "No Stripe customer on this workspace yet.");
  const day = new Date().toISOString().slice(0, 10);
  const session = await platformStripe().billingPortal.sessions.create(
    { customer: customerId, return_url: input.returnUrl },
    { idempotencyKey: `portal:${input.orgId}:${day}` },
  );
  return { url: session.url };
}

export async function getSubscription(input: { actorUserId: string; orgId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "billing.read");
    // Newest subscription wins when an org has more than one row (E-1).
    const [sub] = await tx.select().from(subscriptions).orderBy(desc(subscriptions.updatedAt)).limit(1);
    return sub ?? null;
  });
}

export class WebhookSignatureError extends Error {
  constructor() {
    super("Invalid webhook signature");
    this.name = "WebhookSignatureError";
  }
}

type Result = { status: "processed" | "duplicate" | "ignored"; type: string };

/**
 * Verifies, de-duplicates and applies a Stripe webhook. Signature and a
 * 5-minute timestamp tolerance come from Stripe's library; event ids are
 * stored, so a replayed event is acknowledged and ignored. Processing is also
 * idempotent on its own (upserts, unique ledger refs).
 */
export async function handleStripeWebhook(rawBody: string, signature: string | null, opts: { secret?: string; now?: number } = {}): Promise<Result> {
  const secret = opts.secret ?? process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !signature) throw new WebhookSignatureError();
  let event: Stripe.Event;
  try {
    event = Stripe.webhooks.constructEvent(rawBody, signature, secret, 300, undefined, opts.now);
  } catch {
    throw new WebhookSignatureError();
  }

  // Claim the event id first (atomic INSERT). Concurrent duplicates lose the
  // race here and never apply. If apply fails, release the claim so Stripe can retry.
  const claimed = await withGlobal(async (tx) => {
    const inserted = await tx
      .insert(webhookEvents)
      .values({ provider: "stripe", eventId: event.id, eventType: event.type })
      .onConflictDoNothing()
      .returning({ eventId: webhookEvents.eventId });
    return inserted.length > 0;
  });
  if (!claimed) return { status: "duplicate", type: event.type };

  try {
    const status = await apply(event);
    return { status, type: event.type };
  } catch (err) {
    await withGlobal((tx) => tx.execute(sql`DELETE FROM webhook_events WHERE provider = 'stripe' AND event_id = ${event.id}`));
    throw err;
  }
}

function tenantOf(meta: Stripe.Metadata | null | undefined): string | null {
  const t = meta?.tenantId;
  return t && isUuid(t) ? t : null;
}

async function apply(event: Stripe.Event): Promise<"processed" | "ignored"> {
  switch (event.type) {
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const sub = event.data.object;
      const tenantId = tenantOf(sub.metadata);
      if (!tenantId) return ignore(event, "no tenant metadata");
      return withTenant(tenantId, async (tx) => {
        if (!(await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, tenantId))).length) return ignore(event, "unknown tenant");
        const eventAt = typeof event.created === "number" ? new Date(event.created * 1000) : new Date();
        const [existing] = await tx.select({ lastEventAt: subscriptions.lastEventAt }).from(subscriptions).where(eq(subscriptions.stripeSubscriptionId, sub.id));
        if (existing?.lastEventAt && existing.lastEventAt > eventAt) return ignore(event, "older than the last applied event");
        const status = event.type === "customer.subscription.deleted" ? "canceled" : sub.status;
        const priceId = sub.items.data[0]?.price.id ?? null;
        const values = {
          stripeCustomerId: typeof sub.customer === "string" ? sub.customer : sub.customer.id,
          status,
          priceId,
          currentPeriodEnd: sub.items.data[0]?.current_period_end ? new Date(sub.items.data[0].current_period_end * 1000) : null,
          updatedAt: new Date(),
          lastEventAt: eventAt,
        };
        await tx
          .insert(subscriptions)
          .values({ tenantId, stripeSubscriptionId: sub.id, ...values })
          .onConflictDoUpdate({ target: [subscriptions.tenantId, subscriptions.stripeSubscriptionId], set: values });
        // The plan follows the subscription. Unknown prices and inactive statuses fall back to the base plan.
        const next = planForSubscription(status, priceId);
        await applyPlan(tx, tenantId, next.plan, { type: "system", id: "stripe" }, next.reason);
        await recordAudit(tx, { tenantId, actorType: "system", actorId: "stripe", action: `billing.${event.type}`, target: `subscription:${sub.id}`, tier: 0, outcome: "success", metadata: { status, plan: next.plan } });
        return "processed" as const;
      });
    }
    case "invoice.paid": {
      const inv = event.data.object;
      const tenantId = tenantOf(inv.parent?.subscription_details?.metadata ?? inv.metadata);
      if (!tenantId) return ignore(event, "no tenant metadata");
      return withTenant(tenantId, async (tx) => {
        if (!(await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, tenantId))).length) return ignore(event, "unknown tenant");
        await tx
          .insert(billingLedger)
          .values({ tenantId, entryType: "subscription_payment", amountMicros: inv.amount_paid * 10_000, period: periodOf(new Date(inv.created * 1000)), stripeRef: inv.id! })
          .onConflictDoNothing();
        await recordAudit(tx, { tenantId, actorType: "system", actorId: "stripe", action: "billing.invoice.paid", target: `stripe_invoice:${inv.id}`, tier: 0, outcome: "success", metadata: { amountPaidCents: inv.amount_paid } });
        return "processed" as const;
      });
    }
    default:
      return "ignored";
  }
}

function ignore(event: Stripe.Event, why: string): "ignored" {
  logger.warn({ eventId: event.id, type: event.type, why }, "stripe webhook ignored");
  return "ignored";
}
