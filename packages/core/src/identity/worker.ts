import { IdentityStoreError, type CandidateRow, type ClaimedWork, type IdentityStore } from "@wos/db";
import type { Handler, Outcome } from "../signals/gateway/processing";
import { associateOpportunity } from "./opportunity";
import { mayAssociate, resolveIdentity, RULE_VERSION, type Suppression } from "./resolver";

/**
 * Identity worker (Phase 4) on the Phase 3 durable lease queue. It reads candidates through the lease-gated store, resolves deterministically, and asks
 * the database to commit the decision atomically (the database re-reads the evidence under locks and consumes the lease in the same transaction).
 *   - It never invents a prospect, never creates an opportunity, and never touches consent or suppression.
 *   - Suppression is OBSERVED through an injected port and only recorded. If the port fails or is absent the observation is "unknown" (fail closed for follow-up).
 *   - Failures are classified, not blindly retried: a stale lease is NOT retried (another worker owns the event), changed evidence is retried a bounded
 *     number of times by the queue's attempt counter (the queue parks at its limit), and lock conflicts back off. Other database errors are retried with a
 *     stable code; nothing but the code leaves this function.
 */
export interface IdentityWorkerDeps {
  store: IdentityStore;
  /** Read-only suppression observation for the event's contact. Independent of identity; errors are treated as "unknown". */
  observeSuppression?: (work: Pick<ClaimedWork, "tenantId" | "eventId">) => Promise<Suppression>;
}
/** Returned by the handler after the database commit already completed the processing row (the queue must not finish it again). */
export const COMMITTED: Outcome = { kind: "committed" };

export function createIdentityHandler(deps: IdentityWorkerDeps): Handler {
  return async (work) => {
    try {
      const [facts, rows, opps] = await Promise.all([deps.store.eventFacts(work), deps.store.candidates(work), deps.store.opportunities(work)]);
      let suppression: Suppression = "unknown";
      if (deps.observeSuppression) { try { suppression = await deps.observeSuppression(work); } catch { suppression = "unknown"; } }
      const resolution = resolveIdentity(rows.map(toRel), { hasContactKey: facts.hasContactKey, authentic: facts.authentic, suppression });
      const assoc = associateOpportunity(resolution, opps.filter((o) => o.prospectId === resolution.selectedProspectId).map((o) => ({ id: o.opportunityId, stage: o.stage, vertical: o.vertical })));
      await deps.store.commit({
        work, ruleVersion: RULE_VERSION, outcome: resolution.outcome,
        selectedProspectId: mayAssociate(resolution) ? resolution.selectedProspectId : null, selectedKeyId: mayAssociate(resolution) ? resolution.selectedKeyId : null,
        candidateRefs: resolution.candidateRefs, ownership: resolution.ownership, conflictReason: resolution.conflictReason, suppression,
        reviewRequired: resolution.reviewRequired, opportunityRef: assoc.opportunityId, opportunityDisposition: assoc.disposition === "not_applicable" ? null : assoc.disposition,
      });
      return COMMITTED;
    } catch (e) {
      const code = e instanceof IdentityStoreError ? e.code : "database_error";
      if (code === "stale_lease") return { kind: "lease_lost" };                       // never retried with another token: someone else owns the event now
      if (code === "evidence_changed") return { kind: "retry", code: "evidence_changed", delaySeconds: 5 };
      if (code === "deadlock" || code === "serialization") return { kind: "retry", code, delaySeconds: 2 };
      return { kind: "retry", code: "identity_store_error", delaySeconds: 60 };
    }
  };
}
const toRel = (c: CandidateRow) => ({ keyId: c.keyId, prospectId: c.prospectId, basis: c.basis, intervalState: c.intervalState, endedReason: c.endedReason, rejected: c.rejected });
