import { afterEach, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { approvalRequests, auditEvents, closePool, withTenant } from "@wos/db";
import {
  cancelEstimate,
  createEstimate,
  createOrg,
  decideApproval,
  decidePublicEstimate,
  decidePublicEstimateByLink,
  FLAGS,
  getPublicEstimate,
  getPublicEstimateByLink,
  inviteMember,
  listEstimates,
  markEstimatePaid,
  priceEstimate,
  recordSmsConsent,
  refreshEstimateLink,
  resetSmsPorts,
  sendEstimate,
  setFeatureFlag,
  setSmsPortForTests,
  stopBoss,
  weeklyReport,
  wonRevenueCents,
} from "../src/index";
import type { OutboundSms } from "../src/speed/sms";
import { resetDb, seedUser } from "../../db/test/helpers";

/**
 * Commerce (flag: commerce) — the money loop: estimate → approval-gated link
 * text → public accept → owner-attested paid. These tests prove: nobody is
 * ever auto-charged, the send goes through the same compliance choke point as
 * every other text, the public page is a bearer token, and won revenue feeds
 * the Lead Engine report.
 */

const OWNER = "com-owner";
const VIEWER = "com-viewer";
const OUTSIDER = "com-outsider";
const PHONE = "+13145550100";
const TZ = "America/Chicago";
const OPEN = new Date("2026-12-11T17:00:00Z"); // 11:00 in Chicago — inside the texting window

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
  for (const u of [OWNER, VIEWER, OUTSIDER]) await seedUser(u, `${u}@example.test`);
  orgId = (await createOrg({ actorUserId: OWNER, name: "Commerce Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${VIEWER}@example.test`, role: "viewer" });
  await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "commerce", enabled: true });
  await recordSmsConsent({ actorUserId: OWNER, orgId, phone: PHONE, evidence: "Web form opt-in" });
});

afterEach(() => {
  resetSmsPorts();
  delete process.env[FLAGS.complianceReceipt];
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

const ITEMS = [{ label: "Tear-off and replace", qty: 1, unitCents: 869000 }];

async function makeEstimate(overrides: Record<string, unknown> = {}) {
  return createEstimate(
    { actorUserId: OWNER, orgId, customerName: "Maria Alvarez", phone: PHONE, timezone: TZ, items: ITEMS, taxRateBps: 825, ...overrides },
    OPEN,
  );
}

/** An estimate that was sent (card approved) and is waiting on the customer. */
async function estimateAtCustomer() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(OPEN);
  try {
    const est = await makeEstimate();
    const { approvalId } = await sendEstimate({ actorUserId: OWNER, orgId, estimateId: est.id, sharePath: est.sharePath });
    await decideApproval({ actorUserId: OWNER, orgId, approvalId, decision: "approve" });
    return est;
  } finally {
    vi.useRealTimers();
  }
}

describe("estimate creation", () => {
  it("prices in integer cents and numbers sequentially", async () => {
    expect(priceEstimate(ITEMS, 825)).toEqual({ subtotalCents: 869000, taxCents: 71693, totalCents: 940693 });
    const a = await makeEstimate();
    const b = await makeEstimate();
    expect(a.number).toBe("EST-1001");
    expect(b.number).toBe("EST-1002");
    expect(a.totalCents).toBe(940693);
    expect(a.status).toBe("draft");
    // The share link is a bearer token under this org.
    expect(a.sharePath).toMatch(new RegExp(`^/e/${orgId}/[0-9a-f]{64}$`));
    // The list never exposes the token hash.
    const list = await listEstimates({ actorUserId: VIEWER, orgId });
    expect(list).toHaveLength(2);
    expect(list[0]).not.toHaveProperty("tokenHash");
  });

  it("requires the flag and a manager; validates items, tax, phone, and totals", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "commerce", enabled: false });
    await expect(makeEstimate()).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringMatching(/Turn on Estimates and payments/) });
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "commerce", enabled: true });

    await expect(createEstimate({ actorUserId: VIEWER, orgId, customerName: "X", items: ITEMS })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createEstimate({ actorUserId: OUTSIDER, orgId, customerName: "X", items: ITEMS })).rejects.toMatchObject({ code: "NOT_FOUND" });

    await expect(makeEstimate({ items: [] })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(makeEstimate({ items: Array.from({ length: 11 }, () => ({ label: "x", qty: 1, unitCents: 1 })) })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(makeEstimate({ items: [{ label: "", qty: 1, unitCents: 1 }] })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(makeEstimate({ items: [{ label: "x".repeat(61), qty: 1, unitCents: 1 }] })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(makeEstimate({ items: [{ label: "x", qty: 0, unitCents: 1 }] })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(makeEstimate({ items: [{ label: "x", qty: 1, unitCents: -5 }] })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(makeEstimate({ taxRateBps: 3001 })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(makeEstimate({ note: "x".repeat(241) })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(makeEstimate({ phone: "123" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(makeEstimate({ items: [{ label: "Free look", qty: 1, unitCents: 0 }], taxRateBps: 0 })).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringMatching(/more than zero/) });
  });
});

describe("sending the link (approval-gated, tier 3)", () => {
  it("creates a money-badged card; the approved send goes through the choke point", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      const est = await makeEstimate();
      const { approvalId } = await sendEstimate({ actorUserId: OWNER, orgId, estimateId: est.id, sharePath: est.sharePath });
      const [row] = await withTenant(orgId, (tx) => tx.select().from(approvalRequests).where(eq(approvalRequests.id, approvalId)));
      expect(row?.tier).toBe(3);
      expect(row?.toolName).toBe("commerce.send_estimate");
      expect(row?.summary).toMatch(/\$9406\.93/);
      expect(sentTexts).toHaveLength(0); // nothing sends before approval

      await decideApproval({ actorUserId: OWNER, orgId, approvalId, decision: "approve" });
      expect(sentTexts).toHaveLength(1);
      expect(sentTexts[0]!.body).toContain(est.sharePath);
      expect(sentTexts[0]!.body).toMatch(/STOP/i);
      const [after] = await listEstimates({ actorUserId: OWNER, orgId });
      expect(after!.status).toBe("sent");
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a second card while one is open, and needs a phone to text", async () => {
    const est = await makeEstimate();
    await sendEstimate({ actorUserId: OWNER, orgId, estimateId: est.id, sharePath: est.sharePath });
    await expect(sendEstimate({ actorUserId: OWNER, orgId, estimateId: est.id, sharePath: est.sharePath })).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/already waiting/),
    });

    const noPhone = await makeEstimate({ phone: undefined });
    await expect(sendEstimate({ actorUserId: OWNER, orgId, estimateId: noPhone.id, sharePath: noPhone.sharePath })).rejects.toMatchObject({
      code: "VALIDATION",
      message: expect.stringMatching(/share the link yourself/),
    });
  });

  it("a declined card sends nothing and leaves the estimate a draft", async () => {
    const est = await makeEstimate();
    const { approvalId } = await sendEstimate({ actorUserId: OWNER, orgId, estimateId: est.id, sharePath: est.sharePath });
    await decideApproval({ actorUserId: OWNER, orgId, approvalId, decision: "reject" });
    expect(sentTexts).toHaveLength(0);
    const [after] = await listEstimates({ actorUserId: OWNER, orgId });
    expect(after!.status).toBe("draft");
    expect(after!.pendingApprovalId).toBeNull();
  });

  it("a number without consent blocks at the send boundary even after approval", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      const est = await makeEstimate({ phone: "+13145550999" }); // never consented
      const { approvalId } = await sendEstimate({ actorUserId: OWNER, orgId, estimateId: est.id, sharePath: est.sharePath });
      const decision = await decideApproval({ actorUserId: OWNER, orgId, approvalId, decision: "approve" });
      expect(decision.status).toBe("approved");
      expect(sentTexts).toHaveLength(0); // the choke point refused
      const [after] = await listEstimates({ actorUserId: OWNER, orgId });
      expect(after!.status).toBe("draft");
      expect(after!.pendingApprovalId).toBeNull();
      // The refusal is on the record.
      const audits = await withTenant(orgId, (tx) => tx.select().from(auditEvents).where(eq(auditEvents.action, "commerce.estimate.send_blocked")));
      expect(audits).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the public page", () => {
  it("serves only the exact org+id+token, marks viewed once, hides payment until accepted", async () => {
    const est = await estimateAtCustomer();
    const token = est.sharePath.split("/").pop()!;

    const view = await getPublicEstimate(orgId, est.id, token);
    expect(view.status).toBe("viewed"); // sent → viewed on first open
    expect(view.totalCents).toBe(940693);
    expect(view.payment).toBeNull(); // never before acceptance

    const again = await getPublicEstimate(orgId, est.id, token);
    expect(again.viewedAt).toBe(view.viewedAt); // marked once

    await expect(getPublicEstimate(orgId, est.id, "0".repeat(64))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getPublicEstimate(orgId, est.id, "not-a-token")).rejects.toMatchObject({ code: "NOT_FOUND" });
    const stranger = (await createOrg({ actorUserId: OUTSIDER, name: "Other Co" })).orgId;
    await expect(getPublicEstimate(stranger, est.id, token)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("accept requires a typed name, flips once, and yields a pending (mock) payment", async () => {
    const est = await estimateAtCustomer();
    const token = est.sharePath.split("/").pop()!;

    await expect(decidePublicEstimate(orgId, est.id, token, "accept", "")).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(decidePublicEstimate(orgId, est.id, token, "accept", "M")).rejects.toMatchObject({ code: "VALIDATION" });

    const accepted = await decidePublicEstimate(orgId, est.id, token, "accept", "Maria Alvarez");
    expect(accepted.status).toBe("accepted");
    // Honest placeholder: a payment link does not exist until Stripe Connect is configured.
    expect(accepted.payment).toEqual({ mode: "mock", url: null });

    await expect(decidePublicEstimate(orgId, est.id, token, "accept", "Maria Alvarez")).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/already accepted/),
    });
    const view = await getPublicEstimate(orgId, est.id, token);
    expect(view.signerName).toBe("Maria Alvarez");
    expect(view.payment).toEqual({ mode: "mock", url: null });
  });

  it("decline closes the estimate", async () => {
    const est = await estimateAtCustomer();
    const token = est.sharePath.split("/").pop()!;
    const declined = await decidePublicEstimate(orgId, est.id, token, "decline");
    expect(declined.status).toBe("declined");
    await expect(decidePublicEstimate(orgId, est.id, token, "accept", "Maria Alvarez")).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("getting paid (owner-attested, never auto-charged)", () => {
  it("only an accepted estimate can be marked paid, with a how-note, audited tier 3", async () => {
    const draft = await makeEstimate();
    await expect(markEstimatePaid({ actorUserId: OWNER, orgId, estimateId: draft.id, note: "card over the phone" })).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/Only an accepted estimate/),
    });

    const est = await estimateAtCustomer();
    const token = est.sharePath.split("/").pop()!;
    await decidePublicEstimate(orgId, est.id, token, "accept", "Maria Alvarez");

    await expect(markEstimatePaid({ actorUserId: OWNER, orgId, estimateId: est.id, note: "ok" })).rejects.toMatchObject({ code: "VALIDATION" });
    const paid = await markEstimatePaid({ actorUserId: OWNER, orgId, estimateId: est.id, note: "card over the phone" });
    expect(paid.status).toBe("paid");

    const audits = await withTenant(orgId, (tx) => tx.select().from(auditEvents).where(eq(auditEvents.action, "commerce.estimate.paid")));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ tier: 3, outcome: "success" });

    // Already paid is a no-op, not an error.
    const again = await markEstimatePaid({ actorUserId: OWNER, orgId, estimateId: est.id, note: "card over the phone" });
    expect(again.status).toBe("paid");
    const [row] = await listEstimates({ actorUserId: OWNER, orgId });
    expect(row).toMatchObject({ status: "paid" });
    expect(row!.paidAt).toBeTruthy();
  });

  it("accepted and paid totals feed the Lead Engine report as won revenue", async () => {
    const a = await estimateAtCustomer();
    await decidePublicEstimate(orgId, a.id, a.sharePath.split("/").pop()!, "accept", "Maria Alvarez");
    const b = await estimateAtCustomer();
    await decidePublicEstimate(orgId, b.id, b.sharePath.split("/").pop()!, "accept", "Maria Alvarez");
    await markEstimatePaid({ actorUserId: OWNER, orgId, estimateId: b.id, note: "card over the phone" });

    const won = await withTenant(orgId, (tx) => wonRevenueCents(tx));
    expect(won).toEqual({ acceptedCents: 940_693, paidCents: 940_693, accepted: 1, paid: 1 });

    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    const report = await weeklyReport({ actorUserId: OWNER, orgId });
    expect(report.wonPaidCents).toBe(940_693);
    expect(report.wonCount).toBe(2);
  });
});

describe("cancellation and isolation", () => {
  it("accepted work can't be cancelled; a draft can", async () => {
    const est = await makeEstimate();
    await cancelEstimate({ actorUserId: OWNER, orgId, estimateId: est.id });
    expect((await listEstimates({ actorUserId: OWNER, orgId }))[0]!.status).toBe("cancelled");

    const accepted = await estimateAtCustomer();
    await decidePublicEstimate(orgId, accepted.id, accepted.sharePath.split("/").pop()!, "accept", "Maria Alvarez");
    await expect(cancelEstimate({ actorUserId: OWNER, orgId, estimateId: accepted.id })).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/can't be cancelled/),
    });
  });

  it("another org cannot see, send, cancel, or pay this org's estimates", async () => {
    const est = await estimateAtCustomer();
    const token = est.sharePath.split("/").pop()!;
    const otherOrg = (await createOrg({ actorUserId: OUTSIDER, name: "Other Co" })).orgId;
    await setFeatureFlag({ actorUserId: OUTSIDER, orgId: otherOrg, flag: "commerce", enabled: true });

    await expect(listEstimates({ actorUserId: OUTSIDER, orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await listEstimates({ actorUserId: OUTSIDER, orgId: otherOrg })).toHaveLength(0);
    await expect(sendEstimate({ actorUserId: OUTSIDER, orgId: otherOrg, estimateId: est.id, sharePath: est.sharePath })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(cancelEstimate({ actorUserId: OUTSIDER, orgId: otherOrg, estimateId: est.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(markEstimatePaid({ actorUserId: OUTSIDER, orgId: otherOrg, estimateId: est.id, note: "cash in hand" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getPublicEstimate(otherOrg, est.id, token)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("the token-only public link (/e/<org>/<token>)", () => {
  it("resolves via the hash index and behaves exactly like the id+token form", async () => {
    const est = await estimateAtCustomer();
    const token = est.sharePath.split("/").pop()!;

    // No estimate id needed — the URL the customer gets resolves on its own.
    const view = await getPublicEstimateByLink(orgId, token);
    expect(view.id).toBe(est.id);
    expect(view.status).toBe("viewed");
    expect(view.totalCents).toBe(940693);

    const accepted = await decidePublicEstimateByLink(orgId, token, "accept", "Maria Alvarez");
    expect(accepted).toMatchObject({ id: est.id, status: "accepted", payment: { mode: "mock", url: null } });
  });

  it("never leaks whether a token exists: bad, unknown, and cross-org links all 404", async () => {
    const est = await estimateAtCustomer();
    const token = est.sharePath.split("/").pop()!;

    await expect(getPublicEstimateByLink(orgId, "not-a-token")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getPublicEstimateByLink(orgId, "0".repeat(64))).rejects.toMatchObject({ code: "NOT_FOUND" });
    const stranger = (await createOrg({ actorUserId: OUTSIDER, name: "Link Co" })).orgId;
    await expect(getPublicEstimateByLink(stranger, token)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(decidePublicEstimateByLink(stranger, token, "decline")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a draft estimate's token resolves but stays undecidable until sent", async () => {
    const est = await makeEstimate();
    const token = est.sharePath.split("/").pop()!;
    const view = await getPublicEstimateByLink(orgId, token);
    expect(view.status).toBe("draft");
    await expect(decidePublicEstimateByLink(orgId, token, "accept", "Maria Alvarez")).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("the share link is provably this estimate's", () => {
  it("sendEstimate refuses a link whose token doesn't match the estimate", async () => {
    const est = await makeEstimate();
    const other = await makeEstimate();
    const wrongToken = other.sharePath.split("/").pop()!;
    await expect(
      sendEstimate({ actorUserId: OWNER, orgId, estimateId: est.id, sharePath: `/e/${orgId}/${wrongToken}` }, OPEN),
    ).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringMatching(/doesn't match this estimate/) });
    await expect(
      sendEstimate({ actorUserId: OWNER, orgId, estimateId: est.id, sharePath: `/e/${orgId}/${"1".repeat(64)}` }, OPEN),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("a draft with a lost token gets a fresh link; the old one dies", async () => {
    const est = await makeEstimate();
    const oldToken = est.sharePath.split("/").pop()!;

    const fresh = await refreshEstimateLink({ actorUserId: OWNER, orgId, estimateId: est.id });
    expect(fresh.sharePath).toMatch(new RegExp(`^/e/${orgId}/[0-9a-f]{64}$`));
    const newToken = fresh.sharePath.split("/").pop()!;
    expect(newToken).not.toBe(oldToken);

    // The old token now resolves to nothing; the new one resolves.
    await expect(getPublicEstimateByLink(orgId, oldToken)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const view = await getPublicEstimateByLink(orgId, newToken);
    expect(view.id).toBe(est.id);

    // And the fresh link is the one sendEstimate accepts.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      await expect(sendEstimate({ actorUserId: OWNER, orgId, estimateId: est.id, sharePath: est.sharePath }, OPEN)).rejects.toMatchObject({ code: "VALIDATION" });
      const sent = await sendEstimate({ actorUserId: OWNER, orgId, estimateId: est.id, sharePath: fresh.sharePath }, OPEN);
      expect(sent.approvalId).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refresh refuses once the estimate has left draft, and refuses non-managers", async () => {
    const est = await estimateAtCustomer();
    await expect(refreshEstimateLink({ actorUserId: OWNER, orgId, estimateId: est.id })).rejects.toMatchObject({ code: "CONFLICT" });
    const draft = await makeEstimate();
    await expect(refreshEstimateLink({ actorUserId: VIEWER, orgId, estimateId: draft.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(refreshEstimateLink({ actorUserId: OUTSIDER, orgId, estimateId: draft.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
