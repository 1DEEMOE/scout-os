import type { MatchResult } from "./match";
import { getSource } from "./sources";
import { TIER_LABEL } from "./taxonomy";
import type { DemandBucket, DemandTier } from "./types";

/**
 * The owner-facing opportunity profile. Plain language, no internal scores: strength is a three-word label derived from the same dimensions as the
 * ranking, never a probability. Potential customers are described as potential, never as confirmed buyers.
 */
export type EvidenceClass = "direct_request" | "open_bid" | "emerging_signal" | "strategic_prospect" | "referral_relationship";
export interface OpportunityView {
  id: string; bucket: DemandBucket; evidenceClass: EvidenceClass; evidenceClassLabel: string;
  title: string; service: string; organization: string | null; location: { area: string | null; distanceMiles: number | null };
  publishedAt: string | null; discoveredAt: string; expiresAt: string | null;
  source: { id: string; label: string; synthetic: boolean };
  strength: "strong" | "good" | "possible";
  whyMatches: string; evidence: string; evidenceUrl: string | null; verification: string; availability: string;
  restrictions: string[]; missing: string[]; nextAction: string;
  /** What this is NOT, said plainly, so a prospect is never read as a confirmed buyer. */
  caution: string;
  canSave: boolean; saveBlockedReason: string | null;
  /** Present once the owner has saved this opportunity into the CRM. */
  saved?: { contactId: string; dealId: string | null; nextAction: string | null };
}

const CLASS: Record<DemandTier, { cls: EvidenceClass; label: string; caution: string }> = {
  A: { cls: "direct_request", label: "Direct request", caution: "Someone asked for this service. Confirm details and availability before you quote." },
  B: { cls: "open_bid", label: "Open bid or contract notice", caution: "A public notice invites bids. It is open until its deadline; winning it is not assured." },
  C: { cls: "emerging_signal", label: "Emerging signal", caution: "A sign that a need may arise. Nobody has asked for your service." },
  D: { cls: "strategic_prospect", label: "Strategic prospect", caution: "A business that fits your customer profile. It has not said it needs anything." },
  E: { cls: "strategic_prospect", label: "Context", caution: "Background context only." },
  F: { cls: "strategic_prospect", label: "Context", caution: "Background context only." },
};
const strengthOf = (m: MatchResult): OpportunityView["strength"] => (m.rank >= 70 ? "strong" : m.rank >= 45 ? "good" : "possible");

export function toOpportunityView(m: MatchResult, bucket: DemandBucket, now: string): OpportunityView {
  const r = m.record; const c = bucket === "referral_partner" ? { cls: "referral_relationship" as const, label: "Referral relationship", caution: "A possible partner who sees your customers first. Nothing has been agreed." } : CLASS[r.tier];
  const src = getSource(r.sourceId);
  const v = r.state;
  const missing = [...m.explanation.unknown];
  const blocked = v.suppressed ? "This business is on a suppression record." : v.availability !== "open" ? "This opportunity is no longer open." : null;
  return {
    id: r.id, bucket, evidenceClass: c.cls, evidenceClassLabel: c.label, title: r.title, service: r.requestedService, organization: r.organizationName,
    location: { area: r.areaText, distanceMiles: (m as MatchResult & { distanceMiles?: number | null }).distanceMiles ?? null },
    publishedAt: r.publishedAt, discoveredAt: r.retrievedAt || now, expiresAt: r.expiresAt,
    source: { id: r.sourceId, label: src?.label ?? r.sourceId, synthetic: r.sourceId.startsWith("fixture_") },
    strength: strengthOf(m), whyMatches: m.explanation.whyMatches, evidence: m.explanation.evidence || r.evidenceExcerpt, evidenceUrl: r.evidenceUrl,
    verification: v.verification === "verified" ? "Evidence checked" : v.verification === "pending" ? "Being checked" : "Not yet checked", availability: v.availability === "open" ? "Open" : v.availability,
    restrictions: m.explanation.restrictions, missing, nextAction: m.explanation.action, caution: c.caution, canSave: blocked === null, saveBlockedReason: blocked,
  };
}
void TIER_LABEL;
