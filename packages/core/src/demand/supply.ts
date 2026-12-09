import { LEXICON, lexiconById, type LexiconIndustry } from "./lexicon";
import { MAX_RADIUS_MILES, type GeoPoint, type SupplyProfile } from "./types";

/** Widely used equivalent names for common trades, applied to services read from free text (custom industries). Each group is interchangeable in everyday use. */
const EQUIVALENT_GROUPS: string[][] = [
  ["pressure washing", "power washing", "pressure wash", "soft washing", "exterior wash", "building wash"],
  ["graffiti removal", "graffiti abatement", "graffiti cleanup"],
  ["window cleaning", "window washing"],
  ["pest control", "exterminator", "extermination"],
  ["snow removal", "snow plowing"],
  ["junk removal", "hauling"],
  ["painting", "painter"],
];
export function equivalents(service: string): string[] {
  const s = service.toLowerCase().replace(/^(?:commercial|residential|general|local|professional)\s+/, "");
  const g = EQUIVALENT_GROUPS.find((grp) => grp.includes(s)); return unique([service, ...(g ?? [])]);
}
type Cat = SupplyProfile["customerCategories"][number];
const has = (text: string, phrase: string) => text.includes(phrase.toLowerCase());
const tidy = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const unique = <T,>(a: T[]) => [...new Set(a)];

function detectIndustry(text: string): LexiconIndustry | null {
  let best: { ind: LexiconIndustry; score: number } | null = null;
  for (const ind of LEXICON) {
    const score = ind.cues.filter((c) => has(text, c)).length;
    if (score > 0 && (!best || score > best.score)) best = { ind, score };
  }
  return best?.ind ?? null;
}

const VERB = "(?:provide|offer|do|install|repair|replace|clean|build|maintain|prepare|sell|service|handle|specialize in|perform)";
function extractCustomServices(text: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`\\b(?:we|i)\\s+${VERB}\\s+([^.;]+?)(?:\\s+(?:within|near|in|around|for|across)\\b|[.;]|$)`, "gi");
  for (const m of text.matchAll(re)) {
    for (const part of m[1]!.split(/,|\band\b|\bor\b/)) {
      const t = tidy(part).replace(/^(?:a|an|the|all|any|our)\s+/, "");
      if (t.length >= 3 && t.length <= 60 && !/^(?:not|n't)/.test(t)) out.push(t);
    }
  }
  return unique(out).slice(0, 12);
}

/**
 * Deterministic supply-profile parser (AI-off path). It structures what the owner wrote and flags every consequential inference
 * for confirmation. It never invents licenses, capacity, availability or services the owner did not state.
 */
export function parseSupply(description: string, opts: { center?: GeoPoint | null; confirmedBy?: string | null } = {}): SupplyProfile {
  const text = tidy(description);
  const needs: string[] = [];
  const ind = detectIndustry(text);

  // Exclusions first, so excluded words are not read as offered services.
  const excludedServices: string[] = [];
  for (const m of text.matchAll(/\b(?:we|i)\s+(?:don't|do not|dont|never)\s+(?:do|offer|provide|handle|service)\s+([^.;]+)/g)) {
    for (const part of m[1]!.split(/,|\band\b|\bor\b/)) { const t = tidy(part); if (t) excludedServices.push(t); }
  }
  const positiveText = text.replace(/\b(?:we|i)\s+(?:don't|do not|dont|never)\s+(?:do|offer|provide|handle|service)\s+[^.;]+/g, " ");

  let services: string[] = [];
  const serviceSynonyms: Record<string, string[]> = {};
  if (ind) {
    for (const s of ind.services) {
      if (s.synonyms.some((syn) => has(positiveText, syn)) && !excludedServices.some((x) => s.synonyms.some((syn) => has(x, syn)))) {
        services.push(s.id);
        serviceSynonyms[s.id] = s.synonyms;
      }
    }
    if (services.length === 0) {
      // Nothing specific stated: offer the industry's services as a proposal, but require confirmation.
      services = ind.services.filter((s) => !excludedServices.some((x) => s.synonyms.some((syn) => has(x, syn)))).map((s) => s.id);
      for (const s of ind.services) if (services.includes(s.id)) serviceSynonyms[s.id] = s.synonyms;
      needs.push("Services were inferred from the industry; confirm which you actually offer.");
    }
  } else {
    services = extractCustomServices(positiveText);
    for (const s of services) serviceSynonyms[s] = equivalents(s);
    needs.push("This industry has no built-in profile; confirm the services we read from your description.");
    if (services.length === 0) needs.push("No services could be read from the description; describe what you do, for example: we install ...");
  }

  const radiusM = text.match(/within\s+(\d{1,3})\s*(?:miles?|mi)\b/);
  let radiusMiles: number | null = radiusM ? Number(radiusM[1]) : null;
  if (radiusMiles !== null && (radiusMiles <= 0 || radiusMiles > MAX_RADIUS_MILES)) { needs.push(`Service radius ${radiusMiles} miles is outside the supported range (1-${MAX_RADIUS_MILES}).`); radiusMiles = null; }
  const areaM = description.match(/\b(?:near|around|in|serving|from)\s+((?:[A-Z][a-zA-Z.'-]+)(?:\s+[A-Z][a-zA-Z.'-]+){0,3}(?:,\s*[A-Z]{2})?)/);
  const afterMiles = description.match(/\bwithin\s+\d{1,3}\s*(?:miles?|mi)\s+of\s+((?:[A-Z][a-zA-Z.'-]+)(?:\s+[A-Z][a-zA-Z.'-]+){0,3}(?:,\s*[A-Z]{2})?)/);
  const areaText = (afterMiles?.[1] ?? areaM?.[1] ?? null)?.trim() ?? null;
  if (!areaText) needs.push("No service area was found; add a city and radius.");
  else if (!opts.center) needs.push(`Confirm the map location for "${areaText}".`);
  if (areaText && radiusMiles === null) needs.push("No service radius was stated; choose one.");

  const cats: Cat[] = [];
  if (/\b(commercial|business customers|businesses|b2b|offices?)\b/.test(text)) cats.push("commercial");
  if (/\bfleets?\b/.test(text)) cats.push("fleet");
  if (/\b(homeowners?|homes?|residential|consumers?|individuals?|households?|drivers?|motorists?|residents?|vehicle owners?|car owners?)\b/.test(text)) cats.push("consumer");
  if (/\bproperty manag/.test(text)) cats.push("property_manager");
  if (/\b(government|public sector|municipal|city contracts?|county contracts?)\b/.test(text)) cats.push("public_sector");
  if (/\breferral|partners?\b/.test(text)) cats.push("referral_partner");
  let customerCategories = unique(cats);
  if (customerCategories.length === 0) {
    customerCategories = ind ? [...ind.defaultCustomerCategories] : [];
    needs.push("Customer types were inferred; confirm who you want to serve.");
  }

  const mobile = /\b(mobile|we come to you|on-?site|at your location)\b/.test(text) ? true : /\b(shop only|in-?shop only|bring (?:it|the vehicle) to us)\b/.test(text) ? false : null;
  const emergency = /\b(24\/7|24 hour|emergency|same[- ]day|after[- ]hours)\b/.test(text) ? true : null;
  const minM = text.match(/\bminimum(?:\s+job)?(?:\s+(?:of|is|value))?\s+\$?([\d,]{2,9})\b/);
  const minimumJobValueCents = minM ? Number(minM[1]!.replace(/,/g, "")) * 100 : null;
  if (/\blicen[sc]ed\b/.test(text)) needs.push("You mentioned being licensed; enter the license type and number so they can be checked. None is recorded until you do.");
  if (ind && ind.id !== "custom") needs.push(`We read this as ${ind.label}; confirm.`);

  const excludedCustomerCategories: string[] = [];
  if (/\b(?:no|not|don't|do not)\s+(?:residential|homeowners?|consumers?)\b/.test(text) && !/\bnot only\b/.test(text)) { excludedCustomerCategories.push("consumer"); customerCategories = customerCategories.filter((c) => c !== "consumer"); }
  if (/\b(?:no|not|don't|do not)\s+(?:commercial|businesses)\b/.test(text)) { excludedCustomerCategories.push("commercial"); customerCategories = customerCategories.filter((c) => c !== "commercial"); }

  return {
    industry: ind?.id ?? "custom",
    industryLabel: ind?.label ?? (description.match(/\b(?:own|run|operate)\s+an?\s+([a-z][a-z -]{2,40}?)\s+(?:business|company|firm|service)/i)?.[1]?.trim() ?? "Custom service"),
    services: unique(services), serviceSynonyms, excludedServices: unique(excludedServices), customerCategories, excludedCustomerCategories,
    areaText, center: opts.center ?? null, radiusMiles, mobileService: mobile, emergencyService: emergency,
    licenses: [], minimumJobValueCents, needsConfirmation: needs, confirmedBy: opts.confirmedBy ?? null,
  };
}

/** A profile may drive a search only after a person confirmed it AND every consequential field is present. */
export function supplyReadiness(p: SupplyProfile): { ready: boolean; blockers: string[] } {
  const b: string[] = [];
  if (!p.confirmedBy) b.push("not confirmed by a person");
  if (p.services.length === 0) b.push("no services");
  if (!p.center || p.radiusMiles === null) b.push("no confirmed service area and radius");
  return { ready: b.length === 0, blockers: b };
}

export { lexiconById };
