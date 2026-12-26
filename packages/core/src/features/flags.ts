import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { logger } from "../logger";
import { ANY_ROLE, MANAGERS, inOrg, requireRole } from "../org/access";
import type { Tx } from "@wos/db";
import { readOrgJson, writeOrgJson } from "./memory";

/**
 * Per-workspace feature flags. Missing means off. Stored in memory_records
 * until proposed 0031_feature_batch_1.sql (workspace_feature_flags) is reviewed.
 */
export const FEATURE_FLAGS = [
  "proof_of_work",
  "agent_booking",
  "review_requests",
  "lead_assignment",
  "contact_dedupe",
  "deal_health",
  "lead_engine",
  "lead_src_permits",
  "lead_src_pest",
  "lead_src_solar",
  "lead_src_broadband",
  "lead_src_reactivation",
  "lead_src_custom",
  "lead_src_sam",
  "lead_src_maps",
  "territory_map",
  "lead_feedback",
  "sequences",
  "commerce",
  "chat_widget",
  "ai_receptionist",
  "benchmarks",
] as const;
export type FeatureFlag = (typeof FEATURE_FLAGS)[number];

export const FEATURE_FLAG_LABEL: Record<FeatureFlag, string> = {
  proof_of_work: "Proof-of-work claim packets",
  agent_booking: "Bookable by AI agents",
  review_requests: "Review requests and replies",
  lead_assignment: "Lead assignment rules",
  contact_dedupe: "Contact duplicate review",
  deal_health: "Stale deal flags",
  lead_engine: "Lead Engine (any industry)",
  lead_src_permits: "Lead source: building permits",
  lead_src_pest: "Lead source: seasonal pest pressure",
  lead_src_solar: "Lead source: solar fit",
  lead_src_broadband: "Lead source: broadband gaps",
  lead_src_reactivation: "Lead source: past-customer reactivation",
  lead_src_custom: "Lead source: your own data feeds",
  lead_src_sam: "Lead source: federal contract opportunities (SAM.gov)",
  lead_src_maps: "Lead source: business map search (Firecrawl)",
  territory_map: "Territory map",
  lead_feedback: "Lead feedback (learn from won and lost deals)",
  sequences: "Follow-up sequences",
  commerce: "Estimates and payments",
  chat_widget: "Website chat widget",
  ai_receptionist: "AI receptionist drafts",
  benchmarks: "Industry benchmarks",
};

const SCOPE = "feature-flags";

interface FlagRecord {
  v: 1;
  proof_of_work?: boolean;
  agent_booking?: boolean;
  review_requests?: boolean;
  lead_assignment?: boolean;
  contact_dedupe?: boolean;
  deal_health?: boolean;
  lead_engine?: boolean;
  lead_src_permits?: boolean;
  lead_src_pest?: boolean;
  lead_src_solar?: boolean;
  lead_src_broadband?: boolean;
  lead_src_reactivation?: boolean;
  lead_src_custom?: boolean;
  lead_src_sam?: boolean;
  lead_src_maps?: boolean;
  territory_map?: boolean;
  lead_feedback?: boolean;
  sequences?: boolean;
  commerce?: boolean;
  chat_widget?: boolean;
  ai_receptionist?: boolean;
  benchmarks?: boolean;
}

function blank(): Record<FeatureFlag, boolean> {
  return {
    proof_of_work: false,
    agent_booking: false,
    review_requests: false,
    lead_assignment: false,
    contact_dedupe: false,
    deal_health: false,
    lead_engine: false,
    lead_src_permits: false,
    lead_src_pest: false,
    lead_src_solar: false,
    lead_src_broadband: false,
    lead_src_reactivation: false,
    lead_src_custom: false,
    lead_src_sam: false,
    lead_src_maps: false,
    territory_map: false,
    lead_feedback: false,
    sequences: false,
    commerce: false,
    chat_widget: false,
    ai_receptionist: false,
    benchmarks: false,
  };
}

function parse(raw: FlagRecord | null): Record<FeatureFlag, boolean> {
  const flags = blank();
  if (!raw || raw.v !== 1) return flags;
  for (const flag of FEATURE_FLAGS) flags[flag] = raw[flag] === true;
  return flags;
}

export function isFeatureFlag(value: string): value is FeatureFlag {
  return (FEATURE_FLAGS as readonly string[]).includes(value);
}

/** Inside an already-open tenant transaction. Missing row is off. */
export async function isFlagOn(tx: Tx, flag: FeatureFlag): Promise<boolean> {
  const raw = await readOrgJson<FlagRecord>(tx, SCOPE);
  return parse(raw)[flag];
}

export async function listFeatureFlags(input: { actorUserId: string; orgId: string }): Promise<Record<FeatureFlag, boolean>> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "feature_flag.list");
    return parse(await readOrgJson<FlagRecord>(tx, SCOPE));
  });
}

export async function setFeatureFlag(input: { actorUserId: string; orgId: string; flag: FeatureFlag; enabled: boolean }): Promise<Record<FeatureFlag, boolean>> {
  if (!isFeatureFlag(input.flag)) throw new AppError("VALIDATION", "Unknown feature.");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "feature_flag.set");
    const next = parse(await readOrgJson<FlagRecord>(tx, SCOPE));
    next[input.flag] = input.enabled;
    await writeOrgJson(tx, input.orgId, SCOPE, { v: 1, ...next }, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "feature_flag.set",
      target: `feature:${input.flag}`,
      tier: 1,
      outcome: "success",
      metadata: { flag: input.flag, enabled: input.enabled },
    });
    logger.info({ tenantId: input.orgId, flag: input.flag, enabled: input.enabled }, "feature flag updated");
    return next;
  });
}

/** Members see a plain reason. Call only after requireRole, so non-members stay NOT_FOUND. */
export async function requireFlag(tx: Tx, flag: FeatureFlag): Promise<void> {
  if (!(await isFlagOn(tx, flag))) {
    throw new AppError("VALIDATION", `Turn on ${FEATURE_FLAG_LABEL[flag]} in Settings before using it.`);
  }
}
