import type { AcquisitionModel, DiscoveryProfile, StrategyStep } from "./plan";
import { planStrategy } from "./plan";
import type { DiscoveryOpportunityType } from "./types";

/**
 * Customer Acquisition Strategy Engine (deterministic core). An ordinary business description becomes a structured, reviewable strategy.
 * Hard rules: (1) category labels are only ever taken from a taxonomy registry (official or observed), never invented, by this code or by an AI proposal;
 * (2) a customer category with no verifiable label is marked unavailable with alternative strategies, not silently dropped; (3) nothing here is buying intent;
 * (4) no channel is enabled: public contact data is not consent; (5) the industry tables below are assistant-authored and NOT yet human-reviewed, and say so.
 */
export type Group = "account" | "partner" | "procurement" | "retention" | "consumer";
export type RelationshipType = "account" | "partner" | "referral" | "procurement" | "first_party_consumer";
export type MappingStatus = "validated" | "unavailable" | "needs_taxonomy" | "first_party" | "procurement";

export interface CategoryRule {
  id: string; label: string; group: Group; relationship: RelationshipType; objective: string; rationale: string;
  /** substrings looked for inside REAL taxonomy labels */ include: string[];
  /** substrings that disqualify a label (competitors, unrelated senses) */ exclude: string[];
  /** where this category comes from when it is not a business-directory category */ nonDirectorySource?: "sam_gov_opportunities" | "first_party_customer_records" | "first_party_signals";
  /** when no label verifies, what else to do */ alternatives: string[];
}
export interface IndustryPack {
  id: string; displayName: string; keywords: string[]; model: AcquisitionModel; understanding: string;
  defaultGroups: Group[]; categories: CategoryRule[]; exclusions: string[];
  naicsHints: { code: string; title: string; verified: false }[];
}
export const KNOWLEDGE_STATUS = "assistant-authored, not yet human-reviewed" as const;

export const INDUSTRY_PACKS: readonly IndustryPack[] = [
  { id: "auto_glass", displayName: "Mobile auto glass", keywords: ["windshield", "auto glass", "autoglass", "windscreen", "glass replacement"], model: "commercial_account", defaultGroups: ["account", "partner", "procurement"],
    understanding: "A mobile glass service that can replace and repair vehicle glass on site.", naicsHints: [{ code: "811122", title: "Automotive Glass Replacement Shops", verified: false }],
    exclusions: ["other auto glass shops (competitors)", "individual consumers (not directory prospects)"],
    categories: [
      { id: "fleets", label: "Commercial fleets", group: "account", relationship: "account", objective: "Commercial fleet relationships", rationale: "Operators of many vehicles replace glass repeatedly; whether a given fleet needs a new vendor is unknown.", include: ["taxi", "limo", "courier", "delivery", "trucking", "freight", "fleet", "shuttle"], exclude: ["food", "pizza", "flower", "grocery", "restaurant", "mail_"], alternatives: ["inbound inquiries from fleets via your website form", "owner-entered fleet contacts"] },
      { id: "dealerships", label: "Automotive dealerships", group: "account", relationship: "account", objective: "Automotive dealership relationships", rationale: "Dealers handle trade-ins and service; some outsource glass, some are limited by manufacturer-approved vendor programs.", include: ["car_dealer", "auto_dealer", "automotive_dealer", "used_car", "truck_dealer"], exclude: ["parts", "glass"], alternatives: ["owner-entered dealership contacts", "referral from existing customers"] },
      { id: "rentals", label: "Rental vehicle businesses", group: "account", relationship: "account", objective: "Rental vehicle businesses", rationale: "Rental operators hold large vehicle counts; decisions may sit with corporate procurement.", include: ["car_rental", "vehicle_rental", "truck_rental", "rental_car", "van_rental"], exclude: ["equipment", "party", "tool"], alternatives: ["owner-entered rental contacts"] },
      { id: "transportation", label: "Transportation companies", group: "account", relationship: "account", objective: "Relevant transportation companies", rationale: "Vehicle-dependent operations; heavy-duty glass needs may exceed a passenger-glass service.", include: ["bus", "ambulance", "transportation_service", "moving_company", "towing"], exclude: ["station", "ticket", "stop"], alternatives: ["owner-entered contacts"] },
      { id: "repair_partners", label: "Automotive repair and collision partners", group: "partner", relationship: "partner", objective: "Automotive repair partnerships", rationale: "Shops may subcontract glass; trade reports say many are bringing glass in-house, so they can be competitors too.", include: ["collision", "body_shop", "auto_repair", "automotive_repair", "mechanic", "truck_repair", "tire"], exclude: ["glass", "tint", "wash", "detail"], alternatives: ["referral agreements negotiated directly"] },
      { id: "commercial_vehicle_service", label: "Commercial vehicle maintenance", group: "partner", relationship: "partner", objective: "Commercial vehicle maintenance opportunities", rationale: "Maintenance providers see vehicles with damaged glass first.", include: ["truck_repair", "diesel", "fleet_service", "truck_service", "commercial_vehicle"], exclude: ["glass"], alternatives: ["owner-entered contacts"] },
      { id: "procurement", label: "Public procurement notices", group: "procurement", relationship: "procurement", objective: "Relevant procurement opportunities", rationale: "Public notices document demand; each needs an eligibility and relevance check.", include: [], exclude: [], nonDirectorySource: "sam_gov_opportunities", alternatives: ["state and municipal bid boards (not built)"] },
    ] },
  { id: "commercial_cleaning", displayName: "Commercial cleaning", keywords: ["commercial cleaning", "janitorial", "office cleaning", "cleaning company", "cleaning service"], model: "contract", defaultGroups: ["account", "procurement"],
    understanding: "A cleaning service that wins recurring contracts for commercial facilities.", naicsHints: [{ code: "561720", title: "Janitorial Services", verified: false }],
    exclusions: ["other cleaning companies (competitors)", "residential households unless the owner adds a residential strategy"],
    categories: [
      { id: "property_managers", label: "Property managers and offices", group: "account", relationship: "account", objective: "Recurring contracts with managed commercial buildings", rationale: "Managers of commercial space buy janitorial contracts; incumbent providers and contract terms are unknown.", include: ["property_management", "real_estate_management", "coworking", "office", "commercial_real_estate"], exclude: ["cleaning", "janitor", "maid", "agent"], alternatives: ["owner-entered property manager contacts"] },
      { id: "medical", label: "Medical and dental offices", group: "account", relationship: "account", objective: "Recurring contracts with clinics", rationale: "Clinics have recurring cleaning needs and compliance requirements.", include: ["dentist", "clinic", "doctor", "medical_center", "physician"], exclude: ["cleaning", "equipment", "supply"], alternatives: ["owner-entered contacts"] },
      { id: "procurement", label: "Public janitorial solicitations", group: "procurement", relationship: "procurement", objective: "Janitorial contract notices", rationale: "Public notices document demand.", include: [], exclude: [], nonDirectorySource: "sam_gov_opportunities", alternatives: ["state and municipal bid boards (not built)"] },
      { id: "recurring_customers", label: "Existing customers (renewal and rebid)", group: "retention", relationship: "first_party_consumer", objective: "Renewals and re-bids from existing customers", rationale: "Authorized first-party records show contract timing.", include: [], exclude: [], nonDirectorySource: "first_party_customer_records", alternatives: [] },
    ] },
  { id: "landscaping", displayName: "Commercial landscaping", keywords: ["landscaping", "lawn care", "lawn service", "grounds maintenance"], model: "contract", defaultGroups: ["account", "procurement"],
    understanding: "A landscaping service that wins recurring maintenance contracts.", naicsHints: [{ code: "561730", title: "Landscaping Services", verified: false }],
    exclusions: ["other landscaping companies (competitors)"],
    categories: [
      { id: "property_managers", label: "Property managers and associations", group: "account", relationship: "account", objective: "Grounds contracts with managed properties", rationale: "Managed properties buy recurring grounds maintenance.", include: ["property_management", "apartment", "homeowners_association", "condominium", "commercial_real_estate", "office"], exclude: ["landscap", "lawn", "garden"], alternatives: ["owner-entered contacts"] },
      { id: "procurement", label: "Public grounds-maintenance solicitations", group: "procurement", relationship: "procurement", objective: "Grounds maintenance notices", rationale: "Public notices document demand.", include: [], exclude: [], nonDirectorySource: "sam_gov_opportunities", alternatives: [] },
    ] },
  { id: "salon", displayName: "Salon or beauty business", keywords: ["salon", "barber", "hair stylist", "hairstylist", "nail", "beauty", "lash", "spa "], model: "appointment_retention", defaultGroups: ["retention", "consumer"],
    understanding: "A business whose customers are individual people booking appointments.", naicsHints: [],
    exclusions: ["other salons, barbers and beauty businesses (they are not customers)", "cold outreach to individuals found in public data"],
    categories: [
      { id: "rebooking", label: "Lapsed and due-for-rebooking clients", group: "retention", relationship: "first_party_consumer", objective: "Rebook existing clients", rationale: "Your own client records and booking history show who is due, within consent and suppression rules.", include: [], exclude: [], nonDirectorySource: "first_party_customer_records", alternatives: [] },
      { id: "inbound", label: "Inbound inquiries and booking requests", group: "consumer", relationship: "first_party_consumer", objective: "Convert inquiries into appointments", rationale: "Verified inbound requests are the legitimate way to win new individuals.", include: [], exclude: [], nonDirectorySource: "first_party_signals", alternatives: [] },
      { id: "referrals", label: "Referrals from existing clients", group: "consumer", relationship: "referral", objective: "Referral development", rationale: "Existing clients can refer people who ask to be contacted.", include: [], exclude: [], nonDirectorySource: "first_party_customer_records", alternatives: [] },
      { id: "event_partners", label: "Event and wellness partners", group: "partner", relationship: "partner", objective: "Partnerships with businesses that bring groups of clients", rationale: "Wedding, event and corporate-wellness businesses can send groups; only pursued when the strategy says so.", include: ["wedding", "event_planning", "bridal", "corporate_wellness", "photographer"], exclude: ["salon", "barber", "spa", "nail"], alternatives: ["owner-entered partner contacts"] },
    ] },
];

export type Evidence = "reviewed-rule" | "assistant-inference";
export interface CategoryMapping {
  categoryId: string; label: string; group: Group; relationship: RelationshipType; objective: string; rationale: string;
  status: MappingStatus; /** REAL taxonomy labels, verified present in the supplied taxonomy */ validatedLabels: string[];
  source: "overture_places" | "sam_gov_opportunities" | "first_party_customer_records" | "first_party_signals";
  alternatives: string[]; enabled: boolean; opportunityType: DiscoveryOpportunityType | "procurement_opportunity" | "first_party_opportunity";
  buyingIntent: "none_established"; contact: "no outbound until authorized; public contact data is not consent";
}
export interface CostEstimate { basis: "hypothesis"; lowUsdPerMonth: number; highUsdPerMonth: number; assumptions: string[] }
export interface AcquisitionStrategy {
  status: "draft" | "reviewed"; reviewedBy: string | null; knowledge: typeof KNOWLEDGE_STATUS;
  businessDescription: string; industryId: string | null; understanding: string; model: AcquisitionModel | null;
  needsClarification: string[]; territory: { center: { lat: number; lon: number }; radiusMiles: number } | null;
  objectives: string[]; categories: CategoryMapping[]; sources: StrategyStep[]; exclusions: string[];
  researchRequirements: string[]; qualificationCriteria: string[];
  monitoring: { source: string; frequency: string }[]; naicsHints: { code: string; title: string; verified: false }[]; cost: CostEstimate | null;
  taxonomy: { source: "none" | "observed" | "official_csv"; release: string | null };
}

export const GROUP_WORDS: [Group, RegExp][] = [
  ["account", /\b(commercial|fleet|business(es)?|b2b|corporate|companies|accounts?)\b/i], ["partner", /\b(partner(ship)?s?|referral partners?)\b/i],
  ["procurement", /\b(contracts?|government|bids?|procurement|municipal|federal)\b/i], ["retention", /\b(rebook\w*|retention|returning|regular clients|repeat)\b/i],
  ["consumer", /\b(homeowners?|residential|individuals?|consumers?|new clients|appointments?)\b/i],
];
const norm = (s: string) => s.toLowerCase();
export function detectIndustry(description: string): IndustryPack | null {
  const d = " " + norm(description) + " "; let best: { p: IndustryPack; n: number } | null = null;
  for (const p of INDUSTRY_PACKS) { const n = p.keywords.filter((k) => d.includes(k)).length; if (n > 0 && (!best || n > best.n)) best = { p, n }; }
  return best ? best.p : null;
}
export const labelsFor = (rule: Pick<CategoryRule, "include" | "exclude">, taxonomy: ReadonlySet<string>): string[] =>
  rule.include.length === 0 ? [] : [...taxonomy].filter((l) => rule.include.some((i) => l.includes(i)) && !rule.exclude.some((e) => l.includes(e))).sort();

export interface StrategyInput {
  description: string; territory?: { center: { lat: number; lon: number }; radiusMiles: number };
  /** REAL taxonomy labels, from the official taxonomy and/or the data. Without it no directory category can be validated. */
  taxonomy?: { labels: ReadonlySet<string>; source: "observed" | "official_csv"; release: string | null };
}

/** Proposes a strategy. Pure and deterministic. The owner must review it before it can drive a scan. */
export function proposeStrategy(input: StrategyInput): AcquisitionStrategy {
  const pack = detectIndustry(input.description);
  const base = { status: "draft" as const, reviewedBy: null, knowledge: KNOWLEDGE_STATUS, businessDescription: input.description.slice(0, 1000), territory: input.territory ?? null, taxonomy: { source: input.taxonomy?.source ?? "none" as const, release: input.taxonomy?.release ?? null } };
  const missing: string[] = []; if (!input.territory) missing.push("Where do you serve? (a city or service radius)");
  if (!pack) return { ...base, industryId: null, understanding: "I could not tell what kind of business this is from the description.", model: null, needsClarification: ["What does your business do and who pays you (businesses, households, or government)?", ...missing], objectives: [], categories: [], sources: [], exclusions: [], researchRequirements: [], qualificationCriteria: [], monitoring: [], naicsHints: [], cost: null };

  const asked = GROUP_WORDS.filter(([, re]) => re.test(input.description)).map(([g]) => g);
  const groups = new Set<Group>([...pack.defaultGroups, ...asked]); // defaults always proposed; the description can add; the owner narrows at review
  const partnerOk = groups.has("partner") || pack.model !== "appointment_retention";
  const mappings: CategoryMapping[] = [];
  for (const rule of pack.categories) {
    if (!groups.has(rule.group) && !(rule.group === "retention" && pack.model === "appointment_retention") && !(rule.group === "consumer" && pack.model === "appointment_retention")) continue;
    if (rule.id === "event_partners" && !groups.has("partner")) continue; // salons seek partners only when the owner says so
    if (rule.group === "partner" && !partnerOk) continue;
    const source = rule.nonDirectorySource ?? "overture_places";
    let status: MappingStatus, validated: string[] = [];
    if (rule.nonDirectorySource === "sam_gov_opportunities") status = "procurement";
    else if (rule.nonDirectorySource) status = "first_party";
    else if (!input.taxonomy) status = "needs_taxonomy";
    else { validated = labelsFor(rule, input.taxonomy.labels); status = validated.length ? "validated" : "unavailable"; }
    mappings.push({ categoryId: rule.id, label: rule.label, group: rule.group, relationship: rule.relationship, objective: rule.objective, rationale: rule.rationale, status, validatedLabels: validated, source, alternatives: status === "unavailable" || status === "needs_taxonomy" ? rule.alternatives : [], enabled: status === "validated" || status === "procurement" || status === "first_party",
      opportunityType: rule.relationship === "partner" ? "partnership_candidate" : rule.relationship === "procurement" ? "procurement_opportunity" : rule.relationship === "first_party_consumer" || rule.relationship === "referral" ? "first_party_opportunity" : "potential_commercial_account", buyingIntent: "none_established", contact: "no outbound until authorized; public contact data is not consent" });
  }
  const steps = planStrategy({ acquisitionModel: pack.model, seeksBusinessPartners: mappings.some((m) => m.source === "overture_places" && m.relationship === "partner") });
  if (mappings.some((m) => m.source === "sam_gov_opportunities") && !steps.steps.some((x) => x.source === "sam_gov_opportunities")) steps.steps.push({ source: "sam_gov_opportunities", role: "open federal solicitations matching NAICS, place and deadline", status: "needs_owner_key", why: "needs the owner's own SAM.gov key, stored outside chat" });
  const usesDirectory = mappings.some((m) => m.source === "overture_places");
  const freq: { source: string; frequency: string }[] = [];
  if (usesDirectory) freq.push({ source: "overture_places", frequency: "monthly (the dataset is released monthly)" });
  if (mappings.some((m) => m.source === "sam_gov_opportunities")) freq.push({ source: "sam_gov_opportunities", frequency: "daily once a key is configured" });
  if (mappings.some((m) => m.source.startsWith("first_party"))) freq.push({ source: "first_party", frequency: "continuous, as events arrive" });
  const capR = 100; // research cap per month, a design assumption
  return { ...base, industryId: pack.id, understanding: pack.understanding, model: pack.model, needsClarification: missing, objectives: mappings.map((m) => m.objective), categories: mappings, sources: steps.steps, exclusions: pack.exclusions,
    researchRequirements: usesDirectory ? ["read each business's own public website for evidence of relevant operations (not built)", "cite a source for every factual claim", "record unknowns instead of guessing fleet size, needs or contacts"] : ["use only your authorized records and verified inbound requests"],
    qualificationCriteria: ["inside the stated territory", "category matches a validated label", "listed as open or status unknown", "existence confidence above the profile minimum (this says the place exists, nothing more)", "documented evidence of relevance from research before any contact decision", "no buying intent is assumed from public listings"],
    monitoring: freq, naicsHints: mappings.some((m) => m.source === "sam_gov_opportunities") ? pack.naicsHints : [],
    cost: { basis: "hypothesis", lowUsdPerMonth: usesDirectory ? Math.round(capR * 0.01 * 100) / 100 : 0, highUsdPerMonth: usesDirectory ? Math.round(capR * 0.05 * 100) / 100 : 0, assumptions: ["no paid data source", `research capped at ${capR} businesses per month`, "assumed $0.01 to $0.05 model cost per bounded research summary (price not rechecked)", "excludes database, hosting and support"] } };
}

// ---- AI proposals are validated, never trusted
export interface AiProposal { categories: { id: string; label: string; group: string; proposedLabels: string[] }[] }
const GROUPS: readonly string[] = ["account", "partner", "procurement", "retention", "consumer"];
export function validateAiProposal(p: AiProposal, taxonomy: ReadonlySet<string>): { accepted: { id: string; label: string; group: Group; labels: string[] }[]; rejected: { id: string; label: string; reason: string }[] } {
  const accepted: { id: string; label: string; group: Group; labels: string[] }[] = []; const rejected: { id: string; label: string; reason: string }[] = [];
  for (const c of p.categories) {
    if (!GROUPS.includes(c.group)) { rejected.push({ id: c.id, label: c.label, reason: "unknown acquisition group" }); continue; }
    const good = [...new Set(c.proposedLabels)].filter((l) => taxonomy.has(l));
    const bad = c.proposedLabels.filter((l) => !taxonomy.has(l));
    if (good.length === 0) { rejected.push({ id: c.id, label: c.label, reason: `unavailable: none of the proposed labels exist in the taxonomy (${bad.slice(0, 3).join(", ")})` }); continue; }
    accepted.push({ id: c.id, label: c.label, group: c.group as Group, labels: good });
  }
  return { accepted, rejected };
}

// ---- owner review
export interface OwnerCorrections { reviewedBy: string; disableCategoryIds?: string[]; addExclusions?: string[]; radiusMiles?: number; territory?: { center: { lat: number; lon: number }; radiusMiles: number }; addLabels?: Record<string, string[]> }
export type ReviewResult = { ok: true; strategy: AcquisitionStrategy } | { ok: false; errors: string[] };
/** The owner may narrow, rename or add labels, but only labels that exist in the taxonomy. Returns a reviewed copy. */
export function reviewStrategy(s: AcquisitionStrategy, c: OwnerCorrections, taxonomy?: ReadonlySet<string>): ReviewResult {
  const errors: string[] = [];
  if (!c.reviewedBy.trim()) errors.push("a reviewer name is required");
  const next: AcquisitionStrategy = JSON.parse(JSON.stringify(s));
  for (const id of c.disableCategoryIds ?? []) { const m = next.categories.find((x) => x.categoryId === id); if (!m) errors.push(`unknown category ${id}`); else m.enabled = false; }
  for (const [id, labels] of Object.entries(c.addLabels ?? {})) {
    const m = next.categories.find((x) => x.categoryId === id); if (!m || m.source !== "overture_places") { errors.push(`cannot add labels to ${id}`); continue; }
    const bad = labels.filter((l) => !taxonomy?.has(l)); if (bad.length) { errors.push(`labels not in the taxonomy cannot be added: ${bad.join(", ")}`); continue; }
    m.validatedLabels = [...new Set([...m.validatedLabels, ...labels])].sort(); m.status = "validated"; m.enabled = true;
  }
  if (c.addExclusions?.length) next.exclusions = [...next.exclusions, ...c.addExclusions.map((x) => x.slice(0, 200))];
  if (c.territory) next.territory = c.territory; else if (c.radiusMiles !== undefined && next.territory) next.territory = { ...next.territory, radiusMiles: c.radiusMiles };
  if (!next.territory) errors.push("a territory is required");
  if (errors.length) return { ok: false, errors };
  next.status = "reviewed"; next.reviewedBy = c.reviewedBy.trim(); return { ok: true, strategy: next };
}

/** Converts a REVIEWED strategy into the profile that drives a directory scan. Refuses drafts. */
export function strategyToProfile(s: AcquisitionStrategy, businessName: string): { ok: true; profile: DiscoveryProfile } | { ok: false; errors: string[] } {
  if (s.status !== "reviewed" || !s.reviewedBy) return { ok: false, errors: ["the strategy has not been reviewed by the owner"] };
  if (!s.territory || !s.model || !s.industryId) return { ok: false, errors: ["the strategy is incomplete"] };
  const dir = s.categories.filter((m) => m.enabled && m.source === "overture_places" && m.status === "validated");
  if (dir.length === 0) return { ok: false, errors: ["no enabled directory category has a validated taxonomy label; use the first-party or procurement parts of this strategy"] };
  const labels = [...new Set(dir.flatMap((m) => m.validatedLabels))];
  const type: DiscoveryOpportunityType = dir.every((m) => m.relationship === "partner") ? "partnership_candidate" : "potential_commercial_account";
  return { ok: true, profile: { businessName, targetDescription: s.businessDescription.slice(0, 300), acquisitionModel: s.model, seeksBusinessPartners: s.model === "appointment_retention" ? dir.some((m) => m.relationship === "partner") : undefined,
    center: s.territory.center, radiusMiles: s.territory.radiusMiles, targetCategories: labels.slice(0, 40), customerCategory: dir[0]!.categoryId.slice(0, 40), industry: s.industryId, opportunityType: type, reviewedBy: s.reviewedBy } };
}

/** Short plain-English snapshot stored with each scan and shown on the Radar. No taxonomy jargon beyond the label map the Radar needs to name categories. */
export function summarizeStrategy(s: AcquisitionStrategy): Record<string, unknown> {
  return {
    business: s.understanding, model: s.model, industryId: s.industryId, reviewedBy: s.reviewedBy,
    territory: s.territory ? `${s.territory.radiusMiles} miles around ${s.territory.center.lat.toFixed(3)}, ${s.territory.center.lon.toFixed(3)}` : null,
    looksFor: s.categories.filter((c) => c.enabled).map((c) => c.label), notCovered: s.categories.filter((c) => !c.enabled).map((c) => ({ label: c.label, why: c.status === "unavailable" ? "no matching category exists in the data source" : c.status === "needs_taxonomy" ? "not checked against the data source yet" : "switched off by the owner" })),
    categories: s.categories.filter((c) => c.source === "overture_places" && c.enabled).map((c) => ({ label: c.label, labels: c.validatedLabels })),
    exclusions: s.exclusions,
  };
}
