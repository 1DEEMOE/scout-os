import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { adminQuery, adminUrl, agents, approvalRequests, businessProfiles, opportunities, organizations, prospects, tasks, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { isFlagOn } from "../features/flags";
import { listOrgJson, readOrgJson, writeOrgJson } from "../features/memory";
import { approvalExpiryMs } from "../kimi/cards";
import { logger } from "../logger";
import { inOrg, MANAGERS, requireRole } from "../org/access";
import { agentsPaused } from "../org/pause";
import { readQualification } from "./qualify";
import { readAttributionOrigin } from "./outcomes";
import { ENGINE_CONFIG_SCOPE, type EngineConfig } from "./engine";
import { engineFirstTouchGate, FIRST_TOUCH_TOOL, STATE_TIMEZONE } from "./outreach";

/**
 * MASTER PROMPT §18 — the autopilot. One bounded pass: look at the
 * opportunities the engine has already discovered, classified, scored and
 * given a Next Best Action, and for the few that are HOT with a permitted
 * channel, PREPARE a first-touch approval card. It never sends — a person
 * approves, and the choke point (fulfillFirstTouchApproval) re-checks
 * everything at the send boundary.
 *
 * The §18 discipline:
 * - BOUNDED: at most AUTOPILOT_MAX_APPROVALS_PER_PASS cards per pass, and a
 *   prospect is never re-approached within REAPPROACH_HOURS of the last card.
 * - PLAN-VERSION-BOUND: every card records the exact plan that produced it —
 *   engine config timestamp, ICP version, and the reviewed business profile
 *   timestamp — so an approval always names the policy it was prepared under.
 * - PAUSE/STOP: the global pause switch and the lead_engine flag stop the
 *   autopilot before it does any work; both checks come first.
 * - HONEST: skipped candidates are counted by reason, not hidden.
 */

export const AUTOPILOT_MAX_APPROVALS_PER_PASS = 5;
export const AUTOPILOT_REAPPROACH_HOURS = 72;
const CANDIDATE_POOL = 50;

export interface AutopilotPlan {
  packId: string;
  engineConfigAt: string | null;
  /** The ICP version this pass ran under — null when none was ever saved. */
  icpVersion: number | null;
  profileReviewedAt: string | null;
}

export interface AutopilotPassResult {
  status: "ran" | "paused" | "flag_off" | "profile_unreviewed";
  plan: AutopilotPlan | null;
  candidates: number;
  prepared: { approvalId: string; opportunityId: string; prospectName: string }[];
  /** Why candidates were skipped: reason -> count. */
  skipped: Record<string, number>;
}

function bump(skipped: Record<string, number>, reason: string): void {
  skipped[reason] = (skipped[reason] ?? 0) + 1;
}

export async function runAutopilotPass(
  input: { orgId: string; actorUserId: string | null; maxApprovals?: number },
  now = new Date()
): Promise<AutopilotPassResult> {
  const cap = Math.max(1, Math.min(AUTOPILOT_MAX_APPROVALS_PER_PASS, input.maxApprovals ?? 3));
  return inOrg(input.orgId, async (tx) => {
    // A human run is manager-only; the worker tick passes actorUserId null.
    if (input.actorUserId) await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "lead_engine.autopilot");
    if (!(await isFlagOn(tx, "lead_engine"))) {
      return { status: "flag_off", plan: null, candidates: 0, prepared: [], skipped: {} };
    }
    // The global pause switch stops the Lead Engine — autopilot included.
    if (await agentsPaused(tx, input.orgId)) {
      logger.info({ tenantId: input.orgId }, "autopilot pass skipped: agents paused");
      return { status: "paused", plan: null, candidates: 0, prepared: [], skipped: {} };
    }
    const [profile] = await tx.select().from(businessProfiles).limit(1);
    if (!profile || profile.status !== "reviewed") {
      return { status: "profile_unreviewed", plan: null, candidates: 0, prepared: [], skipped: {} };
    }

    // The plan this pass runs under — stamped on every card it prepares.
    const rawConfig = await readOrgJson<Partial<EngineConfig>>(tx, ENGINE_CONFIG_SCOPE);
    const icpPointer = await readOrgJson<{ v: 1; version: number }>(tx, "icp:current");
    const plan: AutopilotPlan = {
      packId: typeof rawConfig?.packId === "string" ? rawConfig.packId : "roofing",
      engineConfigAt: typeof rawConfig?.updatedAt === "string" ? rawConfig.updatedAt : null,
      icpVersion: icpPointer && icpPointer.v === 1 && typeof icpPointer.version === "number" ? icpPointer.version : null,
      profileReviewedAt: profile.reviewedAt ? profile.reviewedAt.toISOString() : null
    };

    // Pending first-touch cards: never stack a second ask on the same lead.
    const pending = await tx
      .select({ payload: approvalRequests.payload })
      .from(approvalRequests)
      .where(and(eq(approvalRequests.tenantId, input.orgId), eq(approvalRequests.toolName, FIRST_TOUCH_TOOL), eq(approvalRequests.status, "pending")));
    const pendingOpps = new Set(
      pending.map((r) => (r.payload as { opportunityId?: string } | null)?.opportunityId).filter((id): id is string => typeof id === "string")
    );

    // Recent cards: a prospect is never re-approached inside 72 hours.
    const markers = await listOrgJson<{ approvalId?: string; at?: string }>(tx, "auto:touch:", 200);
    const reapproachAfter = now.getTime() - AUTOPILOT_REAPPROACH_HOURS * 3_600_000;
    const recentOpps = new Set(
      markers
        .filter((m) => typeof m.value.at === "string" && Date.parse(m.value.at) > reapproachAfter)
        .map((m) => m.scopeRef.slice("auto:touch:".length))
    );

    const rows = await tx
      .select({ o: opportunities, p: prospects })
      .from(opportunities)
      .innerJoin(prospects, and(eq(prospects.tenantId, opportunities.tenantId), eq(prospects.id, opportunities.prospectId)))
      .where(and(eq(opportunities.tenantId, input.orgId), inArray(opportunities.stage, ["prospect", "engaged", "qualified"])))
      .orderBy(desc(opportunities.score))
      .limit(CANDIDATE_POOL);

    const [orgRow] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, input.orgId));
    const skipped: Record<string, number> = {};
    const prepared: AutopilotPassResult["prepared"] = [];
    let candidates = 0;

    for (const row of rows) {
      if (prepared.length >= cap) break;
      const q = readQualification(row.o.explanation);
      if (!q || q.temperature !== "hot") continue;
      const nba = (row.o.explanation as { nba?: { action?: string } } | null)?.nba?.action;
      if (nba !== "respond_to_request") continue;
      candidates += 1;
      if (pendingOpps.has(row.o.id)) {
        bump(skipped, "approval_pending");
        continue;
      }
      if (recentOpps.has(row.o.id)) {
        bump(skipped, "approached_recently");
        continue;
      }
      if (!row.p.phone) {
        bump(skipped, "no_phone");
        continue;
      }
      const timeZone = STATE_TIMEZONE[(row.p.state ?? "").toUpperCase()] ?? "";
      if (!timeZone) {
        bump(skipped, "unknown_timezone");
        continue;
      }
      const gate = await engineFirstTouchGate(tx, {
        tenantId: input.orgId,
        actorId: input.actorUserId ?? "system:autopilot",
        opportunityId: row.o.id,
        business: orgRow?.name ?? "us",
        timeZone,
        now
      });
      if (!gate.allowed || !gate.body || !gate.to) {
        bump(skipped, gate.reason ?? "gate");
        continue;
      }

      const agentId = await ensureAutopilotAgent(tx, input.orgId);
      const taskId = randomUUID();
      const approvalId = randomUUID();
      await tx.insert(tasks).values({
        id: taskId,
        tenantId: input.orgId,
        requestedBy: "system:autopilot",
        assignedAgentId: agentId,
        intent: "Send the approved first-touch text to a hot opportunity",
        title: `First touch: ${row.p.name}`,
        state: "WAITING_FOR_APPROVAL",
        input: { opportunityId: row.o.id }
      });
      await tx.insert(approvalRequests).values({
        id: approvalId,
        tenantId: input.orgId,
        taskId,
        agentId,
        toolName: FIRST_TOUCH_TOOL,
        tier: 2,
        actionDigest: createHash("sha256").update(`${input.orgId}|${row.o.id}|${gate.body}`).digest("hex"),
        payload: {
          opportunityId: row.o.id,
          to: gate.to,
          body: gate.body,
          origin: readAttributionOrigin(row.o.explanation),
          plan
        },
        summary: `Text ${row.p.name} (${row.p.city ?? row.p.county ?? ""}, ${row.p.state ?? ""}) — hot opportunity, score ${row.o.score}`,
        requestedAt: now,
        expiresAt: new Date(now.getTime() + approvalExpiryMs("system:autopilot", 60))
      });
      await writeOrgJson(tx, input.orgId, `auto:touch:${row.o.id}`, { approvalId, at: now.toISOString() }, input.actorUserId ?? "system:autopilot");
      prepared.push({ approvalId, opportunityId: row.o.id, prospectName: row.p.name });
    }

    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: input.actorUserId ? "user" : "system",
      actorId: input.actorUserId ?? "system:autopilot",
      action: "lead_engine.autopilot.pass",
      target: "lead_engine:autopilot",
      tier: 1,
      outcome: "success",
      metadata: { plan, candidates, prepared: prepared.length, skipped }
    });
    await writeOrgJson(
      tx,
      input.orgId,
      "auto:last",
      { at: now.toISOString(), plan, candidates, prepared: prepared.length, skipped },
      input.actorUserId ?? "system:autopilot"
    );
    logger.info({ tenantId: input.orgId, candidates, prepared: prepared.length }, "autopilot pass complete");
    return { status: "ran", plan, candidates, prepared, skipped };
  });
}

async function ensureAutopilotAgent(tx: Tx, tenantId: string): Promise<string> {
  const [existing] = await tx.select({ id: agents.id }).from(agents).where(and(eq(agents.tenantId, tenantId), eq(agents.kind, "scout"))).limit(1);
  if (existing) return existing.id;
  const [created] = await tx.insert(agents).values({ tenantId, kind: "scout", displayName: "Lead Engine", status: "active" }).returning({ id: agents.id });
  return created!.id;
}

/** The last pass summary, for the setup page's honest "what the autopilot did" line. */
export async function autopilotStatus(input: { orgId: string; actorUserId: string }): Promise<{ lastPass: { at: string; plan: AutopilotPlan; candidates: number; prepared: number; skipped: Record<string, number> } | null }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "lead_engine.autopilot");
    const last = await readOrgJson<{ at: string; plan: AutopilotPlan; candidates: number; prepared: number; skipped: Record<string, number> }>(tx, "auto:last");
    return { lastPass: last && typeof last.at === "string" ? last : null };
  });
}

export interface AutopilotAllResult {
  disabled?: boolean;
  tenantsScanned: number;
  tenantsRun: number;
  skippedFlagOff: number;
  cardsPrepared: number;
  errors: number;
}

export const AUTOPILOT_ALL_TENANT_CAP = 100;

/**
 * The worker-tick platform runner: one bounded pass per workspace that has
 * the lead_engine flag ON, system actor (no membership), per-tenant errors
 * contained. The per-tenant pass still re-checks the flag, the pause switch
 * and the reviewed profile, so a paused workspace is a quiet skip even if
 * the scan picked it up. Disabled without DATABASE_URL_ADMIN, like the
 * other platform scanners.
 */
export async function runAutopilotAllTenants(opts: { now?: Date } = {}): Promise<AutopilotAllResult> {
  if (!adminUrl()) {
    logger.warn("autopilot platform runner disabled: DATABASE_URL_ADMIN is not set");
    return { disabled: true, tenantsScanned: 0, tenantsRun: 0, skippedFlagOff: 0, cardsPrepared: 0, errors: 0 };
  }
  const now = opts.now ?? new Date();
  const rows = await adminQuery<{ tenant_id: string; content: string }>(
    `SELECT tenant_id, content FROM memory_records WHERE layer = 'org' AND scope_ref = 'feature-flags'`
  );
  const tenants: string[] = [];
  for (const r of rows) {
    try {
      const flags = JSON.parse(r.content) as { lead_engine?: boolean };
      if (flags.lead_engine === true) tenants.push(r.tenant_id);
    } catch {
      // a corrupt flag row is skipped, not fatal to the pass
    }
    if (tenants.length >= AUTOPILOT_ALL_TENANT_CAP) break;
  }
  const result: AutopilotAllResult = { tenantsScanned: tenants.length, tenantsRun: 0, skippedFlagOff: 0, cardsPrepared: 0, errors: 0 };
  for (const orgId of tenants) {
    try {
      const pass = await runAutopilotPass({ orgId, actorUserId: null }, now);
      if (pass.status === "flag_off" || pass.status === "paused" || pass.status === "profile_unreviewed") {
        result.skippedFlagOff += 1;
        continue;
      }
      result.tenantsRun += 1;
      result.cardsPrepared += pass.prepared.length;
    } catch (err) {
      result.errors += 1;
      logger.error({ err, tenantId: orgId }, "autopilot platform pass failed for tenant");
    }
  }
  if (result.tenantsRun || result.errors) logger.info({ ...result }, "autopilot platform pass");
  return result;
}
