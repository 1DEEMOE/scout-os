import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closePool, organizations, withTenant } from "@wos/db";
import {
  AppError,
  analyzeIncomingDocument,
  comparisonRows,
  createOrg,
  customerInAlert,
  domainRelation,
  draftWeatherOutreach,
  grantUsageTopup,
  licenseOk,
  listBatch2Flags,
  prepareMonthlyReport,
  recordSmsConsent,
  recordWeatherCustomer,
  releaseMonthlyReport,
  reportPdf,
  resetNwsCache,
  sendSmsGuarded,
  setBatch2Flag,
  setNwsFetchForTests,
  stopBoss,
  vendorAmountOutlier,
  writePackId,
  ConsoleMailSender,
  resetMockSms,
  setMailSenderForTests,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

let orgId: string;

/** A fixed-offset zone where the current UTC hour is 15:00 locally, so quiet hours are open. */
function openZone(now = new Date()): string {
  let offset = 15 - now.getUTCHours();
  while (offset > 14) offset -= 24;
  while (offset < -12) offset += 24;
  if (offset === 0) return "UTC";
  return `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
}

beforeEach(async () => {
  await resetDb();
  resetMockSms();
  resetNwsCache();
  await seedUser("owner", "owner@example.test");
  await seedUser("outsider", "outsider@example.test");
  orgId = (await createOrg({ actorUserId: "owner", name: "Batch Two" })).orgId;
  await withTenant(orgId, (tx) => tx.update(organizations).set({ timezone: openZone() }).where(eq(organizations.id, orgId)));
});

afterAll(async () => {
  setNwsFetchForTests(undefined);
  await stopBoss();
  await closePool();
});

describe("payment fraud extras", () => {
  it("spots a lookalike domain and a vendor's own outlier only when the flag is on", async () => {
    expect(domainRelation("paypal.com", "paypal.com")).toBe("same");
    expect(domainRelation("paypa1.com", "paypal.com")).toBe("lookalike");
    expect(domainRelation("example.com", "paypal.com")).toBe("different");
    expect(vendorAmountOutlier(50_000, [1000, 1200, 1100])).toBe(true);
    expect(vendorAmountOutlier(1100, [1000, 1200, 1100])).toBe(false);

    const quiet = await analyzeIncomingDocument({
      actorUserId: "owner", orgId, kind: "invoice", vendorName: "Acme Glass", vendorEmail: "ap@paypa1.com",
      documentNumber: "INV-1", amountCents: 50_000, expectedDomain: "paypal.com",
    });
    expect(quiet.riskFlags).not.toContain("lookalike_domain");

    await setBatch2Flag({ actorUserId: "owner", orgId, flag: "payment_fraud", enabled: true });
    for (const amount of [1000, 1100, 1200]) {
      await analyzeIncomingDocument({
        actorUserId: "owner", orgId, kind: "invoice", vendorName: "Acme Glass", vendorEmail: "ap@acme.test",
        documentNumber: `HIST-${amount}`, amountCents: amount, expectedDomain: "acme.test",
      });
    }
    const flagged = await analyzeIncomingDocument({
      actorUserId: "owner", orgId, kind: "invoice", vendorName: "Acme Glass", vendorEmail: "ap@paypa1.com",
      documentNumber: "INV-BIG", amountCents: 80_000, expectedDomain: "paypal.com",
    });
    expect(flagged.riskFlags).toEqual(expect.arrayContaining(["lookalike_domain", "vendor_amount_outlier"]));
    expect(flagged.approvalRequestId).toBeTruthy();
    await expect(analyzeIncomingDocument({ actorUserId: "outsider", orgId, kind: "invoice", vendorName: "X", amountCents: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("weather drafts", () => {
  it("drafts only for a consented customer inside the alert county and does not send", async () => {
    await setBatch2Flag({ actorUserId: "owner", orgId, flag: "weather_outreach", enabled: true });
    await withTenant(orgId, (tx) => writePackId(tx, orgId, "roofing", "owner"));
    await recordWeatherCustomer({
      actorUserId: "owner", orgId, name: "Ada Roof", email: "ada@example.test", zip: "75201",
      consent: "email", evidence: "She asked for storm checks on the invoice.",
    });
    setNwsFetchForTests(async () => new Response(JSON.stringify({
      features: [{ id: "alert-1", properties: { event: "Severe Thunderstorm Warning", headline: "Hail up to quarter size", areaDesc: "Dallas County, TX", effective: "2026-06-01T12:00:00Z" } }],
    }), { status: 200, headers: { "content-type": "application/geo+json" } }));
    const mail = new ConsoleMailSender();
    setMailSenderForTests(mail);
    const result = await draftWeatherOutreach({ actorUserId: "owner", orgId });
    expect(result.drafts).toBe(1);
    expect(mail.sent).toHaveLength(0);
    expect(customerInAlert({ county: "Dallas", state: "TX" }, { id: "a", event: "Hail", area: "Dallas County, TX", effective: "", headline: "" })).toBe(true);
    expect(customerInAlert({ county: "Tarrant", state: "TX" }, { id: "a", event: "Hail", area: "Dallas County, TX", effective: "", headline: "" })).toBe(false);
  });
});

describe("compliance receipts and caps", () => {
  it("blocks a text without consent, receipts the block, and allows one that passes", async () => {
    await setBatch2Flag({ actorUserId: "owner", orgId, flag: "compliance_receipts", enabled: true });
    await expect(withTenant(orgId, (tx) => sendSmsGuarded(tx, orgId, undefined, {
      to: "+14045550100", body: "Hello there", idempotencyKey: "no-consent",
    }))).rejects.toBeInstanceOf(AppError);

    await recordSmsConsent({ actorUserId: "owner", orgId, phone: "+14045550100", evidence: "Signed the work order" });
    const sent = await withTenant(orgId, (tx) => sendSmsGuarded(tx, orgId, undefined, {
      to: "+14045550100",
      body: "Glass Co: Your visit is set. Reply HELP for help. Reply STOP to opt out.",
      idempotencyKey: "ok-1",
    }));
    expect(sent.mock).toBe(true);
  });

  it("stops at the placeholder cap and allows an owner top-up, with no automatic overage", async () => {
    await setBatch2Flag({ actorUserId: "owner", orgId, flag: "usage_caps", enabled: true });
    await setBatch2Flag({ actorUserId: "owner", orgId, flag: "compliance_receipts", enabled: true });
    await recordSmsConsent({ actorUserId: "owner", orgId, phone: "+14045550100", evidence: "Signed the work order" });
    const body = "Glass Co: Hello. Reply HELP for help. Reply STOP to opt out.";
    for (let i = 0; i < 100; i++) {
      await withTenant(orgId, (tx) => sendSmsGuarded(tx, orgId, undefined, { to: "+14045550100", body, idempotencyKey: `cap-${i}` }));
    }
    await expect(withTenant(orgId, (tx) => sendSmsGuarded(tx, orgId, undefined, { to: "+14045550100", body, idempotencyKey: "cap-over" }))).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
    await grantUsageTopup({ actorUserId: "owner", orgId, metric: "sms", units: 1 });
    const after = await withTenant(orgId, (tx) => sendSmsGuarded(tx, orgId, undefined, { to: "+14045550100", body, idempotencyKey: "cap-topup" }));
    expect(after.mock).toBe(true);
    expect(licenseOk("moving", "interstate", {})).toEqual({ ok: false, reason: "usdot_missing" });
    expect(licenseOk("moving", "interstate", { usdot_number: "123" }).ok).toBe(true);
  });
});

describe("monthly report and pricing slots", () => {
  it("prepares a report that names untracked reviews and emails only on release", async () => {
    await setBatch2Flag({ actorUserId: "owner", orgId, flag: "monthly_report", enabled: true });
    const mail = new ConsoleMailSender();
    setMailSenderForTests(mail);
    const prepared = await prepareMonthlyReport({ actorUserId: "owner", orgId, period: "2026-12" });
    expect(prepared.approvalId).toBeTruthy();
    expect(mail.sent).toHaveLength(0);
    const pdf = reportPdf("Batch Two", {
      period: "2026-12", leads: 0, missedCallsRecovered: 0, reviewsRequested: "not_tracked", reviewsReceived: "not_tracked",
      bookingsConfirmed: 0, invoicesMarkedPaidCents: 0,
    });
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    await withTenant(orgId, (tx) => releaseMonthlyReport(tx, orgId, "2026-12", "owner@example.test"));
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("owner@example.test");
  });

  it("leaves comparison prices empty until config supplies verified figures", () => {
    const rows = comparisonRows("");
    expect(rows.map((r) => r.competitor)).toContain("Jobber");
    expect(rows.every((r) => r.verified === false && r.theirPrice === null)).toBe(true);
    const filled = comparisonRows(JSON.stringify([{ competitor: "Jobber", theirPrice: "$199", ourPrice: "$99", asOf: "2026-12-01", source: "Vendor page checked by the owner" }]));
    expect(filled.find((r) => r.competitor === "Jobber")).toMatchObject({ verified: true, theirPrice: "$199" });
    expect(filled.find((r) => r.competitor === "Podium")!.verified).toBe(false);
  });
});

describe("flags", () => {
  it("starts off and hides another workspace", async () => {
    expect(await listBatch2Flags({ actorUserId: "owner", orgId })).toMatchObject({ payment_fraud: false, usage_caps: false });
    await expect(listBatch2Flags({ actorUserId: "outsider", orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
