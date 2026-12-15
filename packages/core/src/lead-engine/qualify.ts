/**
 * Opportunity qualification (the §9/§12/§13 intelligence layer): demand
 * classification, three-dimension scoring, and lead temperature — pure,
 * deterministic, and honest about evidence.
 *
 * The hard rules live here, in code:
 * - A business directory listing is NOT demand. County-only imported data
 *   with no recorded engagement classifies as "unverified", however strong
 *   the signal (§9: never confuse a listing with a customer seeking service).
 * - Fit without intent is NURTURE, never HOT (§13: a high-fit business with
 *   no buying intent must not become a hot lead).
 * - Scores are heuristic scores, never probabilities of conversion (§12).
 *
 * No model is involved; every number derives from recorded evidence with a
 * plain-language basis, so the UI can always answer "why".
 */

/** §9 demand classes. active_commercial / referral have no emitting source yet — the taxonomy names them so one can't be smuggled in unclassified. */
export const DEMAND_CLASSES = ["direct_demand", "active_commercial", "emerging_demand", "strategic", "referral", "market_intel", "unverified"] as const;
export type DemandClass = (typeof DEMAND_CLASSES)[number];

export const DEMAND_CLASS_LABEL: Record<DemandClass, string> = {
  direct_demand: "Verified request",
  active_commercial: "Active contract/bid",
  emerging_demand: "Emerging demand",
  strategic: "Strategic fit",
  referral: "Referral opportunity",
  market_intel: "Market intelligence",
  unverified: "Unverified",
};

/** §13 temperatures. */
export const TEMPERATURES = ["hot", "warm", "nurture", "new", "unqualified"] as const;
export type Temperature = (typeof TEMPERATURES)[number];

export const TEMPERATURE_LABEL: Record<Temperature, string> = {
  hot: "Hot",
  warm: "Warm",
  nurture: "Nurture",
  new: "New",
  unqualified: "Unqualified",
};

/** §12 default overall weights. Packs may adapt these per acquisition model later; a weight set must always sum to 1. */
export const SCORE_WEIGHTS = { icpFit: 0.4, buyingIntent: 0.45, contactability: 0.15 } as const;

export type Reliability = "crm_contact" | "import_with_coordinates" | "import_county_only";

export interface QualifyInput {
  /** Kinds of the matched signals (e.g. hail, permit, reactivation). */
  signalKinds: string[];
  /** A recorded contact from them exists, or they're an existing customer. */
  engaged: boolean;
  /** A permitted, unsuppressed channel exists right now. */
  canContact: boolean;
  /** On the do-not-contact list — terminal for contactability. */
  suppressed: boolean;
  reliability: Reliability;
  /** Exact coordinates matched (false = county/state-only match). */
  hasExactLocation: boolean;
  /** Age in days of the freshest matched signal. */
  freshnessDays: number;
  /** Pack signal-relevance of the best match as a 0..1 ratio of its max. */
  signalRelevanceRatio: number;
  /** A person ruled this opportunity out. */
  disqualified?: boolean;
}

export interface ScoreDimensions {
  icpFit: number;
  buyingIntent: number;
  contactability: number;
  /** SCORE_WEIGHTS blend — a heuristic score, never a conversion probability. */
  overall: number;
  evidenceConfidence: number;
  dataCompleteness: number;
  signalFreshnessDays: number;
  geographicRelevance: number;
  /** 1 (lowest) to 10 (highest). */
  priority: number;
}

export interface Qualification {
  v: 1;
  class: DemandClass;
  temperature: Temperature;
  dims: ScoreDimensions;
  /** Plain-language basis for the class and temperature — always shown with them. */
  basis: string[];
  scoredAt: string;
}

const clamp100 = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

const RELIABILITY_SCORE: Record<Reliability, number> = {
  crm_contact: 1,
  import_with_coordinates: 0.66,
  import_county_only: 0.33,
};

/** §9. Classify by what the evidence actually establishes — nothing more. */
export function classifyDemand(input: QualifyInput): { class: DemandClass; basis: string } {
  if (input.disqualified) return { class: "unverified", basis: "Ruled out by a person." };
  if (input.suppressed) return { class: "unverified", basis: "On your do-not-contact list — no permitted channel exists." };
  const reactivationOnly = input.signalKinds.length > 0 && input.signalKinds.every((k) => k === "reactivation");
  if (reactivationOnly) {
    // Strategic, never direct (audit P1-2): a re-contact check is our idea,
    // not their demand. Fresh inbound contact classifies direct on its own
    // evidence via the engaged branch below when other signals are present.
    return { class: "strategic", basis: "A customer in your records who fits your profile; no current buying intent is recorded." };
  }
  if (input.engaged && input.freshnessDays <= 30) {
    return { class: "direct_demand", basis: "Recorded contact from them within a live signal window." };
  }
  if (input.reliability === "import_county_only" && !input.hasExactLocation) {
    return { class: "unverified", basis: "Directory-grade data (county only, no exact location, no engagement) — evidence is insufficient to establish identity or intent." };
  }
  // A posted solicitation is a buyer STATING demand publicly — the strongest
  // market-level evidence the engine ingests. It is not directed at this
  // business, so it classifies as active commercial demand, never direct.
  if (input.signalKinds.includes("bid_notice")) {
    return { class: "active_commercial", basis: "A buyer posted a public solicitation in the area — commercial demand is active, though not directed at you." };
  }
  return { class: "emerging_demand", basis: "Credible signal evidence of a developing need; no direct request is confirmed." };
}

/** §12. Independent dimensions; the blend is a score, not a probability. */
export function scoreDimensions(input: QualifyInput, cls: DemandClass): ScoreDimensions {
  const rel = RELIABILITY_SCORE[input.reliability];
  const icpFit = clamp100(100 * (0.6 * input.signalRelevanceRatio + 0.4 * rel));

  const classBase: Record<DemandClass, number> = {
    direct_demand: 80,
    active_commercial: 75,
    emerging_demand: 45,
    strategic: 25,
    referral: 20,
    market_intel: 0,
    unverified: 5,
  };
  const freshnessBonus = input.freshnessDays <= 7 ? 20 : input.freshnessDays <= 30 ? 10 : input.freshnessDays <= 90 ? 0 : -10;
  const buyingIntent = clamp100(classBase[cls] + freshnessBonus);

  const contactability = input.suppressed ? 0 : input.canContact ? 90 : input.engaged ? 60 : input.hasExactLocation ? 30 : 15;

  const classConfidence: Record<DemandClass, number> = { direct_demand: 1, active_commercial: 0.9, emerging_demand: 0.6, strategic: 0.3, referral: 0.3, market_intel: 0.2, unverified: 0.1 };
  const evidenceConfidence = clamp100(40 * rel + 30 * (input.hasExactLocation ? 1 : 0.4) + 30 * classConfidence[cls]);

  const dataCompleteness = clamp100(25 * (input.reliability !== "import_county_only" ? 1 : 0) + 25 * (input.hasExactLocation ? 1 : 0) + 25 * (input.engaged ? 1 : 0) + 25 * (input.canContact ? 1 : 0));

  const geographicRelevance = input.hasExactLocation ? 100 : 50;

  const overall = clamp100(SCORE_WEIGHTS.icpFit * icpFit + SCORE_WEIGHTS.buyingIntent * buyingIntent + SCORE_WEIGHTS.contactability * contactability);
  const priority = Math.max(1, Math.min(10, 1 + Math.floor((overall / 100) * 9)));

  return { icpFit, buyingIntent, contactability, overall, evidenceConfidence, dataCompleteness, signalFreshnessDays: Math.round(input.freshnessDays), geographicRelevance, priority };
}

/** §13. Fit without intent is NURTURE, never HOT — enforced here, in code. */
export function temperatureOf(cls: DemandClass, dims: ScoreDimensions, disqualified = false): { temperature: Temperature; basis: string } {
  if (disqualified || cls === "unverified") return { temperature: "unqualified", basis: disqualified ? "Ruled out by a person." : "Evidence is insufficient — this is not a lead." };
  // Hot requires a PERMITTED channel (90), not merely past contact (60).
  if (cls === "direct_demand" && dims.buyingIntent >= 70 && dims.contactability >= 75) {
    return { temperature: "hot", basis: "Verified demand, fresh intent, and a permitted way to reach them." };
  }
  if (dims.buyingIntent >= 40) return { temperature: "warm", basis: "Credible demand evidence; needs qualification before outreach." };
  if (dims.icpFit >= 60) return { temperature: "nurture", basis: "Strong fit but weak buying intent — fit alone never makes a lead hot." };
  return { temperature: "new", basis: "Recently discovered; awaiting more evidence." };
}

/** Full qualification for one opportunity match. */
export function qualifyEngineOpportunity(input: QualifyInput, now = new Date()): Qualification {
  const cls = classifyDemand(input);
  const dims = scoreDimensions(input, cls.class);
  const temp = temperatureOf(cls.class, dims, input.disqualified === true);
  return { v: 1, class: cls.class, temperature: temp.temperature, dims, basis: [cls.basis, temp.basis], scoredAt: now.toISOString() };
}

/** Reads the qualification nested in an opportunity's explanation, if a scan wrote one. */
export function readQualification(explanation: unknown): Qualification | null {
  const q = (explanation as { qualification?: unknown } | null)?.qualification;
  if (!q || typeof q !== "object") return null;
  const r = q as Partial<Qualification>;
  if (r.v !== 1 || !r.class || !(DEMAND_CLASSES as readonly string[]).includes(r.class)) return null;
  if (!r.temperature || !(TEMPERATURES as readonly string[]).includes(r.temperature)) return null;
  if (!r.dims || typeof r.dims !== "object") return null;
  return r as Qualification;
}
