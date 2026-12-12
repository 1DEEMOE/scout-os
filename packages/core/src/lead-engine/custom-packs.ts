import { z } from "zod";
import type { Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { requireFeature } from "../billing/plans";
import { requireFlag } from "../features/flags";
import { listOrgJson, writeOrgJson } from "../features/memory";
import { inOrg, MANAGERS, requireRole, STAFF } from "../org/access";
import { leadPack, leadPackDto, validateLeadPack, PACK_COMPLIANCE } from "./packs";
import { tier } from "./packs/shared";
import type { LeadPack } from "./packs";

/**
 * Owner-built industry packs. The onboarding wizard's pack builder saves one
 * of these; it hydrates into the same LeadPack shape as the shipped packs, so
 * scans, scoring, territory demand and outreach stay generic.
 *
 * Stored in memory_records (scope prefix below) until proposed migration
 * 0048 (lead_engine_custom_packs) is reviewed. The CHECK constraints in that
 * migration mirror validateCustomDef exactly.
 */
export const CUSTOM_PACK_PREFIX = "lead-custom-pack:";
export const CUSTOM_PACK_KINDS = ["hail", "wind", "tornado", "permit", "pest_pressure", "solar_fit", "broadband_gap", "reactivation", "bid_notice"] as const;

export const customPackDefSchema = z.object({
  id: z.string().uuid(),
  label: z.string().trim().min(3).max(60),
  summary: z.string().trim().min(1).max(180),
  signalKinds: z.array(z.string().trim().min(1).max(40)).min(1).max(10),
  seasonMultipliers: z.array(z.number().min(0.5).max(1.5)).length(12),
  questions: z.array(z.string().trim().min(1).max(200)).min(3).max(6),
  stages: z.array(z.string().trim().min(1).max(40)).min(3).max(8),
  smsTemplate: z.string().trim().min(20).max(280),
  whyRelevant: z.string().trim().min(20).max(220),
  limitations: z.string().trim().min(20).max(400),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CustomPackDef = z.infer<typeof customPackDefSchema>;

/** Structural validation, first problem wins for a plain message. */
export function validateCustomDef(def: CustomPackDef): string[] {
  const problems: string[] = [];
  if (def.label.length < 3 || def.label.length > 60) problems.push("label must be 3–60 characters");
  const known = def.signalKinds.filter((k) => (CUSTOM_PACK_KINDS as readonly string[]).includes(k));
  if (known.length < 1) problems.push("signalKinds must include at least one known signal kind");
  if (def.seasonMultipliers.length !== 12) problems.push("seasonMultipliers must have 12 entries");
  if (def.seasonMultipliers.some((m) => m < 0.5 || m > 1.5)) problems.push("seasonMultipliers must be 0.5–1.5");
  if (def.questions.length < 3 || def.questions.length > 6) problems.push("questions must have 3–6 entries");
  if (def.stages.length < 3 || def.stages.length > 8 || new Set(def.stages).size !== def.stages.length) problems.push("stages must have 3–8 unique entries");
  if (def.smsTemplate.length < 20 || def.smsTemplate.length > 280) problems.push("smsTemplate must be 20–280 characters");
  if (def.whyRelevant.length < 20 || def.whyRelevant.length > 220) problems.push("whyRelevant must be 20–220 characters");
  if (def.limitations.length < 20) problems.push("limitations must be at least 20 characters");
  return problems;
}

/**
 * Hydrate a stored definition into a LeadPack. Unknown signal kinds are
 * dropped silently (a newer build may know more kinds; the pack keeps working
 * with the ones it understands). Signal relevance is the generic mid-band
 * indicator tier (18/30): a custom pack has no tuned relevance curve.
 */
export function hydrateCustomPack(def: CustomPackDef): LeadPack {
  const kinds = def.signalKinds.filter((k) => (CUSTOM_PACK_KINDS as readonly string[]).includes(k));
  return {
    id: `custom:${def.id}`,
    label: def.label,
    summary: def.summary,
    signalKinds: kinds,
    signalRelevance: (s) => tier(18, 30, `${s.kind} signal for ${def.label}`),
    describeSignal: (s) => `${def.label} signal reported near ${s.kind === "reactivation" ? "a past customer" : "your service area"}`,
    seasonMultipliers: def.seasonMultipliers,
    questions: def.questions,
    stages: def.stages,
    smsTemplate: def.smsTemplate,
    whyRelevant: def.whyRelevant,
    limitations: def.limitations,
    compliance: { quietHours: { ...PACK_COMPLIANCE.quietHours }, licenseFields: [...PACK_COMPLIANCE.licenseFields] },
  };
}

type User = { actorUserId: string; orgId: string };

export async function saveCustomPack(input: User & { def: unknown }): Promise<CustomPackDef> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "lead_engine.custom_pack.save");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "lead_engine.custom_pack.save");
    await requireFlag(tx, "lead_engine");
    const parsed = customPackDefSchema.safeParse(input.def);
    if (!parsed.success) throw new AppError("VALIDATION", `Custom pack: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`);
    const problems = validateCustomDef(parsed.data);
    if (problems.length) throw new AppError("VALIDATION", `Custom pack: ${problems[0]}.`);
    const def: CustomPackDef = { ...parsed.data, updatedAt: new Date().toISOString(), createdBy: input.actorUserId };
    // Hydrate + validate once so a structurally broken pack can never be stored.
    const packProblems = validateLeadPack(hydrateCustomPack(def));
    if (packProblems.length) throw new AppError("VALIDATION", `Custom pack: ${packProblems[0]}.`);
    await writeOrgJson(tx, input.orgId, `${CUSTOM_PACK_PREFIX}${def.id}`, def, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "lead_engine.custom_pack.save",
      target: `lead_pack:custom:${def.id}`,
      tier: 1,
      outcome: "success",
      metadata: { label: def.label, kinds: def.signalKinds },
    });
    return def;
  });
}

export async function listCustomPacks(input: User) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.custom_pack.list");
    const rows = await listOrgJson<CustomPackDef>(tx, CUSTOM_PACK_PREFIX);
    return rows.map(({ value }) => ({ ...leadPackDto(hydrateCustomPack(value)), label: `${value.label} (custom)` }));
  });
}

/**
 * Resolves a pack id — shipped ("roofing") or custom ("custom:<uuid>") — to a
 * LeadPack, or null. Custom packs read from the tenant store, so this needs
 * the open tenant transaction.
 */
export async function resolvePack(tx: Tx, packId: string): Promise<LeadPack | null> {
  if (!packId.startsWith("custom:")) return leadPack(packId);
  const id = packId.slice("custom:".length);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const rows = await listOrgJson<CustomPackDef>(tx, `${CUSTOM_PACK_PREFIX}${id}`, 1);
  const def = rows.find((r) => r.scopeRef === `${CUSTOM_PACK_PREFIX}${id}`)?.value;
  if (!def) return null;
  const parsed = customPackDefSchema.safeParse(def);
  if (!parsed.success) return null;
  return hydrateCustomPack(parsed.data);
}
