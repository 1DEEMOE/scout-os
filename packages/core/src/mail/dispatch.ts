import { and, eq, sql } from "drizzle-orm";
import { getAuthPool, organizationInvitations, organizationMembers, users, type Tx } from "@wos/db";
import { AuthorizationInvalid, type CommunicationAuthorization } from "../compliance/authorization";
import { DispatchFailed, DispatchUncertain, DuplicateDispatch } from "../compliance/dispatch-state";
import { dispatchCommunication } from "../compliance/gateway";
import { SuppressedRecipient, foldEmail } from "../compliance/suppression-gate";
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
  constructor(readonly reason: "suppressed" | "no_consent" | "no_relationship" | "invalid_recipient" | "unknown_purpose" | "unsubscribe_required" | "suppression_unreadable" | "relationship_unverified" | "marketing_content_in_platform_mail" | "delivery_uncertain" | "duplicate_dispatch" | "provider_refused" | "authorization_invalid" | "recipient_not_allowlisted") {
    super(`Email blocked: ${reason}`);
    this.name = "MailBlocked";
  }
}



const REASONS: Record<SuppressedRecipient["reason"], MailBlocked["reason"]> = { opted_out: "suppressed", invalid_recipient: "invalid_recipient", suppression_unreadable: "suppression_unreadable", no_consent: "no_consent", no_relationship: "no_relationship" };

export interface CustomerMailOptions { idempotencyKey?: string; authorization?: CommunicationAuthorization }

export async function sendCustomerMail(tx: Tx, tenantId: string, purpose: CustomerMailPurpose, mail: OutboundMail, opts: CustomerMailOptions = {}): Promise<{ id: string; mock: boolean }> {
  if (!CUSTOMER_PURPOSES.has(purpose)) throw new MailBlocked("unknown_purpose");
  if (!foldEmail(mail.to)) throw new MailBlocked("invalid_recipient");
  if (!recipientAllowed(mail.to)) throw new MailBlocked("recipient_not_allowlisted");
  if (COMMERCIAL.has(purpose) && !mail.headers?.["List-Unsubscribe"]) throw new MailBlocked("unsubscribe_required");
  try {
    return await dispatchCommunication({
      tx, tenantId, channel: "email", purpose, recipient: mail.to,
      message: { to: mail.to, subject: mail.subject, text: mail.text, html: mail.html, headers: mail.headers ? JSON.stringify(Object.entries(mail.headers).sort()) : undefined },
      idempotencyKey: opts.idempotencyKey, authorization: opts.authorization,
      send: async () => { const sender = getMailSender(); const r = await sender.send(mail); return { id: r.id, mock: sender.mock }; },
    });
  } catch (e) {
    if (e instanceof SuppressedRecipient) throw new MailBlocked(REASONS[e.reason]);
    if (e instanceof DispatchUncertain) throw new MailBlocked("delivery_uncertain");
    if (e instanceof DuplicateDispatch) throw new MailBlocked("duplicate_dispatch");
    if (e instanceof DispatchFailed) throw new MailBlocked("provider_refused");
    if (e instanceof AuthorizationInvalid) throw new MailBlocked("authorization_invalid");
    throw e;
  }
}

/** Where a platform purpose is legitimate. The caller's label alone is never enough: the recipient relationship is verified. */
export interface PlatformMailContext { tx: Tx; tenantId: string }

const marketingMarkers = (m: OutboundMail) => Boolean(m.headers && Object.keys(m.headers).some((h) => h.toLowerCase() === "list-unsubscribe")) || /unsubscribe/i.test(m.text) || /unsubscribe/i.test(m.html ?? "");

async function relationshipHolds(purpose: PlatformMailPurpose, to: string, ctx?: PlatformMailContext): Promise<boolean> {
  try {
    if (purpose === "authentication" || purpose === "security_notification") {
      const r = await getAuthPool().query("select 1 from users where lower(email) = $1 limit 1", [to]);
      return (r.rowCount ?? 0) > 0;
    }
    if (!ctx) return false;
    if (purpose === "account_invitation") {
      const rows = await ctx.tx.select({ id: organizationInvitations.id }).from(organizationInvitations)
        .where(and(eq(organizationInvitations.tenantId, ctx.tenantId), eq(organizationInvitations.status, "pending"), sql`lower(${organizationInvitations.email}) = ${to}`)).limit(1);
      return rows.length > 0;
    }
    if (purpose === "administrative_report") {
      const rows = await ctx.tx.select({ id: organizationMembers.userId }).from(organizationMembers).innerJoin(users, eq(users.id, organizationMembers.userId))
        .where(and(eq(organizationMembers.tenantId, ctx.tenantId), eq(organizationMembers.role, "owner"), sql`lower(${users.email}) = ${to}`)).limit(1);
      return rows.length > 0;
    }
    return false;
  } catch {
    return false; // unreadable relationship = not verified = blocked
  }
}

/**
 * Private-staging recipient allow-list. WOS_MAIL_ALLOWED_RECIPIENTS="a@x.com,b@y.com": when set, NO mail (platform or customer) leaves unless the
 * recipient is listed exactly. It can only REDUCE delivery, so setting it in production is harmless and leaving it unset changes nothing.
 */
export function recipientAllowed(to: string, env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.WOS_MAIL_ALLOWED_RECIPIENTS;
  if (raw === undefined) return true;
  const list = raw.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  return list.includes(to.trim().toLowerCase());
}

export async function sendPlatformMail(purpose: PlatformMailPurpose, mail: OutboundMail, ctx?: PlatformMailContext): Promise<{ id: string; mock: boolean }> {
  if (!PLATFORM_PURPOSES.has(purpose)) throw new MailBlocked("unknown_purpose");
  const to = foldEmail(mail.to);
  if (!to) throw new MailBlocked("invalid_recipient");
  if (!recipientAllowed(to)) throw new MailBlocked("recipient_not_allowlisted");
  if (marketingMarkers(mail)) throw new MailBlocked("marketing_content_in_platform_mail");
  if (!(await relationshipHolds(purpose, to, ctx))) throw new MailBlocked("relationship_unverified");
  const sender = getMailSender();
  const r = await sender.send(mail);
  return { id: r.id, mock: sender.mock };
}
