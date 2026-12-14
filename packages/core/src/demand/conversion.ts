import { randomUUID } from "node:crypto";
import { contacts, memoryRecords, type Tx } from "@wos/db";
import { sql } from "drizzle-orm";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { insertDealTx, moveDeal, readDealTx } from "../crm/pipeline";
import { NOTE_PREFIX } from "../crm/timeline";
import { AppError } from "../errors";
import { inOrg, requireRole, STAFF } from "../org/access";
import { lockSetup } from "../discovery/acquisition-onboarding-service";
import { requireSuppressionClear, SuppressionBlocked } from "./authorized-search";
import { orgKeyOf, type SuppressionAuthority } from "./suppression";
import type { OpportunityView } from "./opportunity-view";
import { toOpportunityView } from "./opportunity-view";
import { authorityFor, searchTx } from "./service";
import type { DemandBucket } from "./types";

/**
 * Opportunity -> existing CRM. Saving a prospect creates (or reuses) a customer and opens a deal in the EXISTING CRM, and writes one link record so the
 * same opportunity can never be saved twice. There is no second CRM: contacts, deals and the customer timeline are the ones the rest of the product uses.
 *
 * Guarantees, each tested:
 *  - the opportunity is re-found server-side by running the owner's confirmed search again; the browser cannot supply evidence or an organization;
 *  - the ONE suppression authority is asked for `crm_convert` first and fails closed (a suppressed or unverifiable organization is not saved);
 *  - idempotent: saving twice returns the first result; concurrent saves are serialized per workspace;
 *  - an existing customer with the same business name is reused, never duplicated, and the owner is told;
 *  - provenance (source, evidence class, publication date, link, restrictions) is recorded on the customer's timeline; synthetic records are labelled;
 *  - nothing is contacted, and no permission to contact is created or implied.
 */
const LINK = "demand-prospect:", DECLINED = "demand-declined:";
type User = { actorUserId: string; orgId: string };

export interface ProspectLink {
  v: 1; recordId: string; contactId: string; dealId: string | null; savedAt: string; savedBy: string; synthetic: boolean; sourceId: string;
  evidenceClass: string; title: string; org: string; existingCustomer: boolean;
  nextAction?: { text: string; due: string | null; at: string; by: string };
}

const rows = async (tx: Tx, prefix: string): Promise<{ scopeRef: string; content: string }[]> =>
  (await tx.select({ scopeRef: memoryRecords.scopeRef, content: memoryRecords.content }).from(memoryRecords).where(sql`${memoryRecords.layer} = 'org' AND ${memoryRecords.scopeRef} LIKE ${prefix + "%"}`)) as { scopeRef: string; content: string }[];
const parse = <T,>(s: string): T | null => { try { return JSON.parse(s) as T; } catch { return null; } };

export async function savedLinks(tx: Tx): Promise<Map<string, ProspectLink>> {
  const m = new Map<string, ProspectLink>();
  for (const r of await rows(tx, LINK)) { const l = parse<ProspectLink>(r.content); if (l?.v === 1) m.set(l.recordId, l); }
  return m;
}
export async function declinedIds(tx: Tx): Promise<Set<string>> {
  return new Set((await rows(tx, DECLINED)).map((r) => r.scopeRef.slice(DECLINED.length)));
}
const writeRef = async (tx: Tx, tenantId: string, ref: string, value: unknown, userId: string) => {
  await tx.delete(memoryRecords).where(sql`${memoryRecords.tenantId} = ${tenantId} AND ${memoryRecords.layer} = 'org' AND ${memoryRecords.scopeRef} = ${ref}`);
  await tx.insert(memoryRecords).values({ tenantId, layer: "org", scopeRef: ref, content: JSON.stringify(value), trust: "user", createdByUser: userId });
};
async function timelineNote(tx: Tx, tenantId: string, contactId: string, body: string, userId: string): Promise<void> {
  const note = { v: 1, id: randomUUID(), tenantId, contactId, body: body.slice(0, 1000), createdBy: userId, createdAt: new Date().toISOString() };
  const content = JSON.stringify(note);
  await tx.insert(memoryRecords).values({ tenantId, layer: "org", scopeRef: `${NOTE_PREFIX}${contactId}:${note.id}`, content: content.slice(0, 2000), trust: "verified", createdByUser: userId });
}

/** Re-find the opportunity by id in the owner's current, eligible results. Anything else is "no longer available". */
async function refind(tx: Tx, orgId: string, id: string, now: string, authority?: SuppressionAuthority): Promise<{ view: OpportunityView; synthetic: boolean }> {
  const r = await searchTx(tx, orgId, { demonstration: true, now, authority });
  if (r.kind !== "page") throw new AppError("VALIDATION", "Finish setting up your business and confirming your services first.");
  for (const b of Object.keys(r.page.buckets) as DemandBucket[]) {
    const m = r.page.buckets[b].find((x) => x.record.id === id);
    if (m) return { view: toOpportunityView(m, b, now), synthetic: m.record.sourceId.startsWith("fixture_") };
  }
  throw new AppError("NOT_FOUND", "That opportunity is no longer available. It may have closed, been withdrawn, or no longer match your profile.");
}
const blockedMessage = (e: SuppressionBlocked): string => e.verdict.failedClosed
  ? "Nodwright could not confirm that this business is free of a do-not-contact or suppression record, so it was not saved."
  : "This business is on a suppression record, so it cannot be saved or worked.";

export interface SaveResult { saved: true; created: boolean; contactId: string; dealId: string | null; existingCustomer: boolean; links: { contact: string; deal: string | null } }
/** `authority` is an injection point for tests only; no router passes it. */
export async function saveProspect(input: User & { opportunityId: string; now?: string; authority?: SuppressionAuthority }): Promise<SaveResult> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "demand.prospect.save");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "demand.prospect.save");
    await lockSetup(tx, input.orgId);                      // serializes concurrent saves for this workspace
    const now = input.now ?? new Date().toISOString();
    const prior = (await savedLinks(tx)).get(input.opportunityId);
    const mk = (l: ProspectLink, created: boolean): SaveResult => ({ saved: true, created, contactId: l.contactId, dealId: l.dealId, existingCustomer: l.existingCustomer, links: { contact: `/orgs/${input.orgId}/sales/contacts/${l.contactId}`, deal: l.dealId ? `/orgs/${input.orgId}/sales/deals/${l.dealId}` : null } });
    if (prior) return mk(prior, false);
    const { view, synthetic } = await refind(tx, input.orgId, input.opportunityId, now, input.authority);
    if (!view.canSave) throw new AppError("VALIDATION", view.saveBlockedReason ?? "This opportunity cannot be saved.");
    const org = view.organization;
    if (!org) throw new AppError("VALIDATION", "This opportunity does not name a business, so there is nothing to save as a customer.");
    try { await requireSuppressionClear(input.authority ?? authorityFor(tx, input.orgId), "crm_convert", { tenantId: input.orgId, orgKey: orgKeyOf(org), legacySuppressed: synthetic ? false : undefined }); }
    catch (e) { if (e instanceof SuppressionBlocked) { await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "demand.prospect.blocked", tier: 1, outcome: "denied", metadata: { reason: e.verdict.reason, failedClosed: e.verdict.failedClosed } }); throw new AppError("FORBIDDEN", blockedMessage(e)); } throw e; }

    const label = synthetic ? `${org} (synthetic demonstration)` : org;
    const [dupe] = await tx.select({ id: contacts.id }).from(contacts).where(sql`lower(${contacts.company}) = ${label.toLowerCase()} OR lower(${contacts.name}) = ${label.toLowerCase()}`).limit(1);
    let contactId: string; const existingCustomer = !!dupe;
    if (dupe) contactId = dupe.id;
    else { const [c] = await tx.insert(contacts).values({ tenantId: input.orgId, name: label.slice(0, 120), company: label.slice(0, 120), source: "agent" }).returning({ id: contacts.id }); contactId = c!.id; }
    const deal = await insertDealTx(tx, { tenantId: input.orgId, contactId, name: `${view.service} — ${label}`.slice(0, 120), amountCents: null, stage: "lead", source: "import", createdBy: input.actorUserId });
    const link: ProspectLink = { v: 1, recordId: input.opportunityId, contactId, dealId: deal.id, savedAt: now, savedBy: input.actorUserId, synthetic, sourceId: view.source.id, evidenceClass: view.evidenceClass, title: view.title.slice(0, 120), org: org.slice(0, 120), existingCustomer };
    await writeRef(tx, input.orgId, `${LINK}${input.opportunityId}`, link, input.actorUserId);
    await timelineNote(tx, input.orgId, contactId,
      `Saved from Find customers${synthetic ? " (SYNTHETIC DEMONSTRATION — not a real business)" : ""}. ${view.evidenceClassLabel}: ${view.title}. Source: ${view.source.label}. Published ${view.publishedAt ? view.publishedAt.slice(0, 10) : "date not stated"}. ${view.evidenceUrl ? `Evidence: ${view.evidenceUrl}. ` : ""}${view.restrictions.length ? `Restrictions: ${view.restrictions.join(" ")} ` : ""}Not a confirmed buyer. No permission to contact was recorded.`, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "demand.prospect.save", target: `deal:${deal.id}`, tier: 1, outcome: "success", metadata: { evidenceClass: view.evidenceClass, synthetic, existingCustomer } });
    return mk(link, true);
  });
}

export async function recordNextAction(input: User & { opportunityId: string; text: string; due?: string | null }): Promise<{ ok: true; nextAction: string; due: string | null }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "demand.prospect.next");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "demand.prospect.next");
    await lockSetup(tx, input.orgId);
    const link = (await savedLinks(tx)).get(input.opportunityId);
    if (!link) throw new AppError("NOT_FOUND", "Save this opportunity first, then record the next step.");
    // eslint-disable-next-line no-control-regex -- stripping control characters is the purpose
    const text = input.text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    if (!text) throw new AppError("VALIDATION", "Describe the next step.");
    const due = input.due && /^\d{4}-\d{2}-\d{2}$/.test(input.due) ? input.due : null;
    if (input.due && !due) throw new AppError("VALIDATION", "Use a date like 2026-12-15.");
    await writeRef(tx, input.orgId, `${LINK}${input.opportunityId}`, { ...link, nextAction: { text, due, at: new Date().toISOString(), by: input.actorUserId } } satisfies ProspectLink, input.actorUserId);
    await timelineNote(tx, input.orgId, link.contactId, `Next step: ${text}${due ? ` (by ${due})` : ""}.`, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "demand.prospect.next", target: `contact:${link.contactId}`, tier: 0, outcome: "success", metadata: { hasDue: !!due } });
    return { ok: true, nextAction: text, due };
  });
}

/** The owner decides this is not for them. It stops appearing in results; if it was saved, its deal is closed as lost with the reason. */
export async function declineOpportunity(input: User & { opportunityId: string; reason: string }): Promise<{ ok: true; closedDeal: boolean }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "demand.prospect.disqualify");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "demand.prospect.disqualify");
    await lockSetup(tx, input.orgId);
    // eslint-disable-next-line no-control-regex -- stripping control characters is the purpose
    const reason = input.reason.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!reason) throw new AppError("VALIDATION", "Say why it is not a fit.");
    const link = (await savedLinks(tx)).get(input.opportunityId);
    if (!link) {
      // Not saved: it must still be one of the owner's real results (so ids cannot be used to write arbitrary records).
      await refind(tx, input.orgId, input.opportunityId, new Date().toISOString());
    }
    await writeRef(tx, input.orgId, `${DECLINED}${input.opportunityId}`, { v: 1, reason, at: new Date().toISOString(), by: input.actorUserId }, input.actorUserId);
    let closed = false;
    if (link?.dealId) {
      try { const d = await readDealTx(tx, input.orgId, link.dealId); if (d.stage !== "won" && d.stage !== "lost") { await moveDeal({ actorUserId: input.actorUserId, orgId: input.orgId, dealId: link.dealId, stage: "lost", lostReason: reason }); closed = true; } } catch { /* a deal moved elsewhere is left as the CRM has it */ }
    }
    if (link) await timelineNote(tx, input.orgId, link.contactId, `Marked not a fit: ${reason}.`, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "demand.prospect.disqualify", tier: 0, outcome: "success", metadata: { saved: !!link, closedDeal: closed } });
    return { ok: true, closedDeal: closed };
  });
}

export interface SavedProspect { opportunityId: string; title: string; organization: string; evidenceClass: string; synthetic: boolean; savedAt: string; stage: string | null; nextAction: { text: string; due: string | null } | null; links: { contact: string; deal: string | null } }
/** Acquisition progress for everything the owner saved from Find customers, read from the live CRM deal so it can never disagree with the pipeline. */
export async function listSavedProspects(input: User): Promise<SavedProspect[]> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "demand.prospect.list");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "demand.prospect.list");
    const out: SavedProspect[] = [];
    for (const l of (await savedLinks(tx)).values()) {
      let stage: string | null = null;
      if (l.dealId) { try { stage = (await readDealTx(tx, input.orgId, l.dealId)).stage; } catch { stage = null; } }
      out.push({ opportunityId: l.recordId, title: l.title, organization: l.org, evidenceClass: l.evidenceClass, synthetic: l.synthetic, savedAt: l.savedAt, stage, nextAction: l.nextAction ? { text: l.nextAction.text, due: l.nextAction.due } : null, links: { contact: `/orgs/${input.orgId}/sales/contacts/${l.contactId}`, deal: l.dealId ? `/orgs/${input.orgId}/sales/deals/${l.dealId}` : null } });
    }
    return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  });
}
