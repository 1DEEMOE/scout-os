import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  ANY_ROLE,
  ASSIGN_SOURCES,
  assignUnownedContacts,
  autopilotStatus,
  campaignDetail,
  campaignMailerCsv,
  campaignRoute,
  createCampaign,
  CUSTOM_PACK_KINDS,
  deleteCustomFeed,
  engineConfig,
  engineRoi,
  findDuplicateContacts,
  getAssignmentConfig,
  getDealHealthConfig,
  getLeadEngineIcp,
  icpDefinitionSchema,
  icpHistory,
  LEAD_SOURCES,
  leadPackDto,
  listCampaigns,
  listCustomFeeds,
  listCustomPacks,
  listLeadPacks,
  listOutcomes,
  mergeContacts,
  OUTCOME_KINDS,
  outcomeOriginMix,
  runAutopilotPass,
  runEngineScan,
  saveAssignmentConfig,
  saveCustomFeed,
  saveCustomPack,
  saveDealHealthConfig,
  saveEngineConfig,
  saveLeadEngineIcp,
  sourceRegistryStatus,
  suggestIcpAdjustments,
  syncEngineSource,
  getTerritoryDemand,
  inOrg,
  requireRole,
  unmergeContact,
  weeklyReport,
} from "@wos/core";
import { protectedProcedure, router } from "../trpc";

const orgId = z.string().max(64);
const contactId = z.string().uuid();

/**
 * Feature batch 3 — the lead engine. Every handler checks membership before
 * it checks the flag, so a stranger still gets NOT_FOUND. Flags default off
 * and each core function enforces its own requireFlag.
 */
export const leadEngineRouter = router({
  assignmentConfig: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getAssignmentConfig({ actorUserId: ctx.userId, orgId: input.orgId })),

  saveAssignmentConfig: protectedProcedure
    .input(
      z.object({
        orgId,
        rules: z
          .array(
            z.object({
              id: z.string().max(40).optional(),
              matchSource: z.enum(ASSIGN_SOURCES).optional(),
              matchDomain: z.string().max(100).optional(),
              assignToUserId: z.string().max(64),
            }),
          )
          .max(25),
        roundRobin: z.array(z.string().max(64)).max(50),
        fallback: z.enum(["first_manager", "none"]),
      }),
    )
    .mutation(({ ctx, input }) =>
      saveAssignmentConfig({
        actorUserId: ctx.userId,
        orgId: input.orgId,
        config: { v: 1, rules: input.rules.map((r) => ({ ...r, id: r.id ?? randomUUID() })), roundRobin: input.roundRobin, fallback: input.fallback },
      }),
    ),

  runAssignment: protectedProcedure.input(z.object({ orgId })).mutation(({ ctx, input }) => assignUnownedContacts({ actorUserId: ctx.userId, orgId: input.orgId })),

  duplicates: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => findDuplicateContacts({ actorUserId: ctx.userId, orgId: input.orgId })),

  mergeContacts: protectedProcedure
    .input(z.object({ orgId, winnerId: contactId, mergedId: contactId }))
    .mutation(({ ctx, input }) => mergeContacts({ actorUserId: ctx.userId, orgId: input.orgId, winnerId: input.winnerId, mergedId: input.mergedId })),

  unmergeContact: protectedProcedure
    .input(z.object({ orgId, mergedId: contactId }))
    .mutation(({ ctx, input }) => unmergeContact({ actorUserId: ctx.userId, orgId: input.orgId, mergedId: input.mergedId })),

  dealHealthConfig: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getDealHealthConfig({ actorUserId: ctx.userId, orgId: input.orgId })),

  saveDealHealthConfig: protectedProcedure
    .input(z.object({ orgId, staleAfterDays: z.coerce.number().int().min(1).max(90) }))
    .mutation(({ ctx, input }) => saveDealHealthConfig({ actorUserId: ctx.userId, orgId: input.orgId, staleAfterDays: input.staleAfterDays })),

  // ---------- Lead Engine (any industry) ----------

  engineConfig: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => engineConfig({ actorUserId: ctx.userId, orgId: input.orgId })),

  saveEngineConfig: protectedProcedure
    .input(
      z.object({
        orgId,
        packId: z.string().trim().min(1).max(80),
        enabledSources: z.array(z.string().trim().min(1).max(40)).max(10),
        seasonality: z.boolean(),
      }),
    )
    .mutation(({ ctx, input }) =>
      saveEngineConfig({ actorUserId: ctx.userId, orgId: input.orgId, packId: input.packId, enabledSources: input.enabledSources, seasonality: input.seasonality }),
    ),

  runScan: protectedProcedure.input(z.object({ orgId })).mutation(({ ctx, input }) => runEngineScan({ actorUserId: ctx.userId, orgId: input.orgId })),

  syncSource: protectedProcedure
    .input(z.object({ orgId, sourceId: z.string().trim().min(1).max(40) }))
    .mutation(({ ctx, input }) => syncEngineSource({ actorUserId: ctx.userId, orgId: input.orgId, sourceId: input.sourceId })),

  leadPacks: protectedProcedure.input(z.object({ orgId })).query(async ({ ctx, input }) => {
    // Static catalog, but still org-scoped: a stranger gets NOT_FOUND like everywhere else.
    await inOrg(input.orgId, (tx) => requireRole(tx, input.orgId, ctx.userId, ANY_ROLE, "lead_engine.packs.read"));
    return listLeadPacks().map(leadPackDto);
  }),

  leadSources: protectedProcedure.input(z.object({ orgId })).query(async ({ ctx, input }) => {
    await inOrg(input.orgId, (tx) => requireRole(tx, input.orgId, ctx.userId, ANY_ROLE, "lead_engine.sources.read"));
    return LEAD_SOURCES.map((s) => ({
      id: s.id,
      label: s.label,
      kinds: [...s.kinds],
      flag: s.flag,
      license: s.license,
      usageRights: s.usageRights,
      confidence: s.confidence,
      limitations: s.limitations,
      available: s.isAvailable(),
      disabledReason: s.disabledReason(),
    }));
  }),

  /** §17: per-workspace operational status for every acquisition channel. */
  sourceStatus: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => sourceRegistryStatus({ actorUserId: ctx.userId, orgId: input.orgId })),

  /** §10/§22: the outcomes ledger — staff only, enforced in core. */
  outcomes: protectedProcedure
    .input(z.object({ orgId, outcomeKind: z.enum(OUTCOME_KINDS).optional() }))
    .query(({ ctx, input }) => listOutcomes({ actorUserId: ctx.userId, orgId: input.orgId, kind: input.outcomeKind })),

  /** §21: how much recorded business did the engine actually originate? */
  outcomeOriginMix: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => outcomeOriginMix({ actorUserId: ctx.userId, orgId: input.orgId })),

  /** §11: versioned ideal customer profile. */
  icp: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getLeadEngineIcp({ actorUserId: ctx.userId, orgId: input.orgId })),

  icpHistory: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => icpHistory({ actorUserId: ctx.userId, orgId: input.orgId })),

  saveIcp: protectedProcedure
    .input(z.object({ orgId, definition: icpDefinitionSchema, rationale: z.string().trim().min(4).max(400) }))
    .mutation(({ ctx, input }) => saveLeadEngineIcp({ actorUserId: ctx.userId, orgId: input.orgId, definition: input.definition, rationale: input.rationale })),

  /** §22: read-only, evidence-based ICP suggestions. Never auto-applies. */
  icpSuggestions: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => suggestIcpAdjustments({ actorUserId: ctx.userId, orgId: input.orgId })),

  /** §18: one bounded autopilot pass — prepares approval cards, never sends. */
  runAutopilot: protectedProcedure
    .input(z.object({ orgId, maxApprovals: z.number().int().min(1).max(5).optional() }))
    .mutation(({ ctx, input }) => runAutopilotPass({ actorUserId: ctx.userId, orgId: input.orgId, maxApprovals: input.maxApprovals })),

  autopilotStatus: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => autopilotStatus({ actorUserId: ctx.userId, orgId: input.orgId })),

  customPacks: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listCustomPacks({ actorUserId: ctx.userId, orgId: input.orgId })),

  customFeeds: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listCustomFeeds({ actorUserId: ctx.userId, orgId: input.orgId })),

  saveCustomFeed: protectedProcedure
    .input(
      z.object({
        orgId,
        feedId: z.string().uuid().optional(),
        name: z.string().trim().min(3).max(80),
        feedUrl: z.string().trim().max(500),
        feedKind: z.enum(CUSTOM_PACK_KINDS),
        fieldMap: z.object({
          ref: z.string().trim().min(1).max(60),
          location: z.string().trim().min(1).max(60),
          state: z.string().trim().min(1).max(60),
          eventAt: z.string().trim().min(1).max(60),
          county: z.string().trim().min(1).max(60).optional(),
          lat: z.string().trim().min(1).max(60).optional(),
          lon: z.string().trim().min(1).max(60).optional(),
          magnitude: z.string().trim().min(1).max(60).optional(),
          comments: z.string().trim().min(1).max(60).optional(),
        }),
        rowsPath: z.string().trim().max(60).optional(),
        licenseName: z.string().trim().min(3).max(120),
        usageRights: z.string().trim().min(8).max(400),
        attest: z.boolean(),
      }),
    )
    .mutation(({ ctx, input }) =>
      saveCustomFeed({
        actorUserId: ctx.userId,
        orgId: input.orgId,
        config: {
          id: input.feedId ?? randomUUID(),
          name: input.name,
          url: input.feedUrl,
          kind: input.feedKind,
          fields: input.fieldMap,
          ...(input.rowsPath ? { rowsPath: input.rowsPath } : {}),
          licenseName: input.licenseName,
          usageRights: input.usageRights,
          attest: input.attest,
          createdBy: ctx.userId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      }),
    ),

  deleteCustomFeed: protectedProcedure
    .input(z.object({ orgId, feedId: z.string().uuid() }))
    .mutation(({ ctx, input }) => deleteCustomFeed({ actorUserId: ctx.userId, orgId: input.orgId, feedId: input.feedId })),

  saveCustomPack: protectedProcedure
    .input(
      z.object({
        orgId,
        label: z.string().trim().min(3).max(60),
        summary: z.string().trim().min(1).max(180),
        signalKinds: z.array(z.string().trim().min(1).max(40)).min(1).max(10),
        seasonMultipliers: z.array(z.number().min(0.5).max(1.5)).length(12),
        questions: z.array(z.string().trim().min(1).max(200)).min(3).max(6),
        stages: z.array(z.string().trim().min(1).max(40)).min(3).max(8),
        smsTemplate: z.string().trim().min(20).max(280),
        whyRelevant: z.string().trim().min(20).max(220),
        limitations: z.string().trim().min(20).max(400),
      }),
    )
    .mutation(({ ctx, input }) =>
      saveCustomPack({
        actorUserId: ctx.userId,
        orgId: input.orgId,
        def: {
          id: randomUUID(),
          label: input.label,
          summary: input.summary,
          signalKinds: input.signalKinds,
          seasonMultipliers: input.seasonMultipliers,
          questions: input.questions,
          stages: input.stages,
          smsTemplate: input.smsTemplate,
          whyRelevant: input.whyRelevant,
          limitations: input.limitations,
          createdBy: ctx.userId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      }),
    ),

  territoryDemand: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getTerritoryDemand({ actorUserId: ctx.userId, orgId: input.orgId })),

  campaigns: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listCampaigns({ actorUserId: ctx.userId, orgId: input.orgId })),

  createCampaign: protectedProcedure
    .input(z.object({ orgId, name: z.string().trim().min(1).max(80), cells: z.array(z.string().trim().min(1).max(120)).min(1).max(50) }))
    .mutation(({ ctx, input }) => createCampaign({ actorUserId: ctx.userId, orgId: input.orgId, name: input.name, cells: input.cells })),

  campaignDetail: protectedProcedure
    .input(z.object({ orgId, campaignId: z.string().uuid() }))
    .query(({ ctx, input }) => campaignDetail({ actorUserId: ctx.userId, orgId: input.orgId, campaignId: input.campaignId })),

  campaignRoute: protectedProcedure
    .input(z.object({ orgId, campaignId: z.string().uuid() }))
    .query(({ ctx, input }) => campaignRoute({ actorUserId: ctx.userId, orgId: input.orgId, campaignId: input.campaignId })),

  campaignMailerCsv: protectedProcedure
    .input(z.object({ orgId, campaignId: z.string().uuid() }))
    .mutation(({ ctx, input }) => campaignMailerCsv({ actorUserId: ctx.userId, orgId: input.orgId, campaignId: input.campaignId })),

  engineRoi: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => engineRoi({ actorUserId: ctx.userId, orgId: input.orgId })),

  weeklyReport: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => weeklyReport({ actorUserId: ctx.userId, orgId: input.orgId })),
});
