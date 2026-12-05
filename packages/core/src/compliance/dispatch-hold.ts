import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { webhookEvents, withGlobalOutOfBand } from "@wos/db";

/**
 * DISPATCH HOLD: the recovery gate for an opt-out that could not be proven durable.
 *
 * Verified fact: the pending-STOP marker lives in the SAME PostgreSQL as the suppression table (same pool, same server), so a
 * database outage defeats both writes. The hold therefore has two layers:
 *   1. PROCESS-LOCAL latch, set synchronously, before any I/O, whenever a STOP could not be proven durable. It cannot be written
 *      through a dead database, so it is the only layer that works during the outage itself.
 *   2. DATABASE hold row (provider `wos_dispatch_hold`), persisted as soon as the database is reachable again, so OTHER
 *      application instances (which never saw the failure) are blocked too. Every dispatch consults it.
 * Neither layer clears itself: database recovery does NOT imply trustworthy suppression state. A hold is released only by an
 * explicit reconciliation attestation (`releaseDispatchHold`).
 *
 * LIMITATION (documented, not solvable without independent infrastructure): if the process that observed an outage dies before the
 * database returns, the latch dies with it and no other instance can know. Mitigations: (a) write-ahead pending-STOP marker
 * before the main write (covers process death with the database alive), (b) the provider retry configuration (`#rc=3&rp=all`
 * and a fallback URL) so the STOP is redelivered, (c) the provider message log reconciliation gate before re-enabling sends
 * after any unplanned outage. Item (c) is an operator procedure, not code.
 */
export const DISPATCH_HOLD_PROVIDER = "wos_dispatch_hold";
export const GLOBAL_HOLD = "*";

const local = new Map<string, string>();
const persisted = new Set<string>();

const holdId = (scope: string) => createHash("sha256").update(`hold\n${scope}`).digest("hex");

/** Synchronous, no I/O: usable while the database is down. `scope` is a tenant id or GLOBAL_HOLD. */
export function engageDispatchHold(scope: string, reason: string): void {
  local.set(scope, reason.slice(0, 40));
  persisted.delete(scope);
}

export function localHoldReason(tenantId: string): string | undefined {
  return local.get(tenantId) ?? local.get(GLOBAL_HOLD);
}

async function persist(scope: string): Promise<void> {
  const reason = local.get(scope) ?? "unreconciled";
  await withGlobalOutOfBand((tx) => tx.insert(webhookEvents).values({ provider: DISPATCH_HOLD_PROVIDER, eventId: holdId(scope), eventType: `hold.${reason}` }).onConflictDoNothing());
  persisted.add(scope);
}

/** Returns the reason a dispatch for this tenant is held, or null. Throws if the hold state cannot be read (callers fail closed). */
export async function dispatchHeld(tenantId: string): Promise<string | null> {
  for (const scope of [tenantId, GLOBAL_HOLD]) {
    if (local.has(scope)) {
      if (!persisted.has(scope)) await persist(scope).catch(() => undefined); // other instances learn of it once the database is back
      return `local:${local.get(scope)}`;
    }
  }
  const rows = await withGlobalOutOfBand((tx) =>
    tx.select({ t: webhookEvents.eventType, id: webhookEvents.eventId }).from(webhookEvents).where(eq(webhookEvents.provider, DISPATCH_HOLD_PROVIDER)));
  const mine = new Set([holdId(tenantId), holdId(GLOBAL_HOLD)]);
  const hit = rows.find((r) => mine.has(r.id));
  return hit ? `db:${hit.t}` : null;
}

/**
 * Explicit reconciliation gate. The caller attests that the provider message log for the outage window was compared with the
 * suppression records and every STOP was recovered. Nothing else releases a hold (recovery of the database alone does not).
 */
export async function releaseDispatchHold(scope: string, attestation: { reconciledBy: string; providerLogReviewedThrough: Date; note: string }, via: "attested" | "verified_run" = "attested"): Promise<void> {
  // Production setting: a caller-supplied note/timestamp must not prove reconciliation. Only releaseDispatchHoldVerified (database-recorded run) passes "verified_run".
  if (via === "attested" && process.env.WOS_REQUIRE_VERIFIED_HOLD_RELEASE === "on") throw new Error("hold_release_requires_verified_reconciliation");
  if (!attestation.reconciledBy || attestation.note.trim().length < 10 || Number.isNaN(attestation.providerLogReviewedThrough.getTime())) throw new Error("hold_release_requires_reconciliation_attestation");
  await withGlobalOutOfBand((tx) => tx.delete(webhookEvents).where(and(eq(webhookEvents.provider, DISPATCH_HOLD_PROVIDER), eq(webhookEvents.eventId, holdId(scope)))));
  local.delete(scope);
  persisted.delete(scope);
}

/** @internal test seam: simulates a different application instance (no local latch). */
export function __forgetLocalHoldsForTests(): void { local.clear(); persisted.clear(); }
