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
  storm_event: { group: "public", weight: 0.5, durability: 3 },
  area_indicator: { group: "public", weight: 0.35, durability: 3 },
  // first-party history
  past_customer: { group: "engagement", weight: 0.5, durability: 6 },
  // negative: lifecycle (rejection, closed, disqualified) or suppression (unsubscribe, DNC, invalid contact)
  unsubscribe: { group: "negative", weight: 1, durability: 1 },
  do_not_contact: { group: "negative", weight: 1, durability: 1 },
  invalid_contact: { group: "negative", weight: 1, durability: 1 },
  rejection: { group: "negative", weight: 1, durability: 1 },
  closed_business: { group: "negative", weight: 1, durability: 1 },
  disqualified: { group: "negative", weight: 1, durability: 1 },
} as const satisfies Record<string, { group: SignalGroup; weight: number; durability: number }>;
export type SignalKind = keyof typeof SIGNAL_KINDS;
/** Signals that can count as CURRENT, verified intent. Public records and historical customer status cannot. */
export const isIntentEvidence = (k: SignalKind) => SIGNAL_KINDS[k].group !== "public" && SIGNAL_KINDS[k].group !== "negative" && k !== "past_customer";

export interface IntentSignal {
  id: string;
  /** Demonstration data never contributes to a score. */
  demo?: boolean;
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
export function withConfig(o: Partial<IntelligenceConfig>): IntelligenceConfig {
  const c = { ...DEFAULT_CONFIG, ...o, weights: { ...DEFAULT_CONFIG.weights, ...o.weights }, thresholds: { ...DEFAULT_CONFIG.thresholds, ...o.thresholds } };
  const w = Object.values(c.weights);
  if (w.some((n) => !Number.isFinite(n) || n < 0) || w.reduce((a, b) => a + b, 0) <= 0) throw new Error("Score weights must be non-negative numbers that add up to more than 0.");
  if (!c.decay.length) throw new Error("The freshness decay table needs at least one tier.");
  return c;
}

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
export interface Contribution {
  signalId: string; kind: SignalKind; verified: boolean; points: number; why: string;
  at: string; source: string; baseWeight: number; freshnessFactor: number; reliabilityFactor: number;
}
export interface Excluded { signalId: string; kind: SignalKind; reason: string }
export interface Intelligence {
  icpFit: number | null;
  intent: number;
  contactability: number;
  opportunity: number;
  confidence: Confidence;
  classification: Classification;
  contributions: Contribution[];
  excluded: Excluded[];
  /** 0-100: how much of the fit and contact information is actually known. */
  dataCoverage: number;
  /** 1-10 prioritisation indicator, always consistent with the classification. */
  priority: number;
  nextAction: string;
  reasons: string[];
  warnings: string[];
  /** True when outreach must not happen automatically (suppressed or no consent). Scoring never grants permission. */
  contactBlocked: boolean;
  /** Suppression is independent of score and classification. */
  suppression: { blocked: boolean; reasons: string[] };
}

const clamp = (n: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));
const r1 = (n: number) => Math.round(n * 10) / 10;

export function decayFactor(ageDays: number, kind: SignalKind, cfg: IntelligenceConfig): number {
  const dur = Math.max(0.01, cfg.durabilityOverrides[kind] ?? SIGNAL_KINDS[kind].durability);
  const eff = Math.max(0, ageDays) / dur;
  if (!cfg.decay.length) return 0;
  return (cfg.decay.find((t) => eff <= t.maxDays) ?? cfg.decay[cfg.decay.length - 1]!).factor;
}

const ICP_BASE_WEIGHTS: Record<string, number> = { industry: 25, serviceRelevance: 20, geography: 20, businessType: 10, size: 10, valuePotential: 10, historicalSimilarity: 5 };
/** Share (0..1) of fit weight that is actually known. Unknown information lowers trust, never raises the score. */
export function icpCoverage(i: IcpInput): number {
  const w = { ...ICP_BASE_WEIGHTS, ...i.weights };
  const total = Object.values(w).reduce<number>((a, b) => a + (b ?? 0), 0);
  const known = Object.entries(i.dims).reduce((a, [k, v]) => a + (v === null || v === undefined ? 0 : (w as Record<string, number>)[k] ?? 0), 0);
  return total ? Math.min(1, known / total) : 0;
}
export function icpFitScore(i: IcpInput): number | null {
  const w = { ...ICP_BASE_WEIGHTS, ...i.weights };
  let num = 0, den = 0;
  for (const [k, v] of Object.entries(i.dims)) {
    if (v === null || v === undefined) continue;
    num += clamp(v, 0, 1) * (w[k] ?? 0);
    den += w[k] ?? 0;
  }
  if (den === 0) return null; // nothing known: not evaluated, so classification is "new"
  // shrink by coverage: knowing only one favourable dimension must not look like a perfect fit
  return r1((num / den) * 100 * (0.4 + 0.6 * icpCoverage(i)));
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

export function intentScore(signals: IntentSignal[], now: Date, cfg: IntelligenceConfig = DEFAULT_CONFIG): { score: number; contributions: Contribution[]; excluded: Excluded[]; verifiedActive: boolean } {
  const contributions: Contribution[] = [];
  const excluded: Excluded[] = [];
  const seen = new Set<string>();
  // Sort first so the result never depends on input order (including which duplicate is kept).
  const ordered = [...signals].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : +(a.at instanceof Date ? a.at : 0) - +(b.at instanceof Date ? b.at : 0)));
  for (const s of ordered) {
    const spec = SIGNAL_KINDS[s.kind];
    if (spec.group === "negative") continue;
    if (seen.has(s.id)) { excluded.push({ signalId: s.id, kind: s.kind, reason: "Duplicate of a signal already counted" }); continue; }
    seen.add(s.id);
    if (s.demo) { excluded.push({ signalId: s.id, kind: s.kind, reason: "Demonstration data never counts toward a score" }); continue; }
    if (!(s.at instanceof Date) || Number.isNaN(s.at.getTime())) { excluded.push({ signalId: s.id, kind: s.kind, reason: "Invalid date, so not counted" }); continue; }
    const age = (now.getTime() - s.at.getTime()) / 86_400_000;
    if (age < 0) { excluded.push({ signalId: s.id, kind: s.kind, reason: "Dated in the future, so not trusted" }); continue; }
    const reliability = s.verified ? 1 : 0.4;
    const f = decayFactor(age, s.kind, cfg);
    const p = spec.weight * f * reliability;
    contributions.push({ signalId: s.id, kind: s.kind, verified: s.verified, points: r1(p * 100), at: s.at.toISOString(), source: s.source, baseWeight: spec.weight, freshnessFactor: f, reliabilityFactor: reliability, why: `${s.kind.replace(/_/g, " ")} (${s.source}), ${Math.floor(age)}d ago${s.verified ? "" : ", unverified"}: ${s.evidence}` });
  }
  // Noisy-or per class of evidence, then combined. Public evidence is capped BEFORE combining, so it can never
  // lift a lead on its own, and adding one weak private signal cannot remove the cap on the public part.
  let pubMiss = 1, privMiss = 1;
  for (const c of contributions) {
    if (SIGNAL_KINDS[c.kind].group === "public") pubMiss *= 1 - c.points / 100; else privMiss *= 1 - c.points / 100;
  }
  const pub = Math.min(1 - pubMiss, cfg.publicIntentCap / 100);
  const score = (1 - (1 - pub) * privMiss) * 100;
  const verifiedActive = contributions.some((c) => c.verified && isIntentEvidence(c.kind) && c.points >= 25);
  return { score: r1(clamp(score)), contributions: contributions.sort((a, b) => b.points - a.points || (a.signalId < b.signalId ? -1 : 1)), excluded, verifiedActive };
}

const SUPPRESSING = ["unsubscribe", "do_not_contact", "invalid_contact"] as const;
const LIFECYCLE_NEGATIVE = ["rejection", "closed_business", "disqualified"] as const;
/** Priority range allowed for each classification so rating and classification never disagree. */
const PRIORITY_RANGE: Record<Classification, [number, number]> = { hot: [8, 10], warm: [5, 7], nurture: [2, 4], new: [1, 4], unqualified: [1, 1] };
export function priorityRating(classification: Classification, opportunity: number): number {
  const [lo, hi] = PRIORITY_RANGE[classification];
  return Math.max(lo, Math.min(hi, Math.round(clamp(opportunity) / 10)));
}
function dataCoverageOf(icp: IcpInput, c: ContactInput): number {
  const contactKnown = [c.emailVerified, c.phoneVerified, c.hasWebsite, c.hasAddress, c.consent, c.dataAgeDays].filter((v) => v !== undefined && v !== null).length;
  return Math.round(((icpCoverage(icp) + contactKnown / 6) / 2) * 100);
}

export function evaluateLead(input: { icp: IcpInput; signals: IntentSignal[]; contact: ContactInput; now: Date; config?: IntelligenceConfig }): Intelligence {
  const cfg = input.config ?? DEFAULT_CONFIG;
  const negatives = input.signals.filter((s) => SIGNAL_KINDS[s.kind].group === "negative");
  const lifecycle = negatives.filter((s) => (LIFECYCLE_NEGATIVE as readonly string[]).includes(s.kind));
  const suppressReasons = [...new Set([...negatives.filter((s) => (SUPPRESSING as readonly string[]).includes(s.kind)).map((s) => s.kind.replace(/_/g, " ")), ...(input.contact.blocked ? ["on a suppression list"] : [])])];
  const contactBlocked = suppressReasons.length > 0;
  const icpFit = icpFitScore(input.icp);
  const fitCoverage = icpCoverage(input.icp);
  const { score: intent, contributions, excluded, verifiedActive } = intentScore(input.signals, input.now, cfg);
  const contactability = contactabilityScore({ ...input.contact, blocked: contactBlocked });
  const dataCoverage = dataCoverageOf(input.icp, input.contact);
  const warnings: string[] = [];
  const reasons: string[] = [];

  const verifiedCount = contributions.filter((c) => c.verified).length;
  const freshBest = contributions.filter((c) => c.verified && isIntentEvidence(c.kind)).reduce((m, c) => Math.max(m, c.points), 0);
  const confidence: Confidence = verifiedActive && verifiedCount >= 1 && freshBest >= 40 && fitCoverage >= 0.5 ? "high" : contributions.length > 0 && (verifiedCount >= 1 || contributions.length >= 2) ? "medium" : "low";

  const w = cfg.weights;
  const wsum = w.icp + w.intent + w.contactability;
  if (!(wsum > 0)) throw new Error("Score weights must add up to more than 0.");
  const opportunity = r1(((icpFit ?? 0) * w.icp + intent * w.intent + contactability * w.contactability) / wsum);

  let classification: Classification;
  if (lifecycle.length > 0) { classification = "unqualified"; reasons.push(`Lifecycle: ${lifecycle.map((n) => n.kind.replace(/_/g, " ")).join(", ")}`); }
  else if ((input.icp.excludedBy?.length ?? 0) > 0) { classification = "unqualified"; reasons.push(`Excluded by: ${input.icp.excludedBy!.join(", ")}`); }
  else if (icpFit === null) { classification = "new"; reasons.push("Not enough information to evaluate fit yet"); warnings.push("Missing fit information"); }
  else if (icpFit < cfg.minIcp) { classification = "unqualified"; reasons.push(`Fit ${icpFit}/100 is below the minimum of ${cfg.minIcp}`); }
  else if (icpFit >= cfg.thresholds.hotIcp && intent >= cfg.thresholds.hotIntent && verifiedActive && confidence === "high") { classification = "hot"; reasons.push("Strong fit and recent, verified intent"); }
  else if (icpFit >= cfg.thresholds.warmIcp && intent >= cfg.thresholds.warmIntent && (fitCoverage >= 0.5 || verifiedActive)) { classification = "warm"; reasons.push("Good fit with some relevant activity, short of hot evidence"); }
  else { classification = "nurture"; reasons.push(intent < cfg.thresholds.warmIntent ? "Relevant prospect without meaningful current intent" : fitCoverage < 0.5 && !verifiedActive ? "Public activity nearby, but too little is known about this lead to call it warm" : "Activity present but fit is below warm threshold"); }

  if (icpFit !== null && icpFit >= cfg.thresholds.hotIcp && !verifiedActive && classification !== "unqualified") reasons.push("High fit alone never makes a lead hot: no verified recent intent");
  if (fitCoverage < 0.5 && classification !== "unqualified" && classification !== "new") warnings.push(`Fit rests on only ${Math.round(fitCoverage * 100)}% of the information; it cannot reach hot until more is known`);
  if (contactBlocked) warnings.push(`Do not contact: ${suppressReasons.join(", ")}`);
  else if (!(input.contact.consent?.email || input.contact.consent?.sms || input.contact.consent?.call) && classification !== "unqualified") warnings.push("No recorded consent: public contact details are not permission to market");
  if (!input.contact.emailVerified && !input.contact.phoneVerified) warnings.push("No verified contact channel");
  if (input.contact.dataAgeDays !== null && input.contact.dataAgeDays !== undefined && input.contact.dataAgeDays > 365) warnings.push("Contact data is over a year old");
  for (const c of contributions.slice(0, 3)) reasons.push(c.why);

  const hasConsent = !!(input.contact.consent?.email || input.contact.consent?.sms || input.contact.consent?.call);
  const priority = priorityRating(classification, opportunity);
  const nextAction =
    classification === "unqualified" ? "No action. It fails your fit or lifecycle rules."
    : contactBlocked ? "Do not contact. Review the lead only if the suppression is lifted by the person."
    : classification === "hot" ? (hasConsent ? "Review today and, with the required approval, follow up while the evidence is fresh." : "Review today. Do not contact until permission is recorded (or they have reached out); sending still needs approval.")
    : classification === "warm" ? "Add to your follow-up list and confirm the details that would make it a fit. Contact only where you have permission."
    : classification === "new" ? "Add the missing business details so it can be evaluated."
    : "Keep listed and watch for a new signal. Nurture only where you have permission.";

  return { icpFit, intent, contactability, opportunity, confidence, classification, contributions, excluded, dataCoverage, priority, nextAction, reasons, warnings, contactBlocked, suppression: { blocked: contactBlocked, reasons: suppressReasons } };
}
