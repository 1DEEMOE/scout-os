import { z } from "zod";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { requireFlag } from "../features/flags";
import { listOrgJson, readOrgJson, writeOrgJson } from "../features/memory";
import { logger } from "../logger";
import { inOrg, MANAGERS, requireRole, STAFF } from "../org/access";
import { OUTCOME_ORIGIN_LABELS, readOutcomeRecord } from "./outcomes";

/**
 * MASTER PROMPT §11 — the versioned Ideal Customer Profile. An ICP is a
 * decision the business makes and revises as evidence arrives; every
 * revision is a numbered, audited version — never a silent overwrite, so a
 * score change can always be traced to the profile version that produced
 * it. §22 closes the loop: `suggestIcpAdjustments` reads the outcomes
 * ledger and PROPOSES changes with their basis. It never applies them —
 * a manager saves a new version, and the audit trail records who did.
 *
 * Interim storage: memory_records — `icp:v:<n>` holds each immutable
 * version, `icp:current` is a small pointer to the latest. Until Darian
 * approves the proposed `lead_icp_versions` table.
 */

export const ICP_MAX_VERSIONS_KEPT = 50;

export const icpDefinitionSchema = z.object({
  /** Trade/industry phrases the ideal customer matches, e.g. "roofing". */
  industries: z.array(z.string().trim().min(2).max(60)).max(12).default([]),
  /** US states (2-letter) the business serves. */
  states: z.array(z.string().trim().regex(/^[A-Z]{2}$/, "Use 2-letter state codes.")).max(60).default([]),
  /** Counties within those states, "County, ST" form. Empty = whole states. */
  counties: z.array(z.string().trim().min(3).max(80)).max(120).default([]),
  /** Smallest deal worth pursuing, in cents. 0 = no floor. */
  minDealCents: z.number().int().min(0).max(100_000_000).default(0),
  /** Plain-language note on who this profile describes and why. */
  note: z.string().trim().max(800).default("")
});

export type IcpDefinition = z.infer<typeof icpDefinitionSchema>;

export interface IcpVersion {
  v: 1;
  version: number;
  definition: IcpDefinition;
  updatedBy: string;
  updatedAt: string;
  /** Why this version exists — required so history reads as reasoning, not churn. */
  rationale: string;
}

interface IcpPointer {
  v: 1;
  version: number;
  scopeRef: string;
}

function readIcpVersion(value: unknown): IcpVersion | null {
  const p = value as Partial<IcpVersion> | null;
  if (!p || p.v !== 1 || typeof p.version !== "number") return null;
  const def = icpDefinitionSchema.safeParse(p.definition);
  if (!def.success) return null;
  return {
    v: 1,
    version: p.version,
    definition: def.data,
    updatedBy: typeof p.updatedBy === "string" ? p.updatedBy : "unknown",
    updatedAt: typeof p.updatedAt === "string" ? p.updatedAt : "",
    rationale: typeof p.rationale === "string" ? p.rationale : ""
  };
}

/** The current ICP, or null when the workspace has never saved one. */
export async function getLeadEngineIcp(input: { orgId: string; actorUserId: string }): Promise<IcpVersion | null> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.icp.read");
    const pointer = await readOrgJson<IcpPointer>(tx, "icp:current");
    if (!pointer || pointer.v !== 1 || typeof pointer.scopeRef !== "string") return null;
    return readIcpVersion(await readOrgJson(tx, pointer.scopeRef));
  });
}

/** Version history, newest first. */
export async function icpHistory(input: { orgId: string; actorUserId: string }): Promise<IcpVersion[]> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.icp.read");
    const rows = await listOrgJson<unknown>(tx, "icp:v:", ICP_MAX_VERSIONS_KEPT);
    const out: IcpVersion[] = [];
    for (const row of rows) {
      const rec = readIcpVersion(row.value);
      if (rec) out.push(rec);
    }
    return out.sort((a, b) => b.version - a.version);
  });
}

const saveSchema = z.object({
  orgId: z.string().min(1).max(64),
  actorUserId: z.string().min(1).max(64),
  definition: icpDefinitionSchema,
  rationale: z.string().trim().min(4).max(400)
});

/**
 * Save a new ICP version — managers only, behind the lead_engine flag,
 * tier-1 audited. Always a NEW version; history is never rewritten.
 */
export async function saveLeadEngineIcp(rawInput: z.input<typeof saveSchema>): Promise<IcpVersion> {
  const parsed = saveSchema.safeParse(rawInput);
  if (!parsed.success) throw new AppError("VALIDATION", "Check the profile fields and give a reason for this version (4–400 characters).");
  const input = parsed.data;
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "lead_engine.icp.save");
    await requireFlag(tx, "lead_engine");
    const pointer = await readOrgJson<IcpPointer>(tx, "icp:current");
    const nextVersion = (pointer && pointer.v === 1 && typeof pointer.version === "number" ? pointer.version : 0) + 1;
    const record: IcpVersion = {
      v: 1,
      version: nextVersion,
      definition: input.definition,
      updatedBy: input.actorUserId,
      updatedAt: new Date().toISOString(),
      rationale: input.rationale
    };
    const scopeRef = `icp:v:${nextVersion}`;
    await writeOrgJson(tx, input.orgId, scopeRef, record, input.actorUserId);
    await writeOrgJson(tx, input.orgId, "icp:current", { v: 1, version: nextVersion, scopeRef } satisfies IcpPointer, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "lead_engine.icp.saved",
      target: `lead_icp:${nextVersion}`,
      tier: 1,
      outcome: "success",
      metadata: { version: nextVersion, industries: record.definition.industries.length, states: record.definition.states.length }
    });
    logger.info({ tenantId: input.orgId, version: nextVersion }, "icp version saved");
    return record;
  });
}

export interface IcpSuggestion {
  /** What to consider changing. */
  suggestion: string;
  /** The ledger evidence behind it — a suggestion without one never ships. */
  basis: string;
}

/**
 * §22 read-only loop: derive PROPOSED ICP adjustments from verified
 * outcomes. Returns observations with their basis; applies nothing. The
 * interim ledger records kind/origin/amount only — geography- and
 * industry-sharp suggestions arrive with the proposed lead_outcomes table,
 * and this function says so rather than pretend.
 */
export async function suggestIcpAdjustments(input: { orgId: string; actorUserId: string }): Promise<{ suggestions: IcpSuggestion[]; outcomesAnalyzed: number }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.icp.suggest");
    await requireFlag(tx, "lead_engine");
    const rows = await listOrgJson<unknown>(tx, "out:", 500);
    const outcomes = rows.map((r) => readOutcomeRecord(r.value)).filter((r): r is NonNullable<typeof r> => !!r);
    const suggestions: IcpSuggestion[] = [];
    if (outcomes.length === 0) {
      return {
        suggestions: [
          {
            suggestion: "No outcomes recorded yet. Save an initial ICP from your best existing customers, then let the ledger accumulate evidence.",
            basis: "The outcomes ledger is empty — there is no evidence to reason from yet."
          }
        ],
        outcomesAnalyzed: 0
      };
    }
    const byKind = new Map<string, number>();
    const byOrigin = new Map<string, number>();
    let revenueCents = 0;
    let revenueCount = 0;
    for (const o of outcomes) {
      byKind.set(o.kind, (byKind.get(o.kind) ?? 0) + 1);
      byOrigin.set(o.origin, (byOrigin.get(o.origin) ?? 0) + 1);
      if (o.kind === "revenue" && o.amountCents !== null) {
        revenueCents += o.amountCents;
        revenueCount += 1;
      }
    }
    const inquiries = byKind.get("inquiry") ?? 0;
    const rejections = (byKind.get("rejection") ?? 0) + (byKind.get("lost") ?? 0);
    const wins = (byKind.get("estimate_accepted") ?? 0) + (byKind.get("booking") ?? 0) + (byKind.get("job_completed") ?? 0);
    if (inquiries >= 5 && wins === 0) {
      suggestions.push({
        suggestion: "Inquiries are arriving but none have converted. Tighten the ICP toward the customers you actually serve well, and review what the first response promises.",
        basis: `${inquiries} inquiries, 0 bookings or accepted estimates in the ledger.`
      });
    } else if (inquiries >= 5 && rejections > wins * 2) {
      suggestions.push({
        suggestion: "Rejections dominate wins. Narrow the ICP — the current shape is attracting prospects who say no.",
        basis: `${rejections} rejections/lost vs ${wins} wins across ${outcomes.length} outcomes.`
      });
    }
    if (revenueCount >= 2) {
      const avg = Math.round(revenueCents / revenueCount);
      suggestions.push({
        suggestion: `Your average recorded job is $${(avg / 100).toFixed(0)}. Consider a minimum deal size near it so the engine stops surfacing work you'd decline.`,
        basis: `${revenueCount} revenue outcomes averaging $${(avg / 100).toFixed(2)}.`
      });
    }
    const generated = byOrigin.get("generated") ?? 0;
    const organic = byOrigin.get("organic") ?? 0;
    if (generated > 0 && generated >= organic) {
      suggestions.push({
        suggestion: "Engine-generated opportunities are producing outcomes at or above your inbound rate. The current ICP is finding real demand — widen it cautiously.",
        basis: `${generated} ${OUTCOME_ORIGIN_LABELS.generated} outcomes vs ${organic} organic.`
      });
    } else if (organic >= 3 && generated === 0) {
      suggestions.push({
        suggestion: "All recorded outcomes are from customers who found you. The engine hasn't produced a verified outcome yet — check source configuration before widening the ICP.",
        basis: `${organic} organic outcomes, 0 engine-generated.`
      });
    }
    if (suggestions.length === 0) {
      suggestions.push({
        suggestion: "The ledger is still thin. Keep recording outcomes; sharper, geography- and industry-level suggestions arrive with the proposed outcomes table.",
        basis: `${outcomes.length} outcomes recorded — not yet enough for a confident pattern.`
      });
    }
    return { suggestions, outcomesAnalyzed: outcomes.length };
  });
}

/** Guard for callers that branch on "does this workspace have an ICP". */
export function assertIcp(icp: IcpVersion | null): IcpVersion {
  if (!icp) throw new AppError("VALIDATION", "Save an ideal customer profile first.");
  return icp;
}
