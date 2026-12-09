import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { contacts, crmRecords } from "@wos/db";
import { recordAudit } from "../audit";
import { createTask } from "../engine/tasks";
import { upsertConnection } from "../integrations/connections";
import { getConversation } from "../inbox/service";
import { ANY_ROLE, inOrg, MANAGERS, requireRole, STAFF } from "../org/access";
import { filterMergedOut } from "./dedupe";

/** Stores a HubSpot private-app token, encrypted. Owners and admins only. */
export async function connectHubSpot(input: { actorUserId: string; orgId: string; accessToken: string; label: string }) {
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
});

/**
 * A person adds a customer by hand: a real contact (source "manual"), no deal.
 * An email that already belongs to a contact returns that contact instead of a
 * second copy. STAFF only (viewers can read, not write).
 */
export async function createContact(input: { actorUserId: string; orgId: string; name: string; email?: string; phone?: string; company?: string }): Promise<{ contactId: string; existing: boolean }> {
  const v = customerSchema.parse({ name: input.name, email: input.email ?? "", phone: input.phone, company: input.company });
  const email = v.email ? v.email.toLowerCase() : null;
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "crm.contact.create");
    if (email) {
      const [dupe] = await tx.select({ id: contacts.id }).from(contacts).where(sql`lower(${contacts.email}) = ${email}`).limit(1);
      if (dupe) return { contactId: dupe.id, existing: true };
    }
    const [row] = await tx
      .insert(contacts)
      .values({ tenantId: input.orgId, name: v.name, email, phone: v.phone || null, company: v.company || null, source: "manual" })
      .returning({ id: contacts.id });
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "crm.contact.create", target: `contact:${row!.id}`, tier: 1, outcome: "success", metadata: { hasEmail: !!email, hasPhone: !!v.phone } });
    return { contactId: row!.id, existing: false };
  });
}
