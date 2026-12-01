import { createHash, randomUUID } from "node:crypto";
import type { Tx } from "@wos/db";
import { recordAudit } from "../../audit";
import type { ModelRouter } from "../../engine/router";
import { AppError } from "../../errors";
import { logger } from "../../logger";
import { inOrg, MANAGERS, requireRole, STAFF } from "../../org/access";
import { normalizePhone, type SmsPort, validTwilioSignature } from "../../speed/sms";
import { mergeCustomer, readCustomer, type CustomerCard } from "../customers";
import { draftWithModel } from "../draft";
import { requireBatch3 } from "../flags";
import { deleteJson, listJson, readJson, writeJson } from "../store";
import { emptyFlow, slotLabel, stepFlow, summaryOf, type FlowState, type ReceptionChannel, type ReceptionPhase, type SlotChoice } from "./flow";

/**
 * Inbound answering script for a shop. Sandbox is the only mode: replies are
 * stored on the session and the customer card. Nothing is handed to Twilio,
 * and the model path accepts a mock ModelRouter only.
 *
 * Rows live in memory_records until proposed 0050 is reviewed.
 */

export interface ReceptionSlot {
  v: 1;
  id: string;
  startsAt: string;
  endsAt: string;
  label: string;
  status: "open" | "booked";
  sessionId: string | null;
}

interface SessionRecord {
  v: 1;
  id: string;
  phone: string;
  channel: ReceptionChannel;
  state: FlowState;
  updatedAt: string;
}

interface TurnRecord {
  v: 1;
  sessionId: string;
  seq: number;
  role: "customer" | "receptionist";
  text: string;
  at: string;
}

interface IdemRecord {
  v: 1;
  sessionId: string;
  phase: ReceptionPhase;
  reply: string;
  customerId: string | null;
  summary: string | null;
}

export interface ReceptionTurnResult {
  sessionId: string;
  phase: ReceptionPhase;
  reply: string;
  delivered: false;
  sandbox: true;
  mock: true;
  customerId: string | null;
  summary: string | null;
}

const SES = "b3rx:ses:";
const TURN = "b3rx:turn:";
const SLOT = "b3rx:slot:";
const OPEN = "b3rx:open:";

let sandboxSends = 0;

/** The port a live send would use. The turn handler never calls it. */
export function receptionistSandboxPort(): SmsPort {
  return {
    mock: true,
    async send() {
      sandboxSends += 1;
      return { sid: "SM_sandbox_not_delivered", mock: true };
    },
  };
}

export function sandboxSendCount(): number {
  return sandboxSends;
}

export function resetSandboxSends(): void {
  sandboxSends = 0;
}

/**
 * Live Twilio posts are refused even when the signature is valid. Sandbox
 * mode does not speak TwiML and does not answer a call.
 */
export function liveReceptionistDecision(input: {
  authToken: string | undefined;
  urls: string[];
  params: Record<string, string>;
  signature: string | null;
}): { status: 409; body: { error: "sandbox_mode"; delivered: false; signatureValid: boolean } } {
  const signatureValid = validTwilioSignature(input.authToken, input.urls, input.params, input.signature);
  return { status: 409, body: { error: "sandbox_mode", delivered: false, signatureValid } };
}

function parseSession(value: unknown): SessionRecord | null {
  if (!value || typeof value !== "object") return null;
  const row = value as SessionRecord;
  if (row.v !== 1 || typeof row.id !== "string" || !row.state) return null;
  return row;
}

function parseSlot(value: unknown): ReceptionSlot | null {
  if (!value || typeof value !== "object") return null;
  const row = value as ReceptionSlot;
  if (row.v !== 1 || typeof row.id !== "string" || (row.status !== "open" && row.status !== "booked")) return null;
  return row;
}

function parseTurn(value: unknown): TurnRecord | null {
  if (!value || typeof value !== "object") return null;
  const row = value as TurnRecord;
  if (row.v !== 1 || typeof row.sessionId !== "string" || typeof row.seq !== "number") return null;
  return row;
}

function parseIdem(value: unknown): IdemRecord | null {
  if (!value || typeof value !== "object") return null;
  const row = value as IdemRecord;
  if (row.v !== 1 || typeof row.sessionId !== "string" || typeof row.reply !== "string") return null;
  return row;
}

function idemRef(externalId: string): string {
  return `b3rx:idem:${createHash("sha256").update(externalId).digest("hex").slice(0, 32)}`;
}

function phoneKey(phone: string): string {
  return OPEN + phone.replace(/\D/g, "");
}

function resultOf(row: IdemRecord): ReceptionTurnResult {
  return {
    sessionId: row.sessionId,
    phase: row.phase,
    reply: row.reply,
    delivered: false,
    sandbox: true,
    mock: true,
    customerId: row.customerId,
    summary: row.summary,
  };
}

async function openChoices(tx: Tx, tenantId: string, now: Date): Promise<SlotChoice[]> {
  const slots = await listJson(tx, tenantId, SLOT, parseSlot, 50);
  return slots
    .filter((slot) => slot.status === "open" && new Date(slot.startsAt) > now)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    .slice(0, 3)
    .map((slot) => ({ id: slot.id, label: slot.label }));
}

async function appendTurn(tx: Tx, tenantId: string, userId: string, sessionId: string, role: TurnRecord["role"], text: string, now: Date): Promise<void> {
  const prior = await listJson(tx, tenantId, `${TURN}${sessionId}:`, parseTurn, 40);
  const seq = prior.reduce((max, turn) => Math.max(max, turn.seq), 0) + 1;
  const turn: TurnRecord = { v: 1, sessionId, seq, role, text: text.slice(0, 400), at: now.toISOString() };
  await writeJson(tx, tenantId, `${TURN}${sessionId}:${seq}`, turn, userId);
}

export async function listReceptionTurns(input: { actorUserId: string; orgId: string; sessionId: string }): Promise<{ role: TurnRecord["role"]; text: string }[]> {
  requireBatch3("receptionist");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "receptionist.transcript");
    const turns = await listJson(tx, input.orgId, `${TURN}${input.sessionId}:`, parseTurn, 40);
    return turns.sort((a, b) => a.seq - b.seq).map((turn) => ({ role: turn.role, text: turn.text }));
  });
}

export async function publishReceptionistSlots(input: {
  actorUserId: string;
  orgId: string;
  slots: { startsAt: string; endsAt: string }[];
}): Promise<{ created: number }> {
  requireBatch3("receptionist");
  if (input.slots.length > 20) throw new AppError("VALIDATION", "Publish at most 20 slots at a time.");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "receptionist.slots");
    let created = 0;
    for (const slot of input.slots) {
      const label = slotLabel(slot.startsAt, slot.endsAt);
      if (!label) throw new AppError("VALIDATION", "Each slot needs an end time after its start.");
      const row: ReceptionSlot = { v: 1, id: randomUUID(), startsAt: new Date(slot.startsAt).toISOString(), endsAt: new Date(slot.endsAt).toISOString(), label, status: "open", sessionId: null };
      await writeJson(tx, input.orgId, SLOT + row.id, row, input.actorUserId);
      created += 1;
    }
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "receptionist.slots", target: "receptionist:slots", tier: 1, outcome: "success", metadata: { created } });
    return { created };
  });
}

export async function listOpenReceptionSlots(input: { actorUserId: string; orgId: string; now?: Date }): Promise<SlotChoice[]> {
  requireBatch3("receptionist");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "receptionist.slots.list");
    return openChoices(tx, input.orgId, input.now ?? new Date());
  });
}

export async function getReceptionistCustomer(input: { actorUserId: string; orgId: string; customerId: string }): Promise<CustomerCard> {
  requireBatch3("receptionist");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "receptionist.customer");
    const card = await readCustomer(tx, input.orgId, input.customerId);
    if (!card) throw new AppError("NOT_FOUND", "Customer not found");
    return card;
  });
}

async function rememberIdem(tx: Tx, tenantId: string, userId: string, externalId: string, row: IdemRecord): Promise<void> {
  await writeJson(tx, tenantId, idemRef(externalId), row, userId);
}

export async function receptionistTurn(input: {
  actorUserId: string;
  orgId: string;
  phone: string;
  body: string;
  channel?: ReceptionChannel;
  externalId: string;
  now?: Date;
  model?: ModelRouter | null;
}): Promise<ReceptionTurnResult> {
  requireBatch3("receptionist");
  const phone = normalizePhone(input.phone);
  if (!phone) throw new AppError("VALIDATION", "Enter a phone number with at least 10 digits.");
  const externalId = input.externalId.trim();
  if (externalId.length < 1 || externalId.length > 80) throw new AppError("VALIDATION", "Each turn needs its own id.");
  const body = input.body.trim().slice(0, 1600);
  if (!body) throw new AppError("VALIDATION", "The message was empty.");
  const now = input.now ?? new Date();
  const channel = input.channel ?? "sms";

  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "receptionist.turn");
    const prior = await readJson(tx, input.orgId, idemRef(externalId), parseIdem);
    if (prior) return resultOf(prior);

    const openRef = phoneKey(phone);
    const openId = await readJson(tx, input.orgId, openRef, (value) => (value && typeof value === "object" && typeof (value as { id?: string }).id === "string" ? (value as { id: string }).id : null));
    let session = openId ? await readJson(tx, input.orgId, SES + openId, parseSession) : null;
    if (!session || session.phone !== phone || session.state.phase === "booked" || session.state.phase === "escalated" || session.state.phase === "closed") {
      session = { v: 1, id: randomUUID(), phone, channel, state: emptyFlow(), updatedAt: now.toISOString() };
    }
    session.channel = channel;

    const choices = await openChoices(tx, input.orgId, now);
    const stepped = stepFlow(session.state, body, choices);
    let phase = stepped.state.phase;
    let reply = stepped.reply;
    const bookedId = stepped.bookedSlotId;

    if (bookedId) {
      const slot = await readJson(tx, input.orgId, SLOT + bookedId, parseSlot);
      if (!slot || slot.status !== "open") {
        phase = "escalated";
        reply = "That time was just taken. A person will follow up. Nothing was booked.";
        stepped.state.phase = "escalated";
        stepped.state.bookedSlotId = null;
        stepped.state.escalateReason = "slot_taken";
      } else {
        const booked: ReceptionSlot = { ...slot, status: "booked", sessionId: session.id };
        await writeJson(tx, input.orgId, SLOT + slot.id, booked, input.actorUserId);
      }
    }

    session.state = stepped.state;
    session.updatedAt = now.toISOString();
    await writeJson(tx, input.orgId, SES + session.id, session, input.actorUserId);
    await appendTurn(tx, input.orgId, input.actorUserId, session.id, "customer", body, now);
    await appendTurn(tx, input.orgId, input.actorUserId, session.id, "receptionist", reply, now);

    const terminal = phase === "booked" || phase === "escalated" || phase === "closed";
    if (terminal) await deleteJson(tx, input.orgId, openRef);
    else await writeJson(tx, input.orgId, openRef, { id: session.id }, input.actorUserId);

    let customerId: string | null = null;
    let summary: string | null = null;
    if (terminal) {
      const fallback = summaryOf(session.state);
      const drafted = await draftWithModel(input.model, { purpose: "summary", tenantId: input.orgId, prompt: fallback, fallback });
      summary = drafted.text;
      const card = await mergeCustomer(tx, input.orgId, input.actorUserId, {
        name: session.state.intake.name,
        phone,
        address: session.state.intake.address,
        vehicleOrJob: session.state.intake.vehicleOrJob,
        insurance: session.state.intake.insurance,
        summary,
        transcriptSessionId: session.id,
      }, now);
      customerId = card.id;
    }

    const stored: IdemRecord = { v: 1, sessionId: session.id, phase, reply, customerId, summary };
    await rememberIdem(tx, input.orgId, input.actorUserId, externalId, stored);
    const action = phase === "booked" ? "receptionist.book" : phase === "escalated" ? "receptionist.escalate" : phase === "closed" ? "receptionist.stop" : "receptionist.turn";
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action,
      target: `receptionist:${session.id}`,
      tier: 1,
      outcome: "success",
      idempotencyKey: `rx:${createHash("sha256").update(externalId).digest("hex").slice(0, 40)}`,
      metadata: { phase, channel, sandbox: true, delivered: false },
    });
    logger.info({ tenantId: input.orgId, sessionId: session.id, phase, channel, sandbox: true }, "receptionist turn stored");
    return resultOf(stored);
  });
}
