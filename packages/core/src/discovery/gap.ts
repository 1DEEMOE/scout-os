/**
 * Opportunity Gap Intelligence. Industry-adaptive, evidence-backed, and strict about one distinction:
 *   DOCUMENTED DEMAND  = a source states that someone is seeking this kind of service (a published vendor call, an open public solicitation), quoted with its source.
 *   POTENTIAL RELEVANCE = the business operates in a way that MAY involve the customer's service. It is never a need, a purchase decision or an existing-vendor claim.
 * No fleet size, spend, unmet need, vendor relationship or decision is ever stated unless a quoted source states it. Industry packs below are assistant-authored starting points [A], not human-reviewed knowledge.
 */
export interface Topic { id: string; words: RegExp; claim: string }
export interface GapPack {
  id: string; label: string;
  /** appointment-style businesses win consumers from their own records; there is no public-directory gap to find */ firstPartyOnly: boolean;
  topics: Topic[]; serviceWords: RegExp;
  /** topic id -> interpretation text. Always "may", never "needs". */ potential: Record<string, string>;
}
const generic: Topic[] = [
  { id: "commercial", words: /\bcommercial\b/i, claim: "The site mentions commercial customers or services" },
  { id: "locations", words: /\b(\d+|several|multiple) (locations|branches|offices|sites)\b/i, claim: "The site mentions multiple locations" },
];
export const GAP_PACKS: Record<string, GapPack> = {
  auto_glass: { id: "auto_glass", label: "Mobile auto glass", firstPartyOnly: false, serviceWords: /\b(auto(motive)? glass|windshield|windscreen|vehicle glass|glass (repair|replacement))\b/i,
    topics: [...generic, { id: "fleet", words: /\bfleets?\b/i, claim: "The site mentions fleets" }, { id: "dealership", words: /\b(dealership|dealer)s?\b/i, claim: "The site mentions dealerships" }, { id: "rental", words: /\b(car |vehicle )?rentals?\b/i, claim: "The site mentions rentals" }, { id: "delivery", words: /\b(delivery|courier|logistics)\b/i, claim: "The site mentions delivery or logistics" }, { id: "maintenance", words: /\b(vehicle |fleet )?(repair|maintenance)\b/i, claim: "The site mentions repair or maintenance" }],
    potential: { fleet: "Its own site mentions fleets, so it may operate vehicles that involve glass work. The site does not say how many, or who handles it today.", dealership: "Its own site mentions dealerships, so it may handle vehicles that involve glass work. This is not a sign it wants a new vendor.", rental: "Its own site mentions rentals, so it may maintain vehicles that involve glass work. Nothing says it needs a vendor.", delivery: "Its own site mentions delivery or logistics, so it may run vehicles. How many, and who services them, is not stated.", maintenance: "Its own site mentions vehicle repair or maintenance, so it may be a partner rather than a customer. That is a match on description only.", locations: "It may operate from more than one location, which could matter for a mobile service. Number and places are not confirmed.", commercial: "It describes commercial work, so it may fit your wish for business customers. That is a match on description only." } },
  commercial_cleaning: { id: "commercial_cleaning", label: "Commercial cleaning", firstPartyOnly: false, serviceWords: /\b(janitorial|custodial|commercial cleaning|office cleaning|cleaning services?)\b/i,
    topics: [...generic, { id: "office", words: /\b(offices?|headquarters|workplace)\b/i, claim: "The site mentions offices" }, { id: "property_mgmt", words: /\bproperty management\b/i, claim: "The site mentions property management" }, { id: "opening", words: /\b(grand opening|now open|new (office|location|facility)|relocat\w+|expanding)\b/i, claim: "The site mentions an opening, move or expansion" }, { id: "facility", words: /\b(facility|facilities|building)s?\b/i, claim: "The site mentions facilities or buildings" }],
    potential: { office: "Its own site mentions offices, so it may have space that is cleaned. Who cleans it today is not stated.", property_mgmt: "It mentions property management, so it may arrange services for several buildings. That is a possible partner, not a stated need.", opening: "It mentions an opening, move or expansion, which may involve new space. Whether cleaning is being sourced is not stated.", facility: "It mentions facilities or buildings it may maintain. Nothing says cleaning is needed.", locations: "It may operate from more than one site. Number and places are not confirmed.", commercial: "It describes commercial work, so it may fit your wish for business customers. Description match only." } },
  landscaping: { id: "landscaping", label: "Landscaping and grounds", firstPartyOnly: false, serviceWords: /\b(landscap\w+|grounds (maintenance|keeping)|lawn (care|maintenance)|mowing)\b/i,
    topics: [...generic, { id: "property_mgmt", words: /\b(property management|hoa|homeowners association)\b/i, claim: "The site mentions property management or an HOA" }, { id: "development", words: /\b(development|apartments?|communit(y|ies)|campus|business park|shopping center)\b/i, claim: "The site mentions a property or development" }, { id: "grounds", words: /\bgrounds\b/i, claim: "The site mentions grounds" }],
    potential: { property_mgmt: "It mentions property management or an HOA, so it may oversee grounds. Who maintains them today is not stated.", development: "It mentions a property or development that may have grounds to maintain. No need is stated.", grounds: "It mentions grounds it may maintain. Nothing says a vendor is wanted.", locations: "It may operate several sites. Number and places are not confirmed.", commercial: "It describes commercial work, so it may fit your wish for business customers. Description match only." } },
  professional_services: { id: "professional_services", label: "Professional services", firstPartyOnly: false, serviceWords: /\b(consulting|advisory|accounting|legal|marketing|it services|bookkeeping)\b/i,
    topics: [...generic, { id: "expansion", words: /\b(expand\w*|now hiring|new (office|location|practice)|opening)\b/i, claim: "The site mentions expansion or growth" }, { id: "partner", words: /\b(partner(s|ship)?|referral|alliance)\b/i, claim: "The site mentions partners or referrals" }],
    potential: { expansion: "It mentions expansion, which may bring new service needs. None is stated.", partner: "It mentions partners or referrals, so it may be open to a complementary partnership. That is not an invitation.", locations: "It may operate from several offices. Not confirmed.", commercial: "It describes business-facing work. Description match only." } },
  salon: { id: "salon", label: "Salon and appointment business", firstPartyOnly: true, serviceWords: /\b(hair|salon|barber|nail|spa|beauty)\b/i, topics: [], potential: {} },
};
export const genericPack: GapPack = { id: "generic", label: "Custom business", firstPartyOnly: false, serviceWords: /$^/, topics: generic, potential: { locations: "It may operate from more than one location. Not confirmed.", commercial: "It describes commercial work, so it may fit your wish for business customers. Description match only." } };
export const packFor = (industry: string | null | undefined): GapPack => (industry && GAP_PACKS[industry]) || genericPack;

const DEMAND = /\b(request for (quotes?|quotations?|proposals?|bids?)|rfq|rfp|invitation (to|for) bid|seeking (qualified |local |approved )?(vendors?|suppliers?|contractors?|subcontractors?|bids?|partners?)|vendor (registration|application|portal|onboarding)|(now )?accepting (bids|proposals|vendor applications)|become an? (approved |preferred )?(vendor|supplier|subcontractor))\b/i;
export interface GapSignal { kind: "documented_demand" | "potential_relevance"; text: string; factIds: string[]; sourceUrl?: string }
export interface GapAssessment { documentedDemand: GapSignal[]; potentialRelevance: GapSignal[]; unknowns: string[]; summary: string; firstPartyOnly: boolean }
export interface GapFact { id: string; topic: string; quote: string; url: string; usable: boolean }

/** A sentence is documented demand only if it is a published call for vendors AND names this industry's service. */
export const isDemandSentence = (pack: GapPack, s: string) => DEMAND.test(s) && pack.serviceWords.test(s);

/** Facts in, assessment out. Only facts flagged usable (entity confirmed or probable, not hedged, not negated, not stale) can support anything. */
export function assessGap(pack: GapPack, facts: GapFact[]): GapAssessment {
  if (pack.firstPartyOnly) return { documentedDemand: [], potentialRelevance: [], unknowns: ["Which of your own customers are due to rebook"], firstPartyOnly: true,
    summary: "This kind of business grows from its own customers (rebooking, unfilled appointments, referrals), not from a public business directory. Connect your own customer records to find those." };
  const usable = facts.filter((f) => f.usable); const documented: GapSignal[] = []; const potential: GapSignal[] = [];
  for (const f of usable) if (f.topic === "demand_signal") documented.push({ kind: "documented_demand", text: `Its own site publishes a call for vendors that names this service: "${f.quote.slice(0, 200)}"`, factIds: [f.id], sourceUrl: f.url });
  const seen = new Set<string>(); for (const t of Object.keys(pack.potential)) { const ids = usable.filter((f) => f.topic === t).map((f) => f.id); if (ids.length && !seen.has(t)) { seen.add(t); potential.push({ kind: "potential_relevance", text: pack.potential[t]!, factIds: ids.slice(0, 3) }); } }
  const unknowns = ["Whether it needs your service", "Who it uses today", "Who makes the decision", "Fleet, site or volume counts (unless quoted)"];
  const summary = documented.length ? "A source states demand for this service. Check the quote and the date before acting." : potential.length ? "Nothing documents demand yet. Some of what the business says may be relevant to your service." : "Nothing found yet that links this business to your service.";
  return { documentedDemand: documented, potentialRelevance: potential, unknowns, summary, firstPartyOnly: false };
}

/** Public solicitations (e.g. SAM.gov) are documented demand by definition, but only when the notice itself is open and evaluated as relevant by the connector. */
export function gapFromNotice(n: { title: string; url: string | null; verdict: string; eligibility: "eligible" | "ineligible" | "unknown"; deadline: string | null; noticeId: string }): GapSignal | null {
  if (n.verdict !== "relevant" && n.verdict !== "eligibility_unconfirmed") return null;
  const elig = n.eligibility === "eligible" ? "eligibility looks fine" : n.eligibility === "unknown" ? "eligibility is not confirmed" : "you may not be eligible";
  return { kind: "documented_demand", text: `Open public solicitation "${n.title.slice(0, 160)}"${n.deadline ? `, responses due ${n.deadline.slice(0, 10)}` : ""}; ${elig}.`, factIds: [n.noticeId], sourceUrl: n.url ?? undefined };
}
