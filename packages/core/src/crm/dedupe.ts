/**
 * Contact duplicate review & merge (feature batch 3, flag `contact_dedupe`).
 *
 * Concept mimicry, clean-room: every serious CRM surfaces likely duplicate
 * contacts and lets a manager merge them. This is our own implementation —
 * deterministic keys, explainable groups, reversible merges, none of their
 * code, copy, or UI.
 *
 * Detection is deliberately deterministic, not fuzzy-AI: two contacts are a
 * duplicate group only when they share a normalized email or a normalized
 * phone. Every group shown is one a human can verify in seconds — no scores,
 * no black box. (The phone key is the live detector: contacts_tenant_email_idx
 * in 0004 already blocks exact email dupes at the database level, so real
 * duplicates arrive as the same person with different emails and one shared
 * number. The email key stays as defense-in-depth.)
 *
 * Merge is a link, not a deletion. The merged contact row stays in the table;
 * an append-only link at memory_records scope `merge-link:<mergedId>` records
 * who it merged into, which deals moved (exact ids, so undo moves back exactly
 * those deals), and whether the owner was copied. List views filter
 * merged-out contacts while the flag is on. Undo flips the link's `undone`
 * flag and re-points the recorded deal ids back — nothing else was ever
 * rewritten, so undo is exact.
 *
 * Persistence is interim until proposed 0045_batch3_lead_engine.sql is
 * reviewed. Deals move through pipeline.ts's own putDeal (the pipeline's
 * established rewrite convention); notes are never moved — the winner's
 * timeline reads them through the link, so undo restores them by construction.
 */
import { and, desc, eq, like } from "drizzle-orm";
import { contacts, memoryRecords, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { ANY_ROLE, inOrg, MANAGERS, requireRole } from "../org/access";
import { isFlagOn, requireFlag } from "../features/flags";
import { writeOrgJson } from "../features/memory";
import { readContactOwnerTx, recordContactOwnerTx } from "./assignment";
import { listDealsTx, reassignDealIdsTx, reassignDealsContactTx } from "./pipeline";

const LINK_PREFIX = "merge-link:";
/** Interim content cap: 40 deal ids keep the link well under 2000 chars. */
const MAX_MOVED_DEALS = 40;

export interface MergeLink {
  v: 1;
  winnerId: string;
  mergedId: string;
  /** Exact deal ids re-pointed at merge time — undo moves back these and only these. */
  movedDealIds: string[];
  copiedOwner: boolean;
  by: string;
  at: string;
  undone?: boolean;
}

/* -------------------------------------------------------- normalization */

/** Lowercase trimmed email, or null. Deliberately simple: no provider tricks (dotless gmail etc.) — a false "same person" is worse than a missed one. */
export function contactEmailKey(v: string | null | undefined): string | null {
  const e = (v ?? "").trim().toLowerCase();
  return e.length >= 3 && e.includes("@") ? e : null;
}

/** Digits only; a leading US "1" on 11 digits is stripped. Null unless exactly 10 digits — partial numbers must never link two strangers. */
export function contactPhoneKey(v: string | null | undefined): string | null {
  const digits = (v ?? "").replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return ten.length === 10 ? ten : null;
}

/* ------------------------------------------------------------ storage */

function parseLink(content: string): MergeLink | null {
  try {
    const v = JSON.parse(content) as MergeLink;
    return v && v.v === 1 && typeof v.winnerId === "string" && typeof v.mergedId === "string" && Array.isArray(v.movedDealIds) ? v : null;
  } catch {
    return null;
  }
}

/** Active (not undone) merge links, keyed by merged contact id. Storage-level: no role check. */
export async function listMergedLinksTx(tx: Tx, tenantId: string): Promise<Map<string, MergeLink>> {
  const rows = await tx
    .select({ scopeRef: memoryRecords.scopeRef, content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), like(memoryRecords.scopeRef, `${LINK_PREFIX}%`)));
  const map = new Map<string, MergeLink>();
  for (const row of rows) {
    const link = parseLink(row.content);
    if (link && !link.undone) map.set(link.mergedId, link);
  }
  return map;
}

/**
 * The contact id plus the ids of every contact merged into it (one level —
 * merging a contact that is itself a winner is refused, so this never
 * chains). The timeline uses this so the winner keeps the merged contacts'
 * notes; undo needs nothing because the notes never moved.
 */
export async function contactIdsWithMergedTx(tx: Tx, tenantId: string, contactId: string): Promise<string[]> {
  const links = await listMergedLinksTx(tx, tenantId);
  const ids = [contactId];
  for (const link of links.values()) {
    if (link.winnerId === contactId) ids.push(link.mergedId);
  }
  return ids;
}

async function readContactRow(tx: Tx, tenantId: string, contactId: string) {
  const [row] = await tx.select().from(contacts).where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, contactId)));
  if (!row) throw new AppError("NOT_FOUND", "Contact not found");
  return row;
}

/* ---------------------------------------------------------- detection */

export interface DuplicateContact {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  source: string;
  updatedAt: string;
}

export interface DuplicateGroup {
  /** "email:<normalized>" or "phone:<normalized>" — the exact shared key. */
  key: string;
  reason: "email" | "phone";
  contacts: DuplicateContact[];
}

/**
 * Deterministic duplicate groups across the org's contacts. Merged-out
 * contacts are excluded (they're already handled). Read-only; any member may
 * see the review queue, only managers merge.
 */
export async function findDuplicateContacts(input: { actorUserId: string; orgId: string }): Promise<{ groups: DuplicateGroup[] }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "crm.dedupe.list");
    await requireFlag(tx, "contact_dedupe");
    const rows = await tx.select().from(contacts).orderBy(desc(contacts.updatedAt)).limit(200);
    const merged = await listMergedLinksTx(tx, input.orgId);
    const candidates = rows.filter((c) => !merged.has(c.id));

    const buckets = new Map<string, { reason: "email" | "phone"; contacts: DuplicateContact[] }>();
    const add = (key: string, reason: "email" | "phone", c: (typeof candidates)[number]) => {
      const view: DuplicateContact = { id: c.id, name: c.name, email: c.email, phone: c.phone, company: c.company, source: c.source, updatedAt: c.updatedAt.toISOString() };
      const bucket = buckets.get(key) ?? { reason, contacts: [] };
      if (!bucket.contacts.some((x) => x.id === view.id)) bucket.contacts.push(view);
      buckets.set(key, bucket);
    };
    for (const c of candidates) {
      const email = contactEmailKey(c.email);
      if (email) add(`email:${email}`, "email", c);
      const phone = contactPhoneKey(c.phone);
      if (phone) add(`phone:${phone}`, "phone", c);
    }

    const groups = [...buckets.entries()]
      .filter(([, b]) => b.contacts.length >= 2)
      .map(([key, b]) => ({ key, reason: b.reason, contacts: b.contacts }) satisfies DuplicateGroup)
      .sort((a, b) => b.contacts.length - a.contacts.length || (a.key < b.key ? -1 : 1))
      .slice(0, 50);
    return { groups };
  });
}

/* -------------------------------------------------------------- merge */

/**
 * Merges `mergedId` into `winnerId`. Managers only. Deals move to the winner
 * (exact ids recorded for undo); the winner keeps its own owner, inheriting
 * the merged contact's only when it has none. Nothing is deleted: the merged
 * contact stays in the table, hidden from list views through the link.
 */
export async function mergeContacts(input: { actorUserId: string; orgId: string; winnerId: string; mergedId: string }): Promise<{ merged: true; movedDeals: number }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "crm.dedupe.merge");
    await requireFlag(tx, "contact_dedupe");
    if (input.winnerId === input.mergedId) throw new AppError("VALIDATION", "A contact cannot merge into itself.");
    await readContactRow(tx, input.orgId, input.winnerId);
    await readContactRow(tx, input.orgId, input.mergedId);

    const links = await listMergedLinksTx(tx, input.orgId);
    if (links.has(input.mergedId)) throw new AppError("CONFLICT", "That contact is already merged. Undo that merge first.");
    if (links.has(input.winnerId)) throw new AppError("CONFLICT", "The chosen winner is itself merged into another contact. Pick a different winner or undo first.");
    for (const link of links.values()) {
      if (link.winnerId === input.mergedId) {
        throw new AppError("CONFLICT", "Other contacts are merged into that contact. Undo those merges first.");
      }
    }

    // Count first: the link must hold the ids, and the interim store caps content.
    const deals = await listDealsTx(tx, input.orgId);
    const toMove = deals.filter((d) => d.contactId === input.mergedId).length;
    if (toMove > MAX_MOVED_DEALS) {
      throw new AppError("VALIDATION", `That contact has ${toMove} deals — too many to merge while storage is interim. This lifts when 0045 lands.`);
    }
    const movedDealIds = await reassignDealsContactTx(tx, input.orgId, input.mergedId, input.winnerId);

    // Owner: the winner keeps its own; inherit the merged contact's otherwise.
    let copiedOwner = false;
    const winnerOwner = await readContactOwnerTx(tx, input.orgId, input.winnerId);
    if (!winnerOwner) {
      const mergedOwner = await readContactOwnerTx(tx, input.orgId, input.mergedId);
      if (mergedOwner) {
        await recordContactOwnerTx(tx, input.orgId, input.winnerId, mergedOwner.ownerUserId, "merge", input.actorUserId);
        copiedOwner = true;
      }
    }

    const link: MergeLink = {
      v: 1,
      winnerId: input.winnerId,
      mergedId: input.mergedId,
      movedDealIds,
      copiedOwner,
      by: input.actorUserId,
      at: new Date().toISOString(),
    };
    await writeOrgJson(tx, input.orgId, `${LINK_PREFIX}${input.mergedId}`, link, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "crm.dedupe.merge",
      target: `contact:${input.mergedId}`,
      tier: 1,
      outcome: "success",
      metadata: { winnerId: input.winnerId, movedDeals: movedDealIds.length, copiedOwner },
    });
    return { merged: true, movedDeals: movedDealIds.length };
  });
}

/**
 * Undoes a merge: the recorded deal ids — and only those — move back, and the
 * link flips to undone so the contact reappears in list views. Notes never
 * moved, so they belong to the original contact again by construction. The
 * owner a merge copied onto the winner stays with the winner (a manager made
 * that call); the audit trail says why.
 */
export async function unmergeContact(input: { actorUserId: string; orgId: string; mergedId: string }): Promise<{ restored: true; movedBackDeals: number }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "crm.dedupe.unmerge");
    await requireFlag(tx, "contact_dedupe");
    const links = await listMergedLinksTx(tx, input.orgId);
    const link = links.get(input.mergedId);
    if (!link) throw new AppError("NOT_FOUND", "That contact is not merged.");

    const movedBackDeals = await reassignDealIdsTx(tx, input.orgId, link.movedDealIds, input.mergedId);
    const undone: MergeLink = { ...link, undone: true };
    await writeOrgJson(tx, input.orgId, `${LINK_PREFIX}${input.mergedId}`, undone, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "crm.dedupe.unmerge",
      target: `contact:${input.mergedId}`,
      tier: 1,
      outcome: "success",
      metadata: { winnerId: link.winnerId, movedBackDeals },
    });
    return { restored: true, movedBackDeals };
  });
}

/** Used by list views: hide merged-out contacts while the flag is on. */
export async function filterMergedOut<T extends { id: string }>(tx: Tx, tenantId: string, rows: T[]): Promise<T[]> {
  if (!(await isFlagOn(tx, "contact_dedupe"))) return rows;
  const merged = await listMergedLinksTx(tx, tenantId);
  return rows.filter((r) => !merged.has(r.id));
}
