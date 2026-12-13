import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createEstimate,
  createOrg,
  decideApproval,
  decidePublicEstimate,
  FLAGS,
  getLeadEngineIcp,
  icpHistory,
  ingestLead,
  inviteMember,
  listOutcomes,
  markEstimatePaid,
  OUTCOME_KINDS,
  OUTCOME_ORIGIN_LABELS,
  OUTCOME_ORIGINS,
  outcomeOriginMix,
  readAttributionOrigin,
  readOutcomeRecord,
  recordOutcome,
  recordSmsConsent,
  resetSmsPorts,
  saveLeadEngineIcp,
  sendEstimate,
  setFeatureFlag,
  setSmsPortForTests,
  stopBoss,
  suggestIcpAdjustments,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";
import type { OutboundSms } from "../src/speed/sms";

/**
 * Batch 6 / M20 — proprietary data advantage: the outcomes ledger (§10),
 * attribution origins (§21), the versioned ICP (§11) and the read-only
 * suggestion loop (§22). These tests pin the honesty rules: origins are
 * earned, never inflated; ICP history is immutable; suggestions cite their
 * evidence and never apply themselves.
 */

const OWNER = "m20-owner";
const MEMBER = "m20-member";
const OUTSIDER = "m20-outsider";
const PHONE = "+13145550100";
const OPEN = new Date("2026-12-11T17:00:00Z"); // inside the Chicago texting window

let orgId: string;
const sentTexts: OutboundSms[] = [];

beforeEach(async () => {
  await resetDb();
  process.env[FLAGS.complianceReceipt] = "1";
  sentTexts.length = 0;
  setSmsPortForTests({
    mock: true,
    async send(msg) {
      sentTexts.push(msg);
      return { sid: `SM_test_${sentTexts.length}`, mock: true };
    },
  });
  for (const u of [OWNER, MEMBER, OUTSIDER]) await seedUser(u, `${u}@example.test`);
  orgId = (await createOrg({ actorUserId: OWNER, name: "Ledger Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${MEMBER}@example.test`, role: "member" });
});

afterEach(() => {
  resetSmsPorts();
  delete process.env[FLAGS.complianceReceipt];
});

afterAll(async () => {
  await stopBoss();
});

describe("outcomes ledger (§10)", () => {
  it("records and lists outcomes newest-first with a kind filter", async () => {
    await recordOutcome({ orgId, actorUserId: OWNER, kind: "inquiry", origin: "organic", note: "Web form" });
    await recordOutcome({ orgId, actorUserId: OWNER, kind: "revenue", origin: "generated", amountCents: 125000, ref: "estimate:abc" });
    const all = await listOutcomes({ orgId, actorUserId: OWNER });
    expect(all).toHaveLength(2);
    expect(all.map((o) => o.kind).sort()).toEqual(["inquiry", "revenue"]);
    const revenueOnly = await listOutcomes({ orgId, actorUserId: OWNER, kind: "revenue" });
    expect(revenueOnly).toHaveLength(1);
    expect(revenueOnly[0]!.amountCents).toBe(125000);
    expect(revenueOnly[0]!.origin).toBe("generated");
  });

  it("validates input and refuses junk rows on read", async () => {
    await expect(recordOutcome({ orgId, actorUserId: OWNER, kind: "big_money" as never })).rejects.toMatchObject({ code: "VALIDATION" });
    expect(readOutcomeRecord({ v: 1, kind: "nonsense" })).toBeNull();
    expect(readOutcomeRecord("not an object")).toBeNull();
    const ok = readOutcomeRecord({ v: 1, kind: "booking", origin: "assisted" });
    expect(ok?.kind).toBe("booking");
    expect(ok?.origin).toBe("assisted");
  });

  it("is staff-only: members read, outsiders get NOT_FOUND", async () => {
    await recordOutcome({ orgId, actorUserId: OWNER, kind: "inquiry", origin: "organic" });
    expect(await listOutcomes({ orgId, actorUserId: MEMBER })).toHaveLength(1);
    await expect(listOutcomes({ orgId, actorUserId: OUTSIDER })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("reports the §21 origin mix without inventing demand", async () => {
    await recordOutcome({ orgId, actorUserId: OWNER, kind: "inquiry", origin: "organic" });
    await recordOutcome({ orgId, actorUserId: OWNER, kind: "inquiry", origin: "organic" });
    await recordOutcome({ orgId, actorUserId: OWNER, kind: "estimate_accepted", origin: "generated" });
    const mix = await outcomeOriginMix({ orgId, actorUserId: MEMBER });
    expect(mix).toEqual({ generated: 1, assisted: 0, imported: 0, organic: 2 });
    // The vocabulary is exactly the four honest labels.
    expect(OUTCOME_ORIGINS).toEqual(["generated", "assisted", "imported", "organic"]);
    expect(Object.keys(OUTCOME_ORIGIN_LABELS).sort()).toEqual([...OUTCOME_ORIGINS].sort());
    expect(OUTCOME_KINDS).toContain("revenue");
  });

  it("reads the §21 origin off a scanned explanation, defaulting to generated", () => {
    expect(readAttributionOrigin({ origin: "assisted" })).toBe("assisted");
    expect(readAttributionOrigin({ origin: "generated" })).toBe("generated");
    expect(readAttributionOrigin({ origin: "everything" })).toBe("generated");
    expect(readAttributionOrigin(null)).toBe("generated");
    expect(readAttributionOrigin({})).toBe("generated");
  });
});

describe("outcome hooks (§10 wired into the money loop)", () => {
  it("a new inbound lead records exactly one organic inquiry; dedupe never double-counts", async () => {
    const lead = await ingestLead({
      orgId,
      actorUserId: OWNER,
      source: "web_form",
      externalKey: "form-1",
      name: "Pat",
      email: "pat@example.test",
    });
    expect(lead.id).toBeTruthy();
    // Same external key again — the dedupe path must not add a second inquiry.
    await ingestLead({ orgId, actorUserId: OWNER, source: "web_form", externalKey: "form-1", name: "Pat", email: "pat@example.test" });
    const inquiries = await listOutcomes({ orgId, actorUserId: OWNER, kind: "inquiry" });
    expect(inquiries).toHaveLength(1);
    expect(inquiries[0]!.origin).toBe("organic");
    expect(inquiries[0]!.ref).toBe("lead:web_form:form-1");
  });

  it("estimate accept and payment land in the ledger with honest attribution", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "commerce", enabled: true });
    await recordSmsConsent({ actorUserId: OWNER, orgId, phone: PHONE, evidence: "Web form opt-in" });
    let estId: string | undefined;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      const est = await createEstimate(
        { actorUserId: OWNER, orgId, customerName: "Maria Alvarez", phone: PHONE, timezone: "America/Chicago", items: [{ label: "Tear-off", qty: 1, unitCents: 100000 }], taxRateBps: 0 },
        OPEN,
      );
      estId = est.id;
      const token = est.sharePath.split("/").pop()!;
      const { approvalId } = await sendEstimate({ actorUserId: OWNER, orgId, estimateId: est.id, sharePath: est.sharePath });
      await decideApproval({ actorUserId: OWNER, orgId, approvalId, decision: "approve" });
      await decidePublicEstimate(orgId, est.id, token, "accept", "Maria Alvarez", OPEN);
      await markEstimatePaid({ actorUserId: OWNER, orgId, estimateId: est.id, note: "card over the phone" }, OPEN);
    } finally {
      vi.useRealTimers();
    }
    const all = await listOutcomes({ orgId, actorUserId: OWNER });
    const kinds = all.map((o) => o.kind).sort();
    expect(kinds).toEqual(["estimate_accepted", "revenue"]);
    // No leadId on the estimate → the relationship predates the engine: organic.
    for (const o of all) {
      expect(o.origin).toBe("organic");
      expect(o.amountCents).toBe(100000);
      expect(o.ref).toBe(`estimate:${estId}`);
    }
  });

  it("a declined estimate is recorded as a rejection, not hidden", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "commerce", enabled: true });
    await recordSmsConsent({ actorUserId: OWNER, orgId, phone: PHONE, evidence: "Web form opt-in" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      const est = await createEstimate(
        { actorUserId: OWNER, orgId, customerName: "Sam Roe", phone: PHONE, timezone: "America/Chicago", items: [{ label: "Repair", qty: 1, unitCents: 45000 }], taxRateBps: 0 },
        OPEN,
      );
      const token = est.sharePath.split("/").pop()!;
      const { approvalId } = await sendEstimate({ actorUserId: OWNER, orgId, estimateId: est.id, sharePath: est.sharePath });
      await decideApproval({ actorUserId: OWNER, orgId, approvalId, decision: "approve" });
      await decidePublicEstimate(orgId, est.id, token, "decline", undefined, OPEN);
    } finally {
      vi.useRealTimers();
    }
    const rejections = await listOutcomes({ orgId, actorUserId: OWNER, kind: "rejection" });
    expect(rejections).toHaveLength(1);
    expect(rejections[0]!.amountCents).toBeNull();
  });
});

describe("versioned ICP (§11)", () => {
  const DEF = { industries: ["roofing"], states: ["TX"], counties: ["Dallas County, TX"], minDealCents: 500000, note: "Storm repair homeowners" };

  it("starts empty, then versions monotonically and never rewrites history", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    expect(await getLeadEngineIcp({ orgId, actorUserId: OWNER })).toBeNull();
    const v1 = await saveLeadEngineIcp({ orgId, actorUserId: OWNER, definition: DEF, rationale: "Initial profile from our best customers" });
    expect(v1.version).toBe(1);
    const v2 = await saveLeadEngineIcp({ orgId, actorUserId: OWNER, definition: { ...DEF, minDealCents: 750000 }, rationale: "Raising the floor after small-job losses" });
    expect(v2.version).toBe(2);
    const current = await getLeadEngineIcp({ orgId, actorUserId: MEMBER });
    expect(current?.version).toBe(2);
    expect(current?.definition.minDealCents).toBe(750000);
    const history = await icpHistory({ orgId, actorUserId: MEMBER });
    expect(history.map((h) => h.version)).toEqual([2, 1]);
    // Version 1 is intact — history is reasoning, not churn.
    expect(history[1]!.definition.minDealCents).toBe(500000);
    expect(history[1]!.rationale).toContain("Initial");
  });

  it("requires the lead_engine flag, a manager, and a rationale", async () => {
    await expect(saveLeadEngineIcp({ orgId, actorUserId: OWNER, definition: DEF, rationale: "Initial" })).rejects.toMatchObject({ code: "VALIDATION" });
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await expect(saveLeadEngineIcp({ orgId, actorUserId: MEMBER, definition: DEF, rationale: "Initial" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(saveLeadEngineIcp({ orgId, actorUserId: OUTSIDER, definition: DEF, rationale: "Initial" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(saveLeadEngineIcp({ orgId, actorUserId: OWNER, definition: DEF, rationale: "x" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(saveLeadEngineIcp({ orgId, actorUserId: OWNER, definition: { ...DEF, states: ["Texas"] }, rationale: "Bad state code" })).rejects.toMatchObject({ code: "VALIDATION" });
  });
});

describe("ICP suggestions (§22 — read-only loop)", () => {
  it("with an empty ledger, says so and proposes a starting point", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    const { suggestions, outcomesAnalyzed } = await suggestIcpAdjustments({ orgId, actorUserId: OWNER });
    expect(outcomesAnalyzed).toBe(0);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]!.basis).toContain("empty");
  });

  it("inquiries without wins produce a tightening suggestion with its evidence", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    for (let i = 0; i < 6; i++) {
      await recordOutcome({ orgId, actorUserId: OWNER, kind: "inquiry", origin: "organic" });
    }
    const { suggestions, outcomesAnalyzed } = await suggestIcpAdjustments({ orgId, actorUserId: MEMBER });
    expect(outcomesAnalyzed).toBe(6);
    const tighten = suggestions.find((s) => s.suggestion.includes("Tighten"));
    expect(tighten).toBeDefined();
    expect(tighten!.basis).toContain("6 inquiries");
    // Every suggestion carries its basis — none ever ships without evidence.
    for (const s of suggestions) expect(s.basis.length).toBeGreaterThan(10);
  });

  it("recorded revenue suggests a minimum deal size from the actual average", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await recordOutcome({ orgId, actorUserId: OWNER, kind: "revenue", origin: "generated", amountCents: 800000 });
    await recordOutcome({ orgId, actorUserId: OWNER, kind: "revenue", origin: "generated", amountCents: 1200000 });
    const { suggestions } = await suggestIcpAdjustments({ orgId, actorUserId: OWNER });
    const floor = suggestions.find((s) => s.suggestion.includes("minimum deal size"));
    expect(floor).toBeDefined();
    expect(floor!.suggestion).toContain("$10000");
    expect(floor!.basis).toContain("2 revenue outcomes");
    // Engine-generated outcomes are producing — the loop notices.
    expect(suggestions.some((s) => s.suggestion.includes("Engine-generated"))).toBe(true);
  });

  it("requires the flag and membership", async () => {
    await expect(suggestIcpAdjustments({ orgId, actorUserId: OWNER })).rejects.toMatchObject({ code: "VALIDATION" });
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await expect(suggestIcpAdjustments({ orgId, actorUserId: OUTSIDER })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
