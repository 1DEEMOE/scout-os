/**
 * Compatibility report for the PROPOSED contact_activity engine mapping (Phase 1: report only; the production engine is not
 * modified). It runs the REAL evaluateLead on synthetic scenarios twice: with today's kind mapping, and with the proposed
 * mapping modelled as "contact-activity signals contribute no intent and instead set priorEngagement" (weight 0 and
 * excluded from the signal list; a 0-point contribution would still lift evidence confidence, which Phase 5 must prevent).
 * Run: npx tsx packages/core/scripts/signals-mapping-compat.ts
 */
import { evaluateLead, type IntentSignal, type SignalKind } from "../src/lead-engine/intelligence";
import { PROPOSED_ENGINE_KIND } from "../src/signals/verification";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const STRONG = { dims: { industry: 0.9, serviceRelevance: 0.9, geography: 0.9, businessType: 0.9, size: 0.9, valuePotential: 0.9, historicalSimilarity: 0.9 } };
const WEAK = { dims: { industry: 0.3, serviceRelevance: 0.3, geography: 0.3, businessType: 0.3, size: 0.3, valuePotential: 0.3, historicalSimilarity: 0.3 } };
const CONTACT = { emailVerified: true, phoneVerified: true, hasWebsite: true, hasAddress: true, dataAgeDays: 10 };
const sig = (id: string, kind: SignalKind, ageDays: number, verified: boolean): IntentSignal => ({ id, kind, at: new Date(NOW.getTime() - ageDays * 86_400_000), source: "synthetic", verified, evidence: "synthetic" });

export interface Scenario { name: string; icp: typeof STRONG; signals: IntentSignal[] }
export const SCENARIOS: Scenario[] = [
  { name: "verified inbound call, 1d, strong fit", icp: STRONG, signals: [sig("a", "inbound_call", 1, true)] },
  { name: "verified inbound message, 1d, strong fit", icp: STRONG, signals: [sig("a", "inbound_message", 1, true)] },
  { name: "verified generic reply, 1d, strong fit", icp: STRONG, signals: [sig("a", "reply", 1, true)] },
  { name: "verified callback after missed call, 1d, strong fit", icp: STRONG, signals: [sig("a", "callback_after_missed", 1, true)] },
  { name: "verified inbound call, 20d old, strong fit", icp: STRONG, signals: [sig("a", "inbound_call", 20, true)] },
  { name: "verified inbound call, weak fit", icp: WEAK, signals: [sig("a", "inbound_call", 1, true)] },
  { name: "unverified quote request, 1d, strong fit", icp: STRONG, signals: [sig("a", "quote_request", 1, false)] },
  { name: "verified quote request, 1d, strong fit", icp: STRONG, signals: [sig("a", "quote_request", 1, true)] },
  { name: "verified inbound call + unverified quote request", icp: STRONG, signals: [sig("a", "inbound_call", 1, true), sig("b", "quote_request", 1, false)] },
  { name: "verified call + verified quote request", icp: STRONG, signals: [sig("a", "inbound_call", 1, true), sig("b", "quote_request", 1, true)] },
  { name: "verified positive response, 1d, strong fit", icp: STRONG, signals: [sig("a", "positive_response", 1, true)] },
  { name: "past customer only, strong fit", icp: STRONG, signals: [sig("a", "past_customer", 400, true)] },
  { name: "no signals, strong fit", icp: STRONG, signals: [] },
];

const isActivity = (k: SignalKind) => PROPOSED_ENGINE_KIND[k as keyof typeof PROPOSED_ENGINE_KIND] === "contact_activity";
const summary = (r: ReturnType<typeof evaluateLead>) => ({ cls: r.classification, intent: r.intent, contactability: r.contactability, opportunity: r.opportunity, priority: r.priority, confidence: r.confidence });

export function runScenarios() {
  return SCENARIOS.map((s) => {
    const current = evaluateLead({ icp: s.icp, signals: s.signals, contact: CONTACT, now: NOW });
    const activity = s.signals.filter((x) => isActivity(x.kind));
    const proposed = evaluateLead({ icp: s.icp, signals: s.signals.filter((x) => !isActivity(x.kind)), contact: { ...CONTACT, priorEngagement: activity.some((x) => x.verified) || undefined }, now: NOW });
    return { name: s.name, current: summary(current), proposed: summary(proposed), changed: current.classification !== proposed.classification };
  });
}

if (process.argv[1]?.endsWith("signals-mapping-compat.ts")) {
  const rows = runScenarios();
  const f = (x: ReturnType<typeof summary>) => `${x.cls} (intent ${x.intent}, contact ${x.contactability}, opp ${x.opportunity}, p${x.priority}, ${x.confidence})`;
  console.log("| Scenario | Current engine | Proposed contact_activity mapping | Classification changes |\n|---|---|---|---|");
  for (const r of rows) console.log(`| ${r.name} | ${f(r.current)} | ${f(r.proposed)} | ${r.changed ? "**yes**" : "no"} |`);
}
