import { AuthorizationInvalid } from "../compliance/authorization";
import { DispatchFailed, DispatchUncertain, DuplicateDispatch } from "../compliance/dispatch-state";
import { START_SCOPE_PREFIX, SuppressedRecipient, checkSuppression, consentRef, foldEmail, legacyPhoneSuppressed, lockRecipient, phoneLockKey, type ConsentPurpose } from "../compliance/suppression-gate";
import { normalizePhone as strictPhoneRaw } from "../signals/verification/normalize";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { agents, approvalRequests, memoryRecords, suppressionList, tasks, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { checkEmailAllowed } from "../scout/consent";
import { AppError } from "../errors";
import { logger } from "../logger";
import { ANY_ROLE, MANAGERS, inOrg, requireRole, STAFF } from "../org/access";
import { getPack, type OutreachPurpose, type PackTemplate } from "../industries/packs";
import { readPackId } from "../industries/store";
import { approvalExpiryMs } from "../kimi/cards";
import { smsWindowOpen } from "./hours";
import { SmsNotConfigured, isHelpKeyword, isStartKeyword, isStopKeyword, normalizePhone, smsPortForSend, withSmsCompliance } from "./sms";
import { ComplianceBlocked } from "../compliance/receipt";
import { SmsRegistrationBlocked, SmsWarmupBlocked, effectiveFromNumber, sendSmsGuarded, smsRegistrationCheck, type SmsComplianceContext } from "./sms-registration";
import { claimSmsSend, releaseSmsSend } from "./sms-claim";
import { intakeOnlyDisclaimer, intakeOnlyViolation } from "../industries/intake-only";
import { stopSequencesForContact } from "../sequences/engine";
import { recordOutcomeBestEffort } from "../lead-engine/outcomes";
import { applyCommercialMail, readPostalAddress } from "../mail/commercial";
import { MailBlocked, sendCustomerMail } from "../mail/dispatch";

export type TemplateStatus = "ready_to_approve" | "approved";

export interface StagedTemplate {
  id: string;
  purpose: OutreachPurpose;
  channel: "email" | "sms";
  name: string;
  body: string;
  status: TemplateStatus;
  approvedBy?: string;
  approvedAt?: string;
}

export interface LeadRecord {
  id: string;
  source: "web_form" | "front_desk" | "email" | "sms" | "missed_call";
  externalKey: string;
  arrivedAt: string;
  name: string;
  email: string;
  phone: string;
  timezone: string;
  purpose: OutreachPurpose;
  outcome: "sent" | "queued" | "blocked" | "waiting_for_template";
  blockReason?: string;
  firstResponseAt?: string;
  templateId?: string;
  customBody?: string;
  approvalId?: string;
  /** Voicemail recording (Twilio URL) left by a missed caller, if any. */
  recordingUrl?: string;
  /** The number the customer contacted. Approved sends must go out from this same number. */
  smsFrom?: string;
  /** True when the send path is the labelled MOCK (no live provider configured). */
  mock: boolean;
}

type Actor = { actorUserId: string; orgId: string };

function scopeTemplate(id: string) {
  return `speed:template:${id}`;
}
function scopeLead(key: string) {
  return `speed:lead:${key}`;
}

async function put(tx: Tx, tenantId: string, userId: string, scopeRef: string, value: unknown) {
  const content = JSON.stringify(value);
  if (content.length > 2000) throw new AppError("VALIDATION", "That record is too long to store.");
  await tx.delete(memoryRecords).where(and(eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, scopeRef)));
  await tx.insert(memoryRecords).values({ tenantId, layer: "org", scopeRef, content, trust: "user", createdByUser: userId });
}

async function allScoped(tx: Tx, prefix: string): Promise<{ scopeRef: string; content: string }[]> {
  const rows = await tx.select({ scopeRef: memoryRecords.scopeRef, content: memoryRecords.content }).from(memoryRecords).where(eq(memoryRecords.layer, "org"));
  return rows.filter((r) => r.scopeRef.startsWith(prefix));
}

function parse<T>(content: string): T | null {
  try {
    return JSON.parse(content) as T;
  } catch {
    return null;
  }
}

export function renderTemplate(body: string, fields: { name?: string; business?: string }): string {
  return body.replace(/\{\{\s*name\s*\}\}/g, fields.name?.trim() || "there").replace(/\{\{\s*business\s*\}\}/g, fields.business?.trim() || "us");
}

/** Stage the pack's replies as ready to approve. Does not send anything. */
export async function stagePackTemplates(tx: Tx, tenantId: string, userId: string, packId: string): Promise<number> {
  const pack = getPack(packId);
  const existing = await allScoped(tx, "speed:template:");
  if (existing.length) return existing.length;
  const disclaimer = intakeOnlyDisclaimer(packId);
  for (const t of pack.templates) {
    const id = randomUUID();
    const body = disclaimer && t.channel === "sms" && !t.body.includes(disclaimer) ? `${t.body} ${disclaimer}` : t.body;
    const row: StagedTemplate = { id, purpose: t.purpose, channel: t.channel, name: t.name, body, status: "ready_to_approve" };
    await put(tx, tenantId, userId, scopeTemplate(id), row);
  }
  await put(tx, tenantId, userId, "speed:menu", pack.services);
  await recordAudit(tx, { tenantId, actorType: "system", actorId: "onboarding", action: "speed.templates.stage", target: `organization:${tenantId}`, tier: 1, outcome: "success", metadata: { packId, templates: pack.templates.length, routines: pack.routines.map((r) => r.id), maxRoutineTier: 1 } });
  return pack.templates.length;
}

export async function listTemplates(input: Actor): Promise<StagedTemplate[]> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "speed.templates.list");
    const rows = await allScoped(tx, "speed:template:");
    return rows.map((r) => parse<StagedTemplate>(r.content)).filter((t): t is StagedTemplate => !!t);
  });
}

/** One human action: approve every staged reply. Tier 2, audited. Nothing is sent here. */
export async function approveAllTemplates(input: Actor): Promise<{ approved: number }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "speed.templates.approve");
    const rows = await allScoped(tx, "speed:template:");
    let approved = 0;
    for (const row of rows) {
      const t = parse<StagedTemplate>(row.content);
      if (!t || t.status === "approved") continue;
      const next: StagedTemplate = { ...t, status: "approved", approvedBy: input.actorUserId, approvedAt: new Date().toISOString() };
      await put(tx, input.orgId, input.actorUserId, row.scopeRef, next);
      approved++;
    }
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "speed.templates.approve_all",
      target: `organization:${input.orgId}`,
      tier: 2,
      outcome: "success",
      metadata: { approved },
    });
    logger.info({ orgId: input.orgId, actor: input.actorUserId, approved }, "reply templates approved");
    return { approved };
  });
}

function smsCompliance(lead: LeadRecord, templateId: string, now: Date, inbound?: boolean): SmsComplianceContext {
  return {
    templateId,
    senderId: lead.smsFrom ?? "workspace-line",
    timezone: lead.timezone || "America/New_York",
    basis: inbound ? "inbound_customer" : "stored",
    recordedAt: inbound ? lead.arrivedAt : undefined,
    now,
  };
}

/** An uncertain or duplicate attempt must KEEP its claim: releasing it would permit a blind retry that could double-send. */
function keepsClaim(err: unknown): boolean { return err instanceof DispatchUncertain || err instanceof DuplicateDispatch; }

function sendBlockReason(err: unknown): string | null {
  if (err instanceof SmsNotConfigured) return err.reason;
  if (err instanceof SmsRegistrationBlocked || err instanceof ComplianceBlocked || err instanceof SmsWarmupBlocked) return err.reason;
  if (err instanceof SuppressedRecipient) return err.reason === "opted_out" ? "stop" : err.reason;
  if (err instanceof DispatchUncertain) return "delivery_uncertain";
  if (err instanceof DuplicateDispatch) return "duplicate_dispatch";
  if (err instanceof DispatchFailed) return "provider_refused";
  if (err instanceof AuthorizationInvalid) return `authorization_${err.reason}`;
  if (err instanceof AppError && err.code === "QUOTA_EXCEEDED") return "quota";
  return null;
}

async function stopped(tx: Tx, tenantId: string, phone: string): Promise<boolean> {
  return legacyPhoneSuppressed(tx, tenantId, phone);
}

/** Append-only history of opt-out / opt-in events (never replaced, never deleted by the app). */
async function appendHistory(tx: Tx, tenantId: string, userId: string, kind: "stop" | "start", phone: string, now: Date, detail: Record<string, unknown> = {}) {
  await tx.insert(memoryRecords).values({ tenantId, layer: "org", scopeRef: `speed:hist:${kind}:${phone}:${now.toISOString()}:${randomUUID().slice(0, 8)}`, content: JSON.stringify({ at: now.toISOString(), ...detail }), trust: "user", createdByUser: userId });
}

async function consented(tx: Tx, phone: string): Promise<boolean> {
  const [row] = await allScoped(tx, `speed:consent:${phone}`);
  return !!row;
}

export async function recordSmsConsent(input: Actor & { phone: string; evidence: string }): Promise<void> {
  const phone = normalizePhone(input.phone);
  if (!phone) throw new AppError("VALIDATION", "Enter a phone number with at least 10 digits.");
  if (input.evidence.trim().length < 8) throw new AppError("VALIDATION", "Say how they agreed to texts (at least a short note).");
  await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "speed.sms.consent");
    if (await stopped(tx, input.orgId, phone)) throw new AppError("CONFLICT", "That number asked us to stop. We won't text it.");
    await put(tx, input.orgId, input.actorUserId, `speed:consent:${phone}`, { at: new Date().toISOString(), evidence: input.evidence.trim().slice(0, 400) });
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "speed.sms.consent", target: `sms:${phone.slice(-4)}`, tier: 1, outcome: "success", metadata: { last4: phone.slice(-4) } });
  });
}

/**
 * Records a staff attestation that a person agreed to commercial messages on ONE channel for ONE purpose (or all_commercial). It is audited and
 * purpose-specific; it can expire or be revoked; it never overrides an opt-out (a suppressed recipient is refused) and is not authenticated
 * provider evidence. Email and SMS only.
 */
export async function recordCommunicationConsent(input: Actor & { channel: "email" | "sms"; contact: string; purpose: ConsentPurpose; evidence: string; expiresAt?: Date }): Promise<void> {
  const contact = input.channel === "sms" ? strictPhone(input.contact) : foldEmail(input.contact);
  if (!contact) throw new AppError("VALIDATION", "Enter a valid contact.");
  if (input.evidence.trim().length < 8) throw new AppError("VALIDATION", "Say how they agreed (at least a short note).");
  await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "comm.consent.record");
    await checkSuppression(tx, input.orgId, input.channel, contact).catch((e) => { if (e instanceof SuppressedRecipient && (e.reason === "opted_out" || e.reason === "suppression_unreadable")) throw new AppError("CONFLICT", "That contact opted out. We cannot record consent for them."); throw e; });
    await put(tx, input.orgId, input.actorUserId, consentRef(input.channel, contact, input.purpose), { at: new Date().toISOString(), evidence: input.evidence.trim().slice(0, 400), ...(input.expiresAt ? { expiresAt: input.expiresAt.toISOString() } : {}) });
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "comm.consent.recorded", target: `${input.channel}:${input.purpose}`, tier: 1, outcome: "success", metadata: { channel: input.channel, purpose: input.purpose } });
  });
}

export async function revokeCommunicationConsent(input: Actor & { channel: "email" | "sms"; contact: string; purpose: ConsentPurpose }): Promise<void> {
  const contact = input.channel === "sms" ? strictPhone(input.contact) : foldEmail(input.contact);
  if (!contact) throw new AppError("VALIDATION", "Enter a valid contact.");
  await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "comm.consent.revoke");
    await put(tx, input.orgId, input.actorUserId, consentRef(input.channel, contact, input.purpose), { at: new Date().toISOString(), revokedAt: new Date().toISOString(), evidence: "revoked" });
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "comm.consent.revoked", target: `${input.channel}:${input.purpose}`, tier: 1, outcome: "success", metadata: { channel: input.channel, purpose: input.purpose } });
  });
}

function strictPhone(raw: string): string { try { return strictPhoneRaw(raw, { defaultRegion: "US" }).value; } catch { return ""; } }

async function ensureAgent(tx: Tx, tenantId: string): Promise<string> {
  const [existing] = await tx.select({ id: agents.id }).from(agents).limit(1);
  if (existing) return existing.id;
  const [row] = await tx.insert(agents).values({ tenantId, kind: "inbox", displayName: "Inbox", status: "active" }).returning({ id: agents.id });
  return row!.id;
}

/** The shared inbox agent, for system-created tasks (e.g. voicemail follow-up). */
export async function ensureInboxAgent(tx: Tx, tenantId: string): Promise<string> {
  return ensureAgent(tx, tenantId);
}

async function queueCustom(tx: Tx, tenantId: string, userId: string, lead: LeadRecord): Promise<LeadRecord> {
  const agentId = await ensureAgent(tx, tenantId);
  const taskId = randomUUID();
  const approvalId = randomUUID();
  await tx.insert(tasks).values({
    id: taskId,
    tenantId,
    requestedBy: "system:speed-to-lead",
    assignedAgentId: agentId,
    intent: "Send a reply that is not a pre-approved template",
    title: "Reply waiting for your OK",
    state: "WAITING_FOR_APPROVAL",
    input: { leadId: lead.id },
  });
  await tx.insert(approvalRequests).values({
    id: approvalId,
    tenantId,
    taskId,
    agentId,
    toolName: "speed.send_message",
    tier: 2,
    actionDigest: createHash("sha256").update(`${tenantId}|${lead.id}|${lead.purpose}`).digest("hex"),
    payload: { leadId: lead.id, purpose: lead.purpose, channel: lead.phone ? "sms" : "email" },
    summary: lead.purpose === "first_response" ? "Send a first reply that isn't a pre-approved template" : "Send a follow-up that isn't a pre-approved template",
    requestedAt: new Date(Date.now()),
    expiresAt: new Date(Date.now() + approvalExpiryMs("system:speed-to-lead", Number(process.env.WOS_BACKGROUND_APPROVAL_MINUTES ?? 45))),
  });
  const next: LeadRecord = { ...lead, outcome: "queued", approvalId };
  await put(tx, tenantId, userId, scopeLead(lead.externalKey), next);
  await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.reply.queue", target: `approval:${approvalId}`, tier: 2, outcome: "success", metadata: { leadId: lead.id, purpose: lead.purpose } });
  return next;
}

/**
 * The send gate. STOP and quiet hours always apply. Recorded consent is
 * required for everything we start (web forms, reminders, follow-ups); the
 * one exception is `inboundInitiated`: the customer just called or texted the
 * business themselves, so a single immediate reply is allowed without a
 * prior consent record. It never creates consent — follow-ups still need it.
 */
async function gate(tx: Tx, tenantId: string, lead: LeadRecord, channel: "email" | "sms", now: Date, opts?: { inboundInitiated?: boolean; smsFrom?: string }): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (channel === "sms") {
    if (!lead.phone) return { ok: false, reason: "no_phone" };
    if (await stopped(tx, tenantId, lead.phone)) return { ok: false, reason: "stop" };
    if (!opts?.inboundInitiated && !(await consented(tx, lead.phone))) return { ok: false, reason: "no_consent" };
    if (!smsWindowOpen(now, lead.timezone)) return { ok: false, reason: "quiet_hours" };
    const reg = await smsRegistrationCheck(tx, tenantId, opts?.smsFrom);
    if (!reg.ok) return { ok: false, reason: reg.reason ?? "sms_registration_unverified" };
    return { ok: true };
  }
  if (lead.email) {
    const [blocked] = await tx.select({ v: suppressionList.value }).from(suppressionList).where(and(eq(suppressionList.channel, "email"), eq(suppressionList.value, lead.email)));
    if (blocked) return { ok: false, reason: "suppressed" };
    const check = await checkEmailAllowed(tx, [lead.email]);
    if (!check.allowed) return { ok: false, reason: check.reason };
  }
  return { ok: true };
}

/**
 * Email dispatch for speed-to-lead (audit 2026-12-14, SEC-06: email leads
 * were recorded "sent" with no send call at all). Commercial mail rules
 * apply, mirroring reviews: postal address + unsubscribe footer, suppression
 * re-checked inside sendCustomerMail. Returns the mock flag; throws
 * MailBlocked / AppError with a block reason the caller records honestly.
 */
async function sendSpeedEmail(
  tx: Tx,
  tenantId: string,
  lead: LeadRecord,
  body: string,
  businessName: string | undefined,
  idempotencyKey: string,
): Promise<{ mock: boolean }> {
  // A first reply to someone who contacted the business is customer-driven
  // (the lead record is the relationship on record). Follow-up purposes are
  // commercial and need recorded consent at the gateway, or they block.
  // (Literal purposes below: the comms-boundary AST test requires them.)
  const postal = await readPostalAddress(tx);
  if (!postal) throw new AppError("VALIDATION", "no_postal_address");
  let text;
  try {
    text = applyCommercialMail(body, { postalAddress: postal, tenantId, email: lead.email });
  } catch (e) {
    if (e instanceof AppError && /APP_ORIGIN/.test(e.message)) throw new MailBlocked("unsubscribe_required");
    throw e;
  }
  const subject = businessName?.trim() ? `Thanks for reaching out to ${businessName.trim().slice(0, 80)}` : "Thanks for reaching out";
  const mail = { to: lead.email, subject, text: text.text, headers: text.headers };
  return lead.purpose === "first_response"
    ? sendCustomerMail(tx, tenantId, "customer_requested", mail, { idempotencyKey })
    : sendCustomerMail(tx, tenantId, "sales_followup", mail, { idempotencyKey });
}

export interface IngestLeadInput {
  source: LeadRecord["source"];
  externalKey: string;
  name?: string;
  email?: string;
  phone?: string;
  timezone?: string;
  purpose?: OutreachPurpose;
  customBody?: string;
  businessName?: string;
  now?: Date;
  /** Number the customer contacted; beats TWILIO_FROM_NUMBER for the reply. */
  smsFrom?: string;
  /**
   * The customer contacted the business first (called or texted in). A single
   * immediate reply is then allowed without a prior consent record; STOP and
   * quiet hours still apply, and no consent is created. Set only by
   * authenticated inbound-channel handlers (e.g. the Twilio webhook).
   */
  inboundInitiated?: boolean;
  /**
   * Record the lead but do not send, with this block reason. Used to stop
   * text-back loops when the same phone already got a reply recently.
   */
  suppressSend?: string;
}

/** A new lead. Sends only when a person has already approved a matching template and the gates pass. */
export async function ingestLead(input: Actor & IngestLeadInput): Promise<LeadRecord> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "speed.lead.ingest");
    return ingestLeadCore(tx, input.orgId, input.actorUserId, input);
  });
}

/**
 * Role-checked callers use ingestLead. This core is for system paths that
 * already authenticated the inbound channel themselves (provider signature +
 * channel token), e.g. the Twilio webhook. `createdBy` names that system.
 */
export async function ingestLeadCore(tx: Tx, tenantId: string, createdBy: string, input: IngestLeadInput): Promise<LeadRecord> {
  const now = input.now ?? new Date();
  // Unconfigured SMS blocks at the gate (sms_not_configured); it is not mock.
  let portMock = false;
  try {
    portMock = smsPortForSend(input.smsFrom).mock;
  } catch (e) {
    if (!(e instanceof SmsNotConfigured)) throw e;
  }
  const key = input.externalKey.slice(0, 80);
  // Serialize same-key ingests for this tenant until this transaction ends.
  // The loser then sees the winner's committed lead and does not send again.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${key}`}, 0))`);
  const prior = (await allScoped(tx, scopeLead(key)))[0];
  if (prior) {
    const existing = parse<LeadRecord>(prior.content);
    // A quiet-hours or registration block is not a send. A later retry the
    // same day may still go out. A sent, stopped, or consented refusal stands.
    const retryable = existing?.outcome === "blocked" && !!existing.blockReason && /^(quiet_hours|sms_registration_|sms_warmup_|sms_not_configured)/.test(existing.blockReason);
    if (existing && !retryable) return existing;
  }
  const phone = input.phone ? normalizePhone(input.phone) ?? "" : "";
  if (phone && isStopKeyword(input.customBody ?? "")) {
    await lockRecipient(tx, tenantId, "phone", phoneLockKey(phone) ?? phone);
    await put(tx, tenantId, createdBy, `speed:stop:${phone}`, { at: now.toISOString() });
    await appendHistory(tx, tenantId, createdBy, "stop", phone, now, { via: "lead_ingest_keyword" });
    await cancelQueuedForPhone(tx, tenantId, phone);
    await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.sms.stop", target: `sms:${phone.slice(-4)}`, tier: 1, outcome: "success", metadata: { last4: phone.slice(-4) } });
    const stoppedLead: LeadRecord = {
      id: randomUUID(), source: input.source, externalKey: key, arrivedAt: now.toISOString(), name: (input.name ?? "").slice(0, 80),
      email: "", phone, timezone: input.timezone || "America/New_York", purpose: "first_response", outcome: "blocked" as const, blockReason: "stop", mock: portMock,
    };
    await put(tx, tenantId, createdBy, scopeLead(key), stoppedLead);
    return stoppedLead;
  }
  const purpose = input.purpose ?? "first_response";
  const lead: LeadRecord = {
    id: randomUUID(),
    source: input.source,
    externalKey: key,
    arrivedAt: now.toISOString(),
    name: (input.name ?? "").slice(0, 80),
    email: (input.email ?? "").trim().toLowerCase().slice(0, 120),
    phone,
    timezone: input.timezone || "America/New_York",
    purpose,
    outcome: "waiting_for_template",
    smsFrom: effectiveFromNumber(input.smsFrom) ?? undefined,
    mock: portMock,
  };
  // §10/§21 outcomes ledger: a brand-new inbound contact is an ORGANIC
  // inquiry — the customer found the business, the engine did not. Dedupe
  // hits and retryable blocks already counted their inquiry; a STOP keyword
  // is not a sales inquiry at all. Neither is double-counted.
  if (!prior) {
    await recordOutcomeBestEffort(tx, {
      orgId: tenantId,
      actorUserId: null,
      kind: "inquiry",
      origin: "organic",
      ref: `lead:${input.source}:${key}`,
      note: `Inbound ${input.source}`
    });
  }
  const templates = (await allScoped(tx, "speed:template:")).map((r) => parse<StagedTemplate>(r.content)).filter((t): t is StagedTemplate => !!t);
  const channel: "email" | "sms" = phone && !lead.email ? "sms" : phone && purpose !== "first_response" ? "sms" : lead.email ? "email" : "sms";
  const match = templates.find((t) => t.status === "approved" && t.purpose === purpose && t.channel === channel);
  if (input.customBody) {
    lead.customBody = input.customBody.slice(0, 500);
    return queueCustom(tx, tenantId, createdBy, lead);
  }
  if (!match) {
    await put(tx, tenantId, createdBy, scopeLead(key), lead);
    return lead;
  }
  if (input.suppressSend) {
    const suppressed: LeadRecord = { ...lead, outcome: "blocked", blockReason: input.suppressSend, templateId: match.id };
    await put(tx, tenantId, createdBy, scopeLead(key), suppressed);
    await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.reply.blocked", target: `lead:${lead.id}`, tier: 2, outcome: "denied", metadata: { reason: input.suppressSend, purpose, suppressed: true } });
    return suppressed;
  }
  const g = await gate(tx, tenantId, lead, channel, now, { inboundInitiated: input.inboundInitiated, smsFrom: lead.smsFrom });
  if (!g.ok) {
    const blocked: LeadRecord = { ...lead, outcome: "blocked", blockReason: g.reason, templateId: match.id };
    await put(tx, tenantId, createdBy, scopeLead(key), blocked);
    await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.reply.blocked", target: `lead:${lead.id}`, tier: 2, outcome: "denied", metadata: { reason: g.reason, purpose } });
    return blocked;
  }
  const packId = await readPackId(tx);
  const renderedRaw = renderTemplate(match.body, { name: lead.name, business: input.businessName });
  const rendered = channel === "sms" ? withSmsCompliance(renderedRaw, input.businessName) : renderedRaw;
  const violation = intakeOnlyViolation(packId, rendered);
  if (violation) {
    const blocked: LeadRecord = { ...lead, outcome: "blocked", blockReason: "intake_only", templateId: match.id };
    await put(tx, tenantId, createdBy, scopeLead(key), blocked);
    await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.reply.blocked", target: `lead:${lead.id}`, tier: 2, outcome: "denied", metadata: { reason: "intake_only", purpose } });
    return blocked;
  }
  const body = rendered;
  let sentMock = portMock;
  if (channel === "sms") {
    // Stable key: the lead's external key (CallSid, MessageSid, or reminder day), never a fresh UUID.
    const idempotencyKey = `sms:${key}`;
    const won = await claimSmsSend(tenantId, idempotencyKey);
    if (!won) {
      const again = parse<LeadRecord>((await allScoped(tx, scopeLead(key)))[0]?.content ?? "");
      if (again && again.outcome !== "blocked") return again;
      const blocked: LeadRecord = { ...lead, outcome: "blocked", blockReason: "duplicate_send", templateId: match.id };
      await put(tx, tenantId, createdBy, scopeLead(key), blocked);
      await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.reply.blocked", target: `lead:${lead.id}`, tier: 2, outcome: "denied", metadata: { reason: "duplicate_send", purpose } });
      return blocked;
    }
    try {
      // Claim is already committed. This send is not inside that transaction.
      sentMock = (await sendSmsGuarded(tx, tenantId, lead.smsFrom, { to: lead.phone, body, idempotencyKey, purpose: input.inboundInitiated ? "customer_requested" : "sales_followup" }, smsCompliance(lead, match.id, now, input.inboundInitiated))).mock;
    } catch (e) {
      if (!keepsClaim(e)) await releaseSmsSend(tenantId, idempotencyKey);
      const blockReason = sendBlockReason(e);
      if (!blockReason) throw e;
      const blocked: LeadRecord = { ...lead, outcome: "blocked", blockReason, templateId: match.id };
      await put(tx, tenantId, createdBy, scopeLead(key), blocked);
      await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.reply.blocked", target: `lead:${lead.id}`, tier: 2, outcome: "denied", metadata: { reason: blockReason, purpose, atSendBoundary: true } });
      return blocked;
    }
  } else {
    // Email channel: actually dispatch (SEC-06). A blocked or unconfigured
    // send is recorded blocked, never "sent". Persist the lead first so the
    // gateway's relationship check sees the inbound inquiry on record.
    await put(tx, tenantId, createdBy, scopeLead(key), lead);
    try {
      sentMock = (await sendSpeedEmail(tx, tenantId, lead, body, input.businessName, `speed:${key}:email`)).mock;
    } catch (e) {
      const blockReason =
        e instanceof MailBlocked ? e.reason : e instanceof AppError && e.message === "no_postal_address" ? "no_postal_address" : null;
      if (!blockReason) throw e;
      const blocked: LeadRecord = { ...lead, outcome: "blocked", blockReason, templateId: match.id };
      await put(tx, tenantId, createdBy, scopeLead(key), blocked);
      await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.reply.blocked", target: `lead:${lead.id}`, tier: 2, outcome: "denied", metadata: { reason: blockReason, purpose, channel, atSendBoundary: true } });
      return blocked;
    }
  }
  const sent: LeadRecord = { ...lead, outcome: "sent", templateId: match.id, firstResponseAt: now.toISOString(), mock: sentMock };
  await put(tx, tenantId, createdBy, scopeLead(key), sent);
  await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.reply.send", target: `lead:${lead.id}`, tier: 2, outcome: "success", metadata: { templateId: match.id, purpose, preApproved: true, mock: sentMock, seconds: 0 } });
  return sent;
}

/** The made-up lead from the first-run practice. It must never count as a real missed reply. */
function isPracticeLead(l: LeadRecord): boolean {
  return l.externalKey === "kimi-practice-lead";
}

export async function speedSummary(input: Actor): Promise<{ leads: number; within60: number; label: "respond-in-60s" }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "speed.summary");
    const leads = (await allScoped(tx, "speed:lead:")).map((r) => parse<LeadRecord>(r.content)).filter((l): l is LeadRecord => !!l && l.purpose === "first_response" && !isPracticeLead(l));
    const within60 = leads.filter((l) => l.firstResponseAt && Date.parse(l.firstResponseAt) - Date.parse(l.arrivedAt) <= 60_000).length;
    return { leads: leads.length, within60, label: "respond-in-60s" };
  });
}

export async function workspacePack(input: Actor): Promise<{ packId: string | null; menu: PackTemplate[] | unknown; templateCount: number }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "speed.pack");
    const packId = await readPackId(tx);
    const [menu] = await allScoped(tx, "speed:menu");
    const templateCount = (await allScoped(tx, "speed:template:")).length;
    return { packId, menu: menu ? parse(menu.content) : [], templateCount };
  });
}

/** After a person approves a queued custom reply. Consent and quiet hours still apply. */
export async function fulfillSpeedApproval(tx: Tx, tenantId: string, leadId: string, now = new Date()): Promise<void> {
  const rows = await allScoped(tx, "speed:lead:");
  const row = rows.find((r) => parse<LeadRecord>(r.content)?.id === leadId);
  const lead = row ? parse<LeadRecord>(row.content) : null;
  if (!row || !lead) return;
  const channel: "email" | "sms" = lead.phone && !lead.email ? "sms" : "email";
  const g = await gate(tx, tenantId, lead, channel, now, { smsFrom: lead.smsFrom });
  const taskUpdate = async (state: "COMPLETED" | "FAILED") => {
    if (!lead.approvalId) return;
    const [ap] = await tx.select({ taskId: approvalRequests.taskId }).from(approvalRequests).where(eq(approvalRequests.id, lead.approvalId));
    if (ap) await tx.update(tasks).set({ state, updatedAt: new Date() }).where(eq(tasks.id, ap.taskId));
  };
  if (!g.ok) {
    await put(tx, tenantId, "system:speed-to-lead", row.scopeRef, { ...lead, outcome: "blocked", blockReason: g.reason });
    await taskUpdate("FAILED");
    await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.reply.blocked", target: `lead:${lead.id}`, tier: 2, outcome: "denied", metadata: { reason: g.reason } });
    return;
  }
  if (channel === "sms" && lead.customBody) {
    const idempotencyKey = `sms:${lead.externalKey}:approval`;
    const body = withSmsCompliance(lead.customBody, undefined);
    const won = await claimSmsSend(tenantId, idempotencyKey);
    if (!won) {
      await put(tx, tenantId, "system:speed-to-lead", row.scopeRef, { ...lead, outcome: "sent", firstResponseAt: lead.firstResponseAt ?? now.toISOString() });
      await taskUpdate("COMPLETED");
      return;
    }
    try {
      await sendSmsGuarded(tx, tenantId, lead.smsFrom, { to: lead.phone, body, idempotencyKey, purpose: lead.source === "sms" || lead.source === "missed_call" ? "customer_requested" : "sales_followup" }, smsCompliance(lead, lead.templateId ?? "custom", now, false));
    } catch (e) {
      if (!keepsClaim(e)) await releaseSmsSend(tenantId, idempotencyKey);
      const blockReason = sendBlockReason(e);
      if (!blockReason) throw e;
      await put(tx, tenantId, "system:speed-to-lead", row.scopeRef, { ...lead, outcome: "blocked", blockReason });
      await taskUpdate("FAILED");
      await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.reply.blocked", target: `lead:${lead.id}`, tier: 2, outcome: "denied", metadata: { reason: blockReason, atSendBoundary: true } });
      return;
    }
  } else if (channel === "email") {
    // SEC-06: approval fulfillment used to record email leads "sent" with no
    // dispatch. Send for real, or record blocked with the reason.
    if (!lead.customBody || !lead.email) {
      await put(tx, tenantId, "system:speed-to-lead", row.scopeRef, { ...lead, outcome: "blocked", blockReason: "no_email_body" });
      await taskUpdate("FAILED");
      await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.reply.blocked", target: `lead:${lead.id}`, tier: 2, outcome: "denied", metadata: { reason: "no_email_body", channel } });
      return;
    }
    try {
      const sentMail = await sendSpeedEmail(tx, tenantId, lead, lead.customBody, undefined, `speed:${lead.externalKey}:approval:email`);
      await put(tx, tenantId, "system:speed-to-lead", row.scopeRef, { ...lead, outcome: "sent", firstResponseAt: now.toISOString(), mock: sentMail.mock });
      await taskUpdate("COMPLETED");
      await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.reply.send", target: `lead:${lead.id}`, tier: 2, outcome: "success", metadata: { channel, mock: sentMail.mock, approved: true } });
      return;
    } catch (e) {
      const blockReason =
        e instanceof MailBlocked ? e.reason : e instanceof AppError && e.message === "no_postal_address" ? "no_postal_address" : null;
      if (!blockReason) throw e;
      await put(tx, tenantId, "system:speed-to-lead", row.scopeRef, { ...lead, outcome: "blocked", blockReason });
      await taskUpdate("FAILED");
      await recordAudit(tx, { tenantId, actorType: "system", actorId: "speed-to-lead", action: "speed.reply.blocked", target: `lead:${lead.id}`, tier: 2, outcome: "denied", metadata: { reason: blockReason, channel, atSendBoundary: true } });
      return;
    }
  }
  await put(tx, tenantId, "system:speed-to-lead", row.scopeRef, { ...lead, outcome: "sent", firstResponseAt: now.toISOString() });
  await taskUpdate("COMPLETED");
}

export async function closeSpeedApproval(tx: Tx, tenantId: string, leadId: string): Promise<void> {
  const rows = await allScoped(tx, "speed:lead:");
  const row = rows.find((r) => parse<LeadRecord>(r.content)?.id === leadId);
  const lead = row ? parse<LeadRecord>(row.content) : null;
  if (!row || !lead?.approvalId) return;
  const [ap] = await tx.select({ taskId: approvalRequests.taskId }).from(approvalRequests).where(eq(approvalRequests.id, lead.approvalId));
  if (ap) await tx.update(tasks).set({ state: "FAILED", updatedAt: new Date() }).where(eq(tasks.id, ap.taskId));
  await put(tx, tenantId, "system:speed-to-lead", row.scopeRef, { ...lead, outcome: "blocked", blockReason: "declined" });
}

/* ------------------------------------------------------------------ */
/* Missed-call answering + inbound SMS (Twilio webhook entry points)   */
/* ------------------------------------------------------------------ */

/** A second text-back inside this window would be a loop, not a service. */
export const TEXTBACK_WINDOW_MS = 24 * 3_600_000;

/** STOP from the provider webhook: hard-block the number. System actor — the caller authenticated via the provider signature, not a login. */
/**
 * A STOP cancels every eligible QUEUED text to that number (awaiting-approval leads on the SMS channel).
 * Same transaction as the STOP record: either both commit or neither does.
 */
export async function cancelQueuedForPhone(tx: Tx, tenantId: string, phone: string): Promise<number> {
  const rows = await allScoped(tx, "speed:lead:");
  let n = 0;
  for (const row of rows) {
    const lead = parse<LeadRecord>(row.content);
    if (!lead || lead.outcome !== "queued" || (lead.email && lead.email.length) || normalizePhone(lead.phone) !== phone) continue;
    await put(tx, tenantId, "system:speed-to-lead", row.scopeRef, { ...lead, outcome: "blocked", blockReason: "stop" });
    if (lead.approvalId) {
      const [ap] = await tx.select({ taskId: approvalRequests.taskId }).from(approvalRequests).where(eq(approvalRequests.id, lead.approvalId));
      if (ap) await tx.update(tasks).set({ state: "FAILED", updatedAt: new Date() }).where(eq(tasks.id, ap.taskId));
    }
    await recordAudit(tx, { tenantId, actorType: "system", actorId: "twilio", action: "speed.queued.cancelled_by_stop", target: `lead:${lead.id}`, tier: 1, outcome: "denied", metadata: { reason: "stop" } });
    n++;
  }
  return n;
}

export async function systemRecordSmsStop(tx: Tx, tenantId: string, phoneRaw: string, now = new Date()): Promise<void> {
  const phone = normalizePhone(phoneRaw);
  if (!phone) return;
  await lockRecipient(tx, tenantId, "phone", phoneLockKey(phone) ?? phone);
  await put(tx, tenantId, "system:twilio", `speed:stop:${phone}`, { at: now.toISOString() });
  await appendHistory(tx, tenantId, "system:twilio", "stop", phone, now, { via: "twilio_webhook" });
  await cancelQueuedForPhone(tx, tenantId, phone);
  await recordAudit(tx, { tenantId, actorType: "system", actorId: "twilio", action: "speed.sms.stop", target: `sms:${phone.slice(-4)}`, tier: 1, outcome: "success", metadata: { last4: phone.slice(-4), via: "twilio_webhook" } });
}

/** START clears the block and records express consent: they texted START to the business line. */
export async function systemRecordSmsStart(tx: Tx, tenantId: string, phoneRaw: string, now = new Date()): Promise<void> {
  const phone = normalizePhone(phoneRaw);
  if (!phone) return;
  await lockRecipient(tx, tenantId, "phone", phoneLockKey(phone) ?? phone);
  // The STOP record is KEPT (history). A START lifts it only because this record is newer; see legacyPhoneSuppressed.
  await put(tx, tenantId, "system:twilio", `${START_SCOPE_PREFIX}${phone}`, { at: now.toISOString(), evidence: "Texted START to the business line" });
  await appendHistory(tx, tenantId, "system:twilio", "start", phone, now, { via: "twilio_webhook" });
  await put(tx, tenantId, "system:twilio", `speed:consent:${phone}`, { at: now.toISOString(), evidence: "Texted START to the business line" });
  await recordAudit(tx, { tenantId, actorType: "system", actorId: "twilio", action: "speed.sms.start", target: `sms:${phone.slice(-4)}`, tier: 1, outcome: "success", metadata: { last4: phone.slice(-4), via: "twilio_webhook" } });
}

/** The lead stored under this exact external key, if any (webhook idempotency). */
export async function findLeadByExternalKey(tx: Tx, key: string): Promise<LeadRecord | null> {
  const row = (await allScoped(tx, scopeLead(key.slice(0, 80))))[0];
  return row ? parse<LeadRecord>(row.content) : null;
}

/** True when this phone got a text from us inside the window — stops text-back loops. */
export async function findRecentSentToPhone(tx: Tx, phone: string, withinMs: number, now = new Date()): Promise<boolean> {
  const cutoff = now.getTime() - withinMs;
  const rows = await allScoped(tx, "speed:lead:");
  return rows.some((r) => {
    const l = parse<LeadRecord>(r.content);
    return !!l && l.phone === phone && l.outcome === "sent" && !!l.firstResponseAt && Date.parse(l.firstResponseAt) >= cutoff;
  });
}

async function createInboxTask(tx: Tx, tenantId: string, t: { title: string; intent: string; input: Record<string, unknown> }): Promise<string> {
  const agentId = await ensureAgent(tx, tenantId);
  const taskId = randomUUID();
  await tx.insert(tasks).values({
    id: taskId,
    tenantId,
    requestedBy: "system:twilio",
    assignedAgentId: agentId,
    intent: t.intent.slice(0, 200),
    title: t.title.slice(0, 200),
    state: "REQUESTED",
    input: t.input,
  });
  return taskId;
}

export interface MissedCallInput {
  /** Provider call ID — the idempotency key, so webhook retries are safe. */
  callSid: string;
  /** The caller. */
  from: string;
  /** The business line they called; the text-back comes from this number. */
  to: string;
  businessName?: string;
  timezone?: string;
  recordingUrl?: string;
  recordingDurationSec?: number;
  now?: Date;
}

export interface MissedCallResult {
  lead: LeadRecord;
  voicemailTaskId?: string;
}

/**
 * A call the business did not answer. Files the lead (idempotent by call ID),
 * sends ONE text-back through the pre-approved first-reply template when the
 * gates pass, attaches any voicemail and opens a follow-up task for a person.
 * The text-back is inbound-initiated: they called first. A second call from
 * the same number inside TEXTBACK_WINDOW_MS is recorded but not texted again.
 */
export async function missedCallReceived(tx: Tx, tenantId: string, input: MissedCallInput): Promise<MissedCallResult> {
  const now = input.now ?? new Date();
  const phone = normalizePhone(input.from);
  const recent = phone ? await findRecentSentToPhone(tx, phone, TEXTBACK_WINDOW_MS, now) : false;
  const lead = await ingestLeadCore(tx, tenantId, "system:twilio", {
    source: "missed_call",
    externalKey: `twilio:call:${input.callSid.slice(0, 60)}`,
    phone: phone ?? "",
    timezone: input.timezone,
    purpose: "first_response",
    businessName: input.businessName,
    smsFrom: normalizePhone(input.to) ?? undefined,
    inboundInitiated: true,
    suppressSend: recent ? "recent_textback" : undefined,
    now,
  });
  let out = lead;
  let voicemailTaskId: string | undefined;
  const url = input.recordingUrl?.trim();
  if (url && !lead.recordingUrl) {
    out = { ...lead, recordingUrl: url.slice(0, 300) };
    await put(tx, tenantId, "system:twilio", scopeLead(lead.externalKey), out);
    voicemailTaskId = await createInboxTask(tx, tenantId, {
      title: `Missed call — voicemail from ${phone ? `•••${phone.slice(-4)}` : "unknown caller"}`,
      intent: "Listen to the voicemail and call the customer back",
      input: { leadId: lead.id, recordingUrl: out.recordingUrl, phone: phone ?? "", durationSec: input.recordingDurationSec ?? null },
    });
  }
  await recordAudit(tx, {
    tenantId,
    actorType: "system",
    actorId: "twilio",
    action: "voice.missed_call",
    target: `lead:${out.id}`,
    tier: 1,
    outcome: "success",
    metadata: { textback: out.outcome, voicemail: !!url, last4: phone?.slice(-4) ?? null },
  });
  return { lead: out, voicemailTaskId };
}

export interface InboundSmsInput {
  /** Provider message ID — the idempotency key. */
  messageSid: string;
  from: string;
  /** The business line they texted; any reply comes from this number. */
  to: string;
  body: string;
  businessName?: string;
  timezone?: string;
  now?: Date;
}

export interface InboundSmsResult {
  action: "stopped" | "started" | "received" | "help";
  lead?: LeadRecord;
  taskId?: string;
}

/**
 * A text sent to the business line. STOP/START update the consent ledger and
 * are never replied to by us (Twilio sends its own confirmation). Anything
 * else is filed as a lead — idempotent by message ID — and surfaces as a task
 * so a person takes over the thread; the pre-approved first reply fires at
 * most once per phone per TEXTBACK_WINDOW_MS.
 */
export async function inboundSmsReceived(tx: Tx, tenantId: string, input: InboundSmsInput): Promise<InboundSmsResult> {
  const now = input.now ?? new Date();
  const phone = normalizePhone(input.from);
  if (!phone) {
    await recordAudit(tx, { tenantId, actorType: "system", actorId: "twilio", action: "sms.inbound.rejected", target: `sms:unknown`, tier: 1, outcome: "denied", metadata: { reason: "unparseable_from" } });
    return { action: "received" };
  }
  if (isStopKeyword(input.body)) {
    await systemRecordSmsStop(tx, tenantId, phone, now);
    await stopSequencesForContact(tx, tenantId, phone, "optout", now);
    return { action: "stopped" };
  }
  if (isStartKeyword(input.body)) {
    await systemRecordSmsStart(tx, tenantId, phone, now);
    return { action: "started" };
  }
  if (isHelpKeyword(input.body)) {
    const idempotencyKey = `sms:help:${input.messageSid.slice(0, 40)}`;
    const helpBody = withSmsCompliance(
      `${input.businessName?.trim() || "This business"}: Help. We text about the request you sent us. Msg and data rates may apply.`,
      input.businessName,
    );
    const won = await claimSmsSend(tenantId, idempotencyKey);
    let outcome: "sent" | "blocked" = "sent";
    if (won) {
      try {
        await sendSmsGuarded(tx, tenantId, normalizePhone(input.to) ?? undefined, { to: phone, body: helpBody, idempotencyKey, purpose: "customer_requested" }, {
          templateId: "sms_help",
          senderId: normalizePhone(input.to) ?? "workspace-line",
          timezone: input.timezone || "America/New_York",
          basis: "inbound_customer",
          recordedAt: now.toISOString(),
          now,
        });
      } catch (e) {
        if (!keepsClaim(e)) await releaseSmsSend(tenantId, idempotencyKey);
        if (!sendBlockReason(e)) throw e;
        outcome = "blocked";
      }
    }
    await recordAudit(tx, { tenantId, actorType: "system", actorId: "twilio", action: "sms.help", target: `sms:${phone.slice(-4)}`, tier: 1, outcome: outcome === "sent" ? "success" : "denied", metadata: { last4: phone.slice(-4), help: outcome } });
    return { action: "help" };
  }
  const key = `twilio:sms:${input.messageSid.slice(0, 60)}`;
  // A webhook retry of a message we already filed must not open a second task.
  const prior = await findLeadByExternalKey(tx, key);
  if (prior) return { action: "received", lead: prior };
  const recent = await findRecentSentToPhone(tx, phone, TEXTBACK_WINDOW_MS, now);
  const lead = await ingestLeadCore(tx, tenantId, "system:twilio", {
    source: "sms",
    externalKey: key,
    phone,
    timezone: input.timezone,
    purpose: "first_response",
    businessName: input.businessName,
    smsFrom: normalizePhone(input.to) ?? undefined,
    inboundInitiated: true,
    suppressSend: recent ? "recent_textback" : undefined,
    now,
  });
  const taskId = await createInboxTask(tx, tenantId, {
    title: `Text from •••${phone.slice(-4)}`,
    intent: "Read the customer's text and reply in the thread",
    input: { leadId: lead.id, phone, body: input.body.slice(0, 500) },
  });
  // They replied — a person is in the thread now, so any chase stops.
  await stopSequencesForContact(tx, tenantId, phone, "reply", now);
  return { action: "received", lead, taskId };
}
