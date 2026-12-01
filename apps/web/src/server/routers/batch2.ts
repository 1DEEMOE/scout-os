import { z } from "zod";
import {
  BATCH2_FLAGS,
  draftWeatherOutreach,
  grantUsageTopup,
  listBatch2Flags,
  listWeatherDrafts,
  prepareMonthlyReport,
  readMonthlyReport,
  readUsage,
  recordWeatherCustomer,
  setBatch2Flag,
} from "@wos/core";
import { protectedProcedure, router } from "../trpc";

const orgId = z.string().max(64);
const text = (max: number) => z.string().max(max).optional().transform((v) => (v?.trim() ? v.trim() : undefined));

export const batch2Router = router({
  flags: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listBatch2Flags({ actorUserId: ctx.userId, ...input })),
  setFlag: protectedProcedure
    .input(z.object({ orgId, batch2Flag: z.enum(BATCH2_FLAGS), enabled: z.boolean() }))
    .mutation(({ ctx, input }) => setBatch2Flag({ actorUserId: ctx.userId, orgId: input.orgId, flag: input.batch2Flag, enabled: input.enabled })),
  weatherCustomer: protectedProcedure
    .input(z.object({
      orgId,
      customerName: z.string().min(1).max(120),
      customerEmail: text(200),
      customerPhone: text(40),
      zip: z.string().max(10),
      weatherConsent: z.enum(["email", "sms"]),
      evidence: z.string().min(8).max(300),
    }))
    .mutation(({ ctx, input }) => recordWeatherCustomer({
      actorUserId: ctx.userId,
      orgId: input.orgId,
      name: input.customerName,
      email: input.customerEmail,
      phone: input.customerPhone,
      zip: input.zip,
      consent: input.weatherConsent,
      evidence: input.evidence,
    })),
  weatherRun: protectedProcedure.input(z.object({ orgId })).mutation(({ ctx, input }) => draftWeatherOutreach({ actorUserId: ctx.userId, ...input })),
  weatherList: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listWeatherDrafts({ actorUserId: ctx.userId, ...input })),
  reportPrepare: protectedProcedure
    .input(z.object({ orgId, period: z.string().regex(/^\d{4}-\d{2}$/).optional() }))
    .mutation(({ ctx, input }) => prepareMonthlyReport({ actorUserId: ctx.userId, ...input })),
  reportRead: protectedProcedure
    .input(z.object({ orgId, period: z.string().regex(/^\d{4}-\d{2}$/).optional() }))
    .query(({ ctx, input }) => readMonthlyReport({ actorUserId: ctx.userId, orgId: input.orgId, period: input.period ?? new Date().toISOString().slice(0, 7) })),
  usage: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => readUsage({ actorUserId: ctx.userId, ...input })),
  topup: protectedProcedure
    .input(z.object({ orgId, usageMetric: z.enum(["sms", "voice_minutes"]), topupUnits: z.coerce.number().int().min(1).max(100_000) }))
    .mutation(({ ctx, input }) => grantUsageTopup({ actorUserId: ctx.userId, orgId: input.orgId, metric: input.usageMetric, units: input.topupUnits })),
});
