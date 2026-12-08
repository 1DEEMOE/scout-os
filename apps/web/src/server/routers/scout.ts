import { z } from "zod";
import {
  addSuppression,
  decideIdentityCase,
  disqualifyOpportunity,
  getRadar,
  radarAct,
  importDiscoveryScan, getRevenueReport, getAutopilot, updateAutopilot, excludeBusiness, unexcludeBusiness, prepareDraftFor, decideDraftFor, sendDraftFor, runFollowUpsNow, runResearchNow, getContinuous, updateContinuous, setContinuousPaused, getDailySummary, listOutcomeEntries, getBudget, recordOutcomeEvent, correctOutcomeEvent, setAttributionPolicy,
  getBusinessProfile,
  getAcquisitionSetup, previewAcquisitionPlan, saveAcquisitionDraft, activateAcquisitionPlan,
  getOpportunity,
  importProspects,
  listContactRules,
  listIdentityReviewCases,
  listEvaluations,
  evaluationDetail,
  getIcp,
  saveIcp,
  listOpportunities,
  listSignals,
  listSources,
  markEngaged,
  qualifyOpportunity,
  recordPermission,
  requestHandoff,
  requestScan,
  reviewBusinessProfile,
  revokePermission,
  saveBusinessProfile,
  scoutAnalytics,
  uploadStormReports,
} from "@wos/core";
import { protectedProcedure, router } from "../trpc";

// Shapes only; the services authorize first, then validate content.
const orgId = z.string().max(64);
const id = z.string().max(64);
const text = (max: number) => z.string().max(max);
const MAX_CSV = 2_000_000;

export const scoutRouter = router({
  intelligenceList: protectedProcedure.input(z.object({ orgId, q: z.string().max(80).optional(), classification: z.string().max(20).optional(), sort: z.string().max(20).optional(), page: z.number().int().min(1).max(10000).optional() })).query(({ ctx, input }) => listEvaluations({ actorUserId: ctx.userId, orgId: input.orgId, query: { q: input.q, classification: input.classification as never, sort: input.sort as never, page: input.page } })),
  icpGet: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getIcp({ actorUserId: ctx.userId, ...input })),
  icpSave: protectedProcedure.input(z.object({ orgId, icp: z.unknown() })).mutation(({ ctx, input }) => saveIcp({ actorUserId: ctx.userId, ...input })),
  intelligenceDetail: protectedProcedure.input(z.object({ orgId, prospectId: id })).query(({ ctx, input }) => evaluationDetail({ actorUserId: ctx.userId, ...input })),
  identityCases: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listIdentityReviewCases({ actorUserId: ctx.userId, ...input })),
  decideIdentity: protectedProcedure.input(z.object({ orgId, caseId: id, decision: text(20), prospectId: id.optional(), reason: text(500) })).mutation(({ ctx, input }) => decideIdentityCase({ actorUserId: ctx.userId, orgId: input.orgId, input: { caseId: input.caseId, decision: input.decision, prospectId: input.prospectId ?? null, reason: input.reason } })),
  profile: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getBusinessProfile({ actorUserId: ctx.userId, ...input })),
  saveProfile: protectedProcedure.input(z.object({ orgId, profile: z.unknown() })).mutation(({ ctx, input }) => saveBusinessProfile({ actorUserId: ctx.userId, ...input })),
  reviewProfile: protectedProcedure.input(z.object({ orgId })).mutation(({ ctx, input }) => reviewBusinessProfile({ actorUserId: ctx.userId, ...input })),
  uploadSignals: protectedProcedure
    .input(z.object({ orgId, csv: text(MAX_CSV + 1), filename: text(200).optional(), reportDay: text(10).optional() }))
    .mutation(({ ctx, input }) => uploadStormReports({ actorUserId: ctx.userId, ...input })),
  importProspects: protectedProcedure
    .input(z.object({ orgId, csv: text(MAX_CSV + 1), label: text(200), usageRights: text(2000), attest: z.boolean() }))
    .mutation(({ ctx, input }) => importProspects({ actorUserId: ctx.userId, ...input })),
  scan: protectedProcedure.input(z.object({ orgId })).mutation(({ ctx, input }) => requestScan({ actorUserId: ctx.userId, ...input })),
  opportunities: protectedProcedure.input(z.object({ orgId, stage: text(20).optional() })).query(({ ctx, input }) => listOpportunities({ actorUserId: ctx.userId, ...input })),
  opportunity: protectedProcedure.input(z.object({ orgId, opportunityId: id })).query(({ ctx, input }) => getOpportunity({ actorUserId: ctx.userId, ...input })),
  signals: protectedProcedure.input(z.object({ orgId, kind: text(20).optional(), state: text(2).optional() })).query(({ ctx, input }) => listSignals({ actorUserId: ctx.userId, ...input })),
  sources: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listSources({ actorUserId: ctx.userId, ...input })),
  engage: protectedProcedure.input(z.object({ orgId, opportunityId: id, evidence: text(2000) })).mutation(({ ctx, input }) => markEngaged({ actorUserId: ctx.userId, ...input })),
  qualify: protectedProcedure
    .input(z.object({ orgId, opportunityId: id, answers: z.record(z.string().max(40), z.union([z.string().max(500), z.boolean()])), note: text(1000).optional() }))
    .mutation(({ ctx, input }) => qualifyOpportunity({ actorUserId: ctx.userId, ...input })),
  disqualify: protectedProcedure.input(z.object({ orgId, opportunityId: id, reason: text(500) })).mutation(({ ctx, input }) => disqualifyOpportunity({ actorUserId: ctx.userId, ...input })),
  handoff: protectedProcedure.input(z.object({ orgId, opportunityId: id })).mutation(({ ctx, input }) => requestHandoff({ actorUserId: ctx.userId, ...input })),
  contactRules: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listContactRules({ actorUserId: ctx.userId, ...input })),
  recordPermission: protectedProcedure.input(z.object({ orgId, email: text(254), basis: text(40), evidence: text(2000) })).mutation(({ ctx, input }) => recordPermission({ actorUserId: ctx.userId, ...input })),
  revokePermission: protectedProcedure.input(z.object({ orgId, email: text(254) })).mutation(({ ctx, input }) => revokePermission({ actorUserId: ctx.userId, ...input })),
  suppress: protectedProcedure.input(z.object({ orgId, email: text(254), reason: text(40) })).mutation(({ ctx, input }) => addSuppression({ actorUserId: ctx.userId, ...input })),
  radar: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getRadar({ actorUserId: ctx.userId, ...input })),
  radarAct: protectedProcedure.input(z.object({ orgId, entityId: id, action: text(30) })).mutation(({ ctx, input }) => radarAct({ actorUserId: ctx.userId, ...input })),
  importScan: protectedProcedure.input(z.object({ orgId, strategy: z.unknown(), businessName: text(120), scanResultJson: z.string().max(25_000_000), provenanceJson: z.string().max(200_000) })).mutation(({ ctx, input }) => importDiscoveryScan({ actorUserId: ctx.userId, ...input })),
  acquisitionSetup: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getAcquisitionSetup({ actorUserId: ctx.userId, orgId: input.orgId })),
  previewAcquisition: protectedProcedure.input(z.object({ orgId, answers: z.unknown() })).mutation(({ ctx, input }) => previewAcquisitionPlan({ actorUserId: ctx.userId, orgId: input.orgId, answers: input.answers })),
  saveAcquisitionDraft: protectedProcedure.input(z.object({ orgId, answers: z.unknown(), step: z.number().int().min(0).max(4).default(0) })).mutation(({ ctx, input }) => saveAcquisitionDraft({ actorUserId: ctx.userId, orgId: input.orgId, answers: input.answers, step: input.step })),
  activateAcquisition: protectedProcedure.input(z.object({ orgId, answers: z.unknown(), confirmReplace: z.boolean().optional() })).mutation(({ ctx, input }) => activateAcquisitionPlan({ actorUserId: ctx.userId, orgId: input.orgId, answers: input.answers, confirmReplace: input.confirmReplace })),
  revenueReport: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getRevenueReport({ actorUserId: ctx.userId, orgId: input.orgId })),
  autopilot: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getAutopilot({ actorUserId: ctx.userId, orgId: input.orgId })),
  updateAutopilot: protectedProcedure.input(z.object({ orgId, patch: z.unknown() })).mutation(({ ctx, input }) => updateAutopilot({ actorUserId: ctx.userId, ...input })),
  excludeBusiness: protectedProcedure.input(z.object({ orgId, entityId: z.uuid(), reason: z.string().max(300).optional() })).mutation(({ ctx, input }) => excludeBusiness({ actorUserId: ctx.userId, ...input })),
  unexcludeBusiness: protectedProcedure.input(z.object({ orgId, providerEntityId: z.string().max(200) })).mutation(({ ctx, input }) => unexcludeBusiness({ actorUserId: ctx.userId, ...input })),
  prepareDraft: protectedProcedure.input(z.object({ orgId, entityId: z.uuid(), kind: z.string().max(40) })).mutation(({ ctx, input }) => prepareDraftFor({ actorUserId: ctx.userId, ...input })),
  decideDraft: protectedProcedure.input(z.object({ orgId, draftId: z.uuid(), decision: z.string().max(40) })).mutation(({ ctx, input }) => decideDraftFor({ actorUserId: ctx.userId, ...input })),
  testSendDraft: protectedProcedure.input(z.object({ orgId, draftId: z.uuid() })).mutation(({ ctx, input }) => sendDraftFor({ actorUserId: ctx.userId, ...input })),
  runFollowUps: protectedProcedure.input(z.object({ orgId })).mutation(({ ctx, input }) => runFollowUpsNow({ actorUserId: ctx.userId, orgId: input.orgId })),
  runAutoResearch: protectedProcedure.input(z.object({ orgId })).mutation(({ ctx, input }) => runResearchNow({ actorUserId: ctx.userId, orgId: input.orgId })),
  continuous: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getContinuous({ actorUserId: ctx.userId, orgId: input.orgId })),
  updateContinuous: protectedProcedure.input(z.object({ orgId, patch: z.unknown() })).mutation(({ ctx, input }) => updateContinuous({ actorUserId: ctx.userId, ...input })),
  pauseContinuous: protectedProcedure.input(z.object({ orgId, paused: z.boolean(), reason: z.string().max(300).optional() })).mutation(({ ctx, input }) => setContinuousPaused({ actorUserId: ctx.userId, ...input })),
  dailySummary: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getDailySummary({ actorUserId: ctx.userId, orgId: input.orgId })),
  outcomeEntries: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listOutcomeEntries({ actorUserId: ctx.userId, orgId: input.orgId })),
  budget: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getBudget({ actorUserId: ctx.userId, orgId: input.orgId })),
  recordOutcome: protectedProcedure.input(z.object({ orgId, entityId: z.uuid(), kind: z.string().max(40), amountUsd: z.number().optional(), note: z.string().max(500).optional(), idempotencyKey: z.string().max(100).optional() })).mutation(({ ctx, input }) => recordOutcomeEvent({ actorUserId: ctx.userId, ...input })),
  correctOutcome: protectedProcedure.input(z.object({ orgId, eventId: z.uuid(), reason: z.string().max(500) })).mutation(({ ctx, input }) => correctOutcomeEvent({ actorUserId: ctx.userId, ...input })),
  setAttributionPolicy: protectedProcedure.input(z.object({ orgId, windowDays: z.number().int(), reason: z.string().max(300) })).mutation(({ ctx, input }) => setAttributionPolicy({ actorUserId: ctx.userId, ...input })),
  analytics: protectedProcedure.input(z.object({ orgId, days: z.coerce.number().int().optional() })).query(({ ctx, input }) => scoutAnalytics({ actorUserId: ctx.userId, ...input })),
});
