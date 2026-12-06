import { distanceMiles } from "../intelligence/icp";
import type { DiscoveryOpportunityType } from "./types";

/** What the owner states about their business. Reviewed by a person before it drives a scan (AI drafts stay unreviewed elsewhere). */
export interface DiscoveryProfile {
  businessName: string;
  /** Plain-English target customers, e.g. "taxi and delivery fleets". Informational; matching uses `targetLabelTokens`. */
  targetDescription: string;
  center: { lat: number; lon: number };
  radiusMiles: number;
  /** Snake_case fragments matched against the source's category labels (substring). Owner-chosen or taken from a preset. */
  targetLabelTokens: string[];
  excludeLabelTokens?: string[];
  minConfidence?: number;
  opportunityType?: DiscoveryOpportunityType;
  /** Value written into the ICP `customer_category` attribute so existing fit scoring can read it. */
  customerCategory: string;
  industry: string;
  reviewedBy: string | null;
}

export interface DiscoveryPlan {
  source: "overture_places";
  center: { lat: number; lon: number };
  radiusMiles: number;
  bbox: { xmin: number; ymin: number; xmax: number; ymax: number };
  targetLabelTokens: string[];
  excludeLabelTokens: string[];
  minConfidence: number;
  opportunityType: DiscoveryOpportunityType;
  customerCategory: string;
  industry: string;
  rationale: string[];
}
export type PlanResult = { ok: true; plan: DiscoveryPlan } | { ok: false; errors: string[] };

const TOKEN = /^[a-z0-9_]{2,60}$/;
const SAFE_ATTR = /^[a-z0-9_]{1,40}$/;

/**
 * Deterministic planner: profile -> scan plan. Pure; no model. An unreviewed profile cannot produce a plan,
 * and nothing is defaulted silently except the documented minimum confidence.
 */
export function planDiscovery(p: DiscoveryProfile): PlanResult {
  const errors: string[] = [];
  if (p.reviewedBy === null || p.reviewedBy.trim() === "") errors.push("the profile must be reviewed by a person before it can drive a scan");
  const { lat, lon } = p.center;
  if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) || (lat === 0 && lon === 0)) errors.push("territory center is not a valid location");
  if (!(p.radiusMiles > 0 && p.radiusMiles <= 100)) errors.push("radius must be greater than 0 and at most 100 miles");
  if (p.targetLabelTokens.length === 0 || p.targetLabelTokens.length > 30) errors.push("choose between 1 and 30 target category tokens");
  const bad = [...p.targetLabelTokens, ...(p.excludeLabelTokens ?? [])].filter((t) => !TOKEN.test(t));
  if (bad.length) errors.push(`category tokens must be lowercase letters, digits or underscores: ${bad.slice(0, 3).join(", ")}`);
  if (!SAFE_ATTR.test(p.customerCategory) || !SAFE_ATTR.test(p.industry)) errors.push("customerCategory and industry must be short lowercase identifiers");
  const minConfidence = p.minConfidence ?? 0.5;
  if (!(minConfidence >= 0 && minConfidence <= 1)) errors.push("minConfidence must be between 0 and 1");
  if (errors.length) return { ok: false, errors };

  const dLat = p.radiusMiles / 69.0;
  const dLon = p.radiusMiles / (69.17 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
  return {
    ok: true,
    plan: {
      source: "overture_places", center: p.center, radiusMiles: p.radiusMiles,
      bbox: { xmin: lon - dLon, ymin: lat - dLat, xmax: lon + dLon, ymax: lat + dLat },
      targetLabelTokens: [...p.targetLabelTokens], excludeLabelTokens: [...(p.excludeLabelTokens ?? [])],
      minConfidence, opportunityType: p.opportunityType ?? "potential_commercial_account",
      customerCategory: p.customerCategory, industry: p.industry,
      rationale: [
        `Search ${p.radiusMiles} miles around the stated center using Overture Places (permissive licence).`,
        `Keep places whose source category contains: ${p.targetLabelTokens.join(", ")}.`,
        `Public place data shows a business exists; it does not show intent, so no candidate carries intent.`,
        `Places with a confidence below ${minConfidence} are dropped; places reported closed are dropped.`,
      ],
    },
  };
}

export const withinRadius = (plan: DiscoveryPlan, at: { lat: number; lon: number }): number | null => {
  const d = distanceMiles(plan.center, at);
  return d <= plan.radiusMiles ? d : null;
};
