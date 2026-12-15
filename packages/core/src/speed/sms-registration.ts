import { and, eq, sql } from "drizzle-orm";
import { memoryRecords, type Tx } from "@wos/db";
import { consumeCapped, smsSegmentCount } from "../billing/usage-caps";
import { guardSms, withStopAndHelp } from "../compliance/receipt";
import type { CommPurpose, CommunicationAuthorization } from "../compliance/authorization";
import { dispatchCommunication } from "../compliance/gateway";
import { assertSmsNotSuppressed } from "../compliance/suppression-gate";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { FLAGS, flagOn } from "../flags";
import { MANAGERS, inOrg, requireRole } from "../org/access";
import { SmsNotConfigured, normalizePhone, smsPortForSend, twilioConfigFromEnv, type OutboundSms, type SmsSendResult } from "./sms";

export interface SmsComplianceContext {
  templateId: string;
  senderId: string;
  timezone: string;
  basis?: "inbound_customer" | "stored";
  recordedAt?: string;
  now?: Date;
}

/**
 * Carrier-registration enforcement for outbound SMS (A2P 10DLC / toll-free verification).
 *
 * FAIL CLOSED: a live text is sent only when the sending number has a recorded status of
 * "approved". Missing, pending, rejected, not-started, malformed or unreadable all block.
 * The labelled MOCK port is exempt because nothing leaves the building.
 *
 * Registration itself happens in Twilio/carrier processes. This code only refuses to send
 * until a human has recorded that it was approved. It cannot verify carrier state live.
 */

export type RegistrationStatus = "not_started" | "pending" | "approved" | "rejected";
export type RegistrationSource = "managed" | "owner_attested";

const MANAGED_SCOPE = "speed:managed-number";
const regScope = (phone: string) => `speed:smsreg:${phone}`;

export interface SendCheck { ok: boolean; reason?: string; source?: RegistrationSource }

const parse = (s: string): Record<string, unknown> | null => { try { const v = JSON.parse(s); return v && typeof v === "object" ? (v as Record<string, unknown>) : null; } catch { return null; } };
const STATUSES = new Set<string>(["not_started", "pending", "approved", "rejected"]);

/** Which number will a send use? The one the customer contacted, else the platform default. */
export function effectiveFromNumber(smsFrom?: string): string | null {
  const explicit = smsFrom ? normalizePhone(smsFrom) : null;
  if (explicit) return explicit;
  const dflt = twilioConfigFromEnv()?.fromNumber;
  return dflt ? normalizePhone(dflt) : null;
}

/**
 * May this tenant send a live SMS from `smsFrom` right now? Never throws: any failure to
 * decide is a block, with a reason an owner can act on.
 */
export async function smsRegistrationCheck(tx: Tx, tenantId: string, smsFrom?: string): Promise<SendCheck> {
  // The mock port sends nothing, so registration is irrelevant to it.
  // Unconfigured Twilio (outside explicit mock mode) blocks, never mocks.
  try {
    if (smsPortForSend(smsFrom).mock) return { ok: true };
  } catch (e) {
    if (e instanceof SmsNotConfigured) return { ok: false, reason: "sms_not_configured" };
    throw e;
  }
  try {
    const from = effectiveFromNumber(smsFrom);
    if (!from) return { ok: false, reason: "sms_registration_unverified" };
    const rows = await tx
      .select({ scopeRef: memoryRecords.scopeRef, content: memoryRecords.content })
      .from(memoryRecords)
      .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org")));
    // A managed number's own record is authoritative for that number.
    const managed = rows.find((r) => r.scopeRef === MANAGED_SCOPE);
    const m = managed ? parse(managed.content) : null;
    if (m && m.phone === from && m.status === "active") {
      const a2p = String(m.a2p ?? "");
      return a2p === "approved" ? { ok: true, source: "managed" } : { ok: false, reason: `sms_registration_${STATUSES.has(a2p) ? a2p : "unverified"}`, source: "managed" };
    }
    const att = rows.find((r) => r.scopeRef === regScope(from));
    const a = att ? parse(att.content) : null;
    if (!a || a.phone !== from || !STATUSES.has(String(a.status))) return { ok: false, reason: "sms_registration_unverified" };
    return a.status === "approved" ? { ok: true, source: "owner_attested" } : { ok: false, reason: `sms_registration_${String(a.status)}`, source: "owner_attested" };
  } catch {
    return { ok: false, reason: "sms_registration_unverified" };
  }
}

export class SmsRegistrationBlocked extends Error {
  constructor(readonly reason: string) { super(`SMS not sent: ${reason}`); }
}

/**
 * Carrier warmup for newly registered numbers (A2P 10DLC deliverability).
 *
 * A number the carriers first saw days ago that suddenly sends at full
 * volume gets flagged as spam — the number is burned before the business
 * ever builds a reputation. So a newly approved number ramps: a small daily
 * cap that rises over four weeks, enforced at the same choke point as
 * registration. The labelled MOCK port is exempt (nothing leaves the
 * building); plan usage caps still apply on top.
 *
 * Warmup start: the owner-attested approval date when the owner supplies
 * one (an established number they bring is already warm), otherwise the day
 * this number is first observed sending here — the conservative bound.
 */
export class SmsWarmupBlocked extends Error {
  constructor(readonly reason: string) { super(`SMS not sent: ${reason}`); }
}

/** Daily cap while a new number warms up: day 0–2 → 25, …, day 28+ → uncapped. */
export const SMS_WARMUP_SCHEDULE: readonly { throughDay: number; cap: number }[] = [
  { throughDay: 2, cap: 25 },
  { throughDay: 6, cap: 75 },
  { throughDay: 13, cap: 150 },
  { throughDay: 20, cap: 300 },
  { throughDay: 27, cap: 600 },
];
export const SMS_WARMUP_DAYS = 28;

export function warmupCapForDay(dayIndex: number): number | null {
  for (const band of SMS_WARMUP_SCHEDULE) if (dayIndex <= band.throughDay) return band.cap;
  return null;
}

const warmScope = (phone: string) => `speed:smswarm:${phone}`;
const warmCountScope = (phone: string, day: string) => `speed:smswarm:count:${phone}:${day}`;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Enforce the warmup ramp for a live send from `from`. Throws
 * SmsWarmupBlocked when today's allowance is spent. Counts the attempt
 * before the send — an undercount (rolled-back tx) is the unsafe direction.
 */
export async function warmupGate(tx: Tx, tenantId: string, from: string, now: Date): Promise<void> {
  // An owner attestation can carry the real carrier-approval date; an old,
  // established number is then already warm.
  let since: Date | null = null;
  const att = await tx
    .select({ content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, regScope(from))))
    .limit(1);
  const approvedAt = att[0] ? parse(att[0].content)?.approvedAt : null;
  if (typeof approvedAt === "string" && !Number.isNaN(Date.parse(approvedAt))) since = new Date(approvedAt);

  if (!since) {
    // First observed approved send starts the clock. Persist it so tomorrow
    // remembers; if this tx rolls back, the next send simply re-observes.
    const rows = await tx
      .select({ content: memoryRecords.content })
      .from(memoryRecords)
      .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, warmScope(from))))
      .limit(1);
    const recorded = rows[0] ? parse(rows[0].content)?.since : null;
    if (typeof recorded === "string" && !Number.isNaN(Date.parse(recorded))) {
      since = new Date(recorded);
    } else {
      since = now;
      await tx.delete(memoryRecords).where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, warmScope(from))));
      await tx.insert(memoryRecords).values({
        tenantId,
        layer: "org",
        scopeRef: warmScope(from),
        content: JSON.stringify({ phone: from, since: since.toISOString() }),
        trust: "verified",
        createdByUser: "system:sms-warmup",
      });
    }
  }

  const dayIndex = Math.max(0, Math.floor((now.getTime() - since.getTime()) / DAY_MS));
  const cap = warmupCapForDay(dayIndex);
  if (cap === null) return; // fully warm

  // Serialize the read-check-write so concurrent sends can't overshoot a day's cap.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`smswarm:${tenantId}:${from}`}, 0))`);
  const day = now.toISOString().slice(0, 10);
  const rows = await tx
    .select({ content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, warmCountScope(from, day))))
    .limit(1);
  const used = rows[0] ? Number(parse(rows[0].content)?.n ?? 0) : 0;
  if (used >= cap) throw new SmsWarmupBlocked("sms_warmup_daily_cap");
  await tx.delete(memoryRecords).where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, warmCountScope(from, day))));
  await tx.insert(memoryRecords).values({
    tenantId,
    layer: "org",
    scopeRef: warmCountScope(from, day),
    content: JSON.stringify({ phone: from, day, n: used + 1 }),
    trust: "verified",
    createdByUser: "system:sms-warmup",
  });
}

/** Days of warmup left for a live number (0 when fully warm). For status surfaces. */
export async function warmupStatus(tx: Tx, tenantId: string, smsFrom: string, now = new Date()): Promise<{ warming: boolean; dayIndex: number; capToday: number | null }> {
  const from = normalizePhone(smsFrom);
  if (!from) return { warming: false, dayIndex: 0, capToday: null };
  const rows = await tx
    .select({ scopeRef: memoryRecords.scopeRef, content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org")));
  const att = rows.find((r) => r.scopeRef === regScope(from));
  const approvedAt = att ? parse(att.content)?.approvedAt : null;
  const warm = rows.find((r) => r.scopeRef === warmScope(from));
  const observed = warm ? parse(warm.content)?.since : null;
  const sinceRaw = typeof approvedAt === "string" ? approvedAt : typeof observed === "string" ? observed : null;
  const since = sinceRaw && !Number.isNaN(Date.parse(sinceRaw)) ? new Date(sinceRaw) : now;
  const dayIndex = Math.max(0, Math.floor((now.getTime() - since.getTime()) / DAY_MS));
  const capToday = warmupCapForDay(dayIndex);
  return { warming: capToday !== null, dayIndex, capToday };
}


/**
 * The ONLY place that may call the SMS port. Re-checks registration immediately before the
 * send (so retries, approvals and scheduled sends cannot skip it) and throws if blocked.
 * A test fails if any other file calls smsPortForSend(...).send.
 */
export type SmsGuardedMessage = Omit<OutboundSms, "tenantId"> & { purpose: CommPurpose; authorization?: CommunicationAuthorization };

export async function sendSmsGuarded(
  tx: Tx,
  tenantId: string,
  smsFrom: string | undefined,
  msgIn: SmsGuardedMessage,
  compliance?: SmsComplianceContext,
): Promise<SmsSendResult> {
  const { purpose, authorization, ...msg } = msgIn;
  // Mandatory and flag-independent: runs before anything optional (so a blocked send consumes no quota), and takes
  // the per-recipient lock. dispatchCommunication below re-checks it at the actual dispatch boundary.
  await assertSmsNotSuppressed(tx, tenantId, msg.to);
  const check = await smsRegistrationCheck(tx, tenantId, smsFrom);
  if (!check.ok) throw new SmsRegistrationBlocked(check.reason ?? "sms_registration_unverified");
  // Live sends only (a source means a real number passed registration): a new
  // number ramps its daily volume before carriers will trust it.
  if (check.source) {
    const from = effectiveFromNumber(smsFrom);
    if (from) await warmupGate(tx, tenantId, from, compliance?.now ?? new Date());
  }
  // STOP/HELP footer is mandatory, not a receipts-flag extra (SEC-05).
  const body = withStopAndHelp(msg.body);
  await guardSms(tx, tenantId, { to: msg.to, body }, compliance);
  if (flagOn(FLAGS.usageCaps)) await consumeCapped(tx, tenantId, "sms", smsSegmentCount(body), compliance?.senderId ?? "sms");
  return dispatchCommunication({
    tx, tenantId, channel: "sms", purpose, recipient: msg.to, message: { to: msg.to, body: msgIn.body }, idempotencyKey: msg.idempotencyKey, authorization,
    send: (to) => smsPortForSend(smsFrom).send({ ...msg, to, body, tenantId }),
  });
}

/**
 * Owner records that a number they brought themselves was registered or verified with the
 * carrier. An attestation is the owner's statement, not proof, and is audited as such.
 * Managed numbers are recorded through the managed-number flow instead.
 *
 * `approvedAt` (optional) is when the carrier approved the number; it sets the warmup
 * clock, so an established number isn't re-ramped. Future dates are rejected.
 */
export async function attestSmsRegistration(input: { actorUserId: string; orgId: string; phone: string; status: RegistrationStatus; approvedAt?: string }): Promise<{ phone: string; status: RegistrationStatus }> {
  const phone = normalizePhone(input.phone);
  if (!phone) throw new AppError("VALIDATION", "Enter the full phone number the texts are sent from.");
  if (!STATUSES.has(input.status)) throw new AppError("VALIDATION", "Unknown registration status.");
  let approvedAt: string | null = null;
  if (input.approvedAt !== undefined) {
    const d = new Date(input.approvedAt);
    if (Number.isNaN(d.getTime())) throw new AppError("VALIDATION", "approvedAt should be a date like 2026-01-15.");
    if (d.getTime() > Date.now()) throw new AppError("VALIDATION", "The approval date can't be in the future.");
    approvedAt = d.toISOString();
  }
  await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "speed.sms_registration.attest");
    const content = JSON.stringify({ phone, status: input.status, source: "owner_attested", at: new Date().toISOString(), by: input.actorUserId, ...(approvedAt ? { approvedAt } : {}) });
    await tx.delete(memoryRecords).where(and(eq(memoryRecords.tenantId, input.orgId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, regScope(phone))));
    await tx.insert(memoryRecords).values({ tenantId: input.orgId, layer: "org", scopeRef: regScope(phone), content, trust: "user", createdByUser: input.actorUserId });
    await recordAudit(tx, {
      tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "speed.sms_registration.attest",
      target: `sms:${phone.slice(-4)}`, tier: 3, outcome: "success", metadata: { status: input.status, source: "owner_attested", ...(approvedAt ? { approvedAt } : {}) },
    });
  });
  return { phone, status: input.status };
}
