import { createHash } from "node:crypto";
import type { ReconcilerStore } from "@wos/db";
import { engageDispatchHold, GLOBAL_HOLD, releaseDispatchHold } from "../../compliance/dispatch-hold";
import { isStopKeyword } from "../../speed/sms";
import { endpointHmacs } from "./twilio-sms";
import { normalizePhone } from "../verification/normalize";
import type { Keyring } from "../verification/contact-key";

/**
 * STOP / dispatch reconciliation (Phase 2 limitation: total database outage plus loss of the only process that received a STOP).
 * Recovery contract: while a hold is engaged nothing is sent. It is released only when the DATABASE holds a COMPLETE reconciliation run recorded by
 * the restricted reconciler principal that covers the outage window and finished after it. A caller's note or timestamp proves nothing.
 *
 * Trust boundaries (honest): the database enforces who can record a run, that the window is not in the future, that counts are consistent, DB-stamped
 * time, and append-only history. It cannot know whether the provider listing was complete or whether the reconciler told the truth: the run records the
 * session user and a listing digest so a false run is attributable and checkable against the provider's own log.
 * Both pools may share one PostgreSQL server: this does NOT remove the outage dependency. It makes recovery provable after the database is back.
 * Mocked provider port only; no provider is contacted here. Uncertain provider deliveries are never retried automatically.
 */
export interface InboundItem { providerRef: string; from: string; to: string; body: string; sentAt: Date }
export interface ProviderListingPort {
  /** Pages of inbound messages to the account in [since, until). `complete` must be false if the provider could not guarantee the listing. */
  listInbound(q: { accountRef: string; since: Date; until: Date; cursor: string | null }): Promise<{ items: InboundItem[]; nextCursor: string | null; complete: boolean }>;
  lookupOutbound(deliveryRef: string): Promise<{ state: "accepted" | "not_accepted" | "unknown"; providerRef: string | null }>;
}
export interface SuppressionPort { hasStop(tenantId: string, phoneE164: string): Promise<boolean>; recordStop(tenantId: string, phoneE164: string, at: Date): Promise<void> }
export interface ReconcileDeps { reconciler: ReconcilerStore; provider: ProviderListingPort; suppression: SuppressionPort; endpointRing: Keyring }
export type ReconcileResult = { status: "recorded"; runId: string; complete: boolean; counts: { listed: number; matched: number; recovered: number; uncertain: number } } | { status: "incomplete_listing" | "failed" };

const MAX_PAGES = 200;
export async function reconcileInboundSms(deps: ReconcileDeps, i: { tenantId: string; accountRef: string; sourceRef: string; since: Date; until: Date }): Promise<ReconcileResult> {
  const { reconciler, provider, suppression, endpointRing } = deps;
  let listed = 0, matched = 0, recovered = 0, uncertain = 0;
  const digest = createHash("sha256");
  let cursor: string | null = null, lastCursor = "";
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await provider.listInbound({ accountRef: i.accountRef, since: i.since, until: i.until, cursor });
      if (!r.complete) return { status: "incomplete_listing" };
      for (const m of r.items) {
        if (m.sentAt < i.since || m.sentAt >= i.until) { uncertain++; listed++; continue; }
        listed++; digest.update(`${m.providerRef}\n`);
        let to;
        try { to = normalizePhone(m.to); } catch { uncertain++; continue; }
        // Historical ownership: who owned the destination WHEN it was sent, never who owns it now.
        const owner = await reconciler.resolveEndpoint("twilio", i.accountRef, endpointHmacs(endpointRing, i.accountRef, to.value), m.sentAt);
        if (owner.verdict !== "ok") { uncertain++; continue; }
        if (owner.tenantId !== i.tenantId) { matched++; continue; } // another tenant's message: not ours to act on, nothing attributed
        if (!isStopKeyword(m.body)) { matched++; continue; }       // not an opt-out: no suppression action (non-STOP recovery is not performed here)
        let from;
        try { from = normalizePhone(m.from); } catch { uncertain++; continue; }
        if (await suppression.hasStop(i.tenantId, from.value)) matched++;
        else { await suppression.recordStop(i.tenantId, from.value, m.sentAt); recovered++; }
      }
      lastCursor = r.nextCursor ?? lastCursor;
      if (!r.nextCursor) break;
      cursor = r.nextCursor;
      if (page === MAX_PAGES - 1) return { status: "incomplete_listing" };
    }
    const runId = await reconciler.record({ tenantId: i.tenantId, sourceSystem: "twilio_sms", sourceRef: i.sourceRef, windowStart: i.since, windowEnd: i.until, listed, matched, recovered, uncertain, listingDigest: digest.digest("hex"), cursor: lastCursor || "none" });
    return { status: "recorded", runId, complete: uncertain === 0, counts: { listed, matched, recovered, uncertain } };
  } catch {
    return { status: "failed" };
  }
}

/** Resolve uncertain outbound deliveries from provider evidence. Records the provider's answer; never re-sends. */
export async function resolveUncertainDeliveries(deps: Pick<ReconcileDeps, "reconciler" | "provider">, runId: string, refs: readonly string[]): Promise<{ decided: number; unresolved: number }> {
  let decided = 0, unresolved = 0;
  for (const ref of refs) {
    const r = await deps.provider.lookupOutbound(ref);
    if (r.state === "accepted" && r.providerRef) { await deps.reconciler.decide(runId, ref, "accepted_by_provider", r.providerRef); decided++; }
    else if (r.state === "not_accepted") { await deps.reconciler.decide(runId, ref, "not_accepted_by_provider", null); decided++; }
    else { await deps.reconciler.decide(runId, ref, "unresolved", null); unresolved++; }
  }
  return { decided, unresolved };
}

/** Release a hold only on database-recorded reconciliation coverage. Anything else leaves the hold in place. */
export async function releaseDispatchHoldVerified(reconciler: ReconcilerStore | null, scope: string, w: { since: Date; until: Date }): Promise<{ released: boolean; reason?: string }> {
  if (!reconciler) return { released: false, reason: "reconciliation_store_unavailable" };
  if (!(w.since < w.until) || w.until.getTime() > Date.now()) return { released: false, reason: "invalid_window" };
  try {
    const ok = scope === GLOBAL_HOLD ? (await reconciler.uncoveredTenants(w.since, w.until)) === 0 : await reconciler.covers(scope, "twilio_sms", w.since, w.until);
    if (!ok) return { released: false, reason: "reconciliation_not_covering_window" };
    await releaseDispatchHold(scope, { reconciledBy: "db_verified_reconciliation_run", providerLogReviewedThrough: w.until, note: "released on a complete database-recorded reconciliation run" }, "verified_run");
    return { released: true };
  } catch { return { released: false, reason: "release_failed" }; }
}
export { engageDispatchHold };
