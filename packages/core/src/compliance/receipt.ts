import { SuppressedRecipient, checkSuppression, legacyPhoneSuppressed } from "./suppression-gate";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { memoryRecords, suppressionList, withTenantOutOfBand, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { listOrgMemory, putOrgMemory } from "../batch2/memory";
import { AppError } from "../errors";
import { logger } from "../logger";
import { FLAGS, flagOn } from "../flags";
import { ANY_ROLE, inOrg, MANAGERS, requireRole } from "../org/access";
import { getElitePack } from "../industries/elite";
import { readPostalAddress } from "../mail/commercial";
import { smsWindowOpen } from "../speed/hours";
import { normalizePhone } from "../speed/sms";

/**
 * One receipt for an outbound text, email, or call attempt.
 * Consent source and time, quiet-hours result, opt-out, template, and sender
 * are stored. SMS and calls outside 08:00–21:00 local time are blocked.
 * Email records quiet hours as not applicable (the existing texting window
 * does not cover email). Missing consent or an opt-out blocks every channel.
 * Flag off: no receipt is stored, but suppression and quiet hours still block.
 *
 * There is no live dialer. An allowed call is recorded as not placed.
 */

export type OutboundChannel = "sms" | "email" | "call";
export type QuietResult = "open" | "closed" | "not_applicable";
export type BlockReason =
  | "no_consent"
  | "quiet_hours"
  | "opted_out"
  | "compliance_context_required"
  | "sms_notice"
  | "postal_address"
  | "unsubscribe"
  | "license";

export interface ConsentFact {
  source: string;
  recordedAt: string;
}

export interface OutboundIntent {
  channel: OutboundChannel;
  recipient: string;
  templateId: string;
  senderId: string;
  timezone: string;
  /**
   * inbound_customer and inbound_email are for a person who just contacted
   * the business. customer_on_job is the email on a job they asked for.
   * Anything else must already be stored (speed:consent for a phone).
   */
  basis?: "inbound_customer" | "inbound_email" | "customer_on_job" | "stored";
  recordedAt?: string;
  now?: Date;
  /** Body that will actually be sent. SMS must name STOP and HELP. Commercial email must contain an unsubscribe link. */
  body?: string;
  /** Recipient's zone. Blank or unknown fails closed for texts and calls. The shop's zone is not a substitute. */
  packId?: string | null;
  jurisdiction?: string | null;
  businessFields?: Record<string, string>;
}

export interface Receipt {
  v: 1;
  id: string;
  channel: OutboundChannel;
  consentSource: string | null;
  consentAt: string | null;
  quiet: QuietResult;
  optedOut: boolean;
  templateId: string;
  senderId: string;
  outcome: "allowed" | "blocked";
  reason: BlockReason | "no_voice_provider" | null;
  placed: boolean;
  at: string;
  to: string;
}

export class ComplianceBlocked extends Error {
  constructor(readonly reason: BlockReason) {
    super(reason);
    this.name = "ComplianceBlocked";
  }
}

const scope = (id: string) => `cmp:${id}`;

/**
 * Postgres lock_not_available. When an out-of-band blocked-receipt write waits
 * on a lock the calling transaction itself holds, this is what breaks the wait.
 */
const LOCK_TIMEOUT_CODE = "55P03";
/** Long enough for ordinary lock contention, short enough to trip a self-deadlock fast. */
const OUT_OF_BAND_LOCK_TIMEOUT_MS = 1200;

/** Drizzle wraps driver errors, so the pg code can sit on the error or its cause. */
function isLockTimeout(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === LOCK_TIMEOUT_CODE || e?.cause?.code === LOCK_TIMEOUT_CODE;
}

function quietFor(channel: OutboundChannel, now: Date, timeZone: string): QuietResult {
  if (channel === "email") return "not_applicable";
  if (!timeZone.trim() || !smsWindowOpen(now, timeZone)) return "closed";
  return "open";
}

/** Adds the STOP and HELP lines the SMS gate requires. */
export function withStopAndHelp(body: string): string {
  let out = body.trim();
  if (!/\bstop\b/i.test(out)) out = `${out} Reply STOP to opt out.`;
  if (!/\bhelp\b/i.test(out)) out = `${out} Reply HELP for help.`;
  return out.slice(0, 1500);
}

/** A pack field such as USDOT is required only when that pack says so for this jurisdiction. */
export function packLicenseOk(packId: string | null | undefined, jurisdiction: string | null | undefined, fields: Record<string, string>): { ok: boolean; missing: string | null } {
  if (!packId) return { ok: true, missing: null };
  const pack = getElitePack(packId);
  if (!pack) return { ok: true, missing: null };
  for (const field of pack.compliance.requiredBusinessFields) {
    if (field.jurisdiction !== "all" && field.jurisdiction !== jurisdiction) continue;
    if (!fields[field.id]?.trim()) return { ok: false, missing: field.id };
  }
  return { ok: true, missing: null };
}

async function phoneOptedOut(tx: Tx, tenantId: string, recipient: string): Promise<boolean> {
  return legacyPhoneSuppressed(tx, tenantId, recipient);
}

async function emailOptedOut(tx: Tx, recipient: string): Promise<boolean> {
  const email = recipient.trim().toLowerCase();
  if (!email.includes("@")) return true;
  const [row] = await tx
    .select({ v: suppressionList.value })
    .from(suppressionList)
    .where(and(eq(suppressionList.channel, "email"), eq(suppressionList.value, email)))
    .limit(1);
  return !!row;
}

async function storedPhoneConsent(tx: Tx, recipient: string): Promise<ConsentFact | null> {
  const phone = normalizePhone(recipient);
  if (!phone) return null;
  const [row] = await tx
    .select({ content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, `speed:consent:${phone}`)))
    .limit(1);
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.content) as { at?: string };
    if (!parsed.at) return null;
    return { source: "recorded_sms_consent", recordedAt: parsed.at };
  } catch {
    return null;
  }
}

function hintedConsent(intent: OutboundIntent): ConsentFact | null {
  if (!intent.recordedAt || !intent.basis || intent.basis === "stored") return null;
  if (intent.channel === "sms" || intent.channel === "call") {
    if (intent.basis !== "inbound_customer") return null;
  } else if (intent.basis !== "inbound_email" && intent.basis !== "customer_on_job") {
    return null;
  }
  return { source: intent.basis, recordedAt: intent.recordedAt };
}

export async function authorizeOutbound(
  tx: Tx,
  tenantId: string,
  actorId: string,
  intent: OutboundIntent,
): Promise<{ enforced: boolean; allowed: boolean; reason: BlockReason | null; receipt: Receipt | null }> {
  // MANDATORY, flag-independent: authoritative suppression (SMS and voice share one phone key; email its own).
  // Everything below this block is OPTIONAL compliance receipts, consent hints and quiet hours.
  try {
    await checkSuppression(tx, tenantId, intent.channel === "email" ? "email" : "sms", intent.recipient);
  } catch (e) {
    if (e instanceof SuppressedRecipient) return { enforced: true, allowed: false, reason: e.reason === "opted_out" ? "opted_out" : "no_consent", receipt: null };
    throw e;
  }
  // Quiet hours are mandatory like suppression (audit SEC-05): the flag
  // controls receipts/consent-hint bookkeeping, not whether a text may go
  // out at 3am. Email has no quiet window.
  if (!flagOn(FLAGS.complianceReceipt)) {
    if (intent.channel !== "email" && quietFor(intent.channel, intent.now ?? new Date(), intent.timezone ?? "") === "closed") {
      return { enforced: true, allowed: false, reason: "quiet_hours", receipt: null };
    }
    return { enforced: false, allowed: true, reason: null, receipt: null };
  }
  const now = intent.now ?? new Date();
  const optedOut = intent.channel === "email" ? await emailOptedOut(tx, intent.recipient) : await phoneOptedOut(tx, tenantId, intent.recipient);
  const stored = intent.channel === "email" ? null : await storedPhoneConsent(tx, intent.recipient);
  const consent = stored ?? hintedConsent(intent);
  const quiet = quietFor(intent.channel, now, intent.timezone ?? "");
  let reason: BlockReason | null = null;
  if (optedOut) reason = "opted_out";
  else if (!consent) reason = "no_consent";
  else if (quiet === "closed") reason = "quiet_hours";
  else if (intent.channel === "sms" && !(/\bstop\b/i.test(intent.body ?? "") && /\bhelp\b/i.test(intent.body ?? ""))) reason = "sms_notice";
  else if (intent.channel === "email") {
    const postal = await readPostalAddress(tx);
    const license = packLicenseOk(intent.packId, intent.jurisdiction, intent.businessFields ?? {});
    if (!postal?.trim()) reason = "postal_address";
    else if (!/unsubscribe/i.test(intent.body ?? "")) reason = "unsubscribe";
    else if (!license.ok) reason = "license";
  }
  const receipt: Receipt = {
    v: 1,
    id: randomUUID(),
    channel: intent.channel,
    consentSource: consent?.source ?? null,
    consentAt: consent?.recordedAt ?? null,
    quiet,
    optedOut,
    templateId: intent.templateId.slice(0, 80),
    senderId: intent.senderId.slice(0, 80),
    outcome: reason ? "blocked" : "allowed",
    reason,
    placed: false,
    at: now.toISOString(),
    to: intent.recipient.slice(0, 200),
  };
  const write = async (store: Tx) => {
    await putOrgMemory(store, tenantId, actorId, scope(receipt.id), receipt, "user");
    await recordAudit(store, {
      tenantId,
      actorType: "system",
      actorId: "compliance",
      action: reason ? "compliance.outbound.blocked" : "compliance.outbound.allowed",
      target: `receipt:${receipt.id}`,
      tier: reason ? 2 : 0,
      outcome: reason ? "denied" : "success",
      metadata: { channel: intent.channel, reason, quiet, templateId: receipt.templateId, optedOut },
    });
  };
  // A blocked receipt is written in its own transaction so a later rollback of
  // the send still keeps it. One hazard: when the caller already holds this
  // tenant's audit advisory lock (a fulfillment running inside decideApproval),
  // the side writer's recordAudit can never acquire that lock while the caller
  // awaits the side writer — an async self-deadlock Postgres cannot detect. The
  // short lock timeout trips exactly that case, and the receipt is then written
  // in this transaction instead: advisory locks are re-entrant on one session,
  // and the receipt commits or rolls back together with the decision it records.
  if (reason) {
    try {
      await withTenantOutOfBand(tenantId, async (store) => {
        await store.raw.query("SELECT set_config('lock_timeout', $1, true)", [String(OUT_OF_BAND_LOCK_TIMEOUT_MS)]);
        await write(store);
      });
    } catch (err) {
      if (!isLockTimeout(err)) throw err;
      logger.warn({ tenantId, channel: intent.channel, reason }, "out-of-band receipt write lock-bound; writing in transaction");
      await write(tx);
    }
  } else await write(tx);
  logger.info({ tenantId, channel: intent.channel, outcome: receipt.outcome, reason }, "compliance receipt stored");
  return { enforced: true, allowed: !reason, reason, receipt };
}

/** Call attempt. Never dials. An allowed attempt is stored as not placed. */
export async function prepareCall(input: { actorUserId: string; orgId: string; to: string; templateId: string; timezone?: string; now?: Date }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "compliance.call.prepare");
    // Suppression is evaluated BEFORE the feature check and shares the SMS phone key: a text STOP also blocks a call
    // preparation to that number (conservative cross-channel policy; legal review required before production).
    try {
      await checkSuppression(tx, input.orgId, "sms", input.to);
    } catch (e) {
      if (e instanceof SuppressedRecipient) throw new AppError("CONFLICT", callBlockMessage(e.reason === "opted_out" ? "opted_out" : "no_consent"), { reason: e.reason, receiptId: null });
      throw e;
    }
    if (!flagOn(FLAGS.complianceReceipt)) throw new AppError("NOT_FOUND", "Compliance receipts are not enabled.");
    const decision = await authorizeOutbound(tx, input.orgId, input.actorUserId, {
      channel: "call",
      recipient: input.to,
      templateId: input.templateId || "call",
      senderId: input.actorUserId,
      timezone: input.timezone ?? "",
      basis: "stored",
      now: input.now,
    });
    if (!decision.allowed || !decision.receipt) {
      throw new AppError("CONFLICT", callBlockMessage(decision.reason), { reason: decision.reason, receiptId: decision.receipt?.id ?? null });
    }
    const receipt: Receipt = { ...decision.receipt, reason: "no_voice_provider", placed: false };
    await putOrgMemory(tx, input.orgId, input.actorUserId, scope(receipt.id), receipt, "user");
    return { placed: false as const, mock: true as const, provider: "none" as const, allowed: true as const, receiptId: receipt.id, reason: "no_voice_provider" as const };
  });
}

function callBlockMessage(reason: BlockReason | null): string {
  if (reason === "quiet_hours") return "That call is outside quiet hours (8:00 to 21:00 local). It was not placed.";
  if (reason === "opted_out") return "That number opted out. The call was not placed.";
  return "There's no recorded consent for that number. The call was not placed.";
}

export async function listReceipts(input: { actorUserId: string; orgId: string }): Promise<Receipt[]> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "compliance.receipt.read");
    if (!flagOn(FLAGS.complianceReceipt)) return [];
    const rows = await listOrgMemory<Receipt>(tx, input.orgId, "cmp:");
    return rows
      .map((r) => r.value)
      .filter((r) => r.v === 1)
      .sort((a, b) => (a.at < b.at ? 1 : -1));
  });
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export function receiptsToCsv(rows: Receipt[]): string {
  const header = ["at", "channel", "outcome", "reason", "consent_source", "consent_at", "quiet_hours", "opted_out", "template", "sender", "recipient", "placed"];
  const lines = [header.join(",")];
  for (const r of rows) {
    lines.push(
      [r.at, r.channel, r.outcome, r.reason ?? "", r.consentSource ?? "", r.consentAt ?? "", r.quiet, String(r.optedOut), r.templateId, r.senderId, r.to, String(r.placed)].map(csvCell).join(","),
    );
  }
  return lines.join("\n");
}

export async function exportReceipts(input: { actorUserId: string; orgId: string; format?: "csv" | "html" }) {
  const rows = await listReceipts(input);
  if (input.format === "html") {
    const body = rows
      .map(
        (r) =>
          `<tr><td>${escapeHtml(r.at)}</td><td>${escapeHtml(r.channel)}</td><td>${escapeHtml(r.outcome)}</td><td>${escapeHtml(r.reason ?? "")}</td><td>${escapeHtml(r.consentSource ?? "")}</td><td>${escapeHtml(r.consentAt ?? "")}</td><td>${escapeHtml(r.quiet)}</td><td>${r.optedOut ? "yes" : "no"}</td><td>${escapeHtml(r.templateId)}</td><td>${escapeHtml(r.senderId)}</td><td>${escapeHtml(r.to)}</td></tr>`,
      )
      .join("");
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Outbound receipts</title></head><body><h1>Outbound receipts</h1><p>Consent, quiet hours, opt-out, template, and sender for each attempt. Calls are not placed by this product.</p><table><thead><tr><th>When</th><th>Channel</th><th>Outcome</th><th>Reason</th><th>Consent</th><th>Consent time</th><th>Quiet hours</th><th>Opted out</th><th>Template</th><th>Sender</th><th>Recipient</th></tr></thead><tbody>${body}</tbody></table></body></html>`;
    return { format: "html" as const, body: html, count: rows.length };
  }
  return { format: "csv" as const, body: receiptsToCsv(rows), count: rows.length };
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Used by the SMS choke point. Receipts are flag-gated; quiet hours are
 * not (SEC-05). With a compliance context, a closed window blocks even
 * when the flag is off. No context (immediate customer-initiated replies
 * like HELP, review requests without a known zone) keeps prior behavior;
 * suppression and consent are still enforced at the gateway.
 */
export async function guardSms(
  tx: Tx,
  tenantId: string,
  msg: { to: string; body?: string },
  compliance: { templateId: string; senderId: string; timezone: string; basis?: OutboundIntent["basis"]; recordedAt?: string; now?: Date } | undefined,
): Promise<void> {
  if (!flagOn(FLAGS.complianceReceipt)) {
    if (compliance && quietFor("sms", compliance.now ?? new Date(), compliance.timezone ?? "") === "closed") {
      throw new ComplianceBlocked("quiet_hours");
    }
    return;
  }
  if (!compliance) throw new ComplianceBlocked("compliance_context_required");
  const decision = await authorizeOutbound(tx, tenantId, compliance.senderId, {
    channel: "sms",
    recipient: msg.to,
    body: msg.body,
    templateId: compliance.templateId,
    senderId: compliance.senderId,
    timezone: compliance.timezone,
    basis: compliance.basis,
    recordedAt: compliance.recordedAt,
    now: compliance.now,
  });
  if (!decision.allowed) throw new ComplianceBlocked(decision.reason ?? "no_consent");
}
