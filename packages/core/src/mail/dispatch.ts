import { and, eq, inArray } from "drizzle-orm";
import { suppressionList, type Tx } from "@wos/db";
import { lockRecipient } from "../compliance/suppression-gate";
import { getMailSender, type OutboundMail } from "./sender";

/**
 * The ONLY module that may call a mail provider. Two entrances, no generic "transactional" bypass:
 *
 *  - sendCustomerMail: a tenant's mail to one of ITS customers/prospects. Mandatory, flag-independent
 *    tenant suppression check (case-folded) under a per-recipient lock. Commercial purposes must
 *    carry a List-Unsubscribe header (CAN-SPAM footer comes from applyCommercialMail).
 *  - sendPlatformMail: the SaaS's own mail to its users. Only the narrow purposes below; marketing is
 *    not representable, and is also rejected at runtime for callers that bypass the types.
 */
export type CustomerMailPurpose = "marketing" | "sales_followup" | "review_request" | "customer_requested" | "appointment_update" | "service_notification";
export type PlatformMailPurpose = "authentication" | "security_notification" | "account_invitation" | "administrative_report";

const COMMERCIAL: ReadonlySet<string> = new Set(["marketing", "sales_followup", "review_request"]);
const CUSTOMER_PURPOSES: ReadonlySet<string> = new Set(["marketing", "sales_followup", "review_request", "customer_requested", "appointment_update", "service_notification"]);
const PLATFORM_PURPOSES: ReadonlySet<string> = new Set(["authentication", "security_notification", "account_invitation", "administrative_report"]);

export class MailBlocked extends Error {
  constructor(readonly reason: "suppressed" | "invalid_recipient" | "unknown_purpose" | "unsubscribe_required" | "suppression_unreadable") {
    super(`Email blocked: ${reason}`);
    this.name = "MailBlocked";
  }
}

const foldAddress = (raw: string): string | null => {
  const a = ((raw.match(/<([^>]+)>/)?.[1]) ?? raw).trim().toLowerCase();
  return /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(a) && !/[\r\n]/.test(raw) ? a : null;
};

export async function sendCustomerMail(tx: Tx, tenantId: string, purpose: CustomerMailPurpose, mail: OutboundMail): Promise<{ id: string; mock: boolean }> {
  if (!CUSTOMER_PURPOSES.has(purpose)) throw new MailBlocked("unknown_purpose");
  const to = foldAddress(mail.to);
  if (!to) throw new MailBlocked("invalid_recipient");
  if (COMMERCIAL.has(purpose) && !mail.headers?.["List-Unsubscribe"]) throw new MailBlocked("unsubscribe_required");
  try {
    await lockRecipient(tx, tenantId, "email", to);
    const hit = await tx.select({ v: suppressionList.value }).from(suppressionList)
      .where(and(eq(suppressionList.tenantId, tenantId), eq(suppressionList.channel, "email"), inArray(suppressionList.value, [to])));
    if (hit.length) throw new MailBlocked("suppressed");
  } catch (e) {
    if (e instanceof MailBlocked) throw e;
    throw new MailBlocked("suppression_unreadable");
  }
  const sender = getMailSender();
  const r = await sender.send(mail);
  return { id: r.id, mock: sender.mock };
}

export async function sendPlatformMail(purpose: PlatformMailPurpose, mail: OutboundMail): Promise<{ id: string; mock: boolean }> {
  if (!PLATFORM_PURPOSES.has(purpose)) throw new MailBlocked("unknown_purpose");
  if (!foldAddress(mail.to)) throw new MailBlocked("invalid_recipient");
  const sender = getMailSender();
  const r = await sender.send(mail);
  return { id: r.id, mock: sender.mock };
}
