import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  applyQuickReply,
  approveDeskReply,
  assignDeskThread,
  DESK_CHANNELS,
  DESK_STATUSES,
  draftDeskReply,
  draftReviewReply,
  getCrewJob,
  getDeskThread,
  getReceptionistCustomer,
  importShopCsv,
  ingestDeskMessage,
  listCrewToday,
  listDeskThreads,
  listMockReviews,
  listOpenReceptionSlots,
  listScaffoldStatus,
  previewQuickBooks,
  publishReceptionistSlots,
  publishReviewReply,
  receptionistTurn,
  setDeskStatus,
  syncCalendar,
  syncCrewOps,
  createCrewJob,
} from "@wos/core";
import { protectedProcedure, router } from "../trpc";

const orgId = z.string().max(64);

export const receptionistRouter = router({
  turn: protectedProcedure
    .input(z.object({ orgId, phone: z.string().max(40).optional(), content: z.string().max(1600).optional(), channel: z.enum(["sms", "voice"]).optional(), externalId: z.string().max(80).optional() }))
    .mutation(({ ctx, input }) => receptionistTurn({ actorUserId: ctx.userId, orgId: input.orgId, phone: input.phone ?? "", body: input.content ?? "", channel: input.channel, externalId: input.externalId ?? randomUUID() })),
  slots: protectedProcedure
    .input(z.object({ orgId, slots: z.array(z.object({ startsAt: z.string().max(40), endsAt: z.string().max(40) })).max(24).optional() }))
    .mutation(({ ctx, input }) => publishReceptionistSlots({ actorUserId: ctx.userId, orgId: input.orgId, slots: input.slots ?? [] })),
  open: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listOpenReceptionSlots({ actorUserId: ctx.userId, ...input })),
  customer: protectedProcedure
    .input(z.object({ orgId, contactId: z.string().max(64).optional() }))
    .query(({ ctx, input }) => getReceptionistCustomer({ actorUserId: ctx.userId, orgId: input.orgId, customerId: input.contactId ?? "missing" })),
});

export const deskRouter = router({
  list: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listDeskThreads({ actorUserId: ctx.userId, ...input })),
  get: protectedProcedure
    .input(z.object({ orgId, conversationId: z.string().max(64).optional() }))
    .query(({ ctx, input }) => getDeskThread({ actorUserId: ctx.userId, orgId: input.orgId, threadId: input.conversationId ?? "missing" })),
  ingest: protectedProcedure
    .input(z.object({ orgId, content: z.string().max(700).optional(), name: z.string().max(120).optional(), phone: z.string().max(40).optional(), email: z.string().max(200).optional(), channel: z.enum(DESK_CHANNELS).optional(), externalId: z.string().max(80).optional() }))
    .mutation(({ ctx, input }) => ingestDeskMessage({ actorUserId: ctx.userId, orgId: input.orgId, body: input.content ?? "", name: input.name, phone: input.phone, email: input.email, channel: input.channel, externalId: input.externalId })),
  assign: protectedProcedure
    .input(z.object({ orgId, conversationId: z.string().max(64).optional(), userId: z.string().max(64).optional() }))
    .mutation(({ ctx, input }) => assignDeskThread({ actorUserId: ctx.userId, orgId: input.orgId, threadId: input.conversationId ?? "missing", assigneeUserId: input.userId ?? null })),
  setStatus: protectedProcedure
    .input(z.object({ orgId, conversationId: z.string().max(64).optional(), status: z.string().max(40).optional() }))
    .mutation(({ ctx, input }) => setDeskStatus({ actorUserId: ctx.userId, orgId: input.orgId, threadId: input.conversationId ?? "missing", status: (DESK_STATUSES as readonly string[]).includes(input.status ?? "") ? (input.status as (typeof DESK_STATUSES)[number]) : "open" })),
  draft: protectedProcedure
    .input(z.object({ orgId, conversationId: z.string().max(64).optional() }))
    .mutation(({ ctx, input }) => draftDeskReply({ actorUserId: ctx.userId, orgId: input.orgId, threadId: input.conversationId ?? "missing" })),
  approve: protectedProcedure
    .input(z.object({ orgId, conversationId: z.string().max(64).optional() }))
    .mutation(({ ctx, input }) => approveDeskReply({ actorUserId: ctx.userId, orgId: input.orgId, threadId: input.conversationId ?? "missing" })),
  quick: protectedProcedure
    .input(z.object({ orgId, conversationId: z.string().max(64).optional(), quickId: z.string().max(40).optional() }))
    .mutation(({ ctx, input }) => applyQuickReply({ actorUserId: ctx.userId, orgId: input.orgId, threadId: input.conversationId ?? "missing", quickId: input.quickId ?? "ack" })),
});

const crewOp = z.object({
  idempotencyKey: z.string().min(8).max(80),
  jobId: z.string().max(64),
  type: z.enum(["status", "check", "photo", "signature"]),
  status: z.enum(["scheduled", "en_route", "on_site", "paused", "done"]).optional(),
  itemId: z.string().max(40).optional(),
  done: z.boolean().optional(),
  phase: z.enum(["before", "after"]).optional(),
  sha256: z.string().max(64).optional(),
  bytes: z.number().int().optional(),
  name: z.string().max(80).optional(),
  strokeHash: z.string().max(64).optional(),
});

export const crewRouter = router({
  today: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listCrewToday({ actorUserId: ctx.userId, ...input })),
  get: protectedProcedure
    .input(z.object({ orgId, jobId: z.string().max(64).optional() }))
    .query(({ ctx, input }) => getCrewJob({ actorUserId: ctx.userId, orgId: input.orgId, jobId: input.jobId ?? "missing" })),
  create: protectedProcedure
    .input(z.object({ orgId, customerName: z.string().max(120).optional(), address: z.string().max(200).optional(), scheduledFor: z.string().max(40).optional(), title: z.string().max(80).optional(), phone: z.string().max(40).optional(), userId: z.string().max(64).optional() }))
    .mutation(({ ctx, input }) => createCrewJob({ actorUserId: ctx.userId, orgId: input.orgId, customerName: input.customerName ?? "", address: input.address ?? "", scheduledFor: input.scheduledFor ?? "", title: input.title, phone: input.phone, assigneeUserId: input.userId ?? null })),
  sync: protectedProcedure
    .input(z.object({ orgId, ops: z.array(crewOp).max(20).optional() }))
    .mutation(({ ctx, input }) => syncCrewOps({ actorUserId: ctx.userId, orgId: input.orgId, ops: input.ops })),
});

export const scaffoldRouter = router({
  status: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listScaffoldStatus({ actorUserId: ctx.userId, ...input })),
  preview: protectedProcedure
    .input(z.object({ orgId, name: z.string().max(120).optional(), amountCents: z.number().int().optional() }))
    .mutation(({ ctx, input }) => previewQuickBooks({ actorUserId: ctx.userId, orgId: input.orgId, customerName: input.name, amountCents: input.amountCents })),
  calendar: protectedProcedure
    .input(z.object({ orgId, direction: z.enum(["push", "pull"]).optional(), scheduledFor: z.string().max(40).optional() }))
    .mutation(({ ctx, input }) => syncCalendar({ actorUserId: ctx.userId, orgId: input.orgId, direction: input.direction ?? "push", day: (input.scheduledFor ?? "2026-12-01").slice(0, 10) })),
  reviews: protectedProcedure.input(z.object({ orgId })).query(({ ctx, input }) => listMockReviews({ actorUserId: ctx.userId, ...input })),
  reviewDraft: protectedProcedure
    .input(z.object({ orgId, content: z.string().max(500).optional(), reviewId: z.string().max(80).optional() }))
    .mutation(({ ctx, input }) => draftReviewReply({ actorUserId: ctx.userId, orgId: input.orgId, reviewId: input.reviewId, body: input.content })),
  reviewPublish: protectedProcedure
    .input(z.object({ orgId, reviewId: z.string().max(80).optional() }))
    .mutation(({ ctx, input }) => publishReviewReply({ actorUserId: ctx.userId, orgId: input.orgId, reviewId: input.reviewId })),
  importCsv: protectedProcedure
    .input(z.object({ orgId, csv: z.string().max(100_000).optional(), importAs: z.enum(["customers", "jobs"]).optional() }))
    .mutation(({ ctx, input }) => importShopCsv({ actorUserId: ctx.userId, orgId: input.orgId, csv: input.csv ?? "", importAs: input.importAs })),
});
