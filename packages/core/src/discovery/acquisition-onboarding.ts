import { inferGroups, INDUSTRY_GROUP_HINTS, proposeUniversalStrategy } from "./universal-strategy";
import { lookupZip } from "../onboarding/zip-to-county";
import {
  detectIndustry, proposeStrategy, reviewStrategy, INDUSTRY_PACKS,
  type AcquisitionStrategy, type Group,
} from "./strategy-engine";

/**
 * Plug-and-play acquisition onboarding (pure, deterministic). An ordinary description of a business, where it works, who it wants and what it
 * wants becomes a reviewable acquisition strategy through the EXISTING strategy engine. Nothing here calls a model, a provider or the network.
 * Hard rules, enforced here and tested:
 *  - every piece of customer text is untrusted data: stripped of control characters, length-capped, never executed, never used to name a category;
 *  - categories come only from the strategy engine's packs and taxonomy checks; this module cannot create a category, a source or a capability;
 *  - an industry without a strategy pack is a CUSTOM setup, described as such, never presented as supported;
 *  - a place we cannot locate is reported, never guessed;
 *  - nothing here enables a channel: contact permission is a separate, later, explicit step.
 */

/** Sized so the whole answer set fits the 2,000-character limit of one stored record. */
export const LIMITS = { name: 80, description: 400, services: 200, website: 150, ideal: 400, exclusions: 200, city: 60, objectives: 7, exclusionLines: 5 } as const;

/** Customer text is data. Control and bidi characters go, whitespace is collapsed, length is capped. */
export function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

// ---- Industries and capability transparency

export interface IndustryRow { id: string; label: string; keywords: string[]; packId: string | null }
/** The industries the product is designed to be marketed to. Only rows with a packId have a strategy pack in the engine. */
export const INDUSTRIES: readonly IndustryRow[] = [
  { id: "auto_glass", label: "Auto glass", keywords: ["windshield", "auto glass", "autoglass", "glass replacement"], packId: "auto_glass" },
  { id: "automotive_repair", label: "Automotive repair", keywords: ["auto repair", "automotive repair", "mechanic", "collision", "body shop", "tire shop", "oil change"], packId: null },
  { id: "roofing", label: "Roofing", keywords: ["roof"], packId: null },
  { id: "hvac", label: "HVAC", keywords: ["hvac", "heating", "air conditioning", "furnace"], packId: null },
  { id: "plumbing", label: "Plumbing", keywords: ["plumb", "drain", "water heater"], packId: null },
  { id: "electrical", label: "Electrical", keywords: ["electric"], packId: null },
  { id: "commercial_cleaning", label: "Commercial cleaning", keywords: ["commercial cleaning", "janitorial", "office cleaning", "cleaning company", "cleaning service"], packId: "commercial_cleaning" },
  { id: "landscaping", label: "Landscaping", keywords: ["landscaping", "lawn care", "lawn service", "grounds maintenance"], packId: "landscaping" },
  { id: "pest_control", label: "Pest control", keywords: ["pest", "exterminat"], packId: null },
  { id: "mobile_detailing", label: "Mobile detailing", keywords: ["detailing", "car wash"], packId: null },
  { id: "construction", label: "Construction", keywords: ["construction", "contractor", "remodel"], packId: null },
  { id: "salon", label: "Salons and barbers", keywords: ["salon", "barber", "hair stylist", "hairstylist", "nail", "beauty", "lash"], packId: "salon" },
  { id: "accounting_tax", label: "Accounting and tax", keywords: ["accounting", "bookkeep", "tax prep", "tax service", "cpa"], packId: null },
  { id: "photography", label: "Photography", keywords: ["photograph"], packId: null },
  { id: "marketing_agency", label: "Marketing agencies", keywords: ["marketing agency", "digital marketing", "advertising agency"], packId: null },
  { id: "professional_services", label: "Professional services", keywords: ["consult", "legal", "law firm", "advisory", "attorney"], packId: null },
  { id: "property_management", label: "Property management", keywords: ["property management", "property manager"], packId: null },
];
export const CUSTOM_INDUSTRY: IndustryRow = { id: "custom", label: "Your kind of business", keywords: [], packId: null };

/** The packs that really exist, so the matrix can be checked against the engine. */
export const PACK_IDS: readonly string[] = INDUSTRY_PACKS.map((p) => p.id);

export function matchIndustry(text: string): IndustryRow {
  const pack = detectIndustry(text);
  if (pack) return INDUSTRIES.find((i) => i.packId === pack.id) ?? CUSTOM_INDUSTRY;
  const d = ` ${text.toLowerCase()} `;
  let best: { r: IndustryRow; n: number } | null = null;
  for (const r of INDUSTRIES) { const n = r.keywords.filter((k) => d.includes(k)).length; if (n > 0 && (!best || n > best.n)) best = { r, n }; }
  return best?.r ?? CUSTOM_INDUSTRY;
}

export type CapabilityState = "available" | "partial" | "requires_authorization" | "demonstration_only" | "unavailable";
export interface CapabilityRow { area: "Acquisition strategy" | "Business listings" | "Research" | "Monitoring" | "Automation"; state: CapabilityState; plain: string }

/** What really works for an industry today. Never more than the code does: no live listing source is connected and live sending does not exist. */
export function capabilitiesFor(industry: IndustryRow, universal = false): CapabilityRow[] {
  const hasPack = industry.packId !== null;
  const plan = hasPack || universal;
  const first = industry.packId === "salon";
  return [
    hasPack
      ? { area: "Acquisition strategy", state: "available", plain: "A ready-made plan exists for this kind of business. It was drafted with AI assistance and has not yet been reviewed by an industry expert, so check it." }
      : universal
        ? { area: "Acquisition strategy", state: "partial", plain: "A general plan is built from your own description. It has no industry-specific knowledge, and it never invents categories: the exact business categories are chosen from the real list once a source is connected." }
        : { area: "Acquisition strategy", state: "partial", plain: "Nodwright could not yet tell who your customers are from what you wrote. Say whether they are businesses, households or government and a general plan can be built. It will not invent categories it cannot check." },
    first
      ? { area: "Business listings", state: "available", plain: "This plan works from your own client records and inquiries, not from public business listings." }
      : plan
        ? { area: "Business listings", state: "requires_authorization", plain: "Public business listings need a data source that has not been connected yet. Until then you can load a finished scan or add businesses yourself." }
        : { area: "Business listings", state: "unavailable", plain: "Public business listings need a plan first. Your own records and imports still work." },
    plan
      ? { area: "Research", state: "partial", plain: "Research reads a business's own public pages for the categories you approve. It is built, but it is not connected to live pages in this release." }
      : { area: "Research", state: "unavailable", plain: "Research follows an approved plan, so it is not available until there is one." },
    { area: "Monitoring", state: "unavailable", plain: "Scheduled scanning is switched off. Nothing is watched between scans you start." },
    { area: "Automation", state: "partial", plain: "Nodwright can prepare drafts for you to approve. Sending goes only to a labelled test provider, and nothing reaches a business." },
  ];
}

// ---- Service area

export type AreaMode = "radius" | "remote" | "regional" | "national";
export interface AreaInput { mode: AreaMode; city?: string; state?: string; zip?: string; radiusMiles?: number }
export type AreaResult =
  | { ok: true; label: string; territory: { center: { lat: number; lon: number }; radiusMiles: number }; note: string }
  | { ok: false; reason: string };

/** Approximate city centres, to the nearest hundredth of a degree. A short list on purpose: a place not on it is reported as not placed yet, never guessed. */
export const CITY_CENTERS: Record<string, { lat: number; lon: number; name: string }> = {
  "atlanta,GA": { lat: 33.749, lon: -84.388, name: "Atlanta" }, "smyrna,GA": { lat: 33.884, lon: -84.514, name: "Smyrna" }, "marietta,GA": { lat: 33.953, lon: -84.55, name: "Marietta" },
  "decatur,GA": { lat: 33.774, lon: -84.296, name: "Decatur" }, "alpharetta,GA": { lat: 34.075, lon: -84.294, name: "Alpharetta" }, "roswell,GA": { lat: 34.023, lon: -84.362, name: "Roswell" },
  "sandy springs,GA": { lat: 33.924, lon: -84.378, name: "Sandy Springs" }, "denver,CO": { lat: 39.739, lon: -104.99, name: "Denver" }, "dallas,TX": { lat: 32.777, lon: -96.797, name: "Dallas" },
  "houston,TX": { lat: 29.76, lon: -95.37, name: "Houston" }, "austin,TX": { lat: 30.267, lon: -97.743, name: "Austin" }, "phoenix,AZ": { lat: 33.448, lon: -112.074, name: "Phoenix" },
  "miami,FL": { lat: 25.762, lon: -80.192, name: "Miami" }, "orlando,FL": { lat: 28.538, lon: -81.379, name: "Orlando" }, "tampa,FL": { lat: 27.951, lon: -82.457, name: "Tampa" },
  "charlotte,NC": { lat: 35.227, lon: -80.843, name: "Charlotte" }, "raleigh,NC": { lat: 35.78, lon: -78.639, name: "Raleigh" }, "nashville,TN": { lat: 36.163, lon: -86.781, name: "Nashville" },
  "birmingham,AL": { lat: 33.521, lon: -86.802, name: "Birmingham" }, "chicago,IL": { lat: 41.878, lon: -87.63, name: "Chicago" }, "los angeles,CA": { lat: 34.052, lon: -118.244, name: "Los Angeles" },
  "seattle,WA": { lat: 47.606, lon: -122.332, name: "Seattle" }, "new york,NY": { lat: 40.713, lon: -74.006, name: "New York" }, "boston,MA": { lat: 42.36, lon: -71.059, name: "Boston" },
};
export const PLACED_CITIES: readonly string[] = Object.values(CITY_CENTERS).map((c) => c.name).sort();
/** "Atlanta, GA" style labels for the places Nodwright can locate, for suggestions in the form. */
export const PLACED_AREAS: readonly { label: string; city: string; state: string }[] = Object.entries(CITY_CENTERS).map(([k, c]) => ({ label: `${c.name}, ${k.split(",")[1]}`, city: c.name, state: k.split(",")[1]! })).sort((a, b) => a.label.localeCompare(b.label));
export const RADIUS_CHOICES = [10, 25, 50, 75] as const;

export function resolveServiceArea(a: AreaInput): AreaResult {
  if (a.mode !== "radius") {
    const what = a.mode === "remote" ? "remote work" : a.mode === "regional" ? "a whole region" : "the whole country";
    return { ok: false, reason: `Finding businesses near you needs a main place and a distance, so ${what} cannot drive a search yet. Choose the place you work from most. Your answer about how you serve customers is kept.` };
  }
  const radius = Math.round(Number(a.radiusMiles ?? 25));
  if (!Number.isFinite(radius) || radius < 5 || radius > 100) return { ok: false, reason: "Choose a distance between 5 and 100 miles." };
  let city = cleanText(a.city, LIMITS.city).toLowerCase(); let state = cleanText(a.state, 2).toUpperCase();
  const zip = cleanText(a.zip, 10);
  if (zip) {
    const z = lookupZip(zip);
    if (!z) return { ok: false, reason: "That postal code is not one Nodwright can place yet. Enter your city and state instead." };
    city = (z.city ?? "").toLowerCase(); state = z.state;
  }
  if (!city || !/^[A-Z]{2}$/.test(state)) return { ok: false, reason: "Enter the city and two-letter state you work from, or a postal code." };
  const hit = CITY_CENTERS[`${city},${state}`];
  if (!hit) return { ok: false, reason: `Nodwright cannot place ${cleanText(a.city || city, LIMITS.city)}, ${state} on the map yet. Nearby cities it can place: ${PLACED_CITIES.slice(0, 6).join(", ")}. Choose one of those, or ask your administrator to add yours.` };
  return { ok: true, label: `${radius} miles around ${hit.name}, ${state}`, territory: { center: { lat: hit.lat, lon: hit.lon }, radiusMiles: radius }, note: "The centre is the approximate middle of the city. Distances are straight lines, not drive time." };
}

// ---- Objectives

export interface ObjectiveRow { id: string; label: string; groups: Group[] }
export const OBJECTIVES: readonly ObjectiveRow[] = [
  { id: "new_customers", label: "Find new customers", groups: ["account", "consumer"] },
  { id: "commercial", label: "Build commercial relationships", groups: ["account"] },
  { id: "contracts", label: "Win recurring contracts", groups: ["account", "procurement"] },
  { id: "repeat", label: "Increase repeat business", groups: ["retention"] },
  { id: "referrals", label: "Generate referrals", groups: ["consumer", "partner"] },
  { id: "partnerships", label: "Discover partnership opportunities", groups: ["partner"] },
  { id: "reconnect", label: "Reconnect with existing customers", groups: ["retention"] },
];

// ---- Answers, validation, review

export interface OnboardingAnswers {
  businessName: string; description: string; services: string; website: string;
  area: AreaInput; idealCustomers: string; objectives: string[]; exclusions: string;
}
export const EMPTY_ANSWERS: OnboardingAnswers = { businessName: "", description: "", services: "", website: "", area: { mode: "radius", radiusMiles: 25 }, idealCustomers: "", objectives: [], exclusions: "" };

/** Everything from the customer is re-cleaned here, whatever the browser sent. */
export function normalizeAnswers(raw: unknown): OnboardingAnswers {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const a = (r.area && typeof r.area === "object" ? r.area : {}) as Record<string, unknown>;
  const mode: AreaMode = a.mode === "remote" || a.mode === "regional" || a.mode === "national" ? a.mode : "radius";
  const objs = Array.isArray(r.objectives) ? r.objectives.filter((x): x is string => typeof x === "string" && OBJECTIVES.some((o) => o.id === x)) : [];
  const website = cleanText(r.website, LIMITS.website);
  return {
    businessName: cleanText(r.businessName, LIMITS.name), description: cleanText(r.description, LIMITS.description), services: cleanText(r.services, LIMITS.services),
    website: /^https?:\/\/[^\s]+$/i.test(website) || website === "" ? website : "",
    area: { mode, city: cleanText(a.city, LIMITS.city), state: cleanText(a.state, 2).toUpperCase(), zip: cleanText(a.zip, 10), radiusMiles: Number.isFinite(Number(a.radiusMiles)) ? Number(a.radiusMiles) : 25 },
    idealCustomers: cleanText(r.idealCustomers, LIMITS.ideal), objectives: [...new Set(objs)].slice(0, LIMITS.objectives), exclusions: cleanText(r.exclusions, LIMITS.exclusions),
  };
}

export interface Clarifications { required: string[]; improves: string[]; later: string[] }
export interface PlanTarget { label: string; plain: string; state: "ready_when_source_connected" | "categories_to_choose" | "your_own_records" | "needs_your_own_key" | "switched_off" | "not_available"; }
export interface ReadinessRow { id: "profile" | "strategy_valid" | "strategy_confirmed" | "source" | "research" | "monitoring" | "communication" | "operational"; label: string; state: "yes" | "no" | "not_connected" | "off" | "not_needed" | "separate"; plain: string }
export interface PlanReview {
  industry: { id: string; label: string; support: "strategy" | "universal" | "custom" };
  headline: string;
  understanding: string;
  targets: PlanTarget[];
  area: { ok: boolean; label: string; note: string };
  objectives: { id: string; label: string; state: "supported" | "not_for_this_plan"; plain: string }[];
  qualification: string[]; exclusions: string[]; approach: string; limitations: string[];
  capabilities: CapabilityRow[]; clarifications: Clarifications;
  canActivate: boolean; activationBlockers: string[];
  strategy: AcquisitionStrategy | null;
  /** Eight separate answers instead of one misleading status. */
  readiness: ReadinessRow[];
}

const STATE_PLAIN: Record<string, PlanTarget["state"]> = { validated: "ready_when_source_connected", needs_taxonomy: "ready_when_source_connected", unavailable: "not_available", first_party: "your_own_records", procurement: "needs_your_own_key" };
const TARGET_PLAIN: Record<string, string> = {
  categories_to_choose: "A listing source must be connected first. Then you pick the exact business categories from the real list. Not searched yet.",
  ready_when_source_connected: "Will be searched in public business listings once a listing source is connected. Not searched yet.",
  your_own_records: "Uses your own client records and inquiries. Nothing is looked up about people outside your records.",
  needs_your_own_key: "Looks at public bid notices once you add your own access key. Not switched on.",
  switched_off: "Switched off because it does not match the goals you chose.",
  not_available: "No matching category exists in the data source, so this is left out rather than guessed.",
};

export function buildPlanReview(input: unknown, opts: { confirmed?: boolean } = {}): PlanReview {
  const a = normalizeAnswers(input);
  const text = [a.description, a.services].filter(Boolean).join(". ");
  const industry = matchIndustry(text);
  const area = resolveServiceArea(a.area);
  const pack = industry.packId !== null;
  const clar: Clarifications = {
    required: [], improves: [],
    later: ["Who you may contact, and how. This is a separate decision and is never switched on here.", "How often to scan, and your daily limits (Autopilot settings)."],
  };
  if (a.businessName.length < 2) clar.required.push("What is your business called?");
  if (a.description.length < 10) clar.required.push("In a sentence or two, what does your business do?");
  if (!area.ok) clar.required.push(area.reason);
  if (!a.idealCustomers) clar.improves.push("Who would you most like as customers? This sharpens which categories are searched.");
  if (a.objectives.length === 0) clar.improves.push("What do you want most? With no choice, all goals that fit your plan are kept.");
  if (!a.website) clar.improves.push("A website is optional. It is not read in this release.");

  let strategy: AcquisitionStrategy | null = null;
  const blockers = [...clar.required];
  if (pack && a.description.length >= 10) {
    const combined = [text, a.idealCustomers && `Ideal customers: ${a.idealCustomers}`].filter(Boolean).join(". ");
    const draft = proposeStrategy({ description: combined, territory: area.ok ? area.territory : undefined });
    if (draft.industryId === industry.packId) {
      const groups = new Set<Group>(OBJECTIVES.filter((o) => a.objectives.includes(o.id)).flatMap((o) => o.groups));
      if (groups.size) for (const c of draft.categories) if (!groups.has(c.group)) c.enabled = false;
      const ex = a.exclusions.split(/[;\n]+/).map((s) => s.trim()).filter(Boolean).slice(0, LIMITS.exclusionLines);
      if (ex.length) draft.exclusions = [...draft.exclusions, ...ex.map((x) => x.slice(0, 200))];
      strategy = draft;
    }
  }
  let universal = false;
  if (!pack && a.description.length >= 10) {
    // No ready-made pack: build a general plan from the customer's own words. Who the customers are comes from what they wrote and the goals
    // they chose; only if neither says, from a stated starting assumption about the kind of business.
    const said = inferGroups([text, a.idealCustomers].filter(Boolean).join(". "));
    const chosen = OBJECTIVES.filter((o) => a.objectives.includes(o.id)).flatMap((o) => o.groups);
    const named = [...new Set<Group>([...said, ...chosen])];
    const assumed = named.length === 0 ? [...(INDUSTRY_GROUP_HINTS[industry.id] ?? [])] : [];
    const draft = proposeUniversalStrategy({ description: text, territory: area.ok ? area.territory : undefined, groups: named.length ? named : assumed, assumed: named.length === 0 && assumed.length > 0, industryLabel: industry.id === "custom" ? undefined : industry.label });
    if (draft) {
      universal = true;
      const groups = new Set<Group>(chosen);
      if (groups.size) for (const c of draft.categories) if (!groups.has(c.group)) c.enabled = false;
      const ex = a.exclusions.split(/[;\n]+/).map((x) => x.trim()).filter(Boolean).slice(0, LIMITS.exclusionLines);
      if (ex.length) draft.exclusions = [...draft.exclusions, ...ex.map((x) => x.slice(0, 200))];
      strategy = draft;
    } else blockers.push("Nodwright could not tell who your customers are. Say whether they are businesses, households or government, in your description or in who you want.");
  }
  if (pack && !strategy && a.description.length >= 10) blockers.push("Your description does not clearly match a ready-made plan. Add a little about what you sell or who you serve.");

  const targets: PlanTarget[] = strategy ? strategy.categories.map((c) => {
    const state = !c.enabled && c.status !== "unavailable" && !objectiveKept(c.group, a.objectives) ? "switched_off" : universal && c.status === "needs_taxonomy" ? "categories_to_choose" : STATE_PLAIN[c.status] ?? "not_available";
    return { label: c.label, plain: `${c.rationale} ${TARGET_PLAIN[state]}`, state };
  }) : [];
  const objectives = a.objectives.length ? OBJECTIVES.filter((o) => a.objectives.includes(o.id)).map((o) => {
    const ok = !!strategy && strategy.categories.some((c) => o.groups.includes(c.group));
    return { id: o.id, label: o.label, state: ok ? "supported" as const : "not_for_this_plan" as const, plain: ok ? "This plan has categories for it. They start working once their data source is connected." : pack ? "This plan has no category for this goal, so it is not pursued." : "Not available until a plan exists for your industry." };
  }) : [];
  const limitations = [
    "No public listing source is connected, so nothing has been searched and no businesses have been found.",
    "A business being listed publicly is not a sign that it wants to buy.",
    "Nothing is sent to anyone. Permission to contact is recorded separately, one business at a time.",
    ...(pack ? ["The plan's categories were drafted with AI assistance and have not yet been reviewed by an industry expert."] : []),
    ...(universal ? ["This is a general plan. It has no industry-specific knowledge, so check who it looks for.", "Business categories are not chosen yet. They are picked from the real list when a listing source is connected, so it cannot search until then."] : []),
  ];
  const canActivate = blockers.length === 0 && !!strategy && area.ok;
  const label = INDUSTRIES.find((i) => i.id === industry.id)?.label ?? industry.label;
  return {
    industry: { id: industry.id, label, support: pack ? "strategy" : universal ? "universal" : "custom" },
    headline: strategy ? `Looking for ${targets.filter((t) => t.state !== "switched_off" && t.state !== "not_available").map((t) => t.label.toLowerCase()).slice(0, 4).join(", ") || "customers from your own records"}` : "Your plan is not ready to review yet",
    understanding: strategy ? strategy.understanding : pack ? "Add a little more about what you do." : a.description ? `You described a business of its own kind: “${a.description.slice(0, 160)}”. Nodwright has no ready-made plan for it.` : "Describe your business to begin.",
    targets, area: { ok: area.ok, label: area.ok ? area.label : "Not set", note: area.ok ? area.note : area.reason }, objectives,
    qualification: strategy ? strategy.qualificationCriteria : [], exclusions: strategy ? strategy.exclusions : [],
    approach: strategy ? approachFor(strategy) : "Once a plan is reviewed, Nodwright can look for matching businesses from a connected source, show the evidence for each, and recommend one next step. You decide who, if anyone, is contacted.",
    limitations, capabilities: capabilitiesFor(industry, universal), clarifications: clar, canActivate, activationBlockers: blockers, strategy,
    readiness: readinessFor({ a, area, strategy, canActivate, blockers, confirmed: !!opts.confirmed }),
  };
}
function readinessFor(i: { a: OnboardingAnswers; area: AreaResult; strategy: AcquisitionStrategy | null; canActivate: boolean; blockers: string[]; confirmed: boolean }): ReadinessRow[] {
  const profile = i.a.businessName.length >= 2 && i.a.description.length >= 10 && i.area.ok;
  const ownOnly = !!i.strategy && i.strategy.categories.filter((c) => c.enabled).every((c) => c.source.startsWith("first_party"));
  const dir = !!i.strategy && i.strategy.categories.some((c) => c.enabled && c.source === "overture_places");
  const missing = [...(dir ? ["a connected listing source", "categories chosen from the real list"] : []), "your confirmation"].filter((m) => m !== "your confirmation" || !i.confirmed);
  return [
    { id: "profile", label: "Business profile complete", state: profile ? "yes" : "no", plain: profile ? "Name, description and place are set." : "Name, description or place is still missing." },
    { id: "strategy_valid", label: "Strategy valid", state: i.canActivate ? "yes" : "no", plain: i.canActivate ? "It passed Nodwright's checks. Valid means it makes sense, not that it can search yet." : (i.blockers[0] ?? "Not valid yet.") },
    { id: "strategy_confirmed", label: "Strategy confirmed by you", state: i.confirmed ? "yes" : "no", plain: i.confirmed ? "You confirmed it." : "Not yet. You confirm on this screen." },
    { id: "source", label: "Discovery source available", state: ownOnly ? "not_needed" : "not_connected", plain: ownOnly ? "Not needed. This plan uses your own records." : "No public listing source is connected. Connecting one needs separate authorization." },
    { id: "research", label: "Research available", state: "not_connected", plain: "Built, but not connected to live pages in this release." },
    { id: "monitoring", label: "Monitoring available", state: "off", plain: "Scheduled scanning is off. Nothing is watched between scans you start." },
    { id: "communication", label: "Communication authorized", state: "separate", plain: "Decided separately, one business at a time, in Autopilot. Setup never changes it." },
    { id: "operational", label: "Acquisition operational", state: "no", plain: `Not yet. Still needed: ${missing.join("; ") || "a scan"}.` },
  ];
}
const objectiveKept = (group: Group, ids: string[]) => ids.length === 0 || OBJECTIVES.some((o) => ids.includes(o.id) && o.groups.includes(group));
function approachFor(s: AcquisitionStrategy): string {
  const own = s.categories.some((c) => c.enabled && c.source.startsWith("first_party"));
  const dir = s.categories.some((c) => c.source === "overture_places");
  return [dir ? "Search public business listings in your area for the categories you approve, once a listing source is connected." : "", own ? "Use your own client records and inquiries." : "", "Research each business from its own public pages before any decision.", "Recommend one next step per business. You approve any message, and sending is test-only."].filter(Boolean).join(" ");
}

/** Turns the reviewed preview into the owner-reviewed strategy the engine requires. Never enables a channel. */
export function reviewedStrategyFrom(plan: PlanReview, reviewer: string): { ok: true; strategy: AcquisitionStrategy } | { ok: false; errors: string[] } {
  if (!plan.canActivate || !plan.strategy) return { ok: false, errors: plan.activationBlockers.length ? plan.activationBlockers : ["the plan is not ready"] };
  const r = reviewStrategy(plan.strategy, { reviewedBy: reviewer });
  return r.ok ? { ok: true, strategy: r.strategy } : r;
}
