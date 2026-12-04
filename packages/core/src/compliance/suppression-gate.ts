import { and, eq, like, sql } from "drizzle-orm";
import { memoryRecords, type Tx } from "@wos/db";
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
  } catch (e) {
    if (e instanceof SuppressedRecipient) throw e;
    throw new SuppressedRecipient("suppression_unreadable");
  }
}
