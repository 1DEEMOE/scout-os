/**
 * Deterministic customer-identity resolution (Phase 4). PURE: no clock, no randomness, no I/O. The same candidates and event facts always give
 * the same Resolution, regardless of candidate order.
 *
 * What it will and will not do:
 *   - A contact-key match is a CANDIDATE. Only a relationship whose basis is verified (contact_confirmation, staff_confirmed) can support a
 *     verified identity, and only for an AUTHENTIC provider event. An unverified form, or a candidate-only relationship, never does.
 *   - Zero current candidates is `unmatched`: nothing is invented. Two or more distinct subjects is never resolved by picking one.
 *   - Only relationships that were CURRENT at the event's occurrence time count. An ended relationship is history, never carried forward to a
 *     later holder (reassigned numbers), and a relationship that began after the event cannot explain it.
 *   - Suppression is independent: it is recorded next to the outcome, never changes it, and an unmatched contact is still suppressible.
 *   - Provider authentication proves the message came from the provider, not who the person is; AI output is not an input here at all.
 * The database re-checks every association independently under locks (identity_resolve_commit); this module only proposes.
 */
export const RULE_VERSION = "identity.rules.v1";
export const VERIFIED_BASES = ["contact_confirmation", "staff_confirmed"] as const;
export type Basis = "observed" | "crm_import" | "contact_confirmation" | "staff_confirmed";
export type IntervalState = "current" | "ended" | "not_yet";
export type IdentityOutcome = "verified_match" | "candidate_match" | "ambiguous_match" | "conflicting_match" | "unmatched" | "invalid_contact";
export type Suppression = "none" | "suppressed" | "unknown";
export type ConflictReason =
  | "multiple_subjects" | "conflicting_verified" | "ownership_ended" | "reassigned_number" | "not_yet_valid" | "staff_rejected_only"
  | "relationship_not_verified" | "event_unverified" | "no_contact_key";

export interface CandidateRel { keyId: string; prospectId: string; basis: Basis; intervalState: IntervalState; endedReason: string | null; rejected: boolean }
export interface EventFacts { hasContactKey: boolean; authentic: boolean; suppression: Suppression }
export interface Resolution {
  outcome: IdentityOutcome;
  selectedProspectId: string | null; selectedKeyId: string | null;
  /** observed: nothing matched; inferred: candidate-level; verified: system-verified relationship. */
  evidenceClass: "observed" | "inferred" | "verified";
  conflictReason: ConflictReason | null;
  reviewRequired: boolean;
  suppression: Suppression;
  /** Named labels for display/reporting: the identity outcome plus the independent overlays. */
  labels: string[];
  candidateRefs: Array<{ prospect_id: string; key_id: string; basis: Basis; state: IntervalState; rejected: boolean }>;
  ownership: Array<{ key_id: string; state: IntervalState; ended_reason: string | null }>;
}

const isVerified = (b: Basis): boolean => (VERIFIED_BASES as readonly string[]).includes(b);
const byKey = (a: CandidateRel, b: CandidateRel): number => (a.prospectId < b.prospectId ? -1 : a.prospectId > b.prospectId ? 1 : a.keyId < b.keyId ? -1 : a.keyId > b.keyId ? 1 : 0);

export function resolveIdentity(candidates: readonly CandidateRel[], facts: EventFacts): Resolution {
  const sorted = [...candidates].sort(byKey);
  const base = {
    suppression: facts.suppression,
    candidateRefs: sorted.slice(0, 20).map((c) => ({ prospect_id: c.prospectId, key_id: c.keyId, basis: c.basis, state: c.intervalState, rejected: c.rejected })),
    ownership: sorted.slice(0, 20).map((c) => ({ key_id: c.keyId, state: c.intervalState, ended_reason: c.endedReason })),
  };
  const done = (r: Omit<Resolution, "labels" | "suppression" | "candidateRefs" | "ownership">): Resolution => ({
    ...base, ...r,
    labels: [r.outcome, ...(facts.suppression === "suppressed" ? ["suppressed_contact"] : []), ...(r.reviewRequired ? ["requires_human_review"] : [])],
  });
  if (!facts.hasContactKey) return done({ outcome: "invalid_contact", selectedProspectId: null, selectedKeyId: null, evidenceClass: "observed", conflictReason: "no_contact_key", reviewRequired: false });

  const live = sorted.filter((c) => c.intervalState === "current" && !c.rejected);
  const subjects = [...new Set(live.map((c) => c.prospectId))];
  if (subjects.length === 0) {
    const reason: ConflictReason | null =
      sorted.some((c) => c.rejected && c.intervalState === "current") ? "staff_rejected_only"
      : sorted.some((c) => c.intervalState === "ended" && c.endedReason === "reassigned") ? "reassigned_number"
      : sorted.some((c) => c.intervalState === "ended") ? "ownership_ended"
      : sorted.some((c) => c.intervalState === "not_yet") ? "not_yet_valid" : null;
    return done({ outcome: "unmatched", selectedProspectId: null, selectedKeyId: null, evidenceClass: "observed", conflictReason: reason, reviewRequired: false });
  }
  if (subjects.length > 1) {
    const verifiedSubjects = new Set(live.filter((c) => isVerified(c.basis)).map((c) => c.prospectId));
    const conflicting = verifiedSubjects.size > 1;
    return done({ outcome: conflicting ? "conflicting_match" : "ambiguous_match", selectedProspectId: null, selectedKeyId: null, evidenceClass: "inferred",
                  conflictReason: conflicting ? "conflicting_verified" : "multiple_subjects", reviewRequired: true });
  }
  // exactly one current subject: it may still hold several relationships (e.g. superseded then strengthened); the strongest current one counts
  const best = [...live].sort((a, b) => Number(isVerified(b.basis)) - Number(isVerified(a.basis)) || byKey(a, b))[0]!;
  if (!isVerified(best.basis)) return done({ outcome: "candidate_match", selectedProspectId: null, selectedKeyId: null, evidenceClass: "inferred", conflictReason: "relationship_not_verified", reviewRequired: false });
  if (!facts.authentic) return done({ outcome: "candidate_match", selectedProspectId: null, selectedKeyId: null, evidenceClass: "inferred", conflictReason: "event_unverified", reviewRequired: false });
  return done({ outcome: "verified_match", selectedProspectId: best.prospectId, selectedKeyId: best.keyId, evidenceClass: "verified", conflictReason: null, reviewRequired: false });
}

/** True when the resolution justifies writing an association (the database re-checks this independently). */
export const mayAssociate = (r: Resolution): boolean => r.outcome === "verified_match" && r.selectedProspectId !== null && r.selectedKeyId !== null;
