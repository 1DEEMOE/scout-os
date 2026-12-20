import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { closePool, contacts, memoryRecords, withTenant } from "@wos/db";
import {
  addContactNote,
  applyAssignmentTx,
  assignUnownedContacts,
  contact360,
  createDeal,
  createOrg,
  enableFrontDesk,
  findDuplicateContacts,
  getAssignmentConfig,
  getDeal,
  getDealHealthConfig,
  inviteMember,
  listContacts,
  listPipeline,
  mergeContacts,
  moveDeal,
  contactEmailKey,
  contactPhoneKey,
  readContactOwnerTx,
  saveAssignmentConfig,
  saveDealHealthConfig,
  saveLeadFormSettings,
  setFeatureFlag,
  staleness,
  stopBoss,
  submitLeadForm,
  unmergeContact,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

const OWNER = "b3-owner";
const ADMIN = "b3-admin";
const MEMBER = "b3-member";
const VIEWER = "b3-viewer";
const OUTSIDER = "b3-outsider";

let orgId: string;
let outsiderOrg: string;

beforeEach(async () => {
  await resetDb();
  for (const u of [OWNER, ADMIN, MEMBER, VIEWER, OUTSIDER]) await seedUser(u, `${u}@example.test`);
  orgId = (await createOrg({ actorUserId: OWNER, name: "Batch3 Co" })).orgId;
  outsiderOrg = (await createOrg({ actorUserId: OUTSIDER, name: "Other Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${ADMIN}@example.test`, role: "admin" });
  await inviteMember({ actorUserId: OWNER, orgId, email: `${MEMBER}@example.test`, role: "member" });
  await inviteMember({ actorUserId: OWNER, orgId, email: `${VIEWER}@example.test`, role: "viewer" });
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

async function mkContact(email: string | null, source: "manual" | "inbox" | "crm_sync" | "agent", phone?: string | null, name = "Person"): Promise<string> {
  return withTenant(orgId, async (tx) => {
    const [row] = await tx.insert(contacts).values({ tenantId: orgId, name, email, phone: phone ?? null, source }).returning({ id: contacts.id });
    return row!.id;
  });
}

async function ownerOf(contactId: string): Promise<string | null> {
  return withTenant(orgId, async (tx) => (await readContactOwnerTx(tx, orgId, contactId))?.ownerUserId ?? null);
}

async function apply(contactId: string, email: string | null, source: string): Promise<string | null> {
  return withTenant(orgId, async (tx) => (await applyAssignmentTx(tx, orgId, { id: contactId, email, source }))?.ownerUserId ?? null);
}

/* ------------------------------------------------------------ assignment */

describe("lead assignment", () => {
  it("applies rules first, rotates the round-robin pool, and never overwrites a recorded owner", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_assignment", enabled: true });
    await saveAssignmentConfig({
      actorUserId: OWNER,
      orgId,
      config: { v: 1, rules: [{ id: "acme", matchDomain: "acme.com", assignToUserId: ADMIN }], roundRobin: [OWNER, ADMIN], fallback: "first_manager" },
    });

    // Domain rule wins over the pool.
    const c1 = await mkContact("ada@acme.com", "inbox");
    expect(await apply(c1, "ada@acme.com", "inbox")).toBe(ADMIN);
    expect(await ownerOf(c1)).toBe(ADMIN);

    // Pool rotates: first OWNER, then ADMIN, then OWNER again.
    const c2 = await mkContact("bob@other.com", "manual");
    expect(await apply(c2, "bob@other.com", "manual")).toBe(OWNER);
    const c3 = await mkContact("cyd@x.com", "manual");
    expect(await apply(c3, "cyd@x.com", "manual")).toBe(ADMIN);
    const c4 = await mkContact("dee@y.com", "manual");
    expect(await apply(c4, "dee@y.com", "manual")).toBe(OWNER);

    // Idempotent: re-applying keeps the recorded owner (never steals a manual change).
    expect(await apply(c2, "bob@other.com", "manual")).toBe(OWNER);
  });

  it("treats a web_form rule as matching the interim inbox source, falls back to the first manager, and 'none' means nobody", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_assignment", enabled: true });
    await saveAssignmentConfig({
      actorUserId: OWNER,
      orgId,
      config: { v: 1, rules: [{ id: "web", matchSource: "web_form", assignToUserId: ADMIN }], roundRobin: [], fallback: "first_manager" },
    });

    // Interim: form-sourced contacts carry source 'inbox' until 0027 lands — the web_form rule must still catch them.
    const c1 = await mkContact("form@lead.test", "inbox");
    expect(await apply(c1, "form@lead.test", "inbox")).toBe(ADMIN);

    // Manual contacts don't match the web rule: fallback picks the first manager (the org owner).
    const c2 = await mkContact("walk@in.test", "manual");
    expect(await apply(c2, "walk@in.test", "manual")).toBe(OWNER);

    await saveAssignmentConfig({ actorUserId: OWNER, orgId, config: { v: 1, rules: [], roundRobin: [], fallback: "none" } });
    const c3 = await mkContact("nobody@home.test", "manual");
    expect(await apply(c3, "nobody@home.test", "manual")).toBeNull();
  });

  it("bulk-runs unowned contacts only, enforces managers, and validates assignees are staff", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_assignment", enabled: true });
    await saveAssignmentConfig({ actorUserId: OWNER, orgId, config: { v: 1, rules: [], roundRobin: [ADMIN], fallback: "none" } });

    const c1 = await mkContact("one@bulk.test", "manual");
    const c2 = await mkContact("two@bulk.test", "manual");
    await apply(c1, "one@bulk.test", "manual"); // already owned by ADMIN via pool
    await saveAssignmentConfig({ actorUserId: OWNER, orgId, config: { v: 1, rules: [], roundRobin: [OWNER], fallback: "none" } });

    // Members can't run it; outsiders get NOT_FOUND.
    await expect(assignUnownedContacts({ actorUserId: MEMBER, orgId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(assignUnownedContacts({ actorUserId: OUTSIDER, orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });

    const run = await assignUnownedContacts({ actorUserId: OWNER, orgId });
    expect(run.assigned).toBe(1); // c1 already owned, only c2 assigned
    expect(await ownerOf(c1)).toBe(ADMIN); // untouched
    expect(await ownerOf(c2)).toBe(OWNER);

    // Assignees must be staff of this org; a rule needs a source, a domain, or both.
    await expect(
      saveAssignmentConfig({ actorUserId: OWNER, orgId, config: { v: 1, rules: [{ id: "bad", matchDomain: "x.com", assignToUserId: OUTSIDER }], roundRobin: [], fallback: "none" } }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      saveAssignmentConfig({ actorUserId: OWNER, orgId, config: { v: 1, rules: [{ id: "empty", assignToUserId: OWNER }], roundRobin: [], fallback: "none" } }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      saveAssignmentConfig({ actorUserId: MEMBER, orgId, config: { v: 1, rules: [], roundRobin: [], fallback: "none" } }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("stays off until the flag is on, and scopes everything to the org", async () => {
    // Flag off: friendly VALIDATION on reads and saves, and deals get no auto-owner.
    await expect(getAssignmentConfig({ actorUserId: VIEWER, orgId })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      saveAssignmentConfig({ actorUserId: OWNER, orgId, config: { v: 1, rules: [], roundRobin: [OWNER], fallback: "none" } }),
    ).rejects.toMatchObject({ code: "VALIDATION" });

    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_assignment", enabled: true });
    expect((await getAssignmentConfig({ actorUserId: VIEWER, orgId })).fallback).toBe("first_manager");

    // The pool in org A must not leak into org B.
    await saveAssignmentConfig({ actorUserId: OWNER, orgId, config: { v: 1, rules: [], roundRobin: [OWNER], fallback: "none" } });
    const bContact = await withTenant(outsiderOrg, async (tx) => {
      const [row] = await tx.insert(contacts).values({ tenantId: outsiderOrg, name: "B", email: "b@other.test", source: "manual" }).returning({ id: contacts.id });
      return row!.id;
    });
    const bPick = await withTenant(outsiderOrg, async (tx) => applyAssignmentTx(tx, outsiderOrg, { id: bContact, email: "b@other.test", source: "manual" }));
    expect(bPick?.ownerUserId ?? null).toBe(OUTSIDER); // B's own default: first manager fallback
  });

  it("gives new deals the contact's assigned owner when none is chosen, and the lead form assigns too", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_assignment", enabled: true });
    await saveAssignmentConfig({
      actorUserId: OWNER,
      orgId,
      config: { v: 1, rules: [{ id: "web", matchSource: "web_form", assignToUserId: ADMIN }], roundRobin: [ADMIN], fallback: "none" },
    });

    // Manual deal on a rule-matched contact: owner comes from the assignment.
    const contactId = await mkContact("ada@lead.test", "inbox");
    const { dealId } = await createDeal({ actorUserId: MEMBER, orgId, contactId, name: "Auto owner" });
    expect((await getDeal({ actorUserId: OWNER, orgId, dealId })).ownerUserId).toBe(ADMIN);

    // An explicit owner always wins over the rules.
    const { dealId: explicit } = await createDeal({ actorUserId: OWNER, orgId, contactId, name: "Chosen owner", ownerUserId: OWNER });
    expect((await getDeal({ actorUserId: OWNER, orgId, dealId: explicit })).ownerUserId).toBe(OWNER);

    // Public lead form: the new contact and its deal both get the rule's owner.
    const ch = await enableFrontDesk({ actorUserId: OWNER, orgId, displayName: "Batch3 Co" });
    await saveLeadFormSettings({ actorUserId: OWNER, orgId, channelId: ch.channelId, form: { enabled: true } });
    await submitLeadForm({ publicToken: ch.publicToken, name: "Maya", email: "maya@forms.test", sourceIp: "9.9.9.9" });
    const board = await listPipeline({ actorUserId: OWNER, orgId });
    const formDeal = board.find((d) => d.source === "web_form");
    expect(formDeal?.ownerUserId).toBe(ADMIN);
    const formContactId = formDeal?.contactId;
    expect(formContactId).toBeTruthy();
    expect(await ownerOf(formContactId!)).toBe(ADMIN);
  });
});

/* ---------------------------------------------------------------- dedupe */

describe("contact duplicate review", () => {
  it("normalizes deterministically and never links strangers on partial data", () => {
    expect(contactEmailKey("  ADA@Acme.COM ")).toBe("ada@acme.com");
    expect(contactEmailKey("nope")).toBeNull();
    expect(contactPhoneKey("+1 (555) 123-4567")).toBe("5551234567");
    expect(contactPhoneKey("5551234567")).toBe("5551234567");
    expect(contactPhoneKey("12345")).toBeNull(); // partial numbers never match
    expect(contactPhoneKey(null)).toBeNull();
  });

  it("groups by shared phone, stays read-only for members, and gates merges to managers", async () => {
    await expect(findDuplicateContacts({ actorUserId: OWNER, orgId })).rejects.toMatchObject({ code: "VALIDATION" }); // flag off
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "contact_dedupe", enabled: true });

    // contacts_tenant_email_idx (0004) makes exact email dupes impossible at
    // the DB level, so the live detector is the phone key: the same person
    // arrives twice with different emails and one shared number.
    const a = await mkContact("ada@a.test", "manual", "(555) 111-2222", "Ada A");
    const b = await mkContact("ada@b.test", "inbox", "+1 555 111 2222", "Ada B");
    await mkContact("solo@a.test", "manual", "555-999-0000");
    const p2a = await mkContact(null, "manual", "555-333-4444", "Phone A");
    await mkContact(null, "inbox", "(555) 333-4444", "Phone B");

    const { groups } = await findDuplicateContacts({ actorUserId: VIEWER, orgId });
    expect(groups).toHaveLength(2);
    expect(groups.every((g) => g.reason === "phone")).toBe(true);
    const ids = groups.find((g) => g.contacts.some((c) => c.id === a))!;
    expect(ids.contacts.map((c) => c.id).sort()).toEqual([a, b].sort());
    expect(groups.find((g) => g.contacts.some((c) => c.id === p2a))!.contacts).toHaveLength(2);

    // Members can't merge; outsiders get NOT_FOUND.
    await expect(mergeContacts({ actorUserId: MEMBER, orgId, winnerId: a, mergedId: b })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(mergeContacts({ actorUserId: OUTSIDER, orgId, winnerId: a, mergedId: b })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("merges as a reversible link: deals move, notes follow, lists hide the dupe, undo restores exactly", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "contact_dedupe", enabled: true });
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_assignment", enabled: true });

    const winner = await mkContact("win@a.test", "manual", "555-123-4567", "Winner");
    const merged = await mkContact("win@b.test", "inbox", "+1 555 123 4567", "Dupe");
    // fallback "none" while the deals are created: the winner must have no owner
    // so the merge copies the dupe's owner rather than keeping its own.
    await saveAssignmentConfig({ actorUserId: OWNER, orgId, config: { v: 1, rules: [], roundRobin: [], fallback: "none" } });
    const { dealId: winnerDeal } = await createDeal({ actorUserId: OWNER, orgId, contactId: winner, name: "Winner deal" });
    const { dealId: mergedDeal } = await createDeal({ actorUserId: OWNER, orgId, contactId: merged, name: "Dupe deal" });
    await addContactNote({ actorUserId: OWNER, orgId, contactId: merged, body: "Spoke on the phone" });

    // Give the dupe an owner; the winner has none — merge copies it across.
    await saveAssignmentConfig({ actorUserId: OWNER, orgId, config: { v: 1, rules: [], roundRobin: [], fallback: "first_manager" } });
    await apply(merged, "win@b.test", "inbox"); // fallback assigns OWNER
    expect(await ownerOf(winner)).toBeNull();

    await expect(mergeContacts({ actorUserId: OWNER, orgId, winnerId: winner, mergedId: winner })).rejects.toMatchObject({ code: "VALIDATION" });
    const result = await mergeContacts({ actorUserId: OWNER, orgId, winnerId: winner, mergedId: merged });
    expect(result.movedDeals).toBe(1);

    // The dupe's deal now points at the winner; the winner's own deal is untouched.
    expect((await getDeal({ actorUserId: OWNER, orgId, dealId: mergedDeal })).contactId).toBe(winner);
    expect((await getDeal({ actorUserId: OWNER, orgId, dealId: winnerDeal })).contactId).toBe(winner);

    // The dupe hides from list views; the winner's 360 keeps its notes; owner copied.
    const listed = await listContacts({ actorUserId: OWNER, orgId });
    expect(listed.some((c) => c.id === merged)).toBe(false);
    expect(listed.some((c) => c.id === winner)).toBe(true);
    const view = await contact360({ actorUserId: OWNER, orgId, contactId: winner });
    expect(view.notes.some((n) => n.body === "Spoke on the phone")).toBe(true);
    expect(await ownerOf(winner)).toBe(OWNER);
    expect((await withTenant(orgId, async (tx) => readContactOwnerTx(tx, orgId, winner)))?.assignedBy).toBe("merge");

    // Merging an already-merged contact is a CONFLICT, not a rewrite.
    await expect(mergeContacts({ actorUserId: OWNER, orgId, winnerId: winner, mergedId: merged })).rejects.toMatchObject({ code: "CONFLICT" });

    // Undo: exactly the recorded deal moves back, both contacts reappear.
    const undo = await unmergeContact({ actorUserId: OWNER, orgId, mergedId: merged });
    expect(undo.movedBackDeals).toBe(1);
    expect((await getDeal({ actorUserId: OWNER, orgId, dealId: mergedDeal })).contactId).toBe(merged);
    const restored = await listContacts({ actorUserId: OWNER, orgId });
    expect(restored.some((c) => c.id === merged)).toBe(true);
    await expect(unmergeContact({ actorUserId: OWNER, orgId, mergedId: merged })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

/* ---------------------------------------------------------------- health */

describe("deal health", () => {
  it("computes staleness for open deals only", () => {
    const now = new Date("2026-12-04T12:00:00.000Z");
    const eightDaysAgo = new Date("2026-11-26T12:00:00.000Z").toISOString();
    expect(staleness(now, eightDaysAgo, true, 7)).toEqual({ stale: true, staleDays: 8 });
    expect(staleness(now, eightDaysAgo, true, 10)).toEqual({ stale: false, staleDays: 8 });
    expect(staleness(now, eightDaysAgo, false, 7)).toEqual({ stale: false, staleDays: 0 }); // closed deals are facts
    expect(staleness(now, now.toISOString(), true, 7)).toEqual({ stale: false, staleDays: 0 });
  });

  it("stores a validated per-org threshold and decorates the board only while the flag is on", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "deal_health", enabled: true });
    expect((await getDealHealthConfig({ actorUserId: VIEWER, orgId })).staleAfterDays).toBe(7);

    await expect(saveDealHealthConfig({ actorUserId: MEMBER, orgId, staleAfterDays: 14 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(saveDealHealthConfig({ actorUserId: OWNER, orgId, staleAfterDays: 0 })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(saveDealHealthConfig({ actorUserId: OWNER, orgId, staleAfterDays: 91 })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(saveDealHealthConfig({ actorUserId: OWNER, orgId, staleAfterDays: 1.5 })).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await saveDealHealthConfig({ actorUserId: OWNER, orgId, staleAfterDays: 14 })).staleAfterDays).toBe(14);

    // A deal backdated ten days is NOT stale at 14 but IS at 7; a won deal never is.
    const { dealId } = await createDeal({ actorUserId: OWNER, orgId, name: "Old deal" });
    await backdateDeal(orgId, dealId, 10);
    let board = await listPipeline({ actorUserId: OWNER, orgId, stage: "lead" });
    expect(board[0]).toMatchObject({ stale: false, staleDays: 10 });

    expect((await saveDealHealthConfig({ actorUserId: OWNER, orgId, staleAfterDays: 7 })).staleAfterDays).toBe(7);
    board = await listPipeline({ actorUserId: OWNER, orgId, stage: "lead" });
    expect(board[0]).toMatchObject({ stale: true, staleDays: 10 });
    const { dealId: wonId } = await createDeal({ actorUserId: OWNER, orgId, name: "Won old deal" });
    await backdateDeal(orgId, wonId, 30);
    await moveDeal({ actorUserId: OWNER, orgId, dealId: wonId, stage: "won" });
    board = await listPipeline({ actorUserId: OWNER, orgId, stage: "won" });
    expect(board[0]).toMatchObject({ stale: false, staleDays: 0 });

    // Flag off: the fields disappear from the view entirely.
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "deal_health", enabled: false });
    const plain = await listPipeline({ actorUserId: OWNER, orgId });
    expect(plain.every((d) => d.stale === undefined && d.staleDays === undefined)).toBe(true);
  });
});

/** Backdates a deal's updatedAt through the interim store, mimicking putDeal. */
async function backdateDeal(tenantId: string, dealId: string, days: number): Promise<void> {
  await withTenant(tenantId, async (tx) => {
    const ref = `deal:${dealId}`;
    const [row] = await tx
      .select({ content: memoryRecords.content })
      .from(memoryRecords)
      .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, ref)))
      .orderBy(desc(memoryRecords.createdAt))
      .limit(1);
    const deal = JSON.parse(row!.content) as Record<string, unknown>;
    deal.updatedAt = new Date(Date.now() - days * 86_400_000).toISOString();
    await tx.delete(memoryRecords).where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, ref)));
    await tx.insert(memoryRecords).values({ tenantId, layer: "org", scopeRef: ref, content: JSON.stringify(deal), trust: "verified", createdByUser: "test" });
  });
}
