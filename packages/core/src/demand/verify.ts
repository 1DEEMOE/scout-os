import { ACQUISITION_STAGES, type AcquisitionStage, type DemandRecord, type LifecycleState } from "./types";

/**
 * Opportunity lifecycle: five independent dimensions and a sticky suppression flag, with deterministic transitions.
 * Review of the proposed 17-state machine: those states mixed demand verification, availability, business fit, permission and sales progress
 * in one field, which makes illegal combinations representable (for example "Booked" and "Expired"). Separate dimensions cannot contradict
 * each other, and "actionable" is computed from them rather than stored.
 */
export const initialState = (): LifecycleState => ({
  verification: "unverified", availability: "open", compatibility: "unknown", communication: "unknown", acquisition: "none", declined: false, suppressed: false,
});

export interface VerificationChecks {
  sourceLegitimate: boolean; evidenceAuthentic: boolean; stillActive: boolean; serviceRelevant: boolean; geographyCompatible: boolean;
  publicationRecentEnough: boolean; notDuplicate: boolean; notFulfilled: boolean; notExpired: boolean; notSuppressed: boolean; sourcePermitsUse: boolean;
}
export const CHECK_NAMES = ["sourceLegitimate", "evidenceAuthentic", "stillActive", "serviceRelevant", "geographyCompatible", "publicationRecentEnough", "notDuplicate", "notFulfilled", "notExpired", "notSuppressed", "sourcePermitsUse"] as const;

export type LifecycleEvent =
  | { type: "begin_verification" }
  | { type: "verify"; checks: VerificationChecks }
  | { type: "reject_evidence"; reason: string }
  | { type: "expire" }
  | { type: "withdraw" }
  | { type: "fulfill" }
  | { type: "invalidate"; reason: string }
  | { type: "correct"; reinstated?: boolean; newExpiresAt?: string | null }
  | { type: "set_compatibility"; value: "compatible" | "incompatible" }
  | { type: "grant_communication" }
  | { type: "revoke_communication" }
  | { type: "suppress" }
  | { type: "advance"; to: Exclude<AcquisitionStage, "none"> }
  | { type: "decline" };

export type Transition = { ok: true; state: LifecycleState } | { ok: false; error: string };
const fail = (error: string): Transition => ({ ok: false, error });

/** Worked on by the owner: verified, open, compatible, not suppressed, not declined. */
export const isActionable = (s: LifecycleState): boolean => s.verification === "verified" && s.availability === "open" && s.compatibility === "compatible" && !s.suppressed && !s.declined;
/** Contact or participation additionally needs an explicit permission. */
export const canContact = (s: LifecycleState): boolean => isActionable(s) && s.communication === "permitted";

export function transition(s: LifecycleState, ev: LifecycleEvent, ctx: { now: string; expiresAt?: string | null } = { now: new Date().toISOString() }): Transition {
  const next: LifecycleState = { ...s };
  const terminal = s.availability !== "open";
  switch (ev.type) {
    case "begin_verification":
      if (s.verification !== "unverified") return fail("verification can only begin from unverified");
      next.verification = "pending"; return { ok: true, state: next };
    case "verify": {
      if (s.verification !== "pending") return fail("verify requires a pending verification");
      const failed = CHECK_NAMES.filter((k) => ev.checks[k] !== true);
      if (failed.length === 0) { next.verification = "verified"; return { ok: true, state: next }; }
      next.verification = "rejected"; return { ok: true, state: next };
    }
    case "reject_evidence":
      if (s.verification === "verified") return fail("verified evidence is invalidated, not rejected");
      if (s.verification === "rejected") return fail("already rejected");
      next.verification = "rejected"; return { ok: true, state: next };
    case "expire": {
      if (s.availability !== "open") return fail(`cannot expire a ${s.availability} opportunity`);
      if (!ctx.expiresAt) return fail("an opportunity without an expiry date cannot expire");
      if (Date.parse(ctx.expiresAt) > Date.parse(ctx.now)) return fail("expiry date has not passed");
      next.availability = "expired"; return { ok: true, state: next };
    }
    case "withdraw":
      if (s.availability !== "open") return fail(`cannot withdraw a ${s.availability} opportunity`);
      next.availability = "withdrawn"; return { ok: true, state: next };
    case "fulfill":
      if (s.availability !== "open") return fail(`cannot fulfill a ${s.availability} opportunity`);
      next.availability = "fulfilled"; return { ok: true, state: next };
    case "invalidate":
      if (s.availability === "invalidated") return fail("already invalidated");
      next.availability = "invalidated"; next.verification = "rejected"; next.communication = "not_permitted"; return { ok: true, state: next };
    case "correct": {
      // A source correction replaces facts: verification, fit and permission are re-evaluated. A dead record is reopened only with explicit grounds.
      if (s.availability === "invalidated") return fail("an invalidated record cannot be corrected; it must be re-ingested as a new record");
      if (s.availability === "withdrawn") { if (!ev.reinstated) return fail("a withdrawn record needs an explicit source reinstatement"); next.availability = "open"; }
      if (s.availability === "expired") {
        if (!ev.newExpiresAt || Date.parse(ev.newExpiresAt) <= Date.parse(ctx.now)) return fail("an expired record needs a new expiry date in the future");
        next.availability = "open";
      }
      if (s.availability === "fulfilled") return fail("a fulfilled opportunity cannot be corrected");
      next.verification = "pending"; next.compatibility = "unknown"; next.communication = s.suppressed ? "not_permitted" : "unknown";
      return { ok: true, state: next };
    }
    case "set_compatibility":
      if (terminal) return fail("compatibility cannot change on a closed opportunity");
      next.compatibility = ev.value; return { ok: true, state: next };
    case "grant_communication":
      if (s.suppressed) return fail("a suppressed record can never be granted communication");
      if (!isActionable(s)) return fail("communication can be granted only on an actionable opportunity");
      next.communication = "permitted"; return { ok: true, state: next };
    case "revoke_communication":
      next.communication = "not_permitted"; return { ok: true, state: next };
    case "suppress":
      next.suppressed = true; next.communication = "not_permitted"; return { ok: true, state: next }; // idempotent and sticky
    case "decline":
      if (s.acquisition === "booked" || s.acquisition === "completed") return fail("a booked or completed opportunity cannot be declined");
      if (s.declined) return fail("already declined");
      next.declined = true; return { ok: true, state: next };
    case "advance": {
      const from = ACQUISITION_STAGES.indexOf(s.acquisition), to = ACQUISITION_STAGES.indexOf(ev.to);
      if (to !== from + 1) return fail(`acquisition moves one stage at a time (${s.acquisition} -> ${ev.to} is not allowed)`);
      if (s.suppressed) return fail("a suppressed record cannot advance");
      if (s.declined) return fail("a declined record cannot advance");
      if (ev.to === "completed") { if (s.availability !== "open" && s.availability !== "fulfilled") return fail("a closed opportunity cannot be completed"); return { ok: true, state: { ...next, acquisition: ev.to } }; }
      if (s.availability !== "open") return fail(`a ${s.availability} opportunity cannot advance`);
      if (ev.to === "reviewed" || ev.to === "accepted") { if (!isActionable(s)) return fail("only an actionable opportunity can be reviewed or accepted"); }
      else if (s.verification !== "verified") return fail("quoting and booking need verified demand");
      next.acquisition = ev.to; return { ok: true, state: next };
    }
  }
}

/** Evaluate the deterministic expiry rule for a record at a given time. Returns the next state (unchanged if nothing is due). */
export function sweepExpiry(r: Pick<DemandRecord, "state" | "expiresAt">, now: string): LifecycleState {
  if (r.state.availability === "open" && r.expiresAt && Date.parse(r.expiresAt) <= Date.parse(now)) {
    const t = transition(r.state, { type: "expire" }, { now, expiresAt: r.expiresAt });
    if (t.ok) return t.state;
  }
  return r.state;
}

/** Build the verification checks from facts the system can establish deterministically. */
export function deriveChecks(input: { sourceKnown: boolean; sourceUsable: boolean; evidenceUrlPresentOrNotRequired: boolean; open: boolean; serviceMatches: boolean; withinArea: boolean; publishedWithinFreshness: boolean; duplicateOf: string | null; expired: boolean; suppressed: boolean }): VerificationChecks {
  return {
    sourceLegitimate: input.sourceKnown, evidenceAuthentic: input.evidenceUrlPresentOrNotRequired, stillActive: input.open, serviceRelevant: input.serviceMatches,
    geographyCompatible: input.withinArea, publicationRecentEnough: input.publishedWithinFreshness, notDuplicate: input.duplicateOf === null, notFulfilled: input.open,
    notExpired: !input.expired, notSuppressed: !input.suppressed, sourcePermitsUse: input.sourceUsable,
  };
}
