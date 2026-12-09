import { distanceMiles } from "../intelligence/icp";
import { LEXICON } from "./lexicon";
import { checkSourceUse, type UseMode } from "./sources";
import { TIER_LABEL, TIER_RANK } from "./taxonomy";
import { tokens, canonicalize, fuzzyEq } from "./index-store";
import { sweepExpiry, isActionable } from "./verify";
import { classifyIntent } from "./intent";
import type { DemandRecord, DemandTier, SupplyProfile } from "./types";

export interface GateResult { gate: string; pass: boolean; reason: string }
export interface Dimensions { serviceCompatibility: number; geographic: number; buyingIntent: number; evidenceReliability: number; freshness: number; commercialRelevance: number }
export interface Explanation { whyFound: string; evidence: string; published: string; whyMatches: string; unknown: string[]; action: string; restrictions: string[] }
export interface MatchResult { record: DemandRecord; eligible: boolean; gates: GateResult[]; dimensions: Dimensions; rank: number; contact: "permitted" | "not_permitted" | "unknown"; explanation: Explanation }

const WEIGHTS = { serviceCompatibility: 0.3, geographic: 0.15, buyingIntent: 0.2, evidenceReliability: 0.15, freshness: 0.12, commercialRelevance: 0.08 } as const;
/** Tiers cap the composite so context can never outrank demand evidence. */
const TIER_CAP: Record<DemandTier, number> = { A: 100, B: 95, C: 60, D: 40, E: 0, F: 0 };
const INTENT: Record<DemandTier, number> = { A: 100, B: 80, C: 35, D: 15, E: 0, F: 0 };
/** Stemmed with the same tokenizer as the index. */
export const GENERIC = new Set(["replacement", "repair", "installation", "install", "maintenance", "commercial", "residential", "general", "new", "contract", "quote", "request", "inspection", "supply", "glass", "window", "equipment", "account", "management", "wash", "clean", "preventive", "preventative", "annual", "monthly", "quarterly", "routine", "scheduled", "emergency", "unit", "agreement", "program"]);
const COMMERCIAL_CATS = new Set(["commercial", "fleet", "property_manager", "public_sector", "referral_partner"]);

const supplyTokens = (s: SupplyProfile) => new Set(s.services.flatMap((id) => (s.serviceSynonyms[id] ?? [id]).flatMap((x) => tokens(x))));
const phraseHit = (text: string, phrase: string) => {
  const p = tokens(phrase); const t = new Set(canonicalize(tokens(text), p));
  if (!(p.length > 0 && p.every((x) => t.has(x)))) return false;
  // A single-word phrase must match the written word, not just its stem: "accounting" is not "account management".
  if (p.length === 1) { const ph = phrase.toLowerCase().trim(); return text.toLowerCase().split(/[^a-z0-9]+/).some((w) => w === ph || w === `${ph}s` || w === `${ph}es` || `${w}s` === ph || fuzzyEq(w, ph)); }
  return true;
};

export interface MatchContext { now: string; mode: UseMode; negativeKeywords?: string[]; freshnessDays?: Partial<Record<DemandTier, number>> }

export function matchRecord(rec: DemandRecord, supply: SupplyProfile, ctx: MatchContext): MatchResult {
  const state = sweepExpiry(rec, ctx.now);
  const r = state === rec.state ? rec : { ...rec, state };
  const gates: GateResult[] = [];
  const gate = (g: string, pass: boolean, reason: string) => gates.push({ gate: g, pass, reason });

  const use = checkSourceUse(r.sourceId, ctx.mode);
  gate("source_policy", use.ok, use.ok ? "source allows this use" : use.reason ?? "source not usable");

  // Service compatibility: the record's service must share the offered service words; excluded and trap services fail.
  const sup = supplyTokens(supply);
  const recText = `${r.requestedService} ${r.title}`;
  // Words that appear in many unrelated services never establish compatibility on their own ("roof replacement" is not "windshield replacement").
  const shared = canonicalize(tokens(r.requestedService), [...sup, ...GENERIC]).filter((t) => sup.has(t) && !GENERIC.has(t));
  const svcPhraseHit = supply.services.some((id) => (supply.serviceSynonyms[id] ?? [id]).some((s) => phraseHit(recText, s)));
  const industryNeg = LEXICON.find((i) => i.id === supply.industry)?.negative ?? [];
  const negHit = [...industryNeg, ...(ctx.negativeKeywords ?? [])].find((n) => phraseHit(recText, n));
  const excludedHit = supply.excludedServices.find((x) => phraseHit(recText, x));
  // A requested service that names a service of a DIFFERENT built-in industry ("HVAC repair") is that industry's demand, even when other words ("vehicle", "repair") overlap.
  const foreignHit = LEXICON.filter((i) => i.id !== supply.industry).flatMap((i) => i.services.flatMap((x) => x.synonyms)).filter((x) => tokens(x).length >= 2).find((x) => phraseHit(r.requestedService, x));
  const ownOnService = supply.services.some((id) => (supply.serviceSynonyms[id] ?? [id]).some((x) => phraseHit(r.requestedService, x)));
  const foreign = foreignHit !== undefined && !ownOnService;
  const serviceOk = (svcPhraseHit || shared.length > 0) && !negHit && !excludedHit && !foreign;
  gate("service_compatible", serviceOk, serviceOk ? "requested service matches a service you offer" : excludedHit ? `you do not offer "${excludedHit}"` : foreign ? `this is a "${foreignHit}" request, a different kind of work` : negHit ? `matches the excluded term "${negHit}"` : "the requested service is not one you offer");
  const serviceScore = serviceOk ? (svcPhraseHit ? 100 : Math.min(85, 50 + shared.length * 20)) : 0;

  // Geography: a radius needs a resolved location on both sides. Unknown never passes for tiers A and B.
  let geoScore = 50; let dist: number | null = null;
  if (supply.center && supply.radiusMiles !== null) {
    if (r.location) { dist = distanceMiles(supply.center, r.location); const within = dist <= supply.radiusMiles; gate("service_area", within, within ? `${dist.toFixed(1)} miles away, inside your ${supply.radiusMiles}-mile area` : `${dist.toFixed(1)} miles away, outside your ${supply.radiusMiles}-mile area`); geoScore = within ? Math.round(100 - (dist / supply.radiusMiles) * 40) : 0; }
    else if (r.tier === "A" || r.tier === "B") gate("service_area", false, "the location is not resolved, so serviceability cannot be confirmed");
    else gate("service_area", true, "location not resolved; area-level context only");
  } else gate("service_area", false, "your service area is not confirmed");

  // Buyer intent: public text that is advertising or educational is not demand, whatever words it shares with the service.
  if (r.evidenceKind === "public_service_request") { const ti = classifyIntent(r.title, r.evidenceExcerpt); gate("buyer_intent", ti !== "seller" && ti !== "educational", ti === "seller" ? "reads as a seller's advertisement, not a request" : ti === "educational" ? "reads as educational content, not a request" : "no sign that this is advertising or educational content"); }

  // Goods are not services: a purchase of equipment or supplies is not a request for the work.
  { const goods = /\b(?:purchase|purchasing|buy|acquisition)\b/i.test(`${r.requestedService} ${r.title}`) && !supply.services.some((id) => (supply.serviceSynonyms[id] ?? [id]).some((x) => /\b(?:purchase|supply|supplies)\b/i.test(x))); gate("services_not_goods", !goods, goods ? "reads as a purchase of goods, not a service request" : "not a goods purchase"); }

  const needsVerified = r.tier === "A" || r.tier === "B";
  gate("demand_verified", needsVerified ? r.state.verification === "verified" : r.state.verification !== "rejected", needsVerified ? (r.state.verification === "verified" ? "demand evidence verified" : "demand evidence is not verified yet") : r.state.verification === "rejected" ? "evidence was rejected" : "context evidence accepted");
  gate("open", r.state.availability === "open", r.state.availability === "open" ? "still open" : `the opportunity is ${r.state.availability}`);
  gate("not_suppressed", !r.state.suppressed, r.state.suppressed ? "suppressed" : "not suppressed");
  gate("not_declined", !r.state.declined, r.state.declined ? "you declined this" : "not declined");
  gate("compatibility_not_rejected", r.state.compatibility !== "incompatible", r.state.compatibility === "incompatible" ? "marked incompatible" : "not marked incompatible");

  const held = new Set(supply.licenses.map((l) => l.toLowerCase()));
  const missingQ = r.requiredQualifications.filter((q) => !held.has(q.toLowerCase()));
  gate("qualifications", missingQ.length === 0, missingQ.length === 0 ? "no unmet mandatory requirements" : `requires: ${missingQ.join(", ")}`);

  const supplyCommercial = supply.customerCategories.some((c) => COMMERCIAL_CATS.has(c));
  const supplyConsumer = supply.customerCategories.includes("consumer");
  // No customer type stated means "any" (the summary says so), except for a kind the owner explicitly excluded.
  const unstated = supply.customerCategories.length === 0;
  const kindExcluded = supply.excludedCustomerCategories.some((c) => (r.commercial ? COMMERCIAL_CATS.has(c) : c === "consumer"));
  const catOk = unstated ? !kindExcluded : r.commercial ? supplyCommercial : supplyConsumer;
  gate("customer_type", catOk, catOk ? "customer type is one you serve" : r.commercial ? "you do not serve commercial customers" : "you do not serve individual consumers");

  const minOk = !(r.budgetCents !== null && supply.minimumJobValueCents !== null && r.budgetCents < supply.minimumJobValueCents);
  gate("minimum_job_value", minOk, minOk ? "meets your minimum job value or the budget is unstated" : "stated budget is below your minimum job value");

  const contact: MatchResult["contact"] = r.state.communication === "permitted" ? "permitted" : r.state.communication === "not_permitted" ? "not_permitted" : "unknown";
  gate("participation_permitted", contact !== "not_permitted", contact === "not_permitted" ? "contact or participation is not permitted" : contact === "permitted" ? "permitted" : "permission not yet recorded: review only, no contact");

  const eligible = gates.every((g) => g.pass) && (r.tier === "A" || r.tier === "B" || r.tier === "C" || r.tier === "D");
  const window = ctx.freshnessDays?.[r.tier];
  const ageDays = (Date.parse(ctx.now) - Date.parse(r.publishedAt ?? r.retrievedAt)) / 86_400_000;
  const freshness = window ? Math.round(Math.max(0, Math.min(1, 1 - ageDays / window)) * 100) : 50;
  const reliability = Math.min(100, Math.round(r.sourceConfidence * 0.8 + (r.evidenceUrl ? 20 : 0)));
  const commercialRelevance = r.budgetCents !== null && supply.minimumJobValueCents !== null ? (r.budgetCents >= supply.minimumJobValueCents ? 100 : 20) : r.commercial ? 60 : 50;
  const dims: Dimensions = { serviceCompatibility: serviceScore, geographic: geoScore, buyingIntent: INTENT[r.tier], evidenceReliability: reliability, freshness, commercialRelevance };
  const weighted = (Object.keys(WEIGHTS) as Array<keyof typeof WEIGHTS>).reduce((s, k) => s + dims[k] * WEIGHTS[k], 0);
  const rank = eligible ? Math.round(Math.min(weighted, TIER_CAP[r.tier])) : 0;

  return { record: r, eligible, gates, dimensions: dims, rank, contact, explanation: explain(r, supply, gates, dist, contact, eligible) };
}

function explain(r: DemandRecord, supply: SupplyProfile, gates: GateResult[], dist: number | null, contact: MatchResult["contact"], eligible: boolean): Explanation {
  const unknown: string[] = [];
  if (!r.publishedAt) unknown.push("publication date");
  if (!r.location) unknown.push("exact location");
  if (r.budgetCents === null) unknown.push("budget");
  if (!r.expiresAt && (r.tier === "A" || r.tier === "B")) unknown.push("expiry date");
  if (contact === "unknown") unknown.push("whether contact is permitted");
  if (r.state.verification !== "verified") unknown.push("independent verification");
  if (r.tier === "C") unknown.push("whether anyone has requested the service");
  if (r.tier === "D") unknown.push("whether this business needs the service now");
  const restrictions = gates.filter((g) => !g.pass).map((g) => g.reason);
  if (contact !== "permitted") restrictions.push(contact === "not_permitted" ? "Contact is not permitted." : "Do not contact until permission is recorded.");
  const evidenceText = r.evidenceExcerpt ? `${r.evidenceExcerpt.slice(0, 160)}` : "No excerpt stored for this source.";
  const published = r.publishedAt ? `Published ${r.publishedAt.slice(0, 10)}${r.eventAt ? `; event ${r.eventAt.slice(0, 10)}` : ""}; retrieved ${r.retrievedAt.slice(0, 10)}.` : `Publication date unknown; retrieved ${r.retrievedAt.slice(0, 10)}.`;
  const base: Record<DemandTier, string> = {
    A: "Review the request and confirm you can fulfil it. Contact only if permission is recorded.",
    B: "Review the procurement or commercial requirements before deciding to respond.",
    C: "Treat this as potential demand: research the organization and build a relationship. Nobody has requested your service.",
    D: "Save as a prospect or relationship target. This organization has not asked for your service.",
    E: "Market context only.", F: "Insufficient evidence.",
  };
  return {
    whyFound: `${TIER_LABEL[r.tier]} from ${r.sourceId}: ${r.evidenceKind.replace(/_/g, " ")}.`,
    evidence: `${r.evidenceKind.replace(/_/g, " ")}: ${evidenceText}${r.evidenceUrl ? ` (${r.evidenceUrl})` : ""}`,
    published,
    whyMatches: eligible ? `Requested service "${r.requestedService}" matches ${supply.industryLabel.toLowerCase()} services you offer${dist !== null ? `, ${dist.toFixed(1)} miles from your area center` : ""}.` : `Not a match: ${restrictions.filter((x) => !x.startsWith("Do not") && !x.startsWith("Contact")).join("; ") || "ineligible"}.`,
    unknown, action: eligible ? base[r.tier] : "No action: this does not meet your requirements.", restrictions,
  };
}

export const isDirectDemand = (m: MatchResult): boolean => m.eligible && (m.record.tier === "A" || m.record.tier === "B") && isActionable(m.record.state);
export const tierRankOf = (t: DemandTier): number => TIER_RANK[t];
