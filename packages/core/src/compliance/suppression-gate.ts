import { createHash } from "node:crypto";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { memoryRecords, suppressionList, webhookEvents, withGlobalOutOfBand, type Tx } from "@wos/db";
import { normalizePhone } from "../speed/sms";

/**
 * MANDATORY suppression gate (Phase 2). Not behind any feature flag: compliance receipts,
 * quiet hours, analytics and reporting are optional, a recorded opt-out is not.
 *
 * Fails CLOSED: an unparseable recipient, or any error reading the store, blocks the send.
 */
export class SuppressedRecipient extends Error {
  constructor(readonly reason: "opted_out" | "invalid_recipient" | "suppression_unreadable" | "no_consent") {
    super(`Communication blocked: ${reason}`);
    this.name = "SuppressedRecipient";
  }
}

export const STOP_SCOPE_PREFIX = "speed:stop:";

/** Serialises a STOP against an in-flight send for the same tenant + recipient (held until the tx ends). */
export async function lockRecipient(tx: Tx, tenantId: string, channelGroup: "phone" | "email", key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`recipient:${tenantId}:${channelGroup}:${key}`}, 0))`);
}

export interface SuppressionCheck { normalized: string; stateVersion: string }
const ver = (parts: unknown) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const foldEmail = (raw: string): string | null => {
  if (/[\r\n]/.test(raw)) return null;
  const a = ((raw.match(/<([^>]+)>/)?.[1]) ?? raw).trim().toLowerCase();
  return /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(a) ? a : null;
};

/**
 * Authoritative suppression decision for one recipient, under the per-recipient lock. Fails closed.
 * Returns the normalized recipient and a state version; throws SuppressedRecipient otherwise.
 */
export async function checkSuppression(tx: Tx, tenantId: string, channel: "sms" | "email", raw: string): Promise<SuppressionCheck> {
  const normalized = channel === "sms" ? normalizePhone(raw) : foldEmail(raw);
  if (!normalized) throw new SuppressedRecipient("invalid_recipient");
  try {
    await lockRecipient(tx, tenantId, channel === "sms" ? "phone" : "email", normalized);
    if (channel === "sms") {
      const rows = await tx.select({ scopeRef: memoryRecords.scopeRef }).from(memoryRecords)
        .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), like(memoryRecords.scopeRef, `${STOP_SCOPE_PREFIX}%`)));
      if (rows.some((r) => normalizePhone(r.scopeRef.slice(STOP_SCOPE_PREFIX.length)) === normalized)) throw new SuppressedRecipient("opted_out");
      if (await hasPendingStop(tenantId, normalized)) throw new SuppressedRecipient("opted_out");
    } else {
      const hit = await tx.select({ v: suppressionList.value }).from(suppressionList)
        .where(and(eq(suppressionList.tenantId, tenantId), eq(suppressionList.channel, "email"), inArray(suppressionList.value, [normalized])));
      if (hit.length) throw new SuppressedRecipient("opted_out");
    }
  } catch (e) {
    if (e instanceof SuppressedRecipient) throw e;
    throw new SuppressedRecipient("suppression_unreadable");
  }
  return { normalized, stateVersion: ver({ channel, suppressed: false }) };
}

export async function assertSmsNotSuppressed(tx: Tx, tenantId: string, to: string): Promise<void> {
  await checkSuppression(tx, tenantId, "sms", to);
}

/** Stored SMS opt-in on record for this number (legacy store; dual-read with the ledger once adopted). */
export async function smsConsentOnRecord(tx: Tx, tenantId: string, phone: string): Promise<boolean> {
  const rows = await tx.select({ scopeRef: memoryRecords.scopeRef }).from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), like(memoryRecords.scopeRef, "speed:consent:%")));
  return rows.some((r) => normalizePhone(r.scopeRef.slice("speed:consent:".length)) === phone);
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
