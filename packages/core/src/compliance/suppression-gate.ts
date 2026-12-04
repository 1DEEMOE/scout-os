import { createHash } from "node:crypto";
import { and, eq, like, sql } from "drizzle-orm";
import { memoryRecords, webhookEvents, withGlobalOutOfBand, type Tx } from "@wos/db";
import { normalizePhone } from "../speed/sms";

/**
 * MANDATORY suppression gate (Phase 2). Not behind any feature flag: compliance receipts,
 * quiet hours, analytics and reporting are optional, a recorded opt-out is not.
 *
 * Fails CLOSED: an unparseable recipient, or any error reading the store, blocks the send.
 */
export class SuppressedRecipient extends Error {
  constructor(readonly reason: "opted_out" | "invalid_recipient" | "suppression_unreadable") {
    super(`Communication blocked: ${reason}`);
    this.name = "SuppressedRecipient";
  }
}

export const STOP_SCOPE_PREFIX = "speed:stop:";

/** Serialises a STOP against an in-flight send for the same tenant + recipient (held until the tx ends). */
export async function lockRecipient(tx: Tx, tenantId: string, channelGroup: "phone" | "email", key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`recipient:${tenantId}:${channelGroup}:${key}`}, 0))`);
}

export async function assertSmsNotSuppressed(tx: Tx, tenantId: string, to: string): Promise<void> {
  const phone = normalizePhone(to);
  if (!phone) throw new SuppressedRecipient("invalid_recipient");
  try {
    await lockRecipient(tx, tenantId, "phone", phone);
    const rows = await tx.select({ scopeRef: memoryRecords.scopeRef }).from(memoryRecords)
      .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), like(memoryRecords.scopeRef, `${STOP_SCOPE_PREFIX}%`)));
    if (rows.some((r) => normalizePhone(r.scopeRef.slice(STOP_SCOPE_PREFIX.length)) === phone)) throw new SuppressedRecipient("opted_out");
    if (await hasPendingStop(tenantId, phone)) throw new SuppressedRecipient("opted_out");
  } catch (e) {
    if (e instanceof SuppressedRecipient) throw e;
    throw new SuppressedRecipient("suppression_unreadable");
  }
}

/**
 * Pending-STOP marker. If the durable tenant write of a STOP fails, this marker is written on the
 * separate global side pool so sends to that recipient stay blocked until the STOP is reconciled.
 * The event id is a hash, so the phone number is not stored.
 */
export const PENDING_STOP_PROVIDER = "wos_sms_stop_pending";
export const pendingStopId = (tenantId: string, phone: string) => createHash("sha256").update(`${tenantId}\n${phone}`).digest("hex");

export async function markPendingStop(tenantId: string, phone: string): Promise<void> {
  await withGlobalOutOfBand((tx) => tx.insert(webhookEvents).values({ provider: PENDING_STOP_PROVIDER, eventId: pendingStopId(tenantId, phone), eventType: "sms.stop.pending" }).onConflictDoNothing());
}
export async function clearPendingStop(tenantId: string, phone: string): Promise<void> {
  await withGlobalOutOfBand((tx) => tx.delete(webhookEvents).where(and(eq(webhookEvents.provider, PENDING_STOP_PROVIDER), eq(webhookEvents.eventId, pendingStopId(tenantId, phone)))));
}
export async function hasPendingStop(tenantId: string, phone: string): Promise<boolean> {
  const rows = await withGlobalOutOfBand((tx) => tx.select({ e: webhookEvents.eventId }).from(webhookEvents).where(and(eq(webhookEvents.provider, PENDING_STOP_PROVIDER), eq(webhookEvents.eventId, pendingStopId(tenantId, phone)))));
  return rows.length > 0;
}
