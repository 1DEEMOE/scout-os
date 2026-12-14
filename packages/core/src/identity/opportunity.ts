import { mayAssociate, type Resolution } from "./resolver";

/**
 * Opportunity association (Phase 4): which EXISTING opportunity a verified identity's activity belongs to. It never creates an opportunity, never reopens
 * a closed one, never scores, and never decides communication: `followUpBlocked` is true unless suppression was positively observed as `none`.
 * Matching is by the resolved prospect only (tenant-scoped by construction): a shared name or public information cannot select an opportunity.
 */
export interface OpportunityFacts { id: string; stage: "prospect" | "engaged" | "qualified" | "opportunity" | "disqualified"; vertical: string }
export type OpportunityDisposition = "not_applicable" | "existing_open" | "multiple_open" | "closed_not_reopened" | "none_exists";
export interface OpportunityAssociation { opportunityId: string | null; disposition: OpportunityDisposition; followUpBlocked: boolean }

export function associateOpportunity(resolution: Resolution, opportunities: readonly OpportunityFacts[]): OpportunityAssociation {
  const followUpBlocked = resolution.suppression !== "none";
  if (!mayAssociate(resolution)) return { opportunityId: null, disposition: "not_applicable", followUpBlocked };
  const open = opportunities.filter((o) => o.stage !== "disqualified");
  if (open.length === 1) return { opportunityId: open[0]!.id, disposition: "existing_open", followUpBlocked };
  if (open.length > 1) return { opportunityId: null, disposition: "multiple_open", followUpBlocked };           // never an arbitrary pick
  if (opportunities.length > 0) return { opportunityId: null, disposition: "closed_not_reopened", followUpBlocked }; // reopening needs supporting evidence + a human/Phase 5 decision
  return { opportunityId: null, disposition: "none_exists", followUpBlocked };                                       // never invent one
}
