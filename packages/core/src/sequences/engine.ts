import { createHash, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { adminQuery, adminUrl, agents, approvalRequests, organizations, tasks, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { isFlagOn, requireFlag } from "../features/flags";
import { listOrgJson, readOrgJson, writeOrgJson } from "../features/memory";
import { approvalExpiryMs } from "../kimi/cards";
import { logger } from "../logger";
import { ANY_ROLE, inOrg, MANAGERS, requireRole } from "../org/access";
import { authorizeOutbound, ComplianceBlocked, withStopAndHelp } from "../compliance/receipt";
import { nextWindowOpen } from "../speed/hours";
import { normalizePhone } from "../speed/sms";
import { sendSmsGuarded, SmsRegistrationBlocked, SmsWarmupBlocked } from "../speed/sms-registration";

/**
 * Follow-up sequences (flag: sequences, default OFF): a named template of
 * ordered steps (a text, or a call task for a human) that a contact is
 * enrolled into. The product law holds here exactly as everywhere else:
 *
 * - The engine PREPARES. A person APPROVES. The choke point SENDS. Every
 *   text step becomes a tier-2 approval card with a 60-minute life; the
 *   actual send happens only after approval, through sendSmsGuarded, which
 *   re-checks registration, consent, quiet hours and caps at the boundary.
 * - An approval card that expires unactioned is skipped — the sequence keeps
 *   moving and nothing ever sends stale.
 * - A reply or STOP from the contact stops the chase immediately
 *   (stopSequencesForContact, wired into the inbound SMS handler).
 * - Quiet hours never block a step; they reschedule it to the next window.
 *
 * Interim storage is memory_records ('seq:tpl:<uuid>' and 'seq:enr:<uuid>')
 * until proposed migration 0049_sequences.sql is reviewed. The 2,000-char
 * interim budget is why a template caps at 5 steps of 280 chars and an
 * enrollment keeps only the last 6 history entries.
 */

export const SEQUENCE_MAX_STEPS = 5;
export const SEQUENCE_STEP_BODY_MAX = 280;
const SEQUENCE_HISTORY_MAX = 6;
const STEP_APPROVAL_MINUTES = 60;
const MAX_ACTIVE_ENROLLMENTS = 500;

const SEQ_TEMPLATE_PREFIX = "seq:tpl:";
const SEQ_ENROLL_PREFIX = "seq:enr:";
const tplScope = (id: string) => `${SEQ_TEMPLATE_PREFIX}${id}`;
const enrScope = (id: string) => `${SEQ_ENROLL_PREFIX}${id}`;

export type SequenceStepKind = "sms" | "call_task";

export interface SequenceStep {
  kind: SequenceStepKind;
  /** Minutes after the previous step (or enrollment) before this step is due. 0–10080 (one week). */
  delayMinutes: number;
  /** sms: the message. call_task: what the person should ask about. {name} and {business} are filled in. */
  body: string;
}

export interface SequenceTemplate {
  v: 1;
  id: string;
  name: string;
  steps: SequenceStep[];
  active: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type EnrollmentState = "active" | "awaiting_approval" | "completed" | "stopped_reply" | "stopped_optout" | "cancelled";
const LIVE_STATES: EnrollmentState[] = ["active", "awaiting_approval"];

export interface SequenceStepRecord {
  /** Step index. */
  s: number;
  /** What happened: sent, blocked (gate refusal), skipped (expired card), tasked (call task). */
  r: "sent" | "blocked" | "skipped" | "tasked";
  at: string;
  reason?: string;
  /** True when the "send" was the labelled mock (explicit mock mode only). */
  mock?: boolean;
}

export interface Enrollment {
  v: 1;
  id: string;
  templateId: string;
  name: string;
  phone: string;
  /** Recipient's IANA zone for quiet hours. Blank fails closed at the gate. */
  timezone: string;
  source: "manual" | "campaign" | "lead_form";
  sourceId: string | null;
  state: EnrollmentState;
  /** Next step to prepare. */
  stepIndex: number;
  nextRunAt: string;
  pending: { stepIndex: number; approvalId: string; taskId: string; expiresAt: string } | null;
  history: SequenceStepRecord[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface RunSequencesResult {
  due: number;
  prepared: number;
  tasked: number;
  rescheduled: number;
  stopped: number;
  expired: number;
}

function validSteps(raw: unknown): SequenceStep[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > SEQUENCE_MAX_STEPS) {
    throw new AppError("VALIDATION", `A sequence needs 1–5 steps.`);
  }
  return raw.map((s, i) => {
    const step = s as Partial<SequenceStep>;
    if (step?.kind !== "sms" && step?.kind !== "call_task") throw new AppError("VALIDATION", `Step ${i + 1}: kind must be sms or call_task.`);
    const delayMinutes = step.delayMinutes;
    if (delayMinutes === undefined || !Number.isInteger(delayMinutes) || delayMinutes < 0 || delayMinutes > 10080) {
      throw new AppError("VALIDATION", `Step ${i + 1}: delay must be 0–10080 minutes.`);
    }
    const body = typeof step.body === "string" ? step.body.trim() : "";
    if (body.length < 1 || body.length > SEQUENCE_STEP_BODY_MAX) throw new AppError("VALIDATION", `Step ${i + 1}: the message must be 1–280 characters.`);
    return { kind: step.kind, delayMinutes, body };
  });
}

function renderBody(template: string, vars: { name: string; business: string }): string {
  return template.replaceAll("{name}", vars.name).replaceAll("{business}", vars.business).trim();
}

async function businessName(tx: Tx, tenantId: string): Promise<string> {
  const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, tenantId));
  return org?.name ?? "us";
}

function pushHistory(enr: Enrollment, rec: SequenceStepRecord): void {
  enr.history.push(rec);
  if (enr.history.length > SEQUENCE_HISTORY_MAX) enr.history = enr.history.slice(-SEQUENCE_HISTORY_MAX);
}

async function persist(tx: Tx, tenantId: string, enr: Enrollment, now: Date): Promise<void> {
  enr.updatedAt = now.toISOString();
  await writeOrgJson(tx, tenantId, enrScope(enr.id), enr, "system:sequences");
}

/** The sequence engine's task queue identity. Local to avoid a service import cycle. */
async function ensureSeqAgent(tx: Tx, tenantId: string): Promise<string> {
  const [existing] = await tx.select({ id: agents.id }).from(agents).limit(1);
  if (existing) return existing.id;
  const [created] = await tx.insert(agents).values({ tenantId, kind: "inbox", displayName: "Inbox", status: "active" }).returning({ id: agents.id });
  return created!.id;
}

// ---------- Templates ----------

export async function createSequenceTemplate(input: { actorUserId: string; orgId: string; name: string; steps: unknown }, now = new Date()) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "sequences.template.create");
    await requireFlag(tx, "sequences");
    const name = input.name.trim();
    if (name.length < 1 || name.length > 80) throw new AppError("VALIDATION", "Give the sequence a name (1–80 characters).");
    const steps = validSteps(input.steps);
    const tpl: SequenceTemplate = {
      v: 1,
      id: randomUUID(),
      name,
      steps,
      active: true,
      createdBy: input.actorUserId,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    await writeOrgJson(tx, input.orgId, tplScope(tpl.id), tpl, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "sequences.template.create",
      target: `seq_template:${tpl.id}`,
      tier: 1,
      outcome: "success",
      metadata: { name, steps: steps.length },
    });
    logger.info({ tenantId: input.orgId, templateId: tpl.id, steps: steps.length }, "sequence template created");
    return { id: tpl.id, name: tpl.name, steps: tpl.steps, active: tpl.active };
  });
}

export async function listSequenceTemplates(input: { actorUserId: string; orgId: string }): Promise<{ id: string; name: string; steps: SequenceStep[]; active: boolean }[]> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "sequences.template.list");
    await requireFlag(tx, "sequences");
    const rows = await listOrgJson<SequenceTemplate>(tx, SEQ_TEMPLATE_PREFIX);
    return rows
      .map((r) => r.value)
      .filter((t) => t.v === 1)
      .map((t) => ({ id: t.id, name: t.name, steps: t.steps, active: t.active }));
  });
}

export async function setSequenceTemplateActive(input: { actorUserId: string; orgId: string; templateId: string; active: boolean }, now = new Date()) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "sequences.template.active");
    await requireFlag(tx, "sequences");
    const tpl = await readOrgJson<SequenceTemplate>(tx, tplScope(input.templateId));
    if (!tpl || tpl.v !== 1) throw new AppError("NOT_FOUND", "That sequence doesn't exist.");
    tpl.active = input.active;
    tpl.updatedAt = now.toISOString();
    await writeOrgJson(tx, input.orgId, tplScope(tpl.id), tpl, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: input.active ? "sequences.template.activated" : "sequences.template.paused",
      target: `seq_template:${tpl.id}`,
      tier: 1,
      outcome: "success",
      metadata: { name: tpl.name },
    });
    return { id: tpl.id, active: tpl.active };
  });
}

// ---------- Enrollment ----------

export async function enrollInSequence(
  input: { actorUserId: string; orgId: string; templateId: string; contact: { name: string; phone: string; timezone?: string }; source?: Enrollment["source"]; sourceId?: string },
  now = new Date(),
) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "sequences.enroll");
    await requireFlag(tx, "sequences");
    const tpl = await readOrgJson<SequenceTemplate>(tx, tplScope(input.templateId));
    if (!tpl || tpl.v !== 1) throw new AppError("NOT_FOUND", "That sequence doesn't exist.");
    if (!tpl.active) throw new AppError("CONFLICT", "That sequence is paused. Turn it back on before enrolling anyone.");
    const name = input.contact.name.trim();
    if (name.length < 1 || name.length > 120) throw new AppError("VALIDATION", "The contact needs a name (1–120 characters).");
    const phone = normalizePhone(input.contact.phone);
    if (!phone) throw new AppError("VALIDATION", "Enter the contact's full phone number.");
    const timezone = (input.contact.timezone ?? "").slice(0, 64);
    const source = input.source ?? "manual";
    if (!["manual", "campaign", "lead_form"].includes(source)) throw new AppError("VALIDATION", "Unknown enrollment source.");

    const existing = (await listOrgJson<Enrollment>(tx, SEQ_ENROLL_PREFIX, MAX_ACTIVE_ENROLLMENTS))
      .map((r) => r.value)
      .filter((e) => e.v === 1 && LIVE_STATES.includes(e.state));
    // One live chase per contact per template — never double-text a person.
    if (existing.some((e) => e.templateId === tpl.id && e.phone === phone)) {
      throw new AppError("CONFLICT", "That contact is already in this sequence.");
    }
    if (existing.length >= MAX_ACTIVE_ENROLLMENTS) {
      throw new AppError("QUOTA_EXCEEDED", "Too many contacts are mid-sequence. Let some finish before enrolling more.");
    }

    const enr: Enrollment = {
      v: 1,
      id: randomUUID(),
      templateId: tpl.id,
      name,
      phone,
      timezone,
      source,
      sourceId: input.sourceId ?? null,
      state: "active",
      stepIndex: 0,
      nextRunAt: new Date(now.getTime() + tpl.steps[0]!.delayMinutes * 60_000).toISOString(),
      pending: null,
      history: [],
      createdBy: input.actorUserId,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    await writeOrgJson(tx, input.orgId, enrScope(enr.id), enr, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "sequences.enroll",
      target: `seq_enrollment:${enr.id}`,
      tier: 2,
      outcome: "success",
      metadata: { templateId: tpl.id, source, last4: phone.slice(-4) },
    });
    logger.info({ tenantId: input.orgId, enrollmentId: enr.id, templateId: tpl.id }, "contact enrolled in sequence");
    return { id: enr.id, state: enr.state, nextRunAt: enr.nextRunAt };
  });
}

/** Enrollments with the phone masked to •••last4 — the list is a work queue, not a contact export. */
export async function listEnrollments(input: { actorUserId: string; orgId: string }): Promise<(Omit<Enrollment, "phone"> & { phone: string })[]> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "sequences.enrollment.list");
    await requireFlag(tx, "sequences");
    const rows = await listOrgJson<Enrollment>(tx, SEQ_ENROLL_PREFIX, 500);
    return rows
      .map((r) => r.value)
      .filter((e) => e.v === 1)
      .map((e) => ({ ...e, phone: `•••${e.phone.slice(-4)}` }));
  });
}

export async function cancelEnrollment(input: { actorUserId: string; orgId: string; enrollmentId: string }, now = new Date()) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "sequences.enrollment.cancel");
    await requireFlag(tx, "sequences");
    const enr = await readOrgJson<Enrollment>(tx, enrScope(input.enrollmentId));
    if (!enr || enr.v !== 1) throw new AppError("NOT_FOUND", "That enrollment doesn't exist.");
    if (!LIVE_STATES.includes(enr.state)) return { id: enr.id, state: enr.state };
    if (enr.pending) await tx.update(tasks).set({ state: "FAILED", updatedAt: now }).where(eq(tasks.id, enr.pending.taskId));
    enr.pending = null;
    enr.state = "cancelled";
    await persist(tx, input.orgId, enr, now);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "sequences.enrollment.cancel",
      target: `seq_enrollment:${enr.id}`,
      tier: 2,
      outcome: "success",
      metadata: { last4: enr.phone.slice(-4) },
    });
    return { id: enr.id, state: enr.state };
  });
}

/**
 * A contact replied or opted out: every live enrollment for that phone stops
 * immediately. Called from the inbound SMS handler, inside its transaction.
 */
export async function stopSequencesForContact(tx: Tx, tenantId: string, phone: string, reason: "reply" | "optout", now = new Date()): Promise<number> {
  const rows = await listOrgJson<Enrollment>(tx, SEQ_ENROLL_PREFIX, 500);
  let stopped = 0;
  for (const { value: enr } of rows) {
    if (enr.v !== 1 || enr.phone !== phone || !LIVE_STATES.includes(enr.state)) continue;
    if (enr.pending) await tx.update(tasks).set({ state: "FAILED", updatedAt: now }).where(eq(tasks.id, enr.pending.taskId));
    enr.pending = null;
    enr.state = reason === "reply" ? "stopped_reply" : "stopped_optout";
    await persist(tx, tenantId, enr, now);
    await recordAudit(tx, {
      tenantId,
      actorType: "system",
      actorId: "sequences",
      action: reason === "reply" ? "sequences.enrollment.stopped_reply" : "sequences.enrollment.stopped_optout",
      target: `seq_enrollment:${enr.id}`,
      tier: 2,
      outcome: "success",
      metadata: { last4: phone.slice(-4) },
    });
    stopped += 1;
  }
  if (stopped) logger.info({ tenantId, stopped, reason }, "sequences stopped for contact");
  return stopped;
}

// ---------- Runner ----------

function advanceOrComplete(enr: Enrollment, tpl: SequenceTemplate, now: Date): void {
  const nextIndex = enr.stepIndex + 1;
  if (nextIndex >= tpl.steps.length) {
    enr.state = "completed";
    enr.stepIndex = nextIndex;
    return;
  }
  enr.stepIndex = nextIndex;
  enr.state = "active";
  enr.nextRunAt = new Date(now.getTime() + tpl.steps[nextIndex]!.delayMinutes * 60_000).toISOString();
}

/**
 * Prepare one due step. A call_task becomes a plain task for a person; an sms
 * step is gated (consent, opt-out, quiet hours) and then becomes a tier-2
 * approval card. Quiet hours reschedule instead of blocking.
 */
async function prepareStep(tx: Tx, tenantId: string, enr: Enrollment, tpl: SequenceTemplate, now: Date, result: RunSequencesResult): Promise<void> {
  const step = tpl.steps[enr.stepIndex];
  if (!step) {
    enr.state = "completed";
    await persist(tx, tenantId, enr, now);
    return;
  }
  const business = await businessName(tx, tenantId);

  if (step.kind === "call_task") {
    const agentId = await ensureSeqAgent(tx, tenantId);
    await tx.insert(tasks).values({
      tenantId,
      requestedBy: "system:sequences",
      assignedAgentId: agentId,
      intent: "Call the customer as part of a follow-up sequence",
      title: `Call ${enr.name}: ${renderBody(step.body, { name: enr.name, business })}`.slice(0, 200),
      state: "REQUESTED",
      input: { enrollmentId: enr.id, stepIndex: enr.stepIndex, phone: enr.phone },
    });
    pushHistory(enr, { s: enr.stepIndex, r: "tasked", at: now.toISOString() });
    advanceOrComplete(enr, tpl, now);
    await persist(tx, tenantId, enr, now);
    result.tasked += 1;
    return;
  }

  // sms step — gate first. The gate writes the compliance receipt for this
  // decision; quiet hours reschedule rather than block.
  const body = withStopAndHelp(renderBody(step.body, { name: enr.name, business }));
  const gate = await authorizeOutbound(tx, tenantId, "system:sequences", {
    channel: "sms",
    recipient: enr.phone,
    body,
    templateId: `sequences.step:${enr.templateId}:${enr.stepIndex}`,
    senderId: "system:sequences",
    timezone: enr.timezone,
    basis: "stored",
    now,
  });
  if (!gate.allowed) {
    if (gate.reason === "quiet_hours") {
      const openAt = nextWindowOpen(now, enr.timezone);
      enr.nextRunAt = (openAt ?? new Date(now.getTime() + 60 * 60_000)).toISOString();
      await persist(tx, tenantId, enr, now);
      result.rescheduled += 1;
      return;
    }
    pushHistory(enr, { s: enr.stepIndex, r: "blocked", at: now.toISOString(), reason: gate.reason ?? "no_consent" });
    enr.state = "stopped_optout";
    await persist(tx, tenantId, enr, now);
    result.stopped += 1;
    return;
  }

  const agentId = await ensureSeqAgent(tx, tenantId);
  const taskId = randomUUID();
  const approvalId = randomUUID();
  const expiresAt = new Date(now.getTime() + approvalExpiryMs("system:sequences", STEP_APPROVAL_MINUTES));
  await tx.insert(tasks).values({
    id: taskId,
    tenantId,
    requestedBy: "system:sequences",
    assignedAgentId: agentId,
    intent: "Send a follow-up text as part of a sequence",
    title: `Sequence step for ${enr.name}`,
    state: "WAITING_FOR_APPROVAL",
    input: { enrollmentId: enr.id, stepIndex: enr.stepIndex },
  });
  await tx.insert(approvalRequests).values({
    id: approvalId,
    tenantId,
    taskId,
    agentId,
    toolName: "sequences.send_step",
    tier: 2,
    actionDigest: createHash("sha256").update(`${tenantId}|${enr.id}|${enr.stepIndex}`).digest("hex"),
    payload: { enrollmentId: enr.id, stepIndex: enr.stepIndex, body, to: enr.phone },
    summary: `Text ${enr.name} (sequence step ${enr.stepIndex + 1} of ${tpl.steps.length})`,
    requestedAt: now,
    expiresAt,
  });
  enr.pending = { stepIndex: enr.stepIndex, approvalId, taskId, expiresAt: expiresAt.toISOString() };
  enr.state = "awaiting_approval";
  await persist(tx, tenantId, enr, now);
  result.prepared += 1;
}

/**
 * One pass over due enrollments. Each enrollment is processed under a
 * per-enrollment advisory lock so two runners never prepare the same step
 * twice. A card that expired unactioned expires in the approvals table too —
 * a late click then gets a CONFLICT, and the sequence moves on.
 */
export async function runDueSequences(input: { actorUserId: string; orgId: string; system?: boolean }, now = new Date()): Promise<RunSequencesResult> {
  return inOrg(input.orgId, async (tx) => {
    // system: the platform scheduler has no user to role-check — the flag still rules per tenant.
    if (!input.system) await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "sequences.run");
    await requireFlag(tx, "sequences");
    const result: RunSequencesResult = { due: 0, prepared: 0, tasked: 0, rescheduled: 0, stopped: 0, expired: 0 };
    const rows = await listOrgJson<Enrollment>(tx, SEQ_ENROLL_PREFIX, MAX_ACTIVE_ENROLLMENTS);
    const due = rows.map((r) => r.value).filter((e) => e.v === 1 && LIVE_STATES.includes(e.state) && e.nextRunAt <= now.toISOString());
    result.due = due.length;

    for (const candidate of due) {
      // Per-enrollment lock; re-read inside it so a concurrent run is a no-op.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"seq:" + candidate.id}, 0))`);
      const enr = await readOrgJson<Enrollment>(tx, enrScope(candidate.id));
      if (!enr || enr.v !== 1 || !LIVE_STATES.includes(enr.state) || enr.nextRunAt > now.toISOString()) continue;

      if (enr.state === "awaiting_approval") {
        // Waiting on a person. Only an expired card needs the runner.
        if (enr.pending && enr.pending.expiresAt <= now.toISOString()) {
          await tx
            .update(approvalRequests)
            .set({ status: "expired" })
            .where(and(eq(approvalRequests.id, enr.pending.approvalId), eq(approvalRequests.status, "pending")));
          await tx.update(tasks).set({ state: "FAILED", updatedAt: now }).where(eq(tasks.id, enr.pending.taskId));
          pushHistory(enr, { s: enr.pending.stepIndex, r: "skipped", at: now.toISOString(), reason: "approval_expired" });
          enr.pending = null;
          const tpl = await readOrgJson<SequenceTemplate>(tx, tplScope(enr.templateId));
          if (tpl?.v === 1) {
            advanceOrComplete(enr, tpl, now); // moves past the skipped step
          } else {
            enr.state = "cancelled";
          }
          await persist(tx, input.orgId, enr, now);
          result.expired += 1;
        }
        continue;
      }

      const tpl = await readOrgJson<SequenceTemplate>(tx, tplScope(enr.templateId));
      if (!tpl || tpl.v !== 1 || !tpl.active) {
        enr.state = "cancelled";
        await persist(tx, input.orgId, enr, now);
        result.stopped += 1;
        continue;
      }
      await prepareStep(tx, input.orgId, enr, tpl, now, result);
    }

    if (result.due > 0) {
      await recordAudit(tx, {
        tenantId: input.orgId,
        actorType: "system",
        actorId: "sequences",
        action: "sequences.run",
        target: "sequences",
        tier: 1,
        outcome: "success",
        metadata: { ...result },
      });
    }
    return result;
  });
}

// ---------- Approval fulfillment (called from decideApproval's dispatch) ----------

export async function fulfillSequenceApproval(tx: Tx, tenantId: string, enrollmentId: string, stepIndex: number, now = new Date()): Promise<void> {
  const enr = await readOrgJson<Enrollment>(tx, enrScope(enrollmentId));
  if (!enr || enr.v !== 1) return;
  const finishTask = async (state: "COMPLETED" | "FAILED") => {
    if (!enr.pending) return;
    await tx.update(tasks).set({ state, updatedAt: now }).where(eq(tasks.id, enr.pending.taskId));
  };
  // Stale card: the enrollment moved on (replied, opted out, expired-skipped,
  // cancelled). Nothing sends; the audit says why.
  if (enr.state !== "awaiting_approval" || !enr.pending || enr.pending.stepIndex !== stepIndex) {
    await recordAudit(tx, {
      tenantId,
      actorType: "system",
      actorId: "sequences",
      action: "sequences.step.stale",
      target: `seq_enrollment:${enr.id}`,
      tier: 2,
      outcome: "denied",
      metadata: { state: enr.state, stepIndex },
    });
    return;
  }
  const tpl = await readOrgJson<SequenceTemplate>(tx, tplScope(enr.templateId));
  const step = tpl?.v === 1 ? tpl.steps[stepIndex] : undefined;
  if (!step || step.kind !== "sms") {
    await finishTask("FAILED");
    return;
  }

  const business = await businessName(tx, tenantId);
  const body = withStopAndHelp(renderBody(step.body, { name: enr.name, business })).slice(0, 1000);
  let sentMock: boolean;
  try {
    sentMock = (await sendSmsGuarded(tx, tenantId, undefined, { to: enr.phone, body, idempotencyKey: `seqstep:${enr.id}:${stepIndex}`, purpose: "sales_followup" }, {
      templateId: `sequences.step:${enr.templateId}:${stepIndex}`,
      senderId: "system:sequences",
      timezone: enr.timezone,
      basis: "stored",
      now,
    })).mock;
  } catch (err) {
    // Gate refusals (consent gone, quiet hours, cap, registration, warmup) end
    // or pause the enrollment; anything unexpected still throws.
    const reason = err instanceof ComplianceBlocked ? err.reason : err instanceof SmsRegistrationBlocked ? (err.reason === "sms_not_configured" ? err.reason : "sms_registration") : err instanceof SmsWarmupBlocked ? "sms_warmup_daily_cap" : err instanceof AppError && err.code === "QUOTA_EXCEEDED" ? "quota" : null;
    if (!reason) throw err;
    pushHistory(enr, { s: stepIndex, r: "blocked", at: now.toISOString(), reason });
    enr.pending = null;
    // Quota and warmup blocks pause for a retry (tomorrow's allowance); quiet
    // hours reschedules; anything else stops the chase.
    enr.state = reason === "quota" || reason === "quiet_hours" || reason === "sms_warmup_daily_cap" ? "active" : "stopped_optout";
    if (enr.state === "active") enr.nextRunAt = new Date(now.getTime() + 60 * 60_000).toISOString();
    await finishTask("FAILED");
    await persist(tx, tenantId, enr, now);
    await recordAudit(tx, {
      tenantId,
      actorType: "system",
      actorId: "sequences",
      action: "sequences.step.blocked",
      target: `seq_enrollment:${enr.id}`,
      tier: 2,
      outcome: "denied",
      metadata: { stepIndex, reason, atSendBoundary: true },
    });
    return;
  }

  pushHistory(enr, { s: stepIndex, r: "sent", at: now.toISOString(), mock: sentMock });
  enr.pending = null;
  if (tpl) advanceOrComplete(enr, tpl, now);
  else enr.state = "cancelled";
  await finishTask("COMPLETED");
  await persist(tx, tenantId, enr, now);
  await recordAudit(tx, {
    tenantId,
    actorType: "system",
    actorId: "sequences",
    action: "sequences.step.sent",
    target: `seq_enrollment:${enr.id}`,
    tier: 2,
    outcome: "success",
    metadata: { stepIndex, last4: enr.phone.slice(-4), mock: sentMock },
  });
  logger.info({ tenantId, enrollmentId: enr.id, stepIndex }, "sequence step sent");
}

/** Approval declined: the chase ends. The person said no to this text. */
export async function closeSequenceApproval(tx: Tx, tenantId: string, enrollmentId: string, now = new Date()): Promise<void> {
  const enr = await readOrgJson<Enrollment>(tx, enrScope(enrollmentId));
  if (!enr || enr.v !== 1 || !enr.pending) return;
  await tx.update(tasks).set({ state: "FAILED", updatedAt: now }).where(eq(tasks.id, enr.pending.taskId));
  enr.pending = null;
  enr.state = "cancelled";
  await persist(tx, tenantId, enr, now);
  await recordAudit(tx, {
    tenantId,
    actorType: "system",
    actorId: "sequences",
    action: "sequences.enrollment.cancel",
    target: `seq_enrollment:${enr.id}`,
    tier: 2,
    outcome: "success",
    metadata: { via: "approval_declined", last4: enr.phone.slice(-4) },
  });
}

export interface RunDueAllResult {
  disabled?: boolean;
  tenantsScanned: number;
  tenantsRun: number;
  /** Tenants with due work but the flag off — a skip, never an error. */
  skippedFlagOff: number;
  errors: number;
}

/** One platform pass scans at most this many tenants; the rest wait for the next tick. */
const RUN_ALL_TENANT_CAP = 200;

/**
 * Platform pass for the worker tick: every tenant with a due enrollment
 * gets a run, as the system (no user exists to role-check; the flag is
 * checked per tenant inside the run). Same admin-query pattern as the
 * benchmark rollup and the routine reconciler: requires DATABASE_URL_ADMIN,
 * and without it the pass reports disabled and touches nothing.
 */
export async function runDueSequencesAllTenants(opts: { now?: Date } = {}): Promise<RunDueAllResult> {
  if (!adminUrl()) {
    logger.warn("sequences platform runner disabled: DATABASE_URL_ADMIN is not set");
    return { disabled: true, tenantsScanned: 0, tenantsRun: 0, skippedFlagOff: 0, errors: 0 };
  }
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const rows = await adminQuery<{ tenant_id: string; content: string }>(
    `SELECT tenant_id, content FROM memory_records WHERE layer = 'org' AND scope_ref LIKE 'seq:enr:%'`,
  );
  const dueTenants = new Set<string>();
  for (const r of rows) {
    let e: Enrollment;
    try {
      e = JSON.parse(r.content) as Enrollment;
    } catch {
      continue; // a corrupt interim row is skipped, not fatal to the pass
    }
    if (e.v === 1 && LIVE_STATES.includes(e.state) && e.nextRunAt <= nowIso) dueTenants.add(r.tenant_id);
    if (dueTenants.size >= RUN_ALL_TENANT_CAP) break;
  }
  const result: RunDueAllResult = { tenantsScanned: dueTenants.size, tenantsRun: 0, skippedFlagOff: 0, errors: 0 };
  for (const orgId of dueTenants) {
    try {
      // Flag check up front so a flag-off tenant is a skip, not a thrown run.
      const on = await inOrg(orgId, (tx) => isFlagOn(tx, "sequences"));
      if (!on) {
        result.skippedFlagOff += 1;
        continue;
      }
      await runDueSequences({ actorUserId: "system:sequences-runner", orgId, system: true }, now);
      result.tenantsRun += 1;
    } catch (err) {
      result.errors += 1;
      logger.error({ err, tenantId: orgId }, "sequences platform run failed for tenant");
    }
  }
  if (result.tenantsRun || result.errors) logger.info({ ...result }, "sequences platform pass");
  return result;
}
