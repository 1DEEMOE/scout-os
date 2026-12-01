import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { webhookEvents, withGlobalOutOfBand } from "@wos/db";

/**
 * Exactly-once claim for an outbound SMS.
 *
 * Uses the existing global `webhook_events` primary key (provider, event_id).
 * No new table: a proposed migration is not required, and nothing here is
 * applied to a real database. The event id is a hash, so a phone number in
 * the idempotency key is not stored.
 *
 * The claim commits on the side pool before the provider send. A second
 * caller with the same key loses the insert and must not send. The claim is
 * deleted only when the send throws, so a retry can try again. A committed
 * claim means a send was handed to the provider.
 */
export const SMS_CLAIM_PROVIDER = "wos_sms";

export function smsClaimEventId(tenantId: string, idempotencyKey: string): string {
  return createHash("sha256").update(`${tenantId}\n${idempotencyKey}`).digest("hex");
}

export async function claimSmsSend(tenantId: string, idempotencyKey: string): Promise<boolean> {
  const eventId = smsClaimEventId(tenantId, idempotencyKey);
  return withGlobalOutOfBand(async (tx) => {
    const rows = await tx
      .insert(webhookEvents)
      .values({ provider: SMS_CLAIM_PROVIDER, eventId, eventType: "sms.send" })
      .onConflictDoNothing()
      .returning({ eventId: webhookEvents.eventId });
    return rows.length > 0;
  });
}

export async function releaseSmsSend(tenantId: string, idempotencyKey: string): Promise<void> {
  const eventId = smsClaimEventId(tenantId, idempotencyKey);
  await withGlobalOutOfBand((tx) =>
    tx.delete(webhookEvents).where(and(eq(webhookEvents.provider, SMS_CLAIM_PROVIDER), eq(webhookEvents.eventId, eventId))),
  );
}
