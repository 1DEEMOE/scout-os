import { planStrategy, type AcquisitionModel } from "./plan";
import { GROUP_WORDS, KNOWLEDGE_STATUS, type AcquisitionStrategy, type CategoryMapping, type Group } from "./strategy-engine";

/**
 * Universal acquisition layer (Phase 5). ADDITIVE: it reuses the engine's AcquisitionStrategy, CategoryMapping, planStrategy and review path, so
 * there is no parallel strategy system. Layers:
 *   1. universal acquisition model: who pays, where the customers come from (this file's groups);
 *   2. acquisition-model intelligence: the engine's three models (commercial_account, contract, appointment_retention);
 *   3. industry intelligence: the engine's reviewed packs (unchanged; used first whenever one matches);
 *   4. business-specific: the customer's own words, area, objectives and exclusions (supplied by the caller).
 *
 * What it can and cannot do, stated once: it can propose a VALID, reviewable strategy for a business with no pack, built only from the
 * customer's words and the engine's group definitions. It cannot name directory categories: those must be chosen from labels that really exist
 * in a taxonomy (reviewStrategy's addLabels enforces that). So a custom strategy is valid and confirmable but not operational for directory
 * discovery until real labels are added. Natural language never creates a category, a source or a permission.
 */

/** Starting assumptions per industry row, used ONLY when the customer's words name no customer type. Engineering hypotheses, not researched facts (docs/apex/56). */
export const INDUSTRY_GROUP_HINTS: Readonly<Record<string, readonly Group[]>> = {
  automotive_repair: ["account", "partner"], roofing: ["account", "partner"], hvac: ["account", "partner"], plumbing: ["account", "partner"], electrical: ["account", "partner"],
  pest_control: ["account", "retention"], mobile_detailing: ["account", "partner"], construction: ["procurement", "partner"], accounting_tax: ["account", "retention"],
  photography: ["consumer", "partner"], marketing_agency: ["account", "partner"], professional_services: ["account", "partner"], property_management: ["account", "partner"],
};

const ORDER: Group[] = ["account", "partner", "procurement", "retention", "consumer"];
/** Which customer types the words name, in a fixed order. Deterministic; no model involved. */
export function inferGroups(text: string): Group[] {
  const hit = new Set(GROUP_WORDS.filter(([, re]) => re.test(text)).map(([g]) => g));
  return ORDER.filter((g) => hit.has(g));
}
/** One engine model per strategy: business accounts first, then contracts, then individual consumers. */
export function modelForGroups(groups: readonly Group[]): AcquisitionModel | null {
  if (groups.includes("account") || groups.includes("partner")) return "commercial_account";
  if (groups.includes("procurement")) return "contract";
  if (groups.includes("retention") || groups.includes("consumer")) return "appointment_retention";
  return null;
}

const NO_CONTACT = "no outbound until authorized; public contact data is not consent" as const;
interface GroupDef { id: string; label: string; relationship: CategoryMapping["relationship"]; objective: string; rationale: string; source: CategoryMapping["source"]; status: CategoryMapping["status"]; opp: CategoryMapping["opportunityType"] }
const GROUPS: Record<Group, GroupDef> = {
  account: { id: "custom_account", label: "Businesses that could become customers", relationship: "account", objective: "Win business customers", source: "overture_places", status: "needs_taxonomy", opp: "potential_commercial_account",
    rationale: "Local businesses whose category you choose from the real list of categories. Being the right kind of business is relevance, not a sign they want to buy." },
  partner: { id: "custom_partner", label: "Businesses that could refer or partner with you", relationship: "partner", objective: "Build referral and partner relationships", source: "overture_places", status: "needs_taxonomy", opp: "partnership_candidate",
    rationale: "Local businesses that serve your customers before or after you do. The categories are chosen from the real list; a partnership is never assumed." },
  procurement: { id: "custom_procurement", label: "Public contract opportunities", relationship: "procurement", objective: "Find public contracts", source: "sam_gov_opportunities", status: "procurement", opp: "procurement_opportunity",
    rationale: "Public bid notices that match your work and place. Needs your own access key to the notice source." },
  retention: { id: "custom_retention", label: "Your existing customers", relationship: "first_party_consumer", objective: "Keep and rebook customers", source: "first_party_customer_records", status: "first_party", opp: "first_party_opportunity",
    rationale: "Uses your own customer records to see who may be due to come back. Nothing is looked up about people outside your records." },
  consumer: { id: "custom_consumer", label: "People who contact you", relationship: "first_party_consumer", objective: "Convert inquiries", source: "first_party_signals", status: "first_party", opp: "first_party_opportunity",
    rationale: "Uses inquiries that reach you. Individuals are not searched for in public directories." },
};

export interface UniversalInput {
  description: string;
  territory?: { center: { lat: number; lon: number }; radiusMiles: number };
  /** Customer types, from the customer's words and chosen goals (see inferGroups) or a stated industry assumption. */
  groups: readonly Group[];
  /** True when the groups came from the industry assumption rather than the customer's own words. */
  assumed: boolean;
  industryLabel?: string;
}

/** A valid, draft, owner-reviewable strategy for a business with no pack. Null when nothing says who the customers are. */
export function proposeUniversalStrategy(input: UniversalInput): AcquisitionStrategy | null {
  const groups = ORDER.filter((g) => input.groups.includes(g));
  const model = modelForGroups(groups);
  if (!model) return null;
  const categories: CategoryMapping[] = groups.map((g) => { const d = GROUPS[g];
    return { categoryId: d.id, label: d.label, group: g, relationship: d.relationship, objective: d.objective, rationale: d.rationale, status: d.status, validatedLabels: [], source: d.source,
      alternatives: d.source === "overture_places" ? ["Choose exact categories from the real list once a listing source is connected, or add businesses yourself or load a finished scan."] : [],
      enabled: true, opportunityType: d.opp, buyingIntent: "none_established", contact: NO_CONTACT };
  });
  const dir = categories.some((c) => c.source === "overture_places");
  const steps = planStrategy({ acquisitionModel: model, seeksBusinessPartners: categories.some((c) => c.source === "overture_places" && c.relationship === "partner") });
  const who = groups.map((g) => GROUPS[g].label.toLowerCase()).join("; ");
  return {
    status: "draft", reviewedBy: null, knowledge: KNOWLEDGE_STATUS, businessDescription: input.description.slice(0, 1000), industryId: `custom_${model}`,
    understanding: `A general plan built from your own description${input.industryLabel ? ` (it reads like ${input.industryLabel.toLowerCase()})` : ""}. It looks for: ${who}.${input.assumed ? " Who your customers are was assumed from the kind of business, so check it." : ""} There is no industry-specific knowledge behind it.`,
    model, needsClarification: input.territory ? [] : ["Where do you serve? (a city or service radius)"], territory: input.territory ?? null, objectives: categories.map((c) => c.objective), categories, sources: steps.steps, exclusions: [],
    researchRequirements: dir ? ["read each business's own public website for evidence of relevant operations (not built)", "cite a source for every factual claim", "record unknowns instead of guessing needs or contacts"] : ["use only your own records and notices"],
    qualificationCriteria: ["inside the stated territory", "category was chosen from labels that really exist in the data source", "listed as open or status unknown", "existence confidence above the minimum (this says the place exists, nothing more)", "documented evidence of relevance, never a presumed need"],
    monitoring: [], naicsHints: [], cost: null, taxonomy: { source: "none", release: null },
  };
}
