import { autoGlass } from "./auto-glass";
import { generic } from "./generic";
import { hvac } from "./hvac";
import { pestControl } from "./pest";
import { plumbing } from "./plumbing";
import { roofing } from "./roofing";
import { solar } from "./solar";
import { telecom } from "./telecom";
import type { LeadPack } from "./types";

export * from "./types";
export { MONTHS, PACK_COMPLIANCE } from "./shared";

/** The five factor maximums every pack scores against (30/20/20/15/15). */
export const FACTOR_MAXES = { signalRelevance: 30, freshness: 20, geographicFit: 20, dataReliability: 15, verifiedEngagement: 15 } as const;

/** CTIA notice appended to every first-touch template at the gate. */
export const STOP_SUFFIX = " Reply STOP to opt out. Reply HELP for help.";

const PACKS: readonly LeadPack[] = [roofing, autoGlass, plumbing, hvac, generic, pestControl, solar, telecom];

/** Shipped pack ids, in display order. */
export const LEAD_PACK_IDS = PACKS.map((p) => p.id);

export function listLeadPacks(): LeadPack[] {
  return [...PACKS];
}

/** A shipped pack by id, or null. Custom packs resolve through custom-packs.ts. */
export function leadPack(id: string): LeadPack | null {
  return PACKS.find((p) => p.id === id) ?? null;
}

/** Serializable view of a pack (functions dropped) for tRPC and UI. */
export function leadPackDto(pack: LeadPack) {
  return {
    id: pack.id,
    label: pack.label,
    summary: pack.summary,
    signalKinds: [...pack.signalKinds],
    seasonMultipliers: [...pack.seasonMultipliers],
    questions: [...pack.questions],
    stages: [...pack.stages],
    smsTemplate: pack.smsTemplate,
    whyRelevant: pack.whyRelevant,
    limitations: pack.limitations,
    compliance: { quietHours: { ...pack.compliance.quietHours }, licenseFields: [...pack.compliance.licenseFields] },
  };
}

/**
 * Structural validation. A pack that fails this never reaches a scan or the
 * outreach gate, so guardrails (quiet hours, templates, honesty copy) cannot
 * be dropped by a data error.
 */
export function validateLeadPack(pack: LeadPack): string[] {
  const problems: string[] = [];
  if (!pack.id.trim()) problems.push("id is required");
  if (pack.label.length < 3 || pack.label.length > 60) problems.push("label must be 3–60 characters");
  if (pack.signalKinds.length < 1 || pack.signalKinds.length > 10) problems.push("signalKinds must have 1–10 entries");
  if (pack.seasonMultipliers.length !== 12) problems.push("seasonMultipliers must have 12 entries");
  if (pack.seasonMultipliers.some((m) => m < 0.5 || m > 1.5)) problems.push("seasonMultipliers must be 0.5–1.5");
  if (pack.questions.length < 3 || pack.questions.length > 6) problems.push("questions must have 3–6 entries");
  if (pack.stages.length < 3 || pack.stages.length > 8 || new Set(pack.stages).size !== pack.stages.length) problems.push("stages must have 3–8 unique entries");
  if (pack.smsTemplate.length < 20 || pack.smsTemplate.length > 280) problems.push("smsTemplate must be 20–280 characters");
  if (pack.whyRelevant.length < 20 || pack.whyRelevant.length > 220) problems.push("whyRelevant must be 20–220 characters");
  if (pack.limitations.length < 20) problems.push("limitations must be at least 20 characters");
  const { start, end } = pack.compliance.quietHours;
  if (start < 0 || start > 23 || end < 0 || end > 23) problems.push("quiet hours must be 0–23");
  return problems;
}

// Module-load guardrail: a broken shipped pack fails the build's tests, loudly.
for (const pack of PACKS) {
  const problems = validateLeadPack(pack);
  if (problems.length) throw new Error(`Shipped lead pack "${pack.id}" is invalid: ${problems.join("; ")}`);
}
