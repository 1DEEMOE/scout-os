import { classifyEvent, PROPOSED_ENGINE_KIND, type EventKind } from "../signals/verification/classification";
import { canEstablishFreshIntent, type DeliveryMode, type TimestampProvenance, FUTURE_SKEW_MS } from "../signals/verification/timestamps";
import { evaluationFingerprint, type EvaluationInput } from "../signals/verification/fingerprint";
import { DEFAULT_SCORING_CONFIG, SCORING_MODEL_VERSION, configHash, stableStringify, validateConfig, type ScoringConfig } from "./config";
import { SIGNAL_KINDS, decayFactor, icpCoverage, icpFitScore, type IcpInput, type SignalKind } from "../lead-engine/intelligence";

/**
 * Canonical lead-intelligence evaluation (Phase 5). PURE and DETERMINISTIC: same input (including the explicit `asOf`) gives
 * byte-identical output; no wall clock, no randomness, no network, no model calls. It composes the accepted deterministic
 * primitives of lead-engine/intelligence.ts (decay curve, ICP fit shrinkage, signal weights) and adds the Phase 5 rules.
 *
 * NINE dimensions are calculated and kept apart (a high value in one never implies another):
 *   icpFit, intent, contactability, opportunity (the weighted overall), confidence, dataCoverage, priority, classification,
 *   and the communication-authorization VIEW per channel/purpose. The authorization view is advisory: nothing here grants
 *   permission; the authoritative check is the Phase 2 gateway at send time.
 *
 * CLASSIFICATION PRECEDENCE (first match wins):
 *   1 unqualified  terminal lifecycle (rejection, closed, disqualified), explicit exclusion, or fit below the minimum
 *   2 new          fit not yet evaluable (nothing known), so missing evidence is never read as qualification
 *   3 hot          fit>=hotIcp AND intent>=hotIntent AND a fresh, verified, authentic, provider-time first-party REQUEST within
 *                  hotMaxAgeDays AND confidence high AND identity verified AND no applicable suppression. A high overall score alone never qualifies.
 *   4 warm         fit>=warmIcp AND intent>=warmIntent AND (fit coverage>=50% or verified evidence)
 *   5 nurture      everything else
 * Suppression is NOT a classification: it is an independent authoritative state that removes Hot eligibility and overrides
 * every positive next action with "do not contact".
 */
export type Channel = "email" | "sms" | "voice";
export const CHANNELS: readonly Channel[] = ["email", "sms", "voice"];
type PerChannel<T> = Readonly<Record<Channel, T>>;
export type Classification = "hot" | "warm" | "nurture" | "new" | "unqualified";
export type Confidence = "high" | "medium" | "low";
export type IdentityState = "verified" | "staff_confirmed" | "candidate" | "ambiguous" | "conflicting" | "unresolved";
export type PublicKind = "permit" | "construction_project" | "business_expansion" | "new_location" | "procurement" | "new_registration" | "hiring" | "announcement" | "storm_event" | "area_indicator";

export interface FirstPartyEvent {
  id: string; kind: EventKind; occurredAt: Date; verificationStatus: "verified" | "unverified"; verificationMethod: string;
  timestampProvenance: TimestampProvenance; deliveryMode: DeliveryMode; source: string; retracted: boolean;
}
export interface PublicRecord { id: string; kind: PublicKind; observedAt: Date; source: string; /** 0..1 relevance to this business, or null when unknown. */ relevance: number | null; demo: boolean }
export interface EvaluationRequest {
  tenantId: string; prospectId: string; asOf: Date;
  config?: ScoringConfig;
  icp: { version: string; hash: string; input: IcpInput };
  identity: IdentityState;
  events: readonly FirstPartyEvent[];
  publicRecords: readonly PublicRecord[];
  contact: { verification: PerChannel<"verified" | "unverified" | "unknown" | "absent">; invalid: PerChannel<boolean>; hasWebsite: boolean | null; hasAddress: boolean | null; dataAgeDays: number | null; existingRelationship: boolean };
  suppression: PerChannel<"none" | "suppressed" | "unknown">;
  consent: PerChannel<"granted" | "revoked" | "none" | "unknown">;
  /** Terminal lifecycle reasons already recorded (e.g. "disqualified", "closed_business"). */
  terminal: readonly string[];
  /** Prospect-level scalars that influence the result and therefore the fingerprint (no raw contact data). */
  attributes?: Readonly<Record<string, string | number | boolean | null>>;
}
export interface EvidenceRow {
  id: string; origin: "first_party" | "public"; kind: string; source: string; occurredAt: string; verification: "verified" | "unverified" | "public_record";
  provenance: string; relevance: number | null; status: "included" | "excluded"; reason: string | null; points: number; retracted: boolean; classification: string;
}
export type AuthState = "blocked" | "unknown" | "consent_recorded" | "reply_to_request_only" | "not_authorized";
export interface ActionRec { code: string; text: string; authorized: boolean; why: string }
export interface Evaluation {
  modelVersion: string; configVersion: string; configHash: string; asOf: string; fingerprint: string; fingerprintSchema: number;
  icpFit: number | null; intent: number; contactability: number; opportunity: number; confidence: Confidence; confidenceWhy: string[];
  dataCoverage: number; missing: string[]; classification: Classification; classificationWhy: string[]; priority: number; priorityWhy: string[];
  identity: IdentityState; publicOnly: boolean; freshVerifiedIntent: boolean;
  suppression: PerChannel<"none" | "suppressed" | "unknown">; anySuppression: boolean;
  authorization: Record<Channel, { respond_to_request: AuthState; marketing: AuthState }>;
  evidence: EvidenceRow[]; includedEvidenceIds: string[]; excludedEvidence: { id: string; reason: string }[];
  fitBreakdown: { dimension: string; weight: number; value: number | null; contribution: number | null }[];
  nextAction: ActionRec; explanation: Record<string, string>; warnings: string[];
}

const clamp = (n: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));
const r1 = (n: number) => Math.round(n * 10) / 10;
const dec4 = (n: number) => n.toFixed(4);
const DAY = 86_400_000;
const FIT_W: Record<string, number> = { industry: 25, serviceRelevance: 20, geography: 20, businessType: 10, size: 10, valuePotential: 10, historicalSimilarity: 5 };
const FIRST_PARTY_KIND: Partial<Record<EventKind, SignalKind>> = { quote_request: "quote_request", estimate_request: "estimate_request", appointment_request: "appointment_request", contact_form: "contact_form", positive_response: "positive_response" };

export function evaluateOpportunity(req: EvaluationRequest): Evaluation {
  const cfg = validateConfig(req.config ?? DEFAULT_SCORING_CONFIG);
  const cfgDecay = { weights: cfg.weights, decay: cfg.decay, durabilityOverrides: {}, thresholds: cfg.thresholds, publicIntentCap: cfg.publicIntentCap, minIcp: cfg.minIcp };
  const asOfMs = req.asOf.getTime();
  if (!Number.isFinite(asOfMs)) throw new Error("asOf must be a valid date");
  const rows: EvidenceRow[] = [];
  const seen = new Set<string>();
  const dups = new Map<string, number>();
  const dupId = (id: string) => { const n = (dups.get(id) ?? 0) + 1; dups.set(id, n); return `${id}.dup${n}`; };

  // ---- first-party events (stable order: by id) ----
  type Cand = { row: EvidenceRow; kind: SignalKind; fresh: boolean; verified: boolean; strong: boolean };
  const cands: Cand[] = [];
  let verifiedActivity = false;
  for (const e of [...req.events].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const cl = classifyEvent(e.kind, e.verificationStatus);
    const base: EvidenceRow = { id: e.id, origin: "first_party", kind: e.kind, source: e.source, occurredAt: Number.isFinite(e.occurredAt.getTime()) ? e.occurredAt.toISOString() : "invalid", verification: e.verificationStatus, provenance: e.timestampProvenance, relevance: null, status: "excluded", reason: null, points: 0, retracted: e.retracted, classification: cl.class };
    const exclude = (reason: string) => { base.reason = reason; rows.push(base); };
    if (seen.has(e.id)) { base.id = dupId(e.id); exclude("duplicate_event_id"); continue; }
    seen.add(e.id);
    if (e.retracted) { exclude("retracted"); continue; }
    if (!Number.isFinite(e.occurredAt.getTime())) { exclude("invalid_time"); continue; }
    const age = (asOfMs - e.occurredAt.getTime()) / DAY;
    if (e.occurredAt.getTime() - asOfMs > FUTURE_SKEW_MS) { exclude("future_dated"); continue; }
    if (cl.class === "evidence_retraction") { exclude("retraction_marker"); continue; }
    if (age > cfg.firstPartyExpiryDays) { exclude("expired"); continue; }
    if (cl.class === "contact_activity") {
      // Verified contact happened: supports contactability only. It contributes ZERO intent points and no intent confidence.
      base.status = "included"; base.reason = "contact_activity_zero_intent"; rows.push(base);
      if (e.verificationStatus === "verified") verifiedActivity = true;
      continue;
    }
    if (!cl.intentEligible && cl.class !== "explicit_request") { base.status = "included"; base.reason = `${cl.class}_no_intent`; rows.push(base); continue; }
    const kind = FIRST_PARTY_KIND[e.kind];
    if (!kind) { exclude("no_intent_mapping"); continue; }
    const verified = e.verificationStatus === "verified";
    const fresh = verified && canEstablishFreshIntent(e.timestampProvenance, e.deliveryMode) && e.deliveryMode === "live";
    const reliability = fresh ? 1 : cfg.unverifiedReliability;   // server-receipt time, reconciliation and unverified evidence are never full strength
    const points = r1(SIGNAL_KINDS[kind].weight * decayFactor(age, kind, cfgDecay as never) * reliability * 100);
    base.status = "included"; base.points = points; base.reason = fresh ? "verified_fresh_eligible" : verified ? "verified_not_fresh_eligible" : "unverified_possible";
    rows.push(base);
    cands.push({ row: base, kind, fresh, verified, strong: cl.strength === "strong" });
  }
  // Repeated evidence of the same kind counts once (the strongest); repeats are excluded, not accumulated.
  const best = new Map<string, Cand>();
  for (const c of cands) { const b = best.get(c.kind); if (!b || c.row.points > b.row.points || (c.row.points === b.row.points && c.row.id < b.row.id)) best.set(c.kind, c); }
  for (const c of cands) if (best.get(c.kind) !== c) { c.row.status = "excluded"; c.row.reason = "repeat_of_same_kind"; c.row.points = 0; }
  const kept = [...best.values()];

  // ---- public records ----
  const pubKept: { row: EvidenceRow; p: number }[] = [];
  for (const r of [...req.publicRecords].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const row: EvidenceRow = { id: r.id, origin: "public", kind: r.kind, source: r.source, occurredAt: Number.isFinite(r.observedAt.getTime()) ? r.observedAt.toISOString() : "invalid", verification: "public_record", provenance: "public_record", relevance: r.relevance, status: "excluded", reason: null, points: 0, retracted: false, classification: "public_signal" };
    if (seen.has(r.id)) { row.id = dupId(r.id); row.reason = "duplicate_event_id"; rows.push(row); continue; }
    seen.add(r.id);
    const age = (asOfMs - r.observedAt.getTime()) / DAY;
    if (r.demo) row.reason = "demonstration_data";
    else if (!Number.isFinite(age)) row.reason = "invalid_time";
    else if (age < 0) row.reason = "future_dated";
    else if (age > cfg.publicExpiryDays) row.reason = "expired";
    else if (r.relevance === null) row.reason = "relevance_unknown";
    else {
      const p = SIGNAL_KINDS[r.kind].weight * decayFactor(age, r.kind, cfgDecay as never) * clamp(r.relevance, 0, 1);
      row.status = "included"; row.points = r1(p * 100); pubKept.push({ row, p });
    }
    rows.push(row);
  }

  // ---- intent: noisy-or per class; unverified aggregate and public both capped BEFORE combining ----
  const miss = (xs: number[]) => xs.reduce((m, p) => m * (1 - p / 100), 1);
  const verifiedFP = kept.filter((c) => c.verified).map((c) => c.row.points);
  const unverifiedFP = kept.filter((c) => !c.verified).map((c) => c.row.points);
  const verifiedMiss = miss(verifiedFP);
  const unverifiedAgg = Math.min(1 - miss(unverifiedFP), cfg.unverifiedIntentCap / 100);
  const pub = Math.min(1 - miss(pubKept.map((x) => x.row.points)), cfg.publicIntentCap / 100);
  const intent = r1(clamp((1 - (1 - pub) * (1 - unverifiedAgg) * verifiedMiss) * 100));
  const publicOnly = kept.length === 0 && pubKept.length > 0;

  // ---- fit ----
  const icpFit = icpFitScore(req.icp.input);
  const fitCov = icpCoverage(req.icp.input);
  const fw = { ...FIT_W, ...req.icp.input.weights } as Record<string, number>;
  const known = Object.entries(req.icp.input.dims).filter(([, v]) => v !== null && v !== undefined);
  const wDen = known.reduce((a, [k]) => a + (fw[k] ?? 0), 0);
  const fitBreakdown = Object.keys(FIT_W).map((d) => {
    const v = (req.icp.input.dims as Record<string, number | null | undefined>)[d];
    return v === null || v === undefined ? { dimension: d, weight: fw[d] ?? 0, value: null, contribution: null } : { dimension: d, weight: fw[d] ?? 0, value: r1(clamp(v, 0, 1)), contribution: wDen ? r1((clamp(v, 0, 1) * (fw[d] ?? 0) / wDen) * 100) : 0 };
  });

  // ---- contactability (independent of authorization; suppression does NOT lower it, known-invalid does) ----
  const c = req.contact;
  const anyVerified = CHANNELS.some((ch) => c.verification[ch] === "verified" && !c.invalid[ch]);
  const verifiedChannels = CHANNELS.filter((ch) => c.verification[ch] === "verified" && !c.invalid[ch]).length;
  const allInvalid = CHANNELS.every((ch) => c.invalid[ch] || c.verification[ch] === "absent");
  let contactability = 0;
  if (!allInvalid) {
    contactability += Math.min(2, verifiedChannels) * 25;
    contactability += CHANNELS.some((ch) => c.verification[ch] === "unverified" && !c.invalid[ch]) ? 10 : 0;
    contactability += (verifiedActivity || c.existingRelationship) ? 20 : 0;
    contactability += (c.hasWebsite ? 5 : 0) + (c.hasAddress ? 5 : 0);
    contactability += c.dataAgeDays === null ? 0 : c.dataAgeDays <= 90 ? 5 : c.dataAgeDays <= 365 ? 2 : 0;
  }
  contactability = clamp(contactability);

  const w = cfg.weights;
  const opportunity = r1(((icpFit ?? 0) * w.icp + intent * w.intent + contactability * w.contactability) / (w.icp + w.intent + w.contactability));

  // ---- suppression + authorization view ----
  const anySuppression = CHANNELS.some((ch) => req.suppression[ch] === "suppressed");
  const hotRequest = kept.find((k) => k.fresh && k.strong && k.row.points >= 25 && (asOfMs - new Date(k.row.occurredAt).getTime()) / DAY <= cfg.hotMaxAgeDays);
  const freshVerifiedIntent = !!hotRequest;
  const authorization = Object.fromEntries(CHANNELS.map((ch) => {
    const sup = req.suppression[ch];
    const gate = (purpose: "respond_to_request" | "marketing"): AuthState => {
      if (sup === "suppressed") return "blocked";
      if (sup === "unknown") return "unknown";
      if (req.consent[ch] === "granted" && purpose === "marketing") return "consent_recorded";
      if (purpose === "respond_to_request" && freshVerifiedIntent && c.verification[ch] === "verified") return "reply_to_request_only";
      return "not_authorized";
    };
    return [ch, { respond_to_request: gate("respond_to_request"), marketing: gate("marketing") }];
  })) as Evaluation["authorization"];
  const canRespond = CHANNELS.some((ch) => authorization[ch].respond_to_request === "reply_to_request_only");
  const canMarket = CHANNELS.some((ch) => authorization[ch].marketing === "consent_recorded");

  // ---- confidence (categorical; zero-weight contact activity contributes nothing) ----
  const confidenceWhy: string[] = [];
  const identityOk = req.identity === "verified" || req.identity === "staff_confirmed";
  const hasIntentEvidence = kept.length > 0 || pubKept.length > 0;
  let confidence: Confidence = "low";
  if (req.identity === "conflicting" || req.identity === "ambiguous") confidenceWhy.push("Conflicting or ambiguous identity caps confidence at low");
  else if (freshVerifiedIntent && fitCov >= 0.5 && identityOk) { confidence = "high"; confidenceWhy.push("Fresh verified request, resolved identity, and at least half of the fit information is known"); }
  else if (hasIntentEvidence && (verifiedFP.length > 0 || kept.length + pubKept.length >= 2)) { confidence = "medium"; confidenceWhy.push("Some evidence supports this, but it is not a fresh verified request with a resolved identity"); }
  else confidenceWhy.push(hasIntentEvidence ? "Single weak or unverified evidence" : "No intent evidence at all");

  // ---- data coverage ----
  const missing: string[] = [];
  for (const d of Object.keys(FIT_W)) { const v = (req.icp.input.dims as Record<string, number | null | undefined>)[d]; if (v === null || v === undefined) missing.push(`fit:${d}`); }
  const contactKnown = [CHANNELS.some((ch) => c.verification[ch] !== "unknown"), c.hasWebsite !== null, c.hasAddress !== null, c.dataAgeDays !== null];
  if (!contactKnown[0]) missing.push("contact:channel_verification"); if (!contactKnown[1]) missing.push("contact:website"); if (!contactKnown[2]) missing.push("contact:address"); if (!contactKnown[3]) missing.push("contact:data_age");
  const dataCoverage = Math.round(((fitCov + contactKnown.filter(Boolean).length / 4) / 2) * 100);

  // ---- classification ----
  const why: string[] = [];
  let classification: Classification;
  const lifecycle = [...new Set([...req.terminal, ...req.events.filter((e) => e.kind === "rejection" && !e.retracted).map(() => "rejection")])].sort();
  const excl = req.icp.input.excludedBy ?? [];
  if (lifecycle.length) { classification = "unqualified"; why.push(`Terminal status: ${lifecycle.join(", ")}`); }
  else if (excl.length) { classification = "unqualified"; why.push(`Excluded by: ${[...excl].sort().join(", ")}`); }
  else if (icpFit === null) { classification = "new"; why.push("Not enough information to evaluate fit yet; missing evidence is not qualification"); }
  else if (icpFit < cfg.minIcp) { classification = "unqualified"; why.push(`Fit ${icpFit}/100 is below the minimum of ${cfg.minIcp}`); }
  else if (icpFit >= cfg.thresholds.hotIcp && intent >= cfg.thresholds.hotIntent && freshVerifiedIntent && confidence === "high" && identityOk && !anySuppression) { classification = "hot"; why.push("Strong fit and a fresh, verified, authentic first-party request with a resolved identity"); }
  else if (icpFit >= cfg.thresholds.warmIcp && intent >= cfg.thresholds.warmIntent && (fitCov >= 0.5 || verifiedFP.length > 0)) {
    classification = "warm"; why.push("Good fit with meaningful but incomplete, weaker or older evidence");
    if (icpFit >= cfg.thresholds.hotIcp && intent >= cfg.thresholds.hotIntent) {
      if (anySuppression) why.push("Not Hot: a suppression applies, and suppression removes Hot eligibility");
      else if (!identityOk) why.push(`Not Hot: identity is ${req.identity}, not verified`);
      else if (!freshVerifiedIntent) why.push("Not Hot: no fresh, verified, provider-timestamped request");
      else why.push("Not Hot: confidence is not high");
    } else if (!freshVerifiedIntent) why.push("Not Hot: no fresh verified first-party request");
  } else { classification = "nurture"; why.push(intent < cfg.thresholds.warmIntent ? "Relevant fit without sufficient current buying intent" : "Evidence is too limited to rank higher"); }
  if (icpFit !== null && icpFit >= cfg.thresholds.hotIcp && !freshVerifiedIntent && classification !== "unqualified") why.push("High fit alone never makes a lead Hot");
  if (publicOnly && classification !== "unqualified") why.push("Public records are need indicators; they never establish first-party buying intent");

  // ---- priority (business value and relevance only; independent of intent, confidence, contactability, authorization, overall) ----
  const priorityWhy: string[] = [];
  const dims = req.icp.input.dims as Record<string, number | null | undefined>;
  const value = dims.valuePotential ?? null;
  const pubRel = pubKept.length ? Math.max(...pubKept.map((x) => x.row.relevance ?? 0)) : null;
  let priority: number;
  if (classification === "unqualified") { priority = 1; priorityWhy.push("Unqualified opportunities are priority 1"); }
  else if (icpFit === null) { priority = 1; priorityWhy.push("Not evaluable yet"); }
  else {
    const parts = [icpFit, ...(value === null ? [] : [clamp(value, 0, 1) * 100]), ...(pubRel === null ? [] : [pubRel * 100])];
    priority = Math.max(1, Math.min(10, Math.round(parts.reduce((a, b) => a + b, 0) / parts.length / 10)));
    priorityWhy.push(`Based on fit ${icpFit}/100${value === null ? "" : `, value potential ${Math.round(clamp(value, 0, 1) * 100)}/100`}${pubRel === null ? "" : `, public relevance ${Math.round(pubRel * 100)}/100`}`);
    priorityWhy.push("Priority does not use intent, confidence, contactability or permission");
  }
  if (anySuppression) priorityWhy.push("Suppressed: shown as not actionable regardless of priority");

  // ---- next action (purpose- and suppression-aware; never unauthorized outreach) ----
  const top = kept.find((k) => k.fresh)?.kind ?? kept[0]?.kind;
  let nextAction: ActionRec;
  const act = (code: string, text: string, authorized: boolean, w2: string): ActionRec => ({ code, text, authorized, why: w2 });
  if (classification === "unqualified") nextAction = act("no_action", "No action required.", false, "It fails fit, exclusion or lifecycle rules.");
  else if (anySuppression && !canRespond && !canMarket) nextAction = act("do_not_contact", "Do not contact.", false, "A suppression applies; it overrides every positive recommendation.");
  else if (req.identity === "ambiguous" || req.identity === "conflicting") nextAction = act("review_identity", "Review the ambiguous customer records before anything else.", false, `Identity is ${req.identity}.`);
  else if (req.identity === "candidate" || req.identity === "unresolved") nextAction = act("resolve_identity", "Confirm who this is before acting on the evidence.", false, `Identity is ${req.identity}.`);
  else if (classification === "new") nextAction = act("add_information", "Add the missing business details so this can be evaluated.", false, "Fit cannot be evaluated yet.");
  else if (freshVerifiedIntent && (top === "quote_request" || top === "estimate_request")) nextAction = act("prepare_estimate", "Review the verified request and prepare an estimate.", canRespond, canRespond ? "A verified customer-initiated request allows a reply on that channel." : "No channel is authorized for a reply.");
  else if (freshVerifiedIntent && top === "appointment_request") nextAction = act("confirm_appointment", "Respond to the appointment request.", canRespond, canRespond ? "Customer-initiated request." : "No channel is authorized for a reply.");
  else if (freshVerifiedIntent) nextAction = act("respond_to_inquiry", "Respond to the customer-initiated inquiry.", canRespond, canRespond ? "Customer-initiated request." : "No channel is authorized for a reply.");
  else if (publicOnly) nextAction = act("monitor_public_opportunity", "Monitor this public opportunity; no outreach is authorized by public data.", false, "Public records are not consent and not first-party intent.");
  else if (classification === "warm") nextAction = act("request_information", "Add this to your follow-up list and confirm details; contact only where permission exists.", canMarket, canMarket ? "Consent is recorded on a channel." : "No consent recorded: public or business contact details are not permission.");
  else nextAction = act("wait_for_intent", "Wait for stronger buying-intent evidence.", false, "No current verified intent.");

  const warnings: string[] = [];
  if (anySuppression) warnings.push("Do not contact: a suppression applies on at least one channel");
  if (CHANNELS.some((ch) => req.suppression[ch] === "unknown")) warnings.push("Suppression state unknown on a channel: treated as not authorized");
  if (!anyVerified) warnings.push("No verified contact channel");
  if (fitCov < 0.5 && classification !== "unqualified" && classification !== "new") warnings.push(`Fit rests on only ${Math.round(fitCov * 100)}% of the fit information`);

  const included = rows.filter((r) => r.status === "included");
  const firstIncluded = included.filter((r) => r.points > 0 || r.origin === "public").sort((a, b) => b.points - a.points || (a.id < b.id ? -1 : 1));
  const explanation: Record<string, string> = {
    discovered: rows.length ? `Evidence on record: ${rows.length} item(s) from ${[...new Set(rows.map((r) => r.source))].sort().join(", ")}.` : "No evidence on record; this prospect is known only from the business's own data.",
    matches: icpFit === null ? "Fit cannot be evaluated: no fit information is known." : `Fit ${icpFit}/100 from ${known.length} known of ${Object.keys(FIT_W).length} dimensions (${Math.round(fitCov * 100)}% of fit weight).`,
    intentEvidence: firstIncluded.length ? firstIncluded.slice(0, 3).map((r) => `${r.kind} (${r.verification}, ${r.points} pts)`).join("; ") : "No evidence contributes buying intent.",
    recency: rows.length ? `Most recent evidence: ${rows.map((r) => r.occurredAt).filter((t) => t !== "invalid").sort().slice(-1)[0] ?? "unknown"}.` : "No dated evidence.",
    unknowns: missing.length ? `Unknown: ${missing.join(", ")}.` : "No required information is missing.",
    classification: why.join(" · "),
    priority: priorityWhy.join(" · "),
    action: `${nextAction.text} ${nextAction.why}`,
    authorized: nextAction.authorized ? "Yes: the evaluation sees an authorized route, which the send-time check must still confirm." : "No: no authorized route is recommended.",
  };

  // ---- fingerprint: every material input ----
  const hash = configHash(cfg);
  const dimsStr = Object.fromEntries(Object.entries(dims).sort().map(([k, v]) => [`dim_${k}`, v === null || v === undefined ? null : dec4(clamp(v, 0, 1))]));
  const fpInput: EvaluationInput = {
    tenantId: req.tenantId, prospectId: req.prospectId, asOf: req.asOf,
    model: { version: SCORING_MODEL_VERSION, configVersion: cfg.id, configHash: hash },
    prospectAttributes: { ...(req.attributes ?? {}), identity: req.identity, existing_relationship: c.existingRelationship, has_website: c.hasWebsite, has_address: c.hasAddress, data_age_days: c.dataAgeDays, invalid_email: c.invalid.email, invalid_sms: c.invalid.sms, invalid_voice: c.invalid.voice, terminal: lifecycle.join(",") || "none", excluded_by: [...excl].sort().join(",") || "none" },
    icp: { version: req.icp.version, hash: req.icp.hash },
    geography: { geography: dims.geography === undefined || dims.geography === null ? null : dec4(clamp(dims.geography, 0, 1)) },
    serviceRelevance: { ...dimsStr, ...Object.fromEntries(Object.entries(req.icp.input.weights ?? {}).sort().map(([k, v]) => [`w_${k}`, v === undefined ? null : dec4(v)])) },
    publicEvidence: [...new Map(req.publicRecords.map((r) => [r.id, r])).values()].map((r) => ({ id: r.id, kind: r.kind, observedAt: r.observedAt, magnitude: r.relevance === null ? null : dec4(clamp(r.relevance, 0, 1)), distanceKm: null, demo: r.demo })),
    firstPartyEvents: {
      included: [...new Map(req.events.filter((e) => rows.find((r) => r.id === e.id && r.status === "included")).map((e) => [e.id, e])).values()].map((e) => ({ id: e.id, kind: e.kind, mappedKind: PROPOSED_ENGINE_KIND[e.kind], occurredAt: e.occurredAt, verificationStatus: e.verificationStatus, verificationMethod: e.verificationMethod, timestampProvenance: `${e.timestampProvenance}/${e.deliveryMode}` })),
      excluded: rows.filter((r) => r.origin === "first_party" && r.status === "excluded").map((r) => ({ id: r.id, reason: r.reason ?? "excluded" })),
    },
    contactVerification: c.verification, suppression: req.suppression, consent: req.consent,
    evidenceFreshness: { windowDays: cfg.hotMaxAgeDays, newestEvidenceAt: rows.map((r) => r.occurredAt).filter((t) => t !== "invalid").sort().slice(-1)[0] ? new Date(rows.map((r) => r.occurredAt).filter((t) => t !== "invalid").sort().slice(-1)[0]!) : null },
  };
  const fp = evaluationFingerprint(fpInput);
  const excludedEvidence = rows.filter((r) => r.status === "excluded").map((r) => ({ id: r.id, reason: r.reason ?? "excluded" }));
  return {
    modelVersion: SCORING_MODEL_VERSION, configVersion: cfg.id, configHash: hash, asOf: req.asOf.toISOString(), fingerprint: fp.hash, fingerprintSchema: fp.schemaVersion,
    icpFit, intent, contactability, opportunity, confidence, confidenceWhy, dataCoverage, missing, classification, classificationWhy: why, priority, priorityWhy,
    identity: req.identity, publicOnly, freshVerifiedIntent, suppression: req.suppression, anySuppression, authorization, evidence: rows,
    includedEvidenceIds: included.map((r) => r.id), excludedEvidence, fitBreakdown, nextAction, explanation, warnings,
  };
}
/** Canonical byte-stable serialization of a result (sorted keys). Used for determinism tests and the ledger. */
export const canonicalResult = (e: Evaluation): string => stableStringify(e);
