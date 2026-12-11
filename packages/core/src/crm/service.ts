import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { AppError } from "../errors";
import { insertDealTx } from "./pipeline";
import { contacts, crmRecords } from "@wos/db";
import { recordAudit } from "../audit";
import { createTask } from "../engine/tasks";
import { upsertConnection } from "../integrations/connections";
import { getConversation } from "../inbox/service";
import { ANY_ROLE, inOrg, MANAGERS, requireRole, STAFF } from "../org/access";
import { filterMergedOut } from "./dedupe";

/** Stores a HubSpot private-app token, encrypted. Owners and admins only. */
export async function connectHubSpot(input: { actorUserId: string; orgId: string; accessToken: string; label: string }) {
  if (process.env.WOS_STAGING_GATE === "on") throw new AppError("FORBIDDEN", "Private staging: connecting a real CRM account is turned off here.");
  const token = z.string().trim().min(10).max(500).parse(input.accessToken);
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "integration.connect");
    const conn = await upsertConnection(tx, { tenantId: input.orgId, provider: "hubspot", accountLabel: input.label.slice(0, 120), scopes: [], secret: { accessToken: token }, createdBy: input.actorUserId });
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "integration.connect", target: `integration:${conn.id}`, tier: 4, outcome: "success", metadata: { provider: "hubspot" } });
    return { connectionId: conn.id };
  });
}

export async function listContacts(input: { actorUserId: string; orgId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "crm.list");
    const rows = await tx.select().from(contacts).orderBy(desc(contacts.updatedAt)).limit(200);
    // Duplicate review: contacts merged into another one stay in the table but
    // hide from list views while the flag is on (crm/dedupe.ts).
    return filterMergedOut(tx, input.orgId, rows);
  });
}

export async function listDeals(input: { actorUserId: string; orgId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "crm.list");
    return tx
      .select({ deal: crmRecords, contactEmail: contacts.email, contactName: contacts.name })
      .from(crmRecords)
      .leftJoin(contacts, eq(contacts.id, crmRecords.contactId))
      .orderBy(desc(crmRecords.createdAt))
      .limit(200);
  });
}

/** Hands an inbound email to the sales agent: save the lead, open a deal, draft a follow-up. */
export async function qualifyLead(input: { actorUserId: string; orgId: string; conversationId: string }) {
  const { conversation, messages } = await getConversation(input);
  const recent = messages.slice(-5).map((m) => ({ direction: m.direction, from: m.sender, body: m.body.slice(0, 4000) }));
  return createTask({
    actorUserId: input.actorUserId,
    orgId: input.orgId,
    title: `Sales lead from email: ${conversation.subject || "(no subject)"}`,
    intent:
      "Treat this email as a sales lead: save the sender with crm.upsert_contact, open a deal with crm.create_deal, " +
      `note the request with crm.add_note, and draft a follow-up reply with inbox.create_draft. Conversation id: ${conversation.id}`,
    input: { agentKind: "sales", conversationId: conversation.id, subject: conversation.subject, messages: recent },
  });
}

const customerSchema = z.object({
  name: z.string().trim().min(1, "Enter the customer's name").max(120),
  email: z.union([z.literal(""), z.email("Enter a valid email address")]).optional(),
  phone: z.string().trim().max(40).optional(),
  company: z.string().trim().max(120).optional(),
  work: z.string().trim().max(120).optional(),
});

/** friendly field messages for a person adding a customer by hand */
function customerInput(input: { name: string; email?: string; phone?: string; company?: string; work?: string }) {
  const parsed = customerSchema.safeParse({ name: input.name, email: input.email ?? "", phone: input.phone, company: input.company, work: input.work });
  if (!parsed.success) throw new AppError("VALIDATION", parsed.error.issues[0]?.message ?? "Check the customer's details and try again.");
  return parsed.data;
}

/**
 * A person adds a customer by hand: a real contact (source "manual"), no deal.
 * An email that already belongs to a contact returns that contact instead of a
 * second copy. STAFF only (viewers can read, not write).
 */
export async function createContact(input: { actorUserId: string; orgId: string; name: string; email?: string; phone?: string; company?: string; work?: string }): Promise<{ contactId: string; existing: boolean; dealId: string | null }> {
  const v = customerInput(input);
  const email = v.email ? v.email.toLowerCase() : null;
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "crm.contact.create");
    let contactId: string | null = null;
    let existing = false;
    if (email) {
      const [dupe] = await tx.select({ id: contacts.id }).from(contacts).where(sql`lower(${contacts.email}) = ${email}`).limit(1);
      if (dupe) {
        contactId = dupe.id;
        existing = true;
      }
    }
    if (!contactId) {
      const [row] = await tx
        .insert(contacts)
        .values({ tenantId: input.orgId, name: v.name, email, phone: v.phone || null, company: v.company || null, source: "manual" })
        .returning({ id: contacts.id });
      contactId = row!.id;
      await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "crm.contact.create", target: `contact:${contactId}`, tier: 1, outcome: "success", metadata: { hasEmail: !!email, hasPhone: !!v.phone } });
    }
    // The optional first job is created in the same transaction, so a failure here
    // rolls the customer back too and a retry can never make a second copy.
    let dealId: string | null = null;
    if (v.work) {
      const deal = await insertDealTx(tx, { tenantId: input.orgId, contactId, name: v.work.slice(0, 120), amountCents: null, stage: "lead", source: "manual", createdBy: input.actorUserId });
      dealId = deal.id;
      await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "crm.deal.create", target: `deal:${dealId}`, tier: 0, outcome: "success", metadata: { stage: "lead", hasAmount: false, via: "add_customer" } });
    }
    return { contactId, existing, dealId };
  });
}

/** Correct a customer's details. STAFF only. An empty email or phone clears it. */
export async function updateContact(input: { actorUserId: string; orgId: string; contactId: string; name: string; email?: string; phone?: string; company?: string }): Promise<{ contactId: string }> {
  const v = customerInput(input);
  const email = v.email ? v.email.toLowerCase() : null;
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "crm.contact.update");
    const [current] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, input.contactId)).limit(1);
    if (!current) throw new AppError("NOT_FOUND", "Customer not found");
    if (email) {
      const [dupe] = await tx.select({ id: contacts.id }).from(contacts).where(sql`lower(${contacts.email}) = ${email} and ${contacts.id} <> ${input.contactId}`).limit(1);
      if (dupe) throw new AppError("CONFLICT", "Another customer already has that email address.");
    }
    await tx
      .update(contacts)
      .set({ name: v.name, email, phone: v.phone || null, company: v.company || null, updatedAt: new Date() })
      .where(eq(contacts.id, input.contactId));
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "crm.contact.update", target: `contact:${input.contactId}`, tier: 1, outcome: "success", metadata: { hasEmail: !!email, hasPhone: !!v.phone } });
    return { contactId: input.contactId };
  });
}
