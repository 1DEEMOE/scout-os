import { z } from "zod";
import {
  configureReviewLink,
  decideReviewReply,
  exportClaimArchive,
  getAgentBookingSettings,
  getClaimSubject,
  listFeatureFlags,
  listReviewDesk,
  recheckStoredClaim,
  recordCompletedPaidWork,
  recordInboundReview,
  recordJobPaid,
  saveClaimSubject,
  sendDueReviewRequests,
  setAgentBookingAutoConfirm,
  setFeatureFlag,
  FEATURE_FLAGS,
} from "@wos/core";
import { protectedProcedure, router } from "../trpc";

const orgId = z.string().max(64);
const id = z.string().max(64);
const text = (max: number) => z.string().max(max).optional().transform((v) => (v?.trim() ? v.trim() : undefined));

export const featuresRouter = router({
  list: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listFeatureFlags({ actorUserId: ctx.userId, ...input })),
  set: protectedProcedure
    .input(z.object({ orgId, flag: z.enum(FEATURE_FLAGS), enabled: z.boolean() }))
    .mutation(({ ctx, input }) => setFeatureFlag({ actorUserId: ctx.userId, ...input })),
});

export const claimsRouter = router({
  subject: protectedProcedure.input(z.object({ orgId, jobId: id })).query(({ ctx, input }) => getClaimSubject({ actorUserId: ctx.userId, ...input })),
  saveSubject: protectedProcedure
    .input(z.object({
      orgId,
      jobId: id,
      trade: z.enum(["auto_glass", "roofing", "other"]),
      vin: text(17),
      glassPart: text(120),
      adasNote: text(500),
      roofSection: text(120),
      material: text(120),
      damageNote: text(500),
      insurerName: text(120),
      claimNumber: text(80),
      customerName: text(120),
    }))
    .mutation(({ ctx, input }) => saveClaimSubject({ actorUserId: ctx.userId, ...input })),
  exportZip: protectedProcedure.input(z.object({ orgId, jobId: id })).query(async ({ ctx, input }) => {
    const packet = await exportClaimArchive({ actorUserId: ctx.userId, ...input });
    return { filename: packet.filename, manifestSha256: packet.manifestSha256, chainIntact: packet.chainIntact, photoCount: packet.photoCount, zipBase64: packet.zip.toString("base64") };
  }),
  verifyStored: protectedProcedure.input(z.object({ orgId, jobId: id })).query(({ ctx, input }) => recheckStoredClaim({ actorUserId: ctx.userId, ...input })),
});

export const agentBookRouter = router({
  settings: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => getAgentBookingSettings({ actorUserId: ctx.userId, ...input })),
  setAutoConfirm: protectedProcedure
    .input(z.object({ orgId, autoConfirm: z.boolean() }))
    .mutation(({ ctx, input }) => setAgentBookingAutoConfirm({ actorUserId: ctx.userId, ...input })),
});

export const reviewsRouter = router({
  list: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listReviewDesk({ actorUserId: ctx.userId, ...input })),
  configure: protectedProcedure
    .input(z.object({ orgId, reviewUrl: z.string().max(300) }))
    .mutation(({ ctx, input }) => configureReviewLink({ actorUserId: ctx.userId, ...input })),
  recordWork: protectedProcedure
    .input(z.object({
      orgId,
      customerName: z.string().min(1).max(120),
      customerEmail: text(200),
      customerPhone: text(40),
      packId: text(40),
    }))
    .mutation(({ ctx, input }) => recordCompletedPaidWork({ actorUserId: ctx.userId, ...input })),
  recordPaid: protectedProcedure
    .input(z.object({ orgId, jobId: id, invoiceId: text(64) }))
    .mutation(({ ctx, input }) => recordJobPaid({ actorUserId: ctx.userId, orgId: input.orgId, jobId: input.jobId, invoiceId: input.invoiceId })),
  record: protectedProcedure
    .input(z.object({
      orgId,
      rating: z.coerce.number().int().min(1).max(5),
      content: z.string().min(1).max(800),
      name: z.string().max(80).optional(),
      clientRef: z.string().min(8).max(100),
    }))
    .mutation(({ ctx, input }) => recordInboundReview({
      actorUserId: ctx.userId,
      orgId: input.orgId,
      rating: input.rating,
      text: input.content,
      reviewerName: input.name,
      externalRef: input.clientRef,
    })),
  decide: protectedProcedure
    .input(z.object({ orgId, reviewId: id, decision: z.enum(["approve", "reject"]) }))
    .mutation(({ ctx, input }) => decideReviewReply({ actorUserId: ctx.userId, ...input })),
  retry: protectedProcedure.input(z.object({ orgId })).mutation(({ ctx, input }) => sendDueReviewRequests({ actorUserId: ctx.userId, ...input })),
});
