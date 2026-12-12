import { z } from "zod";
import {
  cancelEnrollment,
  cancelEstimate,
  createEstimate,
  createSequenceTemplate,
  draftReceptionistReply,
  enrollInSequence,
  ESTIMATE_ITEM_LABEL_MAX,
  ESTIMATE_MAX_ITEMS,
  ESTIMATE_NOTE_MAX,
  getChatWidgetConfig,
  getReceptionistDraft,
  industryBenchmarks,
  listEnrollments,
  listEstimates,
  listSequenceTemplates,
  markEstimatePaid,
  refreshEstimateLink,
  runDueSequences,
  saveChatWidgetConfig,
  sendEstimate,
  sendReceptionistDraft,
  SEQUENCE_MAX_STEPS,
  SEQUENCE_STEP_BODY_MAX,
  setSequenceTemplateActive,
} from "@wos/core";
import { protectedProcedure, router } from "../trpc";

const orgId = z.string().max(64);
const id = z.string().uuid();

/**
 * Feature batch 4 surfaces — sequences, commerce, chat widget, receptionist,
 * benchmarks. Same contract as batch 3: every handler checks membership
 * before anything else (a stranger gets NOT_FOUND), flags default off, and
 * each core function enforces its own requireFlag + role.
 */

export const sequencesRouter = router({
  templates: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listSequenceTemplates({ actorUserId: ctx.userId, orgId: input.orgId })),

  createTemplate: protectedProcedure
    .input(
      z.object({
        orgId,
        name: z.string().trim().min(1).max(80),
        steps: z
          .array(
            z.object({
              kind: z.enum(["sms", "call_task"]),
              delayMinutes: z.coerce.number().int().min(0).max(10080),
              body: z.string().trim().min(1).max(SEQUENCE_STEP_BODY_MAX),
            }),
          )
          .min(1)
          .max(SEQUENCE_MAX_STEPS),
      }),
    )
    .mutation(({ ctx, input }) => createSequenceTemplate({ actorUserId: ctx.userId, orgId: input.orgId, name: input.name, steps: input.steps })),

  setTemplateActive: protectedProcedure
    .input(z.object({ orgId, templateId: id, active: z.boolean() }))
    .mutation(({ ctx, input }) => setSequenceTemplateActive({ actorUserId: ctx.userId, orgId: input.orgId, templateId: input.templateId, active: input.active })),

  enroll: protectedProcedure
    .input(
      z.object({
        orgId,
        templateId: id,
        contact: z.object({ name: z.string().trim().min(1).max(120), phone: z.string().trim().min(1).max(40), timezone: z.string().trim().max(64).optional() }),
        source: z.enum(["manual", "campaign", "lead_form"]).optional(),
        sourceId: z.string().max(80).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      enrollInSequence({ actorUserId: ctx.userId, orgId: input.orgId, templateId: input.templateId, contact: input.contact, source: input.source, sourceId: input.sourceId }),
    ),

  enrollments: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listEnrollments({ actorUserId: ctx.userId, orgId: input.orgId })),

  cancelEnrollment: protectedProcedure
    .input(z.object({ orgId, enrollmentId: id }))
    .mutation(({ ctx, input }) => cancelEnrollment({ actorUserId: ctx.userId, orgId: input.orgId, enrollmentId: input.enrollmentId })),

  runDue: protectedProcedure.input(z.object({ orgId })).mutation(({ ctx, input }) => runDueSequences({ actorUserId: ctx.userId, orgId: input.orgId })),
});

export const commerceRouter = router({
  estimates: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listEstimates({ actorUserId: ctx.userId, orgId: input.orgId })),

  createEstimate: protectedProcedure
    .input(
      z.object({
        orgId,
        customerName: z.string().trim().min(1).max(120),
        phone: z.string().trim().max(40).optional(),
        email: z.string().trim().email().max(254).optional(),
        timezone: z.string().trim().max(64).optional(),
        items: z
          .array(
            z.object({
              label: z.string().trim().min(1).max(ESTIMATE_ITEM_LABEL_MAX),
              qty: z.coerce.number().min(0.01).max(10000),
              unitCents: z.coerce.number().int().min(0).max(100_000_000),
            }),
          )
          .min(1)
          .max(ESTIMATE_MAX_ITEMS),
        taxRateBps: z.coerce.number().int().min(0).max(3000).optional(),
        note: z.string().trim().max(ESTIMATE_NOTE_MAX).optional(),
        leadId: z.string().max(80).optional(),
        campaignId: z.string().uuid().optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      createEstimate({
        actorUserId: ctx.userId,
        orgId: input.orgId,
        customerName: input.customerName,
        phone: input.phone,
        email: input.email,
        timezone: input.timezone,
        items: input.items,
        taxRateBps: input.taxRateBps,
        note: input.note,
        leadId: input.leadId,
        campaignId: input.campaignId,
      }),
    ),

  refreshLink: protectedProcedure
    .input(z.object({ orgId, estimateId: id }))
    .mutation(({ ctx, input }) => refreshEstimateLink({ actorUserId: ctx.userId, orgId: input.orgId, estimateId: input.estimateId })),

  sendEstimate: protectedProcedure
    .input(z.object({ orgId, estimateId: id, sharePath: z.string().trim().min(1).max(200) }))
    .mutation(({ ctx, input }) => sendEstimate({ actorUserId: ctx.userId, orgId: input.orgId, estimateId: input.estimateId, sharePath: input.sharePath })),

  markEstimatePaid: protectedProcedure
    .input(z.object({ orgId, estimateId: id, note: z.string().trim().min(1).max(ESTIMATE_NOTE_MAX) }))
    .mutation(({ ctx, input }) => markEstimatePaid({ actorUserId: ctx.userId, orgId: input.orgId, estimateId: input.estimateId, note: input.note })),

  cancelEstimate: protectedProcedure
    .input(z.object({ orgId, estimateId: id }))
    .mutation(({ ctx, input }) => cancelEstimate({ actorUserId: ctx.userId, orgId: input.orgId, estimateId: input.estimateId })),
});

export const chatWidgetRouter = router({
  config: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getChatWidgetConfig({ actorUserId: ctx.userId, orgId: input.orgId })),

  saveConfig: protectedProcedure
    .input(z.object({ orgId, enabled: z.boolean(), greeting: z.string().trim().max(200).optional() }))
    .mutation(({ ctx, input }) => saveChatWidgetConfig({ actorUserId: ctx.userId, orgId: input.orgId, enabled: input.enabled, greeting: input.greeting })),
});

export const receptionistRouter = router({
  draft: protectedProcedure
    .input(z.object({ orgId, taskId: id }))
    .mutation(({ ctx, input }) => draftReceptionistReply({ actorUserId: ctx.userId, orgId: input.orgId, taskId: input.taskId })),

  getDraft: protectedProcedure
    .input(z.object({ orgId, taskId: id }))
    .query(({ ctx, input }) => getReceptionistDraft({ actorUserId: ctx.userId, orgId: input.orgId, taskId: input.taskId })),

  send: protectedProcedure
    .input(z.object({ orgId, taskId: id }))
    .mutation(({ ctx, input }) => sendReceptionistDraft({ actorUserId: ctx.userId, orgId: input.orgId, taskId: input.taskId })),
});

export const benchmarksRouter = router({
  industry: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => industryBenchmarks({ actorUserId: ctx.userId, orgId: input.orgId })),
});
