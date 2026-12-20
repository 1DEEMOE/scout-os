import { getSource } from "./sources";
import type { DemandTier, EvidenceKind } from "./types";

/**
 * Demand taxonomy. The tier follows from the KIND of evidence and the source, never from how well the business matches.
 * Procurement notices are tier B (an identifiable organization with a documented procurement); a request for a service is tier A.
 */
export const KIND_TIER: Record<EvidenceKind, DemandTier> = {
  quote_request: "A",
  inbound_inquiry: "A",
  public_service_request: "A",
  procurement_notice: "B",
  commercial_expansion: "C",
  new_business_record: "C",
  construction_activity: "C",
  environmental_event: "C",
  contract_renewal_notice: "C",
  business_listing: "D",
  aggregate_statistic: "E",
  unverified_text: "F",
};

export const TIER_LABEL: Record<DemandTier, string> = {
  A: "Customer request",
  B: "Active commercial opportunity",
  C: "Emerging demand",
  D: "Strategic relationship",
  E: "Market intelligence",
  F: "Unverified candidate",
};

export const TIER_RANK: Record<DemandTier, number> = { A: 6, B: 5, C: 4, D: 3, E: 2, F: 1 };
const FIRST_PARTY_KINDS = new Set<EvidenceKind>(["quote_request", "inbound_inquiry"]);

export type TierResult = { ok: true; tier: DemandTier } | { ok: false; reason: string };

/**
 * Classify evidence. Refuses (never downgrades silently) when the source is unknown, cannot supply this tier, or would expose an individual.
 *  - first-party kinds only from a first-party or fixture-first-party source
 *  - external sources never classify a private individual's request
 */
export function classifyTier(input: { sourceId: string; evidenceKind: EvidenceKind; issuerIsIndividual?: boolean }): TierResult {
  const src = getSource(input.sourceId);
  if (!src) return { ok: false, reason: `unknown source "${input.sourceId}"` };
  const tier = KIND_TIER[input.evidenceKind];
  if (!tier) return { ok: false, reason: `unknown evidence kind "${input.evidenceKind}"` };
  if (FIRST_PARTY_KINDS.has(input.evidenceKind) && src.id !== "fixture_first_party" && src.kind !== "first_party") {
    return { ok: false, reason: "first-party evidence kinds are accepted only from a first-party source" };
  }
  if (input.issuerIsIndividual && !src.mayContainIndividuals) {
    return { ok: false, reason: "external sources never record a private individual's request (organization-only rule)" };
  }
  if (!src.tiers.includes(tier)) return { ok: false, reason: `${src.label} cannot supply tier ${tier} evidence` };
  return { ok: true, tier };
}

/**
 * Promotion needs NEW evidence. A tier only rises when the new evidence kind classifies to a higher tier from an allowed source;
 * C, D and E records are never promoted to A or B by relevance, score or age.
 */
export function promoteTier(current: DemandTier, newEvidence: { sourceId: string; evidenceKind: EvidenceKind; issuerIsIndividual?: boolean }): { tier: DemandTier; promoted: boolean; reason: string } {
  const r = classifyTier(newEvidence);
  if (!r.ok) return { tier: current, promoted: false, reason: r.reason };
  if (TIER_RANK[r.tier] > TIER_RANK[current]) return { tier: r.tier, promoted: true, reason: `new ${newEvidence.evidenceKind} evidence` };
  return { tier: current, promoted: false, reason: "new evidence does not support a higher tier" };
}

/** Result bucket for the owner-facing search results. */
export function bucketFor(tier: DemandTier, opts: { relationship?: "customer" | "referral_partner"; commercial: boolean }): "requesting_customer" | "active_commercial" | "emerging_demand" | "potential_customer" | "referral_partner" | null {
  switch (tier) {
    case "A": return "requesting_customer";
    case "B": return "active_commercial";
    case "C": return "emerging_demand";
    case "D": return opts.relationship === "referral_partner" ? "referral_partner" : "potential_customer";
    default: return null; // E and F are not shown as opportunities
  }
}
