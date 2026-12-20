import { z } from "zod";
import { businessProfiles } from "@wos/db";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { AppError } from "../errors";
import { inOrg, MANAGERS, requireRole, STAFF } from "../org/access";
import { IcpProfileSchema, type IcpProfile } from "./icp";

/**
 * ICP configuration (Phase 5 staging addition). Structured input only: the owner lists what a good customer looks like, a manager saves it,
 * and only a named reviewer's "reviewed" profile is ever used for scoring (usableForScoring). It is stored under business_profiles.settings.icp
 * and never touches any other setting. Saving as draft never affects scoring. Free-text-to-ICP drafting stays unavailable without a model.
 */
const token = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
const tokens = (a: string[], max: number) => [...new Set(a.map(token).filter(Boolean))].slice(0, max);
const states = (a: string[]) => [...new Set(a.map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z]{2}$/.test(s)))].slice(0, 60);
export const IcpFormInput = z.object({
  industries: z.array(z.string().max(60)).max(30).default([]), customerCategories: z.array(z.string().max(60)).max(20).default([]),
  propertyTypes: z.array(z.string().max(60)).max(20).default([]), sizeBands: z.array(z.string().max(60)).max(10).default([]),
  valueBands: z.array(z.string().max(60)).max(10).default([]), services: z.array(z.string().max(60)).max(30).default([]),
  states: z.array(z.string().max(4)).max(60).default([]),
  excludedIndustries: z.array(z.string().max(60)).max(30).default([]), excludedCategories: z.array(z.string().max(60)).max(20).default([]),
  markReviewed: z.boolean().default(false),
}).strict();
export type IcpFormInput = z.input<typeof IcpFormInput>;
type User = { actorUserId: string; orgId: string };

export async function getIcp(input: User): Promise<{ hasProfile: boolean; icp: IcpProfile | null; invalid: boolean }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "scout.icp.read");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.icp.read");
    const [p] = await tx.select({ settings: businessProfiles.settings }).from(businessProfiles);
    if (!p) return { hasProfile: false, icp: null, invalid: false };
    const raw = (p.settings as Record<string, unknown> | null)?.icp;
    if (raw === undefined) return { hasProfile: true, icp: null, invalid: false };
    const parsed = IcpProfileSchema.safeParse(raw);
    return { hasProfile: true, icp: parsed.success ? parsed.data : null, invalid: !parsed.success };
  });
}

export async function saveIcp(input: User & { icp: unknown }): Promise<IcpProfile> {
  const f = IcpFormInput.safeParse(input.icp);
  if (!f.success) throw new AppError("VALIDATION", `ICP: ${f.error.issues[0]?.path.join(".")} ${f.error.issues[0]?.message}`);
  const v = f.data;
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "scout.icp.save");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.icp.save");
    const [p] = await tx.select({ id: businessProfiles.id, settings: businessProfiles.settings }).from(businessProfiles);
    if (!p) throw new AppError("NOT_FOUND", "Save your business profile in Setup first.");
    const icp = IcpProfileSchema.safeParse({
      version: `icp.${new Date().toISOString().slice(0, 10)}.${Date.now().toString(36)}`, origin: "manual",
      status: v.markReviewed ? "reviewed" : "draft", reviewedBy: v.markReviewed ? input.actorUserId : null,
      industries: tokens(v.industries, 30), customerCategories: tokens(v.customerCategories, 20), propertyTypes: tokens(v.propertyTypes, 20),
      sizeBands: tokens(v.sizeBands, 10), valueBands: tokens(v.valueBands, 10), services: tokens(v.services, 30),
      geography: { states: states(v.states), counties: [], center: null, radiusMiles: null },
      exclusions: { customerCategories: tokens(v.excludedCategories, 20), industries: tokens(v.excludedIndustries, 30), states: [] },
    });
    if (!icp.success) throw new AppError("VALIDATION", `ICP: ${icp.error.issues[0]?.path.join(".")} ${icp.error.issues[0]?.message}`);
    if (v.markReviewed && !icp.data.industries.length && !icp.data.customerCategories.length && !icp.data.propertyTypes.length && !icp.data.geography.states.length)
      throw new AppError("VALIDATION", "Describe at least one industry, customer type, property type or state before marking the profile reviewed.");
    const settings = { ...((p.settings as Record<string, unknown> | null) ?? {}), icp: icp.data };
    await tx.update(businessProfiles).set({ settings: settings as never, updatedBy: input.actorUserId, updatedAt: new Date() });
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "scout.icp.save", target: `business_profile:${p.id}`, tier: 1, outcome: "success" });
    return icp.data;
  });
}
