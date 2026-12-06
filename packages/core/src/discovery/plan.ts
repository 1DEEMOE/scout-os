import { distanceMiles } from "../intelligence/icp";
import type { DiscoveryOpportunityType } from "./types";

/**
 * The acquisition model changes the STRATEGY (which sources, which opportunity types, who is a prospect), not just an industry label.
 *  commercial_account: sell to other businesses that own the need (fleets, dealers, property managers).
 *  contract: win recurring or procured work (public notices, facility and property contracts).
 *  appointment_retention: win individual consumers; the prospects are people the business already has (first-party records), not other businesses.
 */
export const ACQUISITION_MODELS = ["commercial_account", "contract", "appointment_retention"] as const;
export type AcquisitionModel = (typeof ACQUISITION_MODELS)[number];

/** What the owner states about their business. Reviewed by a person before it drives a scan (AI drafts stay unreviewed elsewhere). */
export interface DiscoveryProfile {
  businessName: string;
  targetDescription: string;
  acquisitionModel: AcquisitionModel;
  /** appointment_retention only: true when the reviewed strategy deliberately seeks business partners (e.g. a salon seeking corporate wellness accounts). */
  seeksBusinessPartners?: boolean;
  center: { lat: number; lon: number };
  radiusMiles: number;
  /** EXACT Overture taxonomy labels (snake_case). A parent label matches every place beneath it in the hierarchy. Never substrings. */
  targetCategories: string[];
  excludeCategories?: string[];
  minConfidence?: number;
  opportunityType?: DiscoveryOpportunityType;
  customerCategory: string;
  industry: string;
  reviewedBy: string | null;
}

export type StepStatus = "ready" | "needs_owner_key" | "not_built" | "needs_owner_data" | "not_applicable";
export interface StrategyStep { source: string; role: string; status: StepStatus; why: string }
export interface StrategyPlan { model: AcquisitionModel; summary: string; steps: StrategyStep[] }

/** Model-specific source strategy. Pure. Honest about which steps do not exist yet. */
export function planStrategy(p: Pick<DiscoveryProfile, "acquisitionModel" | "seeksBusinessPartners">): StrategyPlan {
  switch (p.acquisitionModel) {
    case "commercial_account": return { model: p.acquisitionModel, summary: "Find businesses that operate the assets you service and could become accounts or referral partners.", steps: [
      { source: "overture_places", role: "discover businesses in the territory by category", status: "ready", why: "implemented and tested on synthetic data; real extract needed" },
      { source: "official_business_research", role: "read each business's own public website for fleet or service signals", status: "not_built", why: "Wave 2" },
      { source: "first_party_signals", role: "verified inbound inquiries and quote requests", status: "ready", why: "existing gateway; the only source that can carry verified intent" } ] };
    case "contract": return { model: p.acquisitionModel, summary: "Find recurring or procured work: public solicitations plus commercial facilities that buy service contracts.", steps: [
      { source: "sam_gov_opportunities", role: "open federal solicitations matching NAICS, place and deadline", status: "needs_owner_key", why: "connector designed, not built; needs the owner's own API key stored outside chat" },
      { source: "overture_places", role: "discover commercial facilities (offices, property managers) as potential accounts", status: "ready", why: "same engine, different categories and opportunity type" },
      { source: "recurring_customers", role: "renewal and rebid reminders from existing customers", status: "needs_owner_data", why: "authorized first-party records" } ] };
    case "appointment_retention": return { model: p.acquisitionModel, summary: "Win individual consumers: rebook and retain the clients you already have and convert inbound inquiries. Other local businesses are not prospects.", steps: [
      { source: "first_party_customer_records", role: "rebooking, lapsed-client and referral opportunities from authorized records", status: "needs_owner_data", why: "uses the existing reactivation and CRM sources; consent and suppression apply" },
      { source: "first_party_signals", role: "verified inbound inquiries and booking requests", status: "ready", why: "existing gateway" },
      { source: "overture_places", role: p.seeksBusinessPartners ? "discover business partners (e.g. corporate wellness accounts)" : "not used: other businesses are not consumers", status: p.seeksBusinessPartners ? "ready" : "not_applicable", why: p.seeksBusinessPartners ? "partner strategy explicitly reviewed" : "set seeksBusinessPartners only if the reviewed strategy seeks partners" } ] };
  }
}

export interface DiscoveryPlan {
  source: "overture_places";
  model: AcquisitionModel;
  center: { lat: number; lon: number };
  radiusMiles: number;
  bbox: { xmin: number; ymin: number; xmax: number; ymax: number };
  targetCategories: string[];
  excludeCategories: string[];
  minConfidence: number;
  opportunityType: DiscoveryOpportunityType;
  customerCategory: string;
  industry: string;
  strategy: StrategyPlan;
  rationale: string[];
}
export type PlanResult = { ok: true; plan: DiscoveryPlan } | { ok: false; errors: string[] };

const LABEL = /^[a-z0-9_]{2,80}$/;
const SAFE_ATTR = /^[a-z0-9_]{1,40}$/;

/** Deterministic planner: profile -> scan plan. Pure; no model. An unreviewed profile cannot produce a plan. */
export function planDiscovery(p: DiscoveryProfile): PlanResult {
  const errors: string[] = [];
  if (p.reviewedBy === null || p.reviewedBy.trim() === "") errors.push("the profile must be reviewed by a person before it can drive a scan");
  if (!ACQUISITION_MODELS.includes(p.acquisitionModel)) errors.push("acquisitionModel must be commercial_account, contract or appointment_retention");
  if (p.acquisitionModel === "appointment_retention" && !p.seeksBusinessPartners) errors.push("this model wins individual consumers, so a business-discovery scan does not apply; use your own customer records (or set seeksBusinessPartners after review)");
  const { lat, lon } = p.center;
  if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) || (lat === 0 && lon === 0)) errors.push("territory center is not a valid location");
  if (!(p.radiusMiles > 0 && p.radiusMiles <= 100)) errors.push("radius must be greater than 0 and at most 100 miles");
  if (p.targetCategories.length === 0 || p.targetCategories.length > 40) errors.push("choose between 1 and 40 exact target category labels");
  const bad = [...p.targetCategories, ...(p.excludeCategories ?? [])].filter((t) => !LABEL.test(t));
  if (bad.length) errors.push(`category labels must be exact lowercase snake_case labels from the taxonomy: ${bad.slice(0, 3).join(", ")}`);
  if (!SAFE_ATTR.test(p.customerCategory) || !SAFE_ATTR.test(p.industry)) errors.push("customerCategory and industry must be short lowercase identifiers");
  const minConfidence = p.minConfidence ?? 0.5;
  if (!(minConfidence >= 0 && minConfidence <= 1)) errors.push("minConfidence must be between 0 and 1");
  if (errors.length) return { ok: false, errors };

  const dLat = p.radiusMiles / 69.0;
  const dLon = p.radiusMiles / (69.17 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
  const type = p.opportunityType ?? (p.acquisitionModel === "appointment_retention" ? "partnership_candidate" : "potential_commercial_account");
  return {
    ok: true,
    plan: {
      source: "overture_places", model: p.acquisitionModel, center: p.center, radiusMiles: p.radiusMiles,
      bbox: { xmin: lon - dLon, ymin: lat - dLat, xmax: lon + dLon, ymax: lat + dLat },
      targetCategories: [...p.targetCategories], excludeCategories: [...(p.excludeCategories ?? [])], minConfidence, opportunityType: type,
      customerCategory: p.customerCategory, industry: p.industry, strategy: planStrategy(p),
      rationale: [
        `Search ${p.radiusMiles} miles around the stated center using Overture Places (permissive licences only).`,
        `Keep places whose taxonomy primary, hierarchy or alternates contain one of: ${p.targetCategories.join(", ")}.`,
        `Public place data shows a business exists; it does not show intent, so no candidate carries intent.`,
        `Existence confidence below ${minConfidence} is dropped. That score says the place exists, nothing about fit or contact accuracy.`,
      ],
    },
  };
}

export const withinRadius = (plan: Pick<DiscoveryPlan, "center" | "radiusMiles">, at: { lat: number; lon: number }): number | null => {
  const d = distanceMiles(plan.center, at);
  return d <= plan.radiusMiles ? d : null;
};
