import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { memoryRecords, organizations, withTenantOutOfBand, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { readPostalAddress } from "../mail/commercial";
import { checkEmailAllowed } from "../scout/consent";
import { smsWindowOpen } from "../speed/hours";
import { normalizePhone } from "../speed/sms";
import { isBatch2On } from "./flags";
import { appendJson } from "./store";

/** Bump when the wording of a gated template changes. Stored on every receipt. */
export const TEMPLATE_VERSION = "2026-12-01";

export interface ReceiptCheck {
  id: string;
  ok: boolean;
}

function sha(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function hasScope(tx: Tx, scope: string): Promise<boolean> {
  const [row] = await tx.select({ id: memoryRecords.id }).from(memoryRecords).where(and(eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, scope))).limit(1);
  return !!row;
}

async function putReceipt(tx: Tx, tenantId: string, receipt: Record<string, unknown>): Promise<string> {
  const id = randomUUID();
  await appendJson(tx, tenantId, `batch2:receipt:${id}`, { v: 1, id, ...receipt }, "system:compliance");
  return id;
}

async function putBlocked(tenantId: string, receipt: Record<string, unknown>): Promise<void> {
  await withTenantOutOfBand(tenantId, (tx) => putReceipt(tx, tenantId, receipt));
}

/**
 * SMS gate. Flag off: no receipt, send proceeds (existing gates still apply).
 * Flag on: consent, STOP, quiet hours, and HELP/STOP wording. A help reply to
 * an inbound HELP is allowed and still receipted. A failure is receipted
 * outside the caller's transaction, then thrown, so the receipt survives the rollback.
 */
export async function gateSmsSend(tx: Tx, input: {
  tenantId: string;
  to: string;
  body: string;
  purpose?: "outreach" | "help";
  approvedBy?: string | null;
  timezone?: string;
  now?: Date;
}): Promise<{ enforced: boolean; receiptId?: string }> {
  if (!(await isBatch2On(tx, "compliance_receipts"))) return { enforced: false };
  const phone = normalizePhone(input.to);
  const now = input.now ?? new Date();
  const [org] = await tx.select({ timezone: organizations.timezone }).from(organizations).where(eq(organizations.id, input.tenantId));
  const zone = input.timezone || org?.timezone || "America/New_York";
  const checks: ReceiptCheck[] = [];
  if (!phone) checks.push({ id: "phone", ok: false });
  else if (input.purpose === "help") {
    checks.push({ id: "help_reply", ok: true }, { id: "stop_word", ok: /\bstop\b/i.test(input.body) });
  } else {
    checks.push({ id: "consent", ok: await hasScope(tx, `speed:consent:${phone}`) });
    checks.push({ id: "stop", ok: !(await hasScope(tx, `speed:stop:${phone}`)) });
    checks.push({ id: "quiet_hours", ok: smsWindowOpen(now, zone) });
    checks.push({ id: "stop_word", ok: /\bstop\b/i.test(input.body) });
    checks.push({ id: "help_word", ok: /\bhelp\b/i.test(input.body) });
  }
  const ok = checks.every((c) => c.ok);
  const receipt = {
    channel: "sms",
    outcome: ok ? "allowed" : "blocked",
    checks,
    templateVersion: TEMPLATE_VERSION,
    approvedBy: input.approvedBy ?? null,
    recipientHash: sha(phone ?? input.to),
    at: now.toISOString(),
  };
  if (!ok) {
    await putBlocked(input.tenantId, receipt);
    const failed = checks.filter((c) => !c.ok).map((c) => c.id).join(", ");
    throw new AppError("VALIDATION", `This text was not sent. Failed checks: ${failed}.`);
  }
  const receiptId = await putReceipt(tx, input.tenantId, receipt);
  await recordAudit(tx, {
    tenantId: input.tenantId, actorType: "system", actorId: "compliance", action: "compliance.receipt",
    target: `receipt:${receiptId}`, tier: 0, outcome: "success", metadata: { channel: "sms", templateVersion: TEMPLATE_VERSION },
  });
  return { enforced: true, receiptId };
}

/** Commercial email gate. Same flag rule. Does not replace the postal-address refusal already in applyCommercialMail. */
export async function gateEmailSend(tx: Tx, input: {
  tenantId: string;
  to: string;
  body: string;
  approvedBy?: string | null;
  packId?: string | null;
  jurisdiction?: string | null;
  businessFields?: Record<string, string>;
}): Promise<{ enforced: boolean; receiptId?: string }> {
  if (!(await isBatch2On(tx, "compliance_receipts"))) return { enforced: false };
  const allowed = await checkEmailAllowed(tx, [input.to]);
  const postal = await readPostalAddress(tx);
  const license = licenseOk(input.packId ?? null, input.jurisdiction ?? null, input.businessFields ?? {});
  const checks: ReceiptCheck[] = [
    { id: "suppression", ok: allowed.allowed },
    { id: "postal_address", ok: Boolean(postal?.trim()) },
    { id: "unsubscribe", ok: /unsubscribe/i.test(input.body) },
    { id: "license", ok: license.ok },
  ];
  const ok = checks.every((c) => c.ok);
  const receipt = {
    channel: "email",
    outcome: ok ? "allowed" : "blocked",
    checks,
    templateVersion: TEMPLATE_VERSION,
    approvedBy: input.approvedBy ?? null,
    recipientHash: sha(input.to.trim().toLowerCase()),
    at: new Date().toISOString(),
    license: license.reason,
  };
  if (!ok) {
    await putBlocked(input.tenantId, receipt);
    const failed = checks.filter((c) => !c.ok).map((c) => c.id).join(", ");
    throw new AppError("VALIDATION", `This email was not sent. Failed checks: ${failed}.`);
  }
  const receiptId = await putReceipt(tx, input.tenantId, receipt);
  return { enforced: true, receiptId };
}

export function licenseOk(packId: string | null, jurisdiction: string | null, fields: Record<string, string>): { ok: boolean; reason: string } {
  if (packId === "moving" && jurisdiction === "interstate") {
    const present = Boolean(fields.usdot_number?.trim());
    return { ok: present, reason: present ? "usdot_present" : "usdot_missing" };
  }
  return { ok: true, reason: "not_required" };
}
