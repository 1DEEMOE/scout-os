import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closePool, incomingDocuments, invoices, memoryRecords, paymentDestinations, paymentDetailChanges, withTenant } from "@wos/db";
import {
  COMMERCIAL_PLANS,
  ComplianceBlocked,
  FLAGS,
  FOUNDING_OFFER,
  OPERATOR_SWITCHED_FEATURES,
  PRICE_COMPARISONS,
  analyzeIncomingDocument,
  approveWeatherDraft,
  assessPayment,
  claimFoundingOffer,
  clearPaymentAssessment,
  createOrg,
  domainRelation,
  draftWeatherOutreach,
  flagOn,
  listReceipts,
  markJobPaid,
  monthlyReport,
  noteWeatherConsent,
  operatorSetPlan,
  packLicenseOk,
  outreachKind,
  prepareCall,
  recordSmsConsent,
  recordVoiceMinutes,
  reportToHtml,
  reportToPdf,
  queueMonthlyReportEmail,
  releaseMonthlyReport,
  requestPlanUpgrade,
  resetNwsCache,
  saveServiceArea,
  scorePaymentEvidence,
  sendSmsGuarded,
  setNwsFetchForTests,
  smsSegmentCount,
  usageCapSummary,
  vendorAmountOutlier,
  consumeCapped,
} from "../src/index";
import { getMailSender } from "../src/mail/sender";
import { resetDb, seedUser } from "../../db/test/helpers";

const FLAGS_ALL = Object.values(FLAGS);

function setFlags(on: boolean) {
  for (const name of FLAGS_ALL) {
    if (on) process.env[name] = "1";
    else delete process.env[name];
  }
}

async function job(orgId: string, id: string, status = "done") {
  const now = new Date().toISOString();
  await withTenant(orgId, (tx) =>
    tx.insert(memoryRecords).values({
      tenantId: orgId,
      layer: "org",
      scopeRef: `job:${id}`,
      trust: "verified",
      createdByUser: "owner",
      content: JSON.stringify({
        v: 1,
        id,
        tenantId: orgId,
        packId: "auto_glass",
        customerName: "Ada Lovelace",
        customerEmail: "ada@example.test",
        customerPhone: null,
        answers: {},
        jurisdiction: "intrastate",
        status,
        crew: [],
        scheduledFor: null,
        createdBy: "owner",
        createdAt: now,
        updatedAt: now,
        sentAt: null,
      }),
    }),
  );
  return id;
}

describe("batch 2 plans and scores", () => {
  it("keeps every flag off unless the env var is exactly 1", () => {
    setFlags(false);
    for (const name of FLAGS_ALL) expect(flagOn(name)).toBe(false);
    process.env[FLAGS.paymentFraud] = "true";
    expect(flagOn(FLAGS.paymentFraud)).toBe(false);
    process.env[FLAGS.paymentFraud] = "1";
    expect(flagOn(FLAGS.paymentFraud)).toBe(true);
    delete process.env[FLAGS.paymentFraud];
  });

  it("publishes three prices, the founding seat, and dated comparisons", () => {
    // Lead Engine pricing (milestone 5): $49 / $149 / $299.
    expect(COMMERCIAL_PLANS.map((p) => [p.id, p.label, p.monthlyCents])).toEqual([
      ["starter", "Starter", 4900],
      ["growth", "Growth", 14900],
      ["scout_pro", "Pro", 29900],
    ]);
    expect(FOUNDING_OFFER).toMatchObject({ planId: "growth", monthlyCents: 14900, months: 12, seats: 10, chargesCard: false });
    expect(OPERATOR_SWITCHED_FEATURES.length).toBeGreaterThan(3);
    for (const row of PRICE_COMPARISONS) {
      expect(row.text.toLowerCase()).toContain("as of");
      expect(row.asOf).toBe("2026-12-01");
      expect(row.source).toMatch(/^https:\/\//);
    }
  });

  it("scores checks, screenshots, remittances, and mismatches", () => {
    const clean = scorePaymentEvidence({
      kind: "check",
      payerName: "Ada",
      customerName: "Ada Lovelace",
      amountCents: 5000,
      expectedAmountCents: 5000,
      payee: "Nodwright Glass",
    });
    expect(clean.blocksPaid).toBe(false);
    const mismatch = scorePaymentEvidence({
      kind: "check",
      payerName: "Bob",
      customerName: "Ada Lovelace",
      amountCents: 100,
      expectedAmountCents: 5000,
      payee: "Shop",
      wordsCents: 900,
    });
    expect(mismatch.flags).toEqual(expect.arrayContaining(["payer_mismatch", "amount_mismatch", "check_words_differ"]));
    expect(mismatch.blocksPaid).toBe(true);
    expect(scorePaymentEvidence({ kind: "payment_screenshot", payerName: "Ada", customerName: "Ada", amountCents: 1, expectedAmountCents: 1 }).flags).toContain("screenshot_missing_time");
    expect(scorePaymentEvidence({ kind: "remittance", payerName: "", customerName: "Ada", amountCents: 1, expectedAmountCents: 1 }).flags).toContain("remittance_incomplete");
    expect(scorePaymentEvidence({ kind: "check", payerName: "Ada", customerName: "Ada", amountCents: 1, expectedAmountCents: 1, payee: "Shop", imageEdited: true }).flags).toContain("image_edited");
  });

  it("counts SMS segments and renders a report as HTML and PDF", () => {
    expect(smsSegmentCount("a".repeat(160))).toBe(1);
    expect(smsSegmentCount("a".repeat(161))).toBe(2);
    const report = {
      period: "2026-12",
      leads: 2,
      bookedJobs: 1,
      revenueCents: 5000,
      attributedRevenueCents: 5000,
      reviews: 1,
      reviewsRequested: 0,
      reviewsReceived: 0,
      missedCallsRecovered: 0,
      responseTimeSeconds: 40,
      hoursSavedMinutes: 6,
      hoursSavedNote: "Estimate: 6 minutes per succeeded morning briefing. Not a timesheet.",
      generatedAt: "2026-12-01T00:00:00.000Z",
    };
    expect(reportToHtml(report, "Ada Glass")).toContain("Ada Glass");
    expect(reportToHtml(report, "Ada Glass")).toContain("$50.00");
    const pdf = new TextDecoder().decode(reportToPdf(report, "Ada Glass"));
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("%%EOF");
  });

  it("classifies hail, freeze, and wind and ignores unrelated alerts", () => {
    expect(outreachKind("Severe Thunderstorm Warning", "Hail 1 inch")).toBe("hail");
    expect(outreachKind("Heat Advisory", "Excessive heat")).toBe("heat");
    expect(outreachKind("Freeze Warning", "Hard freeze tonight")).toBe("freeze");
    expect(outreachKind("High Wind Warning", "Wind 60 mph")).toBe("wind");
    expect(outreachKind("Flood Warning", "River flood")).toBeNull();
    expect(domainRelation("paypa1.com", "paypal.com")).toBe("lookalike");
    expect(domainRelation("example.com", "other.test")).toBe("different");
    expect(vendorAmountOutlier(1000, [100, 110, 90])).toBe(true);
    expect(packLicenseOk("moving", "interstate", {})).toEqual({ ok: false, missing: "usdot_number" });
    expect(packLicenseOk("moving", "interstate", { usdot_number: "1234567", mc_number: "654321", business_address: "1 Main St" }).ok).toBe(true);
    expect(packLicenseOk("moving", "intrastate", {}).missing).toBe("business_address");
    expect(packLicenseOk("moving", "intrastate", { business_address: "1 Main St" }).ok).toBe(true);
  });
});

describe("batch 2 shop operations", () => {
  let orgId: string;

  beforeEach(async () => {
    await resetDb();
    await seedUser("owner", "owner@example.test");
    await seedUser("outsider", "outsider@example.test");
    orgId = (await createOrg({ actorUserId: "owner", name: "Ada Glass" })).orgId;
    setFlags(false);
    resetNwsCache();
  });

  afterAll(async () => {
    setFlags(false);
    setNwsFetchForTests(undefined);
    await closePool();
  });

  it("holds a mismatched check, then lets a manager clear it before the job is recorded paid", async () => {
    setFlags(true);
    const jobId = await job(orgId, "job-pay");
    const invoiceId = await withTenant(orgId, async (tx) => {
      const [row] = await tx
        .insert(invoices)
        .values({ tenantId: orgId, provider: "fake", externalId: "in_1", status: "open", amountDueCents: 8000, customerEmail: "ada@example.test", customerName: "Ada Lovelace" })
        .returning({ id: invoices.id });
      return row!.id;
    });
    const scored = await assessPayment({
      actorUserId: "owner",
      orgId,
      jobId,
      invoiceId,
      kind: "check",
      payerName: "Someone Else",
      amountCents: 100,
      payee: "Ada Glass",
      instrumentNumber: "1001",
    });
    expect(scored.blocksPaid).toBe(true);
    expect(scored.reasons.join(" ")).toMatch(/payer|amount/);
    await expect(markJobPaid({ actorUserId: "owner", orgId, jobId, invoiceId })).rejects.toMatchObject({ code: "CONFLICT" });
    const stillOpen = await withTenant(orgId, (tx) => tx.select({ status: invoices.status }).from(invoices).where(eq(invoices.id, invoiceId)));
    expect(stillOpen[0]?.status).toBe("open");
    const cleared = await clearPaymentAssessment({ actorUserId: "owner", orgId, jobId });
    expect(cleared.markedPaid).toBe(false);
    const paid = await markJobPaid({ actorUserId: "owner", orgId, jobId, invoiceId });
    expect(paid).toMatchObject({ paid: true, charged: false });
    const after = await withTenant(orgId, (tx) => tx.select({ status: invoices.status }).from(invoices).where(eq(invoices.id, invoiceId)));
    expect(after[0]?.status).toBe("paid");
    await expect(assessPayment({ actorUserId: "outsider", orgId, jobId, kind: "check", amountCents: 1, payerName: "Ada" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    setFlags(false);
    await expect(markJobPaid({ actorUserId: "owner", orgId, jobId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("drafts a hail message for past customers and does not send it", async () => {
    setFlags(true);
    const mail = getMailSender() as { sent?: unknown[] };
    const before = mail.sent?.length ?? 0;
    let userAgent = "";
    setNwsFetchForTests(async (_url, init) => {
      userAgent = new Headers(init?.headers).get("user-agent") ?? "";
      return new Response(
        JSON.stringify({
          features: [{ id: "nws-hail-1", properties: { event: "Severe Thunderstorm Warning", headline: "Hail reported", areaDesc: "Dallas County, TX", effective: "2026-12-01T18:00:00Z" } }],
        }),
        { status: 200 },
      );
    });
    await saveServiceArea({ actorUserId: "owner", orgId, states: ["TX"], counties: [{ state: "TX", county: "Dallas" }] });
    await withTenant(orgId, (tx) => tx.insert(memoryRecords).values({
      tenantId: orgId, layer: "org", scopeRef: "speed:pack", content: JSON.stringify({ id: "auto_glass" }), trust: "user", createdByUser: "owner",
    }));
    await job(orgId, "job-hail", "done");
    const none = await draftWeatherOutreach({ actorUserId: "owner", orgId });
    expect(none.drafts).toHaveLength(0);
    await noteWeatherConsent({ actorUserId: "owner", orgId, jobId: "job-hail", county: "Dallas", state: "TX", evidence: "Agreed on the paid invoice to hear about storms." });
    const drafted = await draftWeatherOutreach({ actorUserId: "owner", orgId });
    expect(drafted.sent).toBe(false);
    expect(drafted.drafts).toHaveLength(1);
    expect(drafted.drafts[0]).toMatchObject({ kind: "hail", segment: "glass_and_roof", customerCount: 1, status: "pending_approval" });
    expect(drafted.drafts[0]!.body.toLowerCase()).toContain("does not send");
    expect(userAgent.length).toBeGreaterThan(5);
    const approved = await approveWeatherDraft({ actorUserId: "owner", orgId, draftId: drafted.drafts[0]!.id });
    expect(approved).toEqual({ id: drafted.drafts[0]!.id, status: "approved_unsent", sent: false });
    expect(mail.sent?.length ?? 0).toBe(before);
  });

  it("stores a compliance receipt and blocks quiet hours, opt-out, and missing consent", async () => {
    setFlags(true);
    const noon = new Date("2026-06-15T16:00:00Z");
    const night = new Date("2026-06-15T03:00:00Z");
    await recordSmsConsent({ actorUserId: "owner", orgId, phone: "+13145550100", evidence: "Customer agreed in person" });
    await withTenant(orgId, (tx) =>
      sendSmsGuarded(tx, orgId, undefined, { to: "+13145550100", body: "Hello from the shop", purpose: "customer_requested", idempotencyKey: "sms-ok" }, {
        templateId: "tpl",
        senderId: "owner",
        timezone: "America/Chicago",
        basis: "stored",
        now: noon,
      }),
    );
    const rows = await listReceipts({ actorUserId: "owner", orgId });
    expect(rows[0]).toMatchObject({ channel: "sms", outcome: "allowed", consentSource: "recorded_sms_consent", quiet: "open", optedOut: false, templateId: "tpl", senderId: "owner" });
    await expect(
      withTenant(orgId, (tx) =>
        sendSmsGuarded(tx, orgId, undefined, { to: "+13145550100", body: "Too late", purpose: "customer_requested", idempotencyKey: "sms-night" }, {
          templateId: "tpl",
          senderId: "owner",
          timezone: "America/Chicago",
          basis: "stored",
          now: night,
        }),
      ),
    ).rejects.toBeInstanceOf(ComplianceBlocked);
    const kept = await listReceipts({ actorUserId: "owner", orgId });
    expect(kept.some((r) => r.reason === "quiet_hours")).toBe(true);
    await withTenant(orgId, (tx) =>
      tx.insert(memoryRecords).values({
        tenantId: orgId,
        layer: "org",
        scopeRef: "speed:stop:+13145550199",
        content: JSON.stringify({ at: noon.toISOString() }),
        trust: "user",
        createdByUser: "owner",
      }),
    );
    await withTenant(orgId, (tx) =>
      tx.insert(memoryRecords).values({
        tenantId: orgId,
        layer: "org",
        scopeRef: "speed:consent:+13145550199",
        content: JSON.stringify({ at: noon.toISOString() }),
        trust: "user",
        createdByUser: "owner",
      }),
    );
    await expect(
      withTenant(orgId, (tx) =>
        sendSmsGuarded(tx, orgId, undefined, { to: "+13145550199", body: "Nope", purpose: "customer_requested", idempotencyKey: "sms-stop" }, {
          templateId: "tpl",
          senderId: "owner",
          timezone: "America/Chicago",
          basis: "stored",
          now: noon,
        }),
      ),
    ).rejects.toMatchObject({ reason: "opted_out" });
    await expect(
      withTenant(orgId, (tx) => sendSmsGuarded(tx, orgId, undefined, { to: "+13145550100", body: "x", purpose: "customer_requested", idempotencyKey: "sms-missing" })),
    ).rejects.toMatchObject({ reason: "compliance_context_required" });
    await expect(prepareCall({ actorUserId: "owner", orgId, to: "+13145550999", templateId: "call", timezone: "America/Chicago", now: noon })).rejects.toMatchObject({ code: "CONFLICT" });
    const call = await prepareCall({ actorUserId: "owner", orgId, to: "+13145550100", templateId: "call", timezone: "America/Chicago", now: noon });
    expect(call).toMatchObject({ placed: false, provider: "none", allowed: true, reason: "no_voice_provider" });
    const other = (await createOrg({ actorUserId: "owner", name: "Other Shop" })).orgId;
    expect(await listReceipts({ actorUserId: "owner", orgId: other })).toEqual([]);
    await expect(listReceipts({ actorUserId: "outsider", orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("builds a monthly report from leads, jobs, paid invoices, and reviews", async () => {
    setFlags(true);
    const now = new Date();
    const arrived = new Date(now.getTime() - 40_000).toISOString();
    await job(orgId, "job-report", "booked");
    await withTenant(orgId, async (tx) => {
      await tx.insert(memoryRecords).values({
        tenantId: orgId,
        layer: "org",
        scopeRef: "speed:lead:one",
        trust: "user",
        createdByUser: "owner",
        content: JSON.stringify({ arrivedAt: arrived, firstResponseAt: now.toISOString(), purpose: "first_response" }),
      });
      await tx.insert(memoryRecords).values({
        tenantId: orgId,
        layer: "org",
        scopeRef: "review:one",
        trust: "user",
        createdByUser: "owner",
        content: JSON.stringify({ at: now.toISOString() }),
      });
      await tx.insert(invoices).values({
        tenantId: orgId,
        provider: "fake",
        externalId: "in_paid",
        status: "paid",
        amountDueCents: 5000,
        customerEmail: "ada@example.test",
      });
      await tx.insert(memoryRecords).values({
        tenantId: orgId, layer: "org", scopeRef: "review-request:job-report", trust: "user", createdByUser: "owner",
        content: JSON.stringify({ v: 1, status: "sent", at: now.toISOString() }),
      });
      await tx.insert(memoryRecords).values({
        tenantId: orgId, layer: "org", scopeRef: "review-inbound:one", trust: "user", createdByUser: "owner",
        content: JSON.stringify({ v: 1, createdAt: now.toISOString() }),
      });
      await tx.insert(memoryRecords).values({
        tenantId: orgId, layer: "org", scopeRef: "speed:lead:missed", trust: "user", createdByUser: "owner",
        content: JSON.stringify({ source: "missed_call", outcome: "sent", arrivedAt: arrived, firstResponseAt: now.toISOString() }),
      });
    });
    const report = await monthlyReport({ actorUserId: "owner", orgId });
    expect(report.leads).toBe(2);
    expect(report.bookedJobs).toBe(1);
    expect(report.revenueCents).toBe(5000);
    expect(report.attributedRevenueCents).toBe(5000);
    expect(report.reviews).toBe(1);
    expect(report.reviewsRequested).toBe(1);
    expect(report.reviewsReceived).toBe(1);
    expect(report.missedCallsRecovered).toBe(1);
    const mail = getMailSender() as { sent?: unknown[] };
    const before = mail.sent?.length ?? 0;
    const queued = await queueMonthlyReportEmail({ actorUserId: "owner", orgId });
    expect(queued.sent).toBe(false);
    expect(mail.sent?.length ?? 0).toBe(before);
    const sent = await withTenant(orgId, (tx) => releaseMonthlyReport(tx, orgId, report.period));
    expect(sent.sent).toBe(true);
    expect((mail.sent?.length ?? 0) > before).toBe(true);
    expect(report.responseTimeSeconds).toBe(40);
    expect(report.hoursSavedNote).toMatch(/Estimate/);
    setFlags(false);
    await expect(monthlyReport({ actorUserId: "owner", orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("flags a lookalike vendor domain, an outlier against that vendor, and a recent bank change", async () => {
    setFlags(true);
    const dest = crypto.randomUUID();
    await withTenant(orgId, async (tx) => {
      await tx.insert(paymentDestinations).values({
        id: dest, tenantId: orgId, kind: "vendor", label: "Acme Supply", accountLast4: "1234", ciphertext: "sealed", createdBy: "owner",
      });
      await tx.insert(paymentDetailChanges).values({
        tenantId: orgId, kind: "vendor", destinationId: dest, label: "Acme Supply", proposedAccountLast4: "9999", proposedCiphertext: "sealed", source: "user", createdBy: "owner",
      });
      for (const cents of [1000, 1100, 900]) {
        await tx.insert(incomingDocuments).values({
          tenantId: orgId, kind: "invoice", vendorName: "Acme Supply", amountCents: cents, riskFlags: [], riskScore: 0, status: "cleared", createdBy: "owner",
        });
      }
    });
    const flagged = await analyzeIncomingDocument({
      actorUserId: "owner",
      orgId,
      kind: "invoice",
      vendorName: "Acme Supply",
      vendorEmail: "ap@paypa1.com",
      amountCents: 9000,
      senderDomain: "paypa1.com",
      expectedDomain: "paypal.com",
      destinationId: dest,
    });
    expect(flagged.riskFlags).toEqual(expect.arrayContaining(["lookalike_domain", "vendor_amount_outlier", "bank_recently_changed"]));
    expect(flagged.approvalRequestId).toBeTruthy();
    setFlags(false);
    const quiet = await analyzeIncomingDocument({
      actorUserId: "owner",
      orgId,
      kind: "invoice",
      vendorName: "Other Supply",
      amountCents: 100,
      senderDomain: "paypa1.com",
      expectedDomain: "paypal.com",
    });
    expect(quiet.riskFlags).not.toContain("lookalike_domain");
    expect(quiet.riskFlags).toContain("domain_mismatch");
  });

  it("warns at 80 percent, stops at 100 percent, and does not charge an upgrade or a founding seat", async () => {
    setFlags(true);
    await operatorSetPlan(orgId, "starter", "test");
    await withTenant(orgId, (tx) => consumeCapped(tx, orgId, "ai", 159, "owner"));
    const warned = await withTenant(orgId, (tx) => consumeCapped(tx, orgId, "ai", 1, "owner"));
    expect(warned.warning).toBe(true);
    expect(warned.used).toBe(160);
    await withTenant(orgId, (tx) => consumeCapped(tx, orgId, "ai", 40, "owner"));
    await expect(withTenant(orgId, (tx) => consumeCapped(tx, orgId, "ai", 1, "owner"))).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
    const summary = await usageCapSummary({ actorUserId: "owner", orgId });
    expect(summary.ai).toMatchObject({ used: 200, limit: 200, stopped: true });
    const voice = await recordVoiceMinutes({ actorUserId: "owner", orgId, minutes: 10 });
    expect(voice).toMatchObject({ placed: false, used: 10, limit: 60 });
    const ask = await requestPlanUpgrade({ actorUserId: "owner", orgId, planId: "growth" });
    expect(ask).toEqual({ charged: false, changed: false, requested: "growth" });
    const claim = await claimFoundingOffer({ actorUserId: "owner", orgId });
    expect(claim).toMatchObject({ claimed: true, charged: false, plan: "growth" });
    const again = await claimFoundingOffer({ actorUserId: "owner", orgId });
    expect(again.already).toBe(true);
    for (let i = 0; i < 9; i++) {
      const id = (await createOrg({ actorUserId: "owner", name: `Founding ${i}` })).orgId;
      await claimFoundingOffer({ actorUserId: "owner", orgId: id });
    }
    const late = (await createOrg({ actorUserId: "owner", name: "Late" })).orgId;
    await expect(claimFoundingOffer({ actorUserId: "owner", orgId: late })).rejects.toMatchObject({ code: "CONFLICT" });
    setFlags(false);
    const off = await withTenant(orgId, (tx) => consumeCapped(tx, orgId, "ai", 1, "owner"));
    expect(off.enforced).toBe(false);
  });
});
