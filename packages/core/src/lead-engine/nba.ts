import type { Qualification } from "./qualify";

/**
 * Next Best Action (§19) and bounded research summaries (§15). Pure and
 * deterministic: every opportunity gets ONE recommended action with a plain
 * "why", so the owner is never left staring at a list of leads. Nothing here
 * contacts anyone — "respond" and "follow up" still land on an approval card.
 *
 * The research summary separates facts from inference from unknowns, using
 * only evidence already stored on the opportunity. No web research, no model,
 * no fabrication: when something isn't known, it is listed as unknown.
 */

export const NBA_ACTIONS = [
  "respond_to_request",
  "review_opportunity",
  "research_partner",
  "prepare_introduction",
  "follow_up",
  "request_verification",
  "monitor",
  "disqualify",
  "no_action",
] as const;
export type NbaAction = (typeof NBA_ACTIONS)[number];

export const NBA_ACTION_LABEL: Record<NbaAction, string> = {
  respond_to_request: "Respond to their request",
  review_opportunity: "Review this opportunity",
  research_partner: "Research a referral path",
  prepare_introduction: "Prepare an introduction",
  follow_up: "Follow up",
  request_verification: "Verify before acting",
  monitor: "Monitor for new demand",
  disqualify: "Disqualify",
  no_action: "No action",
};

export interface NextBestAction {
  action: NbaAction;
  why: string;
  /** True when delay measurably costs the opportunity (fresh verified demand). */
  urgent: boolean;
}

export function nextBestAction(input: {
  qualification: Qualification;
  /** A permitted, unsuppressed channel exists. */
  canContact: boolean;
  suppressed: boolean;
  stage: string;
}): NextBestAction {
  const { qualification: q, stage } = input;
  if (input.suppressed) return { action: "no_action", why: "They're on your do-not-contact list — no outreach, ever.", urgent: false };
  if (stage === "disqualified") return { action: "no_action", why: "A person ruled this one out.", urgent: false };

  if (q.temperature === "unqualified") {
    return { action: "disqualify", why: "Evidence is insufficient — disqualifying keeps the radar honest. You decide; nothing changes on its own.", urgent: false };
  }
  if (q.temperature === "hot") {
    return input.canContact
      ? { action: "respond_to_request", why: "Verified demand with a permitted channel — reply while it's fresh. Sending still needs your approval.", urgent: true }
      : { action: "follow_up", why: "Real demand, but no permitted channel on record — record permission first, then follow up.", urgent: true };
  }
  if (q.temperature === "warm") {
    return q.dims.evidenceConfidence < 50
      ? { action: "request_verification", why: "Credible signal but thin evidence — verify the details before any outreach.", urgent: false }
      : { action: "review_opportunity", why: "Credible demand evidence — read the evidence and decide whether to pursue.", urgent: false };
  }
  if (q.temperature === "nurture") {
    // Only genuinely elite fit (a known contact, near-perfect signal match)
    // earns bounded partner research; ordinary nurture is monitored, not chased.
    return q.class === "strategic" && q.dims.icpFit >= 85
      ? { action: "research_partner", why: "High-fit account with no current intent — worth bounded research for a referral or introduction path.", urgent: false }
      : { action: "monitor", why: "Strong fit but weak intent — watch for fresh demand instead of chasing.", urgent: false };
  }
  return { action: "review_opportunity", why: "Recently discovered — review the evidence and set a direction.", urgent: false };
}

/** §15: facts vs inference vs unknowns, from stored evidence only. */
export interface ResearchSummary {
  facts: string[];
  inference: string[];
  unknown: string[];
}

export function buildResearchSummary(parts: {
  whyIdentified: string;
  whyRelevant: string;
  evidenceDescriptions: string[];
  missingInformation: string[];
  classBasis: string;
}): ResearchSummary {
  return {
    facts: [parts.whyIdentified, ...parts.evidenceDescriptions],
    inference: [parts.whyRelevant, parts.classBasis],
    unknown: parts.missingInformation,
  };
}
