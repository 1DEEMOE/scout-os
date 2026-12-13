import { and, eq } from "drizzle-orm";
import { organizationMembers, organizations, withUser } from "@wos/db";
import { recordAudit } from "../audit";
import { applyPlan, planSpec } from "../billing/plans";
import { AppError } from "../errors";
import { logger } from "../logger";
import { inOrg } from "../org/access";
import { createOrg } from "../org/service";
import { type OnboardingState } from "./service";
import { getPreset, type IndustryId } from "./presets";
import { quickstartBusiness, tzSchema } from "./quickstart";
import { requirePack } from "../industries/store";
import { lookupZip, normalizeZip } from "./zip-to-county";

/**
 * Self-serve signup (env gate: WOS_SELF_SERVE_SIGNUP=1, default closed).
 *
 * Until now every workspace was provisioned by a platform operator typing the
 * client's email twice. This is the self-serve funnel: a signed-in user
 * creates their own workspace, picks their trade and time zone, and lands on
 * the same three-step quickstart a provisioned client gets — pack templates
 * staged (NOT auto-approved), trial plan applied, briefing still to finish.
 *
 * The safety bar doesn't move: no approval tier is loosened, templates still
 * wait for a person, consent/quiet-hours still gate every send, and the
 * workspace starts exactly as feature-flagged-off as any other.
 *
 * Abuse control: one person may own at most MAX_SELF_SERVE_OWNED workspaces
 * in total (counted across however they were created). The funnel is for
 * starting a business's workspace, not for farming orgs.
 */

/** Workspaces one person may own before self-serve politely stops them. */
export const MAX_SELF_SERVE_OWNED = 3;

export function selfServeOpen(): boolean {
  return process.env.WOS_SELF_SERVE_SIGNUP === "1";
}

/**
 * Create + set up a workspace for the signed-in user in one go. Returns the
 * onboarding state so the app lands them on the next real step.
 */
export async function startSelfServeWorkspace(input: {
  actorUserId: string;
  name: string;
  industry: IndustryId;
  timezone: string;
  zip?: string;
}): Promise<{ orgId: string; state: OnboardingState }> {
  if (!selfServeOpen()) {
    throw new AppError("VALIDATION", "Self-serve signup isn't open yet. Ask us for an invite and we'll set you up the same day.");
  }

  // Validate EVERYTHING before the org row exists — a refused signup must
  // leave nothing behind (and must not burn the caller's ownership cap).
  const name = input.name.trim().slice(0, 120);
  if (!name) throw new AppError("VALIDATION", "Business name is required");
  requirePack(input.industry);
  if (!tzSchema.safeParse(input.timezone).success) throw new AppError("VALIDATION", "Use a time zone like America/New_York");
  if (input.zip) {
    const zip = normalizeZip(input.zip);
    if (!zip) throw new AppError("VALIDATION", "ZIP should be 5 digits");
    if (!lookupZip(zip)) throw new AppError("VALIDATION", `We don't know ZIP ${zip} yet. Try a nearby metro ZIP, or leave it blank and add your area later.`);
  }

  // Cap workspaces per owner. withUser sees only this user's memberships.
  const owned = await withUser(input.actorUserId, async (tx) => {
    const rows = await tx
      .select({ tenantId: organizationMembers.tenantId })
      .from(organizationMembers)
      .where(and(eq(organizationMembers.userId, input.actorUserId), eq(organizationMembers.role, "owner")));
    return rows.length;
  });
  if (owned >= MAX_SELF_SERVE_OWNED) {
    throw new AppError("RATE_LIMITED", `You already run ${owned} workspaces. If you need another, talk to us — we'll sort it out.`);
  }

  // The org and its ownership…
  const { orgId } = await createOrg({ actorUserId: input.actorUserId, name });

  // …then exactly the step-1 setup a provisioned client gets: validation,
  // pack staged, templates staged (still unapproved), trial plan when the
  // trade changed the default, and the roofing service area when a ZIP
  // we know was given.
  const state = await quickstartBusiness({ actorUserId: input.actorUserId, orgId, name: input.name, industry: input.industry, timezone: input.timezone, zip: input.zip });

  // quickstartBusiness applies the trial plan only when the trade changed the
  // column default; a fresh org starts on "free", so close that gap here.
  await inOrg(orgId, async (tx) => {
    const [org] = await tx.select({ plan: organizations.plan }).from(organizations).where(eq(organizations.id, orgId));
    if (org && planSpec(org.plan).id === "free") {
      const preset = getPreset(input.industry);
      await applyPlan(tx, orgId, preset.trialPlan, { type: "system", id: "self-serve" }, `self-serve trial: ${input.industry} for user:${input.actorUserId}`);
    }
    await recordAudit(tx, {
      tenantId: orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "onboarding.self_serve.start",
      target: `organization:${orgId}`,
      tier: 1,
      outcome: "success",
      metadata: { industry: input.industry, ownedWorkspaces: owned + 1 },
    });
  });

  logger.info({ orgId, actor: input.actorUserId, industry: input.industry }, "self-serve workspace started");
  return { orgId, state };
}
