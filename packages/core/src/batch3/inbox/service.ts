import { createHash, randomUUID } from "node:crypto";
import type { Tx } from "@wos/db";
import { recordAudit } from "../../audit";
import type { ModelRouter } from "../../engine/router";
import { AppError } from "../../errors";
import { logger } from "../../logger";
import { ANY_ROLE, inOrg, requireRole, roleOf, STAFF } from "../../org/access";
import { mergeCustomer, readCustomer, type CustomerCard } from "../customers";
import { draftWithModel } from "../draft";
import { requireBatch3 } from "../flags";
import { deleteJson, listJson, readJson, writeJson } from "../store";

/**
 * One thread per customer across SMS, email, web form, and call summaries.
 * Drafts are stored for a person to approve. Approving records the reply and
 * does not deliver it. There is no send function.
 *
 * Rows live in memory_records until proposed 0051 is reviewed.
 */

export const DESK_CHANNELS = ["sms", "email", "web_form", "call_summary"] as const;
export type DeskChannel = (typeof DESK_CHANNELS)[number];
export const DESK_STATUSES = ["open", "pending", "waiting", "closed"] as const;
export type DeskStatus = (typeof DESK_STATUSES)[number];

export const QUICK_REPLIES = [
  { id: "ack", title: "Got it", body: "Thanks. A person at the shop has this and will confirm the next step." },
  { id: "time", title: "Ask for a time", body: "What day and time window work for a visit?" },
  { id: "onway", title: "On the way", body: "The technician is on the way. Call the shop if the address changed." },
] as const;

export interface DeskThread {
  v: 1;
  id: string;
  customerId: string;
  status: DeskStatus;
  assigneeUserId: string | null;
  lastChannel: DeskChannel;
  preview: string;
  updatedAt: string;
}

export interface DeskMessage {
  v: 1;
  id: string;
  threadId: string;
  channel: DeskChannel;
  direction: "in" | "out";
  body: string;
  draft: boolean;
  delivery: "not_sent";
  sentByUserId: string | null;
  at: string;
}

export interface DeskThreadView {
  thread: DeskThread;
  customer: CustomerCard;
  messages: DeskMessage[];
}

const TH = "b3in:th:";
const MSG = "b3in:msg:";

function parseThread(value: unknown): DeskThread | null {
  if (!value || typeof value !== "object") return null;
  const row = value as DeskThread;
  if (row.v !== 1 || typeof row.id !== "string" || typeof row.customerId !== "string") return null;
  return row;
}

function parseMessage(value: unknown): DeskMessage | null {
  if (!value || typeof value !== "object") return null;
  const row = value as DeskMessage;
  if (row.v !== 1 || typeof row.id !== "string" || typeof row.threadId !== "string") return null;
  return row;
}

async function messagesOf(tx: Tx, tenantId: string, threadId: string): Promise<DeskMessage[]> {
  const rows = await listJson(tx, tenantId, `${MSG}${threadId}:`, parseMessage, 80);
  return rows.sort((a, b) => a.at.localeCompare(b.at));
}

async function threadByCustomer(tx: Tx, tenantId: string, customerId: string): Promise<DeskThread | null> {
  const threads = await listJson(tx, tenantId, TH, parseThread, 200);
  return threads.find((thread) => thread.customerId === customerId) ?? null;
}

async function requireThread(tx: Tx, tenantId: string, threadId: string): Promise<DeskThread> {
  const thread = await readJson(tx, tenantId, TH + threadId, parseThread);
  if (!thread) throw new AppError("NOT_FOUND", "Thread not found");
  return thread;
}

export async function listDeskThreads(input: { actorUserId: string; orgId: string }): Promise<DeskThread[]> {
  requireBatch3("inbox");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "desk.list");
    const threads = await listJson(tx, input.orgId, TH, parseThread, 200);
    return threads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  });
}

export async function getDeskThread(input: { actorUserId: string; orgId: string; threadId: string }): Promise<DeskThreadView> {
  requireBatch3("inbox");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "desk.get");
    const thread = await requireThread(tx, input.orgId, input.threadId);
    const customer = await readCustomer(tx, input.orgId, thread.customerId);
    if (!customer) throw new AppError("NOT_FOUND", "Thread not found");
    const messages = await messagesOf(tx, input.orgId, thread.id);
    return { thread, customer, messages };
  });
}

export async function ingestDeskMessage(input: {
  actorUserId: string;
  orgId: string;
  channel?: DeskChannel;
  body: string;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  externalId?: string;
  now?: Date;
}): Promise<{ threadId: string; customerId: string; created: boolean }> {
  requireBatch3("inbox");
  const body = input.body.trim().slice(0, 700);
  if (!body) throw new AppError("VALIDATION", "Write the message to file.");
  const channel = input.channel ?? "web_form";
  if (!DESK_CHANNELS.includes(channel)) throw new AppError("VALIDATION", "Unknown channel.");
  const now = input.now ?? new Date();
  const externalId = input.externalId?.trim();

  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "desk.ingest");
    const idemRef = externalId ? `b3in:idem:${createHash("sha256").update(externalId).digest("hex").slice(0, 32)}` : null;
    if (idemRef) {
      const seen = await readJson(tx, input.orgId, idemRef, (value) =>
        value && typeof value === "object" && typeof (value as { threadId?: string }).threadId === "string" ? (value as { threadId: string; customerId: string }) : null,
      );
      if (seen) return { threadId: seen.threadId, customerId: seen.customerId, created: false };
    }
    const card = await mergeCustomer(tx, input.orgId, input.actorUserId, { name: input.name, phone: input.phone, email: input.email }, now);
    let thread = await threadByCustomer(tx, input.orgId, card.id);
    const created = !thread;
    if (!thread) {
      thread = { v: 1, id: randomUUID(), customerId: card.id, status: "open", assigneeUserId: null, lastChannel: channel, preview: body.slice(0, 120), updatedAt: now.toISOString() };
    }
    thread.lastChannel = channel;
    thread.preview = body.slice(0, 120);
    thread.updatedAt = now.toISOString();
    if (thread.status === "closed") thread.status = "open";
    await writeJson(tx, input.orgId, TH + thread.id, thread, input.actorUserId);
    const message: DeskMessage = {
      v: 1,
      id: randomUUID(),
      threadId: thread.id,
      channel,
      direction: "in",
      body,
      draft: false,
      delivery: "not_sent",
      sentByUserId: null,
      at: now.toISOString(),
    };
    await writeJson(tx, input.orgId, `${MSG}${thread.id}:${message.id}`, message, input.actorUserId);
    if (idemRef) await writeJson(tx, input.orgId, idemRef, { threadId: thread.id, customerId: card.id }, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "desk.ingest", target: `desk:${thread.id}`, tier: 1, outcome: "success", metadata: { channel, created } });
    logger.info({ tenantId: input.orgId, threadId: thread.id, channel }, "desk message filed");
    return { threadId: thread.id, customerId: card.id, created };
  });
}

export async function assignDeskThread(input: { actorUserId: string; orgId: string; threadId: string; assigneeUserId: string | null }): Promise<DeskThread> {
  requireBatch3("inbox");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "desk.assign");
    const thread = await requireThread(tx, input.orgId, input.threadId);
    if (input.assigneeUserId) {
      const role = await roleOf(tx, input.orgId, input.assigneeUserId);
      if (!role) throw new AppError("VALIDATION", "That person is not on this team.");
    }
    thread.assigneeUserId = input.assigneeUserId;
    thread.updatedAt = new Date().toISOString();
    await writeJson(tx, input.orgId, TH + thread.id, thread, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "desk.assign", target: `desk:${thread.id}`, tier: 1, outcome: "success", metadata: { assigned: Boolean(input.assigneeUserId) } });
    return thread;
  });
}

export async function setDeskStatus(input: { actorUserId: string; orgId: string; threadId: string; status: DeskStatus }): Promise<DeskThread> {
  requireBatch3("inbox");
  if (!DESK_STATUSES.includes(input.status)) throw new AppError("VALIDATION", "Unknown status.");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "desk.status");
    const thread = await requireThread(tx, input.orgId, input.threadId);
    thread.status = input.status;
    thread.updatedAt = new Date().toISOString();
    await writeJson(tx, input.orgId, TH + thread.id, thread, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "desk.status", target: `desk:${thread.id}`, tier: 1, outcome: "success", metadata: { status: input.status } });
    return thread;
  });
}

async function putDraft(tx: Tx, tenantId: string, userId: string, thread: DeskThread, body: string, channel: DeskChannel, now: Date): Promise<DeskMessage> {
  const existing = (await messagesOf(tx, tenantId, thread.id)).filter((message) => message.draft);
  for (const message of existing) await deleteJson(tx, tenantId, `${MSG}${thread.id}:${message.id}`);
  const draft: DeskMessage = {
    v: 1,
    id: randomUUID(),
    threadId: thread.id,
    channel,
    direction: "out",
    body: body.slice(0, 700),
    draft: true,
    delivery: "not_sent",
    sentByUserId: null,
    at: now.toISOString(),
  };
  await writeJson(tx, tenantId, `${MSG}${thread.id}:${draft.id}`, draft, userId);
  return draft;
}

export async function draftDeskReply(input: { actorUserId: string; orgId: string; threadId: string; model?: ModelRouter | null; now?: Date }): Promise<DeskMessage> {
  requireBatch3("inbox");
  const now = input.now ?? new Date();
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "desk.draft");
    const thread = await requireThread(tx, input.orgId, input.threadId);
    const inbound = (await messagesOf(tx, input.orgId, thread.id)).filter((message) => message.direction === "in").at(-1);
    const fallback = "Thanks for the note. A person will confirm before any reply leaves the shop.";
    const prompt = inbound ? `Last message: ${inbound.body}` : "No inbound message yet.";
    const drafted = await draftWithModel(input.model, { purpose: "reply", tenantId: input.orgId, prompt, fallback });
    const message = await putDraft(tx, input.orgId, input.actorUserId, thread, drafted.text, thread.lastChannel, now);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "desk.draft", target: `desk:${thread.id}`, tier: 1, outcome: "success", metadata: { mock: true, provider: drafted.provider } });
    return message;
  });
}

export async function applyQuickReply(input: { actorUserId: string; orgId: string; threadId: string; quickId: string; now?: Date }): Promise<DeskMessage> {
  requireBatch3("inbox");
  const quick = QUICK_REPLIES.find((item) => item.id === input.quickId);
  if (!quick) throw new AppError("VALIDATION", "Unknown quick reply.");
  const now = input.now ?? new Date();
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "desk.quick");
    const thread = await requireThread(tx, input.orgId, input.threadId);
    const message = await putDraft(tx, input.orgId, input.actorUserId, thread, quick.body, thread.lastChannel, now);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "desk.quick", target: `desk:${thread.id}`, tier: 1, outcome: "success", metadata: { quickId: quick.id } });
    return message;
  });
}

/**
 * A person approves the current draft. The reply is stored on the thread as
 * not sent. Delivery stays disconnected until the owner connects a channel.
 */
export async function approveDeskReply(input: { actorUserId: string; orgId: string; threadId: string; now?: Date }): Promise<{ messageId: string; delivered: false; reason: "delivery_not_connected" }> {
  requireBatch3("inbox");
  const now = input.now ?? new Date();
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "desk.reply.approve");
    const thread = await requireThread(tx, input.orgId, input.threadId);
    const threadKey = `b3in:okthread:${thread.id}`;
    const already = await readJson(tx, input.orgId, threadKey, (value) =>
      value && typeof value === "object" && typeof (value as { messageId?: string }).messageId === "string" ? (value as { messageId: string }) : null,
    );
    const draft = (await messagesOf(tx, input.orgId, thread.id)).find((message) => message.draft);
    if (!draft) {
      if (already) return { messageId: already.messageId, delivered: false, reason: "delivery_not_connected" };
      throw new AppError("CONFLICT", "There is no draft to approve.");
    }
    const prior = await readJson(tx, input.orgId, `b3in:ok:${draft.id}`, (value) =>
      value && typeof value === "object" && typeof (value as { messageId?: string }).messageId === "string" ? (value as { messageId: string }) : null,
    );
    if (prior) return { messageId: prior.messageId, delivered: false, reason: "delivery_not_connected" };
    await deleteJson(tx, input.orgId, `${MSG}${thread.id}:${draft.id}`);
    const message: DeskMessage = { ...draft, id: randomUUID(), draft: false, delivery: "not_sent", sentByUserId: input.actorUserId, at: now.toISOString() };
    await writeJson(tx, input.orgId, `${MSG}${thread.id}:${message.id}`, message, input.actorUserId);
    await writeJson(tx, input.orgId, `b3in:ok:${draft.id}`, { messageId: message.id }, input.actorUserId);
    await writeJson(tx, input.orgId, threadKey, { messageId: message.id }, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "desk.reply.approve",
      target: `desk:${thread.id}`,
      tier: 2,
      outcome: "success",
      metadata: { delivered: false, reason: "delivery_not_connected" },
    });
    logger.info({ tenantId: input.orgId, threadId: thread.id, delivered: false }, "desk reply approved and not sent");
    return { messageId: message.id, delivered: false as const, reason: "delivery_not_connected" as const };
  });
}
