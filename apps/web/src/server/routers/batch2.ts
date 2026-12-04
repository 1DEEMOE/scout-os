import { z } from "zod";
import {
  approveWeatherDraft,
  assessPayment,
  claimFoundingOffer,
  clearPaymentAssessment,
  draftWeatherOutreach,
  exportReceipts,
  noteWeatherConsent,
  queueMonthlyReportEmail,
  foundingStatus,
  listReceipts,
  listWeatherDrafts,
  markJobPaid,
  monthlyReport,
  paymentFraudByInvoice,
  paymentFraudForJob,
  prepareCall,
  recordVoiceMinutes,
  requestPlanUpgrade,
  saveServiceArea,
  usageCapSummary,
} from "@wos/core";
import { protectedProcedure, router } from "../trpc";

const orgId = z.string().max(64);

/**
 * Batch 2. Every handler checks membership before it checks the flag, so a
 * stranger still gets NOT_FOUND. Flags default off inside the core functions.
 */
export const batch2Router = router({
  assessPayment: protectedProcedure
    .input(
      z.object({
        orgId,
        jobId: z.string().max(64).optional(),
        invoiceId: z.string().uuid().optional(),
        evidenceKind: z.enum(["check", "payment_screenshot", "remittance"]).optional(),
        payerName: z.string().max(120).optional(),
        amountCents: z.coerce.number().int().optional(),
        payee: z.string().max(120).optional(),
        wordsCents: z.coerce.number().int().optional(),
        instrumentNumber: z.string().max(40).optional(),
        capturedAt: z.string().max(40).optional(),
        invoiceNumber: z.string().max(40).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      assessPayment({
        actorUserId: ctx.userId,
        orgId: input.orgId,
        jobId: input.jobId ?? "",
        invoiceId: input.invoiceId,
        kind: input.evidenceKind ?? "check",
        payerName: input.payerName,
        amountCents: input.amountCents ?? -1,
        payee: input.payee,
        wordsCents: input.wordsCents,
        instrumentNumber: input.instrumentNumber,
        capturedAt: input.capturedAt,
        invoiceNumber: input.invoiceNumber,
      }),
    ),

  clearPayment: protectedProcedure
    .input(z.object({ orgId, jobId: z.string().max(64).optional() }))
    .mutation(({ ctx, input }) => clearPaymentAssessment({ actorUserId: ctx.userId, orgId: input.orgId, jobId: input.jobId ?? "" })),

  markPaid: protectedProcedure
    .input(z.object({ orgId, jobId: z.string().max(64).optional(), invoiceId: z.string().uuid().optional() }))
    .mutation(({ ctx, input }) => markJobPaid({ actorUserId: ctx.userId, orgId: input.orgId, jobId: input.jobId ?? "", invoiceId: input.invoiceId })),

  fraudForJob: protectedProcedure
    .input(z.object({ orgId, jobId: z.string().max(64).optional() }))
    .query(({ ctx, input }) => paymentFraudForJob({ actorUserId: ctx.userId, orgId: input.orgId, jobId: input.jobId ?? "" })),

  fraudForInvoices: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => paymentFraudByInvoice({ actorUserId: ctx.userId, orgId: input.orgId })),

  saveServiceArea: protectedProcedure
    .input(z.object({ orgId, state: z.string().max(8).optional(), county: z.string().max(60).optional() }))
    .mutation(({ ctx, input }) =>
      saveServiceArea({
        actorUserId: ctx.userId,
        orgId: input.orgId,
        states: input.state ? [input.state] : [],
        counties: input.state && input.county ? [{ state: input.state, county: input.county }] : [],
      }),
    ),

  noteWeatherConsent: protectedProcedure
    .input(z.object({ orgId, jobId: z.string().max(64).optional(), state: z.string().max(8).optional(), county: z.string().max(60).optional(), evidence: z.string().max(300).optional() }))
    .mutation(({ ctx, input }) => noteWeatherConsent({ actorUserId: ctx.userId, orgId: input.orgId, jobId: input.jobId ?? "", county: input.county ?? "", state: input.state ?? "", evidence: input.evidence ?? "" })),

  draftWeather: protectedProcedure.input(z.object({ orgId })).mutation(({ ctx, input }) => draftWeatherOutreach({ actorUserId: ctx.userId, orgId: input.orgId })),

  listWeather: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listWeatherDrafts({ actorUserId: ctx.userId, orgId: input.orgId })),

  approveWeather: protectedProcedure
    .input(z.object({ orgId, draftId: z.string().max(64).optional() }))
    .mutation(({ ctx, input }) => approveWeatherDraft({ actorUserId: ctx.userId, orgId: input.orgId, draftId: input.draftId ?? "" })),

  listReceipts: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listReceipts({ actorUserId: ctx.userId, orgId: input.orgId })),

  exportReceipts: protectedProcedure
    .input(z.object({ orgId, format: z.enum(["csv", "html"]).optional() }))
    .query(({ ctx, input }) => exportReceipts({ actorUserId: ctx.userId, orgId: input.orgId, format: input.format })),

  prepareCall: protectedProcedure
    .input(z.object({ orgId, phone: z.string().max(40).optional(), templateId: z.string().max(80).optional(), timezone: z.string().max(64).optional() }))
    .mutation(({ ctx, input }) =>
      prepareCall({ actorUserId: ctx.userId, orgId: input.orgId, to: input.phone ?? "", templateId: input.templateId ?? "call", timezone: input.timezone }),
    ),

  queueReportEmail: protectedProcedure
    .input(z.object({ orgId, period: z.string().max(7).optional() }))
    .mutation(({ ctx, input }) => queueMonthlyReportEmail({ actorUserId: ctx.userId, orgId: input.orgId, period: input.period })),

  monthlyReport: protectedProcedure
    .input(z.object({ orgId, period: z.string().max(7).optional() }))
    .query(({ ctx, input }) => monthlyReport({ actorUserId: ctx.userId, orgId: input.orgId, period: input.period })),

  usageSummary: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => usageCapSummary({ actorUserId: ctx.userId, orgId: input.orgId })),

  requestUpgrade: protectedProcedure
    .input(z.object({ orgId, planId: z.string().max(32).optional() }))
    .mutation(({ ctx, input }) => requestPlanUpgrade({ actorUserId: ctx.userId, orgId: input.orgId, planId: input.planId ?? "growth" })),

  recordVoice: protectedProcedure
    .input(z.object({ orgId, minutes: z.coerce.number().int().optional() }))
    .mutation(({ ctx, input }) => recordVoiceMinutes({ actorUserId: ctx.userId, orgId: input.orgId, minutes: input.minutes ?? 0 })),

  foundingStatus: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => foundingStatus({ actorUserId: ctx.userId, orgId: input.orgId })),

  claimFounding: protectedProcedure.input(z.object({ orgId })).mutation(({ ctx, input }) => claimFoundingOffer({ actorUserId: ctx.userId, orgId: input.orgId })),
});
