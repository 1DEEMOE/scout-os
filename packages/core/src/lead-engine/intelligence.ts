/**
 * Lead intelligence core (additive; the existing scoreEngineMatch / leadTemperature stay as they are).
 *
 * Three scores are kept separate on purpose so a good fit can never disguise missing intent:
 *   ICP fit (0-100), Intent (0-100), Contactability (0-100) -> weighted Opportunity score,
 *   plus an Evidence confidence level and a classification: hot / warm / nurture / unqualified / new.
 *
 * Pure and deterministic: same inputs + config => same output. No network, no AI, no invented
 * signals. Every intent contribution points back to a signal id so explanations are traceable.
 * These are heuristics for prioritisation, not probabilities of closing.
 */
export type SignalGroup = "direct" | "behavioral" | "engagement" | "public" | "negative";

export const SIGNAL_KINDS = {
  // direct, highest weight when verified
  quote_request: { group: "direct", weight: 0.9, durability: 1 },
  contact_form: { group: "direct", weight: 0.8, durability: 1 },
  inbound_call: { group: "direct", weight: 0.8, durability: 1 },
  inbound_message: { group: "direct", weight: 0.7, durability: 1 },
  appointment_request: { group: "direct", weight: 0.9, durability: 1 },
  estimate_request: { group: "direct", weight: 0.9, durability: 1 },
  rfp: { group: "direct", weight: 0.85, durability: 3 },
  // behavioral, first-party and consent-compliant only
  pricing_visit: { group: "behavioral", weight: 0.45, durability: 0.7 },
  quote_page_visit: { group: "behavioral", weight: 0.5, durability: 0.7 },
  booking_return: { group: "behavioral", weight: 0.5, durability: 0.7 },
  service_page_repeat: { group: "behavioral", weight: 0.35, durability: 0.7 },
  // engagement with the business's own outreach
  reply: { group: "engagement", weight: 0.75, durability: 1 },
  callback_after_missed: { group: "engagement", weight: 0.7, durability: 1 },
  positive_response: { group: "engagement", weight: 0.7, durability: 1 },
  // public activity: potential need indicators, never proof
  permit: { group: "public", weight: 0.5, durability: 4 },
  construction_project: { group: "public", weight: 0.45, durability: 4 },
  business_expansion: { group: "public", weight: 0.35, durability: 3 },
  new_location: { group: "public", weight: 0.35, durability: 3 },
  procurement: { group: "public", weight: 0.45, durability: 3 },
  new_registration: { group: "public", weight: 0.3, durability: 3 },
  hiring: { group: "public", weight: 0.2, durability: 2 },
  announcement: { group: "public", weight: 0.2, durability: 2 },
  // negative, terminal
  unsubscribe: { group: "negative", weight: 1, durability: 1 },
  do_not_contact: { group: "negative", weight: 1, durability: 1 },
  invalid_contact: { group: "negative", weight: 1, durability: 1 },
  rejection: { group: "negative", weight: 1, durability: 1 },
  closed_business: { group: "negative", weight: 1, durability: 1 },
  duplicate: { group: "negative", weight: 1, durability: 1 },
  disqualified: { group: "negative", weight: 1, durability: 1 },
} as const satisfies Record<string, { group: SignalGroup; weight: number; durability: number }>;
export type SignalKind = keyof typeof SIGNAL_KINDS;

export interface IntentSignal {
  id: string;
  kind: SignalKind;
  at: Date;
  /** Where the evidence came from, e.g. "web form", "city permit feed". Required for traceability. */
  source: string;
  /** True only when the business can show the record (own form, own call log, a real reply, an official record). */
  verified: boolean;
  evidence: string;
}

/** Default freshness curve (directive starting framework). Configurable per industry. */
export const DEFAULT_DECAY: readonly { maxDays: number; factor: number }[] = [
  { maxDays: 1, factor: 1 },
  { maxDays: 3, factor: 0.85 },
  { maxDays: 7, factor: 0.65 },
  { maxDays: 30, factor: 0.35 },
  { maxDays: Infinity, factor: 0.08 },
];

export interface IntelligenceConfig {
  weights: { icp: number; intent: number; contactability: number };
  decay: readonly { maxDays: number; factor: number }[];
  /** Per signal kind: multiplier on how long it stays relevant (permits last longer than page visits). */
  durabilityOverrides: Partial<Record<SignalKind, number>>;
  thresholds: { hotIcp: number; hotIntent: number; warmIcp: number; warmIntent: number };
  /** Public-only intent can never exceed this, because it is a need indicator, not proof. */
  publicIntentCap: number;
  /** Below this ICP score a lead is not a fit at all. */
  minIcp: number;
}
export const DEFAULT_CONFIG: IntelligenceConfig = {
  weights: { icp: 0.4, intent: 0.45, contactability: 0.15 },
  decay: DEFAULT_DECAY,
  durabilityOverrides: {},
  thresholds: { hotIcp: 60, hotIntent: 60, warmIcp: 45, warmIntent: 25 },
  publicIntentCap: 45,
  minIcp: 20,
};
export const withConfig = (o: Partial<IntelligenceConfig>): IntelligenceConfig => ({ ...DEFAULT_CONFIG, ...o, weights: { ...DEFAULT_CONFIG.weights, ...o.weights }, thresholds: { ...DEFAULT_CONFIG.thresholds, ...o.thresholds } });

/** ICP fit dimensions, each 0..1, or null when unknown. Unknown is not counted as a match or a miss. */
export interface IcpInput {
  dims: Partial<Record<"industry" | "serviceRelevance" | "geography" | "businessType" | "size" | "valuePotential" | "historicalSimilarity", number | null>>;
  weights?: Partial<Record<string, number>>;
  /** A hit on any exclusion rule makes the lead unqualified regardless of score. */
  excludedBy?: string[];
}
export interface ContactInput {
  emailVerified?: boolean;
  phoneVerified?: boolean;
  hasWebsite?: boolean;
  hasAddress?: boolean;
  consent?: { email?: boolean; sms?: boolean; call?: boolean };
  priorEngagement?: boolean;
  dataAgeDays?: number | null;
  /** From a negative signal or suppression list. */
  blocked?: boolean;
}

export type Classification = "hot" | "warm" | "nurture" | "unqualified" | "new";
export type Confidence = "high" | "medium" | "low";
export interface Contribution { signalId: string; kind: SignalKind; verified: boolean; points: number; why: string }
export interface Intelligence {
  icpFit: number | null;
  intent: number;
  contactability: number;
  opportunity: number;
  confidence: Confidence;
  classification: Classification;
  contributions: Contribution[];
  reasons: string[];
  warnings: string[];
  /** True when outreach must not happen automatically (suppressed or no consent). Scoring never grants permission. */
  contactBlocked: boolean;
}

const clamp = (n: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));
const r1 = (n: number) => Math.round(n * 10) / 10;

export function decayFactor(ageDays: number, kind: SignalKind, cfg: IntelligenceConfig): number {
  const dur = cfg.durabilityOverrides[kind] ?? SIGNAL_KINDS[kind].durability;
  const eff = Math.max(0, ageDays) / dur;
  return (cfg.decay.find((t) => eff <= t.maxDays) ?? cfg.decay[cfg.decay.length - 1]!).factor;
}

export function icpFitScore(i: IcpInput): number | null {
  const base: Record<string, number> = { industry: 25, serviceRelevance: 20, geography: 20, businessType: 10, size: 10, valuePotential: 10, historicalSimilarity: 5 };
  const w = { ...base, ...i.weights };
  let num = 0, den = 0;
  for (const [k, v] of Object.entries(i.dims)) {
    if (v === null || v === undefined) continue;
    num += clamp(v, 0, 1) * (w[k] ?? 0);
    den += w[k] ?? 0;
  }
  if (den === 0) return null; // nothing known: not evaluated, so classification is "new"
  return r1((num / den) * 100);
}

export function contactabilityScore(c: ContactInput): number {
  if (c.blocked) return 0;
  let s = 0;
  if (c.emailVerified) s += 25;
  if (c.phoneVerified) s += 25;
  if (c.hasWebsite) s += 5;
  if (c.hasAddress) s += 5;
  if (c.priorEngagement) s += 20;
  const consent = c.consent ?? {};
  if (consent.email || consent.sms || consent.call) s += 15;
  const age = c.dataAgeDays;
  if (age !== null && age !== undefined) s += age <= 90 ? 5 : age <= 365 ? 2 : 0;
  return clamp(s);
}

export function intentScore(signals: IntentSignal[], now: Date, cfg: IntelligenceConfig = DEFAULT_CONFIG): { score: number; contributions: Contribution[]; verifiedActive: boolean } {
  const contributions: Contribution[] = [];
  const seen = new Set<string>();
  for (const s of signals) {
    const spec = SIGNAL_KINDS[s.kind];
    if (spec.group === "negative" || seen.has(s.id)) continue;
    seen.add(s.id);
    const age = (now.getTime() - s.at.getTime()) / 86_400_000;
    if (age < 0) continue; // future-dated evidence is ignored, never trusted
    const reliability = s.verified ? 1 : 0.4;
    const f = decayFactor(age, s.kind, cfg);
    const p = spec.weight * f * reliability;
    contributions.push({ signalId: s.id, kind: s.kind, verified: s.verified, points: r1(p * 100), why: `${s.kind.replace(/_/g, " ")} (${s.source}), ${Math.floor(age)}d ago${s.verified ? "" : ", unverified"}: ${s.evidence}` });
  }
  // noisy-or so repeated evidence helps but with diminishing returns and a hard ceiling of 100
  let miss = 1;
  let publicMiss = 1;
  for (const c of contributions) {
    miss *= 1 - c.points / 100;
    if (SIGNAL_KINDS[c.kind].group === "public") publicMiss *= 1 - c.points / 100;
  }
  let score = (1 - miss) * 100;
  const onlyPublic = contributions.length > 0 && contributions.every((c) => SIGNAL_KINDS[c.kind].group === "public");
  if (onlyPublic) score = Math.min(score, cfg.publicIntentCap, (1 - publicMiss) * 100);
  const verifiedActive = contributions.some((c) => c.verified && SIGNAL_KINDS[c.kind].group !== "public" && c.points >= 25);
  return { score: r1(clamp(score)), contributions: contributions.sort((a, b) => b.points - a.points), verifiedActive };
}

export function evaluateLead(input: { icp: IcpInput; signals: IntentSignal[]; contact: ContactInput; now: Date; config?: IntelligenceConfig }): Intelligence {
  const cfg = input.config ?? DEFAULT_CONFIG;
  const negatives = input.signals.filter((s) => SIGNAL_KINDS[s.kind].group === "negative");
  const suppressed = negatives.some((s) => ["unsubscribe", "do_not_contact", "invalid_contact"].includes(s.kind));
  const contactBlocked = suppressed || !!input.contact.blocked;
  const icpFit = icpFitScore(input.icp);
  const { score: intent, contributions, verifiedActive } = intentScore(input.signals, input.now, cfg);
  const contactability = contactabilityScore({ ...input.contact, blocked: contactBlocked });
  const warnings: string[] = [];
  const reasons: string[] = [];

  const verifiedCount = contributions.filter((c) => c.verified).length;
  const freshBest = contributions[0]?.points ?? 0;
  const confidence: Confidence = verifiedActive && verifiedCount >= 1 && freshBest >= 40 ? "high" : contributions.length > 0 && (verifiedCount >= 1 || contributions.length >= 2) ? "medium" : "low";

  const w = cfg.weights;
  const wsum = w.icp + w.intent + w.contactability;
  const opportunity = r1(((icpFit ?? 0) * w.icp + intent * w.intent + contactability * w.contactability) / wsum);

  let classification: Classification;
  if (negatives.length > 0) { classification = "unqualified"; reasons.push(`Negative signal: ${negatives.map((n) => n.kind.replace(/_/g, " ")).join(", ")}`); }
  else if ((input.icp.excludedBy?.length ?? 0) > 0) { classification = "unqualified"; reasons.push(`Excluded by: ${input.icp.excludedBy!.join(", ")}`); }
  else if (icpFit === null) { classification = "new"; reasons.push("Not enough information to evaluate fit yet"); warnings.push("Missing fit information"); }
  else if (icpFit < cfg.minIcp) { classification = "unqualified"; reasons.push(`Fit ${icpFit}/100 is below the minimum of ${cfg.minIcp}`); }
  else if (icpFit >= cfg.thresholds.hotIcp && intent >= cfg.thresholds.hotIntent && verifiedActive && confidence !== "low") { classification = "hot"; reasons.push("Strong fit and recent, verified intent"); }
  else if (icpFit >= cfg.thresholds.warmIcp && intent >= cfg.thresholds.warmIntent) { classification = "warm"; reasons.push("Good fit with some relevant activity, short of hot evidence"); }
  else { classification = "nurture"; reasons.push(intent < cfg.thresholds.warmIntent ? "Relevant prospect without meaningful current intent" : "Activity present but fit is below warm threshold"); }

  if (icpFit !== null && icpFit >= cfg.thresholds.hotIcp && !verifiedActive && classification !== "unqualified") reasons.push("High fit alone never makes a lead hot: no verified recent intent");
  if (contactBlocked) warnings.push("Do not contact automatically: suppressed or no valid channel");
  else if (!(input.contact.consent?.email || input.contact.consent?.sms || input.contact.consent?.call) && classification !== "unqualified") warnings.push("No recorded consent: public contact details are not permission to market");
  if (!input.contact.emailVerified && !input.contact.phoneVerified) warnings.push("No verified contact channel");
  if (input.contact.dataAgeDays !== null && input.contact.dataAgeDays !== undefined && input.contact.dataAgeDays > 365) warnings.push("Contact data is over a year old");
  for (const c of contributions.slice(0, 3)) reasons.push(c.why);

  return { icpFit, intent, contactability, opportunity, confidence, classification, contributions, reasons, warnings, contactBlocked };
}
