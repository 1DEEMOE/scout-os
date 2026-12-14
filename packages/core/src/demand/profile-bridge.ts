import { resolveServiceArea, normalizeAnswers, type OnboardingAnswers } from "../discovery/acquisition-onboarding";
import { equivalents, parseSupply, supplyReadiness } from "./supply";
import type { SupplyProfile } from "./types";

/**
 * The bridge between onboarding and the Client Search Engine. The owner's reviewed onboarding answers (plus an explicit services confirmation) become the
 * structured profile that drives a search. Nothing here searches, calls a model, or reaches the network.
 *
 * Rules, enforced and tested:
 *  - a profile drives a search only after a person confirmed the services (`ServiceConfirmation`); until then `ready` is false with plain reasons;
 *  - the territory is never invented: a place that cannot be placed, or a coverage mode that is not a place and a distance, blocks the search and says so;
 *  - preferences are preferences: ideal customers narrow what is shown, they are never evidence that demand exists;
 *  - owner text is data: it is re-cleaned by `normalizeAnswers`, never executed, never used to widen what a source may be asked.
 */
export type CustomerType = SupplyProfile["customerCategories"][number];
export const CUSTOMER_TYPES: readonly { id: CustomerType; label: string }[] = [
  { id: "consumer", label: "Homeowners and individuals" }, { id: "commercial", label: "Local businesses" }, { id: "fleet", label: "Fleets" },
  { id: "property_manager", label: "Property managers" }, { id: "public_sector", label: "Government and public contracts" }, { id: "referral_partner", label: "Referral partners" },
];
export type DeliveryMode = "mobile" | "in_shop" | "remote" | "both";

/** What the owner explicitly confirmed on the "your services" step. Stored with the reviewed plan. */
export interface ServiceConfirmation {
  /** Services the owner offers: suggestions they kept plus any they typed. */
  services: string[];
  /** Words the owner says mean the same thing, per service (optional). */
  synonyms: Record<string, string[]>;
  /** Services they do NOT do, so they are never matched. */
  excluded: string[];
  customerTypes: CustomerType[];
  delivery: DeliveryMode | null;
  confirmedBy: string; confirmedAt: string;
}

const clean = (s: unknown, max: number): string => (typeof s === "string" ? s.replace(/[^\p{L}\p{N} &'/.,-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max).toLowerCase() : "");
export function normalizeConfirmation(raw: unknown, actor: string, now: string): ServiceConfirmation {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = (x: unknown, n: number, w: number) => [...new Set((Array.isArray(x) ? x : []).map((v) => clean(v, w)).filter(Boolean))].slice(0, n);
  const synonyms: Record<string, string[]> = {};
  if (r.synonyms && typeof r.synonyms === "object") for (const [k, v] of Object.entries(r.synonyms as Record<string, unknown>).slice(0, 12)) { const key = clean(k, 60); if (key) synonyms[key] = list(v, 8, 60); }
  const types = list(r.customerTypes, 6, 20).filter((t): t is CustomerType => CUSTOMER_TYPES.some((c) => c.id === t));
  const d = r.delivery;
  return { services: list(r.services, 12, 60), synonyms, excluded: list(r.excluded, 8, 60), customerTypes: types, delivery: d === "mobile" || d === "in_shop" || d === "remote" || d === "both" ? d : null, confirmedBy: actor, confirmedAt: now };
}

export interface ProposedProfile {
  /** What Nodwright understood from the description, to be shown for confirmation before anything consequential changes. */
  industryLabel: string; supportedIndustry: boolean;
  suggestedServices: string[]; excluded: string[]; customerTypes: CustomerType[]; delivery: DeliveryMode | null;
  territory: { ok: boolean; label: string; note: string };
  needsConfirmation: string[];
}
export interface ProfileResult {
  ready: boolean; blockers: string[]; supply: SupplyProfile; proposed: ProposedProfile;
  /** Plain-language statement of what the search will and will not look for. */
  summary: string;
}

const textOf = (a: OnboardingAnswers) => [a.description, a.services && `We offer ${a.services}.`, a.idealCustomers && `Our customers are ${a.idealCustomers}.`, a.exclusions && /\b(don't|do not|never)\b/i.test(a.exclusions) ? a.exclusions : a.exclusions && `We don't do ${a.exclusions}.`].filter(Boolean).join(" ");

/** Propose a structured profile from ordinary-language answers. Pure and deterministic. */
export function proposeProfile(answers: unknown): { proposed: ProposedProfile; supply: SupplyProfile } {
  const a = normalizeAnswers(answers);
  const area = resolveServiceArea(a.area);
  const supply = parseSupply(textOf(a), { center: area.ok ? area.territory.center : null, confirmedBy: null });
  if (area.ok) { supply.radiusMiles = area.territory.radiusMiles; supply.areaText = area.label; supply.needsConfirmation = supply.needsConfirmation.filter((n) => !/service area|service radius|map location/i.test(n)); }
  const delivery: DeliveryMode | null = supply.mobileService === true ? "mobile" : supply.mobileService === false ? "in_shop" : null;
  return {
    supply,
    proposed: {
      industryLabel: supply.industryLabel, supportedIndustry: supply.industry !== "custom", suggestedServices: supply.services, excluded: supply.excludedServices, customerTypes: supply.customerCategories, delivery,
      territory: area.ok ? { ok: true, label: area.label, note: area.note } : { ok: false, label: "", note: area.reason }, needsConfirmation: supply.needsConfirmation,
    },
  };
}

/** The profile that drives a search: the proposal with the owner's confirmed services applied. Not ready until confirmed and placed. */
export function buildSearchProfile(answers: unknown, confirmation: ServiceConfirmation | null): ProfileResult {
  const { proposed, supply: base } = proposeProfile(answers);
  const supply: SupplyProfile = { ...base, serviceSynonyms: { ...base.serviceSynonyms } };
  const blockers: string[] = [];
  if (!proposed.territory.ok) blockers.push(proposed.territory.note);
  if (!confirmation) blockers.push("Confirm the services you offer so Nodwright knows what to look for.");
  else {
    supply.services = confirmation.services; supply.serviceSynonyms = {};
    for (const s of confirmation.services) supply.serviceSynonyms[s] = [...new Set([...(base.serviceSynonyms[s] ?? []), ...equivalents(s), ...(confirmation.synonyms[s] ?? [])])];
    supply.excludedServices = confirmation.excluded;
    if (confirmation.customerTypes.length) supply.customerCategories = confirmation.customerTypes;
    supply.excludedCustomerCategories = CUSTOMER_TYPES.map((c) => c.id).filter((c) => confirmation.customerTypes.length > 0 && !confirmation.customerTypes.includes(c) && base.excludedCustomerCategories.includes(c));
    if (confirmation.delivery) { supply.mobileService = confirmation.delivery === "mobile" || confirmation.delivery === "both" ? true : confirmation.delivery === "in_shop" ? false : supply.mobileService; }
    supply.confirmedBy = confirmation.confirmedBy;
    supply.needsConfirmation = [];
    if (confirmation.services.length === 0) blockers.push("Add at least one service you offer.");
  }
  const ready = blockers.length === 0 && supplyReadiness(supply).ready;
  if (!ready && blockers.length === 0) blockers.push(...supplyReadiness(supply).blockers);
  const who = supply.customerCategories.length ? CUSTOMER_TYPES.filter((c) => supply.customerCategories.includes(c.id)).map((c) => c.label.toLowerCase()).join(", ") : "any customer type";
  const summary = ready
    ? `Looking for ${who} that need ${supply.services.join(", ")}${supply.excludedServices.length ? ` (not ${supply.excludedServices.join(", ")})` : ""}, within ${supply.radiusMiles} miles of ${proposed.territory.label.replace(/^\d+ miles around /, "")}. Preferences narrow what is shown; they are not evidence that demand exists.`
    : `Not ready to search yet: ${blockers.join(" ")}`;
  return { ready, blockers, supply, proposed, summary };
}
