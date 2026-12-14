import { createHash } from "node:crypto";
import { wilson, type Proportion } from "../demand/eval/metrics";

/**
 * Independent accuracy benchmark for Live Opportunity Engine output (Phase 1A).
 *
 * Three leakage guards, all enforced in code:
 *  - scoring-rule leakage: the blind packet a labeller sees contains only observable facts; any score,
 *    class, priority, next action or engine reasoning in a packet is refused;
 *  - duplicate leakage: an evaluation candidate whose dedupe key appears in the development set is refused,
 *    and duplicates inside the evaluation set are collapsed and counted;
 *  - temporal leakage: every evaluation candidate must be observed at or after the development cutoff.
 *
 * Results carry sample sizes and Wilson 95% intervals. Below MIN_SAMPLE labelled candidates, or when the
 * labellers are not independent, the report says so and makes no accuracy claim. This module computes;
 * it never produces labels.
 */
export const MIN_SAMPLE = 200;

export interface BenchmarkCandidate {
  id: string;
  /** Normalized identity (e.g. lower-cased name + street + ZIP). Same key = same real-world entity. */
  dedupeKey: string;
  /** When the evidence was observed (ISO). Drives the temporal split. */
  observedAt: string;
  name: string;
  location: { county: string | null; state: string | null; city?: string | null };
  /** Public facts only, as a person would read them at the source. No engine wording. */
  evidence: string[];
  contactFields: { email: boolean; phone: boolean; address: boolean };
}

export type Verdict = "positive" | "negative" | "ambiguous";
export interface BlindLabel {
  candidateId: string;
  labeller: string;
  labelledAt: string;
  verdict: Verdict;
  /** Is the entity inside the stated service area, in the labeller's judgement (null = can't tell). */
  inServiceArea: boolean | null;
  /** Could the business reach a decision maker with what is on file (null = can't tell). */
  contactable: boolean | null;
  reasons: string[];
}
export interface LabellerAttestation {
  labeller: string;
  isSystemAuthor: boolean;
  hasSeenScoringRules: boolean;
  hasSeenEngineOutputForTheseCandidates: boolean;
  attestedAt: string;
}

const FORBIDDEN_PACKET_KEYS = /^(score|scores|classification|class|priority|rank|nextaction|next_action|intelligence|confidence|opportunity|intent|icpfit|reasons|whyrelevant|whyidentified|breakdown)$/i;
const ALLOWED_CANDIDATE_KEYS = new Set(["id", "dedupeKey", "observedAt", "name", "location", "evidence", "contactFields"]);

/** Deterministic order unrelated to engine rank, so a packet never reveals how the engine ordered things. */
const shuffleKey = (salt: string, id: string) => createHash("sha256").update(`${salt}:${id}`).digest("hex");

export function assertNoRuleLeakage(packet: unknown): void {
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
      if (FORBIDDEN_PACKET_KEYS.test(k)) throw new Error(`scoring-rule leakage: field "${path}.${k}" is not allowed in a blind packet`);
      walk(x, `${path}.${k}`);
    }
  };
  walk(packet, "packet");
}

export interface SplitResult {
  dev: BenchmarkCandidate[];
  eval: BenchmarkCandidate[];
  removedForDuplicateLeakage: string[];
  duplicatesInEval: number;
}

/** Temporal split at `cutoff`; evaluation drops anything already seen in development (by dedupe key) and collapses its own duplicates. */
export function splitCandidates(all: readonly BenchmarkCandidate[], cutoff: string): SplitResult {
  const t = Date.parse(cutoff);
  if (!Number.isFinite(t)) throw new Error("cutoff must be an ISO date");
  const dev = all.filter((c) => Date.parse(c.observedAt) < t);
  const devKeys = new Set(dev.map((c) => c.dedupeKey));
  const removed: string[] = [];
  const seen = new Set<string>();
  let dups = 0;
  const evalSet: BenchmarkCandidate[] = [];
  for (const c of all.filter((x) => Date.parse(x.observedAt) >= t)) {
    if (devKeys.has(c.dedupeKey)) { removed.push(c.id); continue; }
    if (seen.has(c.dedupeKey)) { dups++; continue; }
    seen.add(c.dedupeKey);
    evalSet.push(c);
  }
  return { dev, eval: evalSet, removedForDuplicateLeakage: removed, duplicatesInEval: dups };
}

export function assertNoLeakage(split: { dev: readonly BenchmarkCandidate[]; eval: readonly BenchmarkCandidate[] }, cutoff: string): void {
  const t = Date.parse(cutoff);
  const early = split.eval.filter((c) => Date.parse(c.observedAt) < t);
  if (early.length) throw new Error(`temporal leakage: ${early.length} evaluation candidate(s) observed before the cutoff`);
  const devKeys = new Set(split.dev.map((c) => c.dedupeKey));
  const dup = split.eval.filter((c) => devKeys.has(c.dedupeKey));
  if (dup.length) throw new Error(`duplicate leakage: ${dup.length} evaluation candidate(s) also in development`);
}

/** The packet a labeller receives: allowed fields only, order unrelated to engine rank. */
export function blindPacket(evalSet: readonly BenchmarkCandidate[], salt: string, serviceArea: string) {
  const candidates = [...evalSet]
    .map((c) => {
      for (const k of Object.keys(c)) if (!ALLOWED_CANDIDATE_KEYS.has(k)) throw new Error(`scoring-rule leakage: candidate field "${k}" is not allowed`);
      return { id: c.id, observedAt: c.observedAt, name: c.name, location: c.location, evidence: c.evidence, contactFields: c.contactFields };
    })
    .sort((a, b) => shuffleKey(salt, a.id).localeCompare(shuffleKey(salt, b.id)));
  const packet = { version: 1, serviceArea, instructions: LABEL_INSTRUCTIONS, candidates };
  assertNoRuleLeakage(packet);
  return packet;
}

export const LABEL_INSTRUCTIONS = [
  "Judge each business as if you ran the auto glass shop: would contacting them now be a good use of time?",
  "positive: a real, current reason to expect auto glass work (stated need, damage report tied to them, fleet with a known service cycle, an existing customer due).",
  "negative: no plausible current need, wrong kind of business, outside the area, or a listing with nothing behind it.",
  "ambiguous: you can't tell from what is shown. Say why.",
  "A directory listing by itself is never positive.",
];

export function independence(atts: readonly LabellerAttestation[], labels: readonly BlindLabel[]): { independent: boolean; statement: string } {
  const labellers = [...new Set(labels.map((l) => l.labeller))];
  const missing = labellers.filter((l) => !atts.some((a) => a.labeller === l));
  const tainted = atts.filter((a) => labellers.includes(a.labeller) && (a.isSystemAuthor || a.hasSeenScoringRules || a.hasSeenEngineOutputForTheseCandidates));
  if (!labels.length) return { independent: false, statement: "No labels yet." };
  if (missing.length) return { independent: false, statement: `No attestation for: ${missing.join(", ")}. Results are not independent.` };
  if (tainted.length) return { independent: false, statement: `Not independent: ${tainted.map((a) => a.labeller).join(", ")} wrote the system, saw the scoring rules, or saw engine output for these candidates.` };
  return { independent: true, statement: `${labellers.length} labeller(s) attested they did not build the system and saw neither the scoring rules nor engine output for these candidates.` };
}

export interface RankedOutput {
  candidateId: string;
  rank: number;
  /** The engine placed it inside the service area. */
  claimedInArea: boolean;
  hasEvidence: boolean;
  discoveredAt: string;
  costCents?: number | null;
}
export interface OutcomeObs { candidateId: string; booked: boolean; revenueCents: number | null; confirmed: boolean }

export interface BenchmarkReport {
  sample: { labelled: number; positives: number; negatives: number; ambiguous: number; returned: number; minimumForClaims: number; sufficient: boolean };
  independence: { independent: boolean; statement: string };
  claimable: boolean;
  precisionAt10: Proportion;
  precisionAt25: Proportion;
  recall: Proportion & { measurable: boolean; note: string };
  falsePositiveRate: Proportion;
  duplicateRate: Proportion;
  geographicAccuracy: Proportion;
  contactability: Proportion;
  evidenceCoverage: Proportion;
  medianSignalAgeDays: number | null;
  timeToFirstQualifiedMinutes: number | null;
  costPerQualifiedCents: number | null;
  bookingConversion: Proportion;
  attributedRevenueCents: { manualOrUnconfirmed: number; confirmed: number };
  notes: string[];
}

export function scoreBenchmark(input: {
  ranked: readonly RankedOutput[];
  labels: readonly BlindLabel[];
  attestations: readonly LabellerAttestation[];
  outcomes?: readonly OutcomeObs[];
  duplicatesInEval?: number;
  evalSize?: number;
  runStartedAt: string;
  observedAtById?: Record<string, string>;
}): BenchmarkReport {
  // One label per candidate: majority verdict; ties become ambiguous.
  const byId = new Map<string, BlindLabel[]>();
  for (const l of input.labels) byId.set(l.candidateId, [...(byId.get(l.candidateId) ?? []), l]);
  const verdict = new Map<string, Verdict>();
  const label = new Map<string, BlindLabel>();
  for (const [id, ls] of byId) {
    const c = { positive: 0, negative: 0, ambiguous: 0 };
    for (const l of ls) c[l.verdict]++;
    const top = (Object.entries(c) as [Verdict, number][]).sort((a, b) => b[1] - a[1]);
    verdict.set(id, top[0]![1] === top[1]![1] ? "ambiguous" : top[0]![0]);
    label.set(id, ls[0]!);
  }
  const counts = { positive: 0, negative: 0, ambiguous: 0 };
  for (const v of verdict.values()) counts[v]++;
  const ranked = [...input.ranked].sort((a, b) => a.rank - b.rank);
  const labelledRanked = ranked.filter((r) => verdict.has(r.candidateId));
  const atK = (k: number) => { const top = labelledRanked.slice(0, k); return wilson(top.filter((r) => verdict.get(r.candidateId) === "positive").length, top.length); };
  const returnedIds = new Set(ranked.map((r) => r.candidateId));
  const positivesOutsideReturned = [...verdict].filter(([id, v]) => v === "positive" && !returnedIds.has(id)).length;
  const positivesReturned = labelledRanked.filter((r) => verdict.get(r.candidateId) === "positive").length;
  const pool = [...verdict.keys()].some((id) => !returnedIds.has(id));
  const geo = labelledRanked.filter((r) => label.get(r.candidateId)!.inServiceArea !== null);
  const cont = labelledRanked.filter((r) => label.get(r.candidateId)!.contactable !== null);
  const ages = input.observedAtById
    ? ranked.map((r) => input.observedAtById![r.candidateId]).filter((x): x is string => !!x).map((t) => (Date.parse(input.runStartedAt) - Date.parse(t)) / 86_400_000).sort((a, b) => a - b)
    : [];
  const firstPos = labelledRanked.find((r) => verdict.get(r.candidateId) === "positive");
  const cost = ranked.reduce((n, r) => n + (r.costCents ?? 0), 0);
  const costKnown = ranked.some((r) => r.costCents != null);
  const outcomes = input.outcomes ?? [];
  const posIds = new Set([...verdict].filter(([, v]) => v === "positive").map(([id]) => id));
  const independenceResult = independence(input.attestations, input.labels);
  const sufficient = verdict.size >= MIN_SAMPLE;
  const notes: string[] = [];
  if (!sufficient) notes.push(`Only ${verdict.size} labelled candidates; at least ${MIN_SAMPLE} are needed before any accuracy claim.`);
  if (!independenceResult.independent) notes.push(independenceResult.statement);
  if (!pool) notes.push("Recall is not measurable: no labelled candidates outside the engine's returned set (label a sample of the full candidate pool to measure it).");
  if (!costKnown) notes.push("Cost per qualified opportunity is not measurable: no cost recorded for this run (no paid sources were used).");
  return {
    sample: { labelled: verdict.size, positives: counts.positive, negatives: counts.negative, ambiguous: counts.ambiguous, returned: ranked.length, minimumForClaims: MIN_SAMPLE, sufficient },
    independence: independenceResult,
    claimable: sufficient && independenceResult.independent,
    precisionAt10: atK(10),
    precisionAt25: atK(25),
    recall: pool
      ? { ...wilson(positivesReturned, positivesReturned + positivesOutsideReturned), measurable: true, note: "Among labelled positives in the candidate pool." }
      : { ...wilson(0, 0), measurable: false, note: "No labelled pool outside the returned set." },
    falsePositiveRate: wilson(labelledRanked.filter((r) => verdict.get(r.candidateId) === "negative").length, labelledRanked.length),
    duplicateRate: wilson(input.duplicatesInEval ?? 0, (input.evalSize ?? 0) + (input.duplicatesInEval ?? 0)),
    geographicAccuracy: wilson(geo.filter((r) => r.claimedInArea === label.get(r.candidateId)!.inServiceArea).length, geo.length),
    contactability: wilson(cont.filter((r) => label.get(r.candidateId)!.contactable === true).length, cont.length),
    evidenceCoverage: wilson(ranked.filter((r) => r.hasEvidence).length, ranked.length),
    medianSignalAgeDays: ages.length ? Math.round(ages[Math.floor(ages.length / 2)]! * 10) / 10 : null,
    timeToFirstQualifiedMinutes: firstPos ? Math.max(0, Math.round((Date.parse(firstPos.discoveredAt) - Date.parse(input.runStartedAt)) / 60_000)) : null,
    costPerQualifiedCents: costKnown && positivesReturned ? Math.round(cost / positivesReturned) : null,
    bookingConversion: wilson(outcomes.filter((o) => posIds.has(o.candidateId) && o.booked).length, positivesReturned),
    attributedRevenueCents: {
      manualOrUnconfirmed: outcomes.filter((o) => !o.confirmed).reduce((n, o) => n + (o.revenueCents ?? 0), 0),
      confirmed: outcomes.filter((o) => o.confirmed).reduce((n, o) => n + (o.revenueCents ?? 0), 0),
    },
    notes,
  };
}
