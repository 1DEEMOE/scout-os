import type { FailureClass } from "./provider-failure";
import { createHash } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { webhookEvents, withGlobalOutOfBand } from "@wos/db";

/**
 * Dispatch lifecycle, recorded APPEND-ONLY on the existing global webhook_events table (insert/select/delete
 * grants only; no new table, nothing applied to a real database). One row per state: event_id = <attempt>:<state>.
 * Rows are written on the side pool, so they survive rollback of the caller's transaction. That is what makes
 * "provider accepted, then our database transaction failed" detectable.
 *
 *   pending -> authorized -> dispatching -> provider_accepted -> confirmed
 *                  |             |-> failed (definitive provider refusal; retry allowed)
 *                  |-> blocked   |-> uncertain (timeout / unknown acceptance; NEVER blindly retried)
 *
 * "dispatching" with no later row is treated as UNCERTAIN (process died or connection was lost mid-send).
 * Exactly-once external delivery is NOT claimed: the residual window is documented in the Phase 2 plan.
 */
export type DispatchState = "pending" | "authorized" | "dispatching" | "provider_accepted" | "confirmed" | "failed" | "blocked" | "uncertain";
export const DISPATCH_PROVIDER = "wos_dispatch";

export const TRANSITIONS: Record<DispatchState, readonly DispatchState[]> = {
  pending: ["authorized", "blocked"],
  authorized: ["dispatching", "blocked"],
  dispatching: ["provider_accepted", "failed", "uncertain"],
  provider_accepted: ["confirmed", "uncertain"],
  confirmed: [], failed: [], blocked: [], uncertain: ["confirmed", "failed"], // reconciliation may resolve uncertain
};
const BLOCKS_RETRY: ReadonlySet<DispatchState> = new Set(["dispatching", "provider_accepted", "confirmed", "uncertain"]);

export const attemptKey = (tenantId: string, channel: string, idempotencyKey: string) => createHash("sha256").update(`dispatch\n${tenantId}\n${channel}\n${idempotencyKey}`).digest("hex");

export class DuplicateDispatch extends Error { constructor(readonly state: DispatchState) { super(`Duplicate dispatch blocked (existing state: ${state})`); this.name = "DuplicateDispatch"; } }
export class DispatchUncertain extends Error { constructor(readonly reason: string) { super(`Delivery uncertain: ${reason}. Not retried automatically.`); this.name = "DispatchUncertain"; } }
export class DispatchFailed extends Error { constructor(readonly reason: string, readonly classification?: FailureClass) { super(`Provider refused: ${reason}`); this.name = "DispatchFailed"; } }

async function put(key: string, state: DispatchState): Promise<boolean> {
  const rows = await withGlobalOutOfBand((tx) => tx.insert(webhookEvents).values({ provider: DISPATCH_PROVIDER, eventId: `${key}:${state}`, eventType: `dispatch.${state}` }).onConflictDoNothing().returning({ e: webhookEvents.eventId }));
  return rows.length > 0;
}
async function del(key: string, state: DispatchState): Promise<void> {
  await withGlobalOutOfBand((tx) => tx.delete(webhookEvents).where(and(eq(webhookEvents.provider, DISPATCH_PROVIDER), eq(webhookEvents.eventId, `${key}:${state}`))));
}
export async function statesOf(key: string): Promise<Set<DispatchState>> {
  const rows = await withGlobalOutOfBand((tx) => tx.select({ e: webhookEvents.eventId }).from(webhookEvents).where(and(eq(webhookEvents.provider, DISPATCH_PROVIDER), like(webhookEvents.eventId, `${key}:%`))));
  return new Set(rows.map((r) => r.e.slice(key.length + 1) as DispatchState));
}
/** Effective state of an attempt. A dispatching row with nothing after it is UNCERTAIN, not in-flight forever. */
export function effective(states: Set<DispatchState>): DispatchState {
  for (const s of ["confirmed", "failed", "uncertain", "provider_accepted", "blocked"] as const) if (states.has(s)) return s;
  if (states.has("dispatching")) return "uncertain";
  return states.has("authorized") ? "authorized" : "pending";
}
export async function effectiveState(key: string): Promise<DispatchState> { return effective(await statesOf(key)); }

export async function recordBlocked(key: string): Promise<void> { await put(key, "blocked"); }

/** Claims the attempt. Only one caller wins; any existing in-flight/accepted/uncertain attempt blocks a second send. */
export async function beginDispatch(key: string): Promise<void> {
  const existing = await statesOf(key);
  const eff = effective(existing);
  if (BLOCKS_RETRY.has(eff) || [...existing].some((s) => BLOCKS_RETRY.has(s))) throw new DuplicateDispatch(eff);
  if (existing.has("failed")) await del(key, "failed"); // a deliberate retry after a definitive refusal
  await put(key, "authorized");
  if (!(await put(key, "dispatching"))) throw new DuplicateDispatch("dispatching");
}
export async function markAccepted(key: string): Promise<void> { await put(key, "provider_accepted"); }
export async function markUncertain(key: string): Promise<void> { await put(key, "uncertain"); }
/** Definitive refusal: record it and release the claim so a deliberate retry is possible. */
export async function markFailed(key: string): Promise<void> { await put(key, "failed"); await del(key, "dispatching"); await del(key, "authorized"); }
/** Called by delivery-status reconciliation (not by the send path): provider confirmed delivery. */
export async function markConfirmed(key: string): Promise<void> { await put(key, "confirmed"); }
