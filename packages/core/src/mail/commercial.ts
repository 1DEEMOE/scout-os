import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { memoryRecords, suppressionList, withTenant, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { MANAGERS, inOrg, requireRole } from "../org/access";

/**
 * CAN-SPAM pieces for commercial email this product sends (estimates, and
 * customer replies from a connected mailbox). Transactional mail (password
 * resets, invitations) does not use this.
 *
 * The postal address lives in memory_records until a reviewed column exists.
 * A send with no address is refused. Nothing is marked sent by this module.
 */

const POSTAL_SCOPE = "org:postal-address";

function secret(): string {
  const key = process.env.WOS_SECRETS_KEY?.trim();
  if (!key) throw new AppError("NOT_FOUND", "WOS_SECRETS_KEY is not set, so an unsubscribe link cannot be signed.");
  return key;
}

export function commercialFooter(postalAddress: string, unsubscribeUrl: string): string {
  return `\n\n${postalAddress}\nUnsubscribe: ${unsubscribeUrl}`;
}

export function unsubscribeToken(tenantId: string, email: string): string {
  const payload = Buffer.from(JSON.stringify({ t: tenantId, e: email.trim().toLowerCase() }), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function readUnsubscribeToken(token: string): { tenantId: string; email: string } | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac("sha256", secret()).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { t?: unknown; e?: unknown };
    if (typeof parsed.t !== "string" || typeof parsed.e !== "string" || !parsed.e.includes("@")) return null;
    return { tenantId: parsed.t, email: parsed.e };
  } catch {
    return null;
  }
}

export function commercialUnsubscribeUrl(tenantId: string, email: string): string {
  const base = (process.env.APP_ORIGIN ?? process.env.BETTER_AUTH_URL ?? "").replace(/\/$/, "");
  if (!base) throw new AppError("NOT_FOUND", "APP_ORIGIN is not set, so commercial email cannot include an unsubscribe link.");
  return `${base}/unsubscribe?token=${encodeURIComponent(unsubscribeToken(tenantId, email))}`;
}

export function listUnsubscribeHeaders(unsubscribeUrl: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${unsubscribeUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/** Appends the postal address and unsubscribe link. Refuses when the address is missing. */
export function applyCommercialMail(text: string, opts: { postalAddress: string | null | undefined; tenantId: string; email: string }): { text: string; listUnsubscribe: string; headers: Record<string, string> } {
  const postal = opts.postalAddress?.trim();
  if (!postal) throw new AppError("VALIDATION", "Add a postal address before sending commercial email.");
  const listUnsubscribe = commercialUnsubscribeUrl(opts.tenantId, opts.email);
  const already = text.includes(postal) && text.includes(listUnsubscribe);
  return {
    text: already ? text : `${text}${commercialFooter(postal, listUnsubscribe)}`,
    listUnsubscribe,
    headers: listUnsubscribeHeaders(listUnsubscribe),
  };
}

export async function readPostalAddress(tx: Tx): Promise<string | null> {
  const [row] = await tx
    .select({ content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, POSTAL_SCOPE)));
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.content) as { address?: unknown };
    return typeof parsed.address === "string" && parsed.address.trim() ? parsed.address.trim() : null;
  } catch {
    return null;
  }
}

export async function setPostalAddress(input: { actorUserId: string; orgId: string; address: string }): Promise<{ address: string }> {
  const address = input.address.trim().replace(/\s+/g, " ");
  if (address.length < 8 || address.length > 300) throw new AppError("VALIDATION", "Enter the business postal address (street, city, and region).");
  await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "mail.postal_address");
    await tx.delete(memoryRecords).where(and(eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, POSTAL_SCOPE)));
    await tx.insert(memoryRecords).values({
      tenantId: input.orgId,
      layer: "org",
      scopeRef: POSTAL_SCOPE,
      content: JSON.stringify({ address }),
      trust: "user",
      createdByUser: input.actorUserId,
    });
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "mail.postal_address.set",
      target: `organization:${input.orgId}`,
      tier: 1,
      outcome: "success",
      metadata: {},
    });
  });
  return { address };
}

/** One-click and link unsubscribe. Writes the tenant suppression list. Idempotent. */
export async function suppressCommercialRecipient(token: string): Promise<{ ok: true; email: string } | { ok: false }> {
  let parsed: { tenantId: string; email: string } | null;
  try {
    parsed = readUnsubscribeToken(token);
  } catch {
    return { ok: false };
  }
  if (!parsed) return { ok: false };
  const { tenantId, email } = parsed;
  await withTenant(tenantId, async (tx) => {
    await tx
      .insert(suppressionList)
      .values({ tenantId, channel: "email", value: email, reason: "opt_out", addedBy: "unsubscribe" })
      .onConflictDoNothing();
    await recordAudit(tx, {
      tenantId,
      actorType: "system",
      actorId: "unsubscribe",
      action: "mail.unsubscribe",
      target: "suppression:email",
      tier: 1,
      outcome: "success",
      metadata: { channel: "email" },
    });
  });
  return { ok: true, email };
}
