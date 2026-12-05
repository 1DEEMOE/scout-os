import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, contacts, suppressionList, withTenant } from "@wos/db";
import {
  ConsoleMailSender, MailBlocked, attestSmsRegistration, createOrg, recordCommunicationConsent, recordSmsConsent, resetMockSms, resetSmsPorts,
  revokeCommunicationConsent, sendCustomerMail, sendSmsGuarded, setMailSenderForTests, setSmsPortForTests, type SmsPort,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

/** Purpose-specific commercial authorization (conservative development policy; not legal certification). */
const LINE = "+15559876543", PHONE = "+13125550100", MAIL = "ada@example.com", UNSUB = { "List-Unsubscribe": "<https://x.test/u>" };
let org: string, box: ConsoleMailSender, sms: { to: string }[];
const port: SmsPort = { mock: false, async send(m) { sms.push(m); return { sid: `SM${sms.length}`, mock: false }; } };
let n = 0;
beforeEach(async () => {
  delete process.env.WOS_FLAG_COMPLIANCE_RECEIPT;
  await resetDb(); resetMockSms(); resetSmsPorts(); sms = []; setSmsPortForTests(port); box = new ConsoleMailSender(); setMailSenderForTests(box);
  await seedUser("o1", "o1@example.test");
  org = (await createOrg({ actorUserId: "o1", name: "A Co" })).orgId;
  await attestSmsRegistration({ actorUserId: "o1", orgId: org, phone: LINE, status: "approved" });
});
afterEach(() => { vi.useRealTimers(); setSmsPortForTests(undefined); });
afterAll(async () => { await closePool(); });
const mail = (purpose: Parameters<typeof sendCustomerMail>[2], to = MAIL, headers: Record<string, string> | undefined = UNSUB) =>
  withTenant(org, (t) => sendCustomerMail(t, org, purpose, { to, subject: "s", text: "t", ...(headers ? { headers } : {}) }, { idempotencyKey: `m${++n}` }));
const text = (purpose: "marketing" | "sales_followup" | "review_request" | "customer_requested", to = PHONE) =>
  withTenant(org, (t) => sendSmsGuarded(t, org, LINE, { to, body: "Hello", idempotencyKey: `s${++n}`, purpose }));
const known = (email: string, source: "manual" | "agent" | "crm_sync" = "manual") => withTenant(org, (t) => t.insert(contacts).values({ tenantId: org, name: "Known", email, source }));
const consent = (purpose: "marketing" | "sales_followup" | "review_request" | "all_commercial", extra: { expiresAt?: Date; channel?: "email" | "sms"; contact?: string } = {}) =>
  recordCommunicationConsent({ actorUserId: "o1", orgId: org, channel: extra.channel ?? "email", contact: extra.contact ?? MAIL, purpose, evidence: "ticked the box on the web form", ...(extra.expiresAt ? { expiresAt: extra.expiresAt } : {}) });

describe("commercial email authorization", () => {
  it("an unsubscribe header is not consent", async () => {
    await expect(mail("marketing")).rejects.toMatchObject({ reason: "no_consent" });
    expect(box.sent).toHaveLength(0);
  });
  it("a publicly discovered / scored prospect is not consent (any contact source, any lead score)", async () => {
    await known(MAIL, "agent");                       // e.g. a contact an agent discovered; the score never reaches the gateway and cannot matter
    for (const p of ["marketing", "sales_followup", "review_request"] as const) await expect(mail(p)).rejects.toMatchObject({ reason: "no_consent" });
    expect(box.sent).toHaveLength(0);
  });
  it("an existing customer without marketing authorization: service mail yes, commercial mail no", async () => {
    await known(MAIL);
    await mail("customer_requested", MAIL, undefined);
    await expect(mail("marketing")).rejects.toMatchObject({ reason: "no_consent" });
    await expect(mail("review_request")).rejects.toMatchObject({ reason: "no_consent" });
    expect(box.sent).toHaveLength(1);
  });
  it("a fabricated customer relationship: customer-driven labels do not reach a stranger", async () => {
    for (const p of ["customer_requested", "appointment_update", "service_notification"] as const) await expect(mail(p, "stranger@example.com", undefined)).rejects.toMatchObject({ reason: "no_relationship" });
    expect(box.sent).toHaveLength(0);
  });
  it("permission is purpose-specific: marketing consent does not authorize a review request; all_commercial covers all", async () => {
    await consent("marketing");
    await mail("marketing");
    await expect(mail("review_request")).rejects.toMatchObject({ reason: "no_consent" });
    await expect(mail("sales_followup")).rejects.toMatchObject({ reason: "no_consent" });
    await consent("all_commercial");
    await mail("review_request"); await mail("sales_followup");
    expect(box.sent).toHaveLength(3);
  });
  it("permission is channel-specific: SMS consent does not authorize email, and email consent does not authorize SMS", async () => {
    await recordSmsConsent({ actorUserId: "o1", orgId: org, phone: PHONE, evidence: "Signed the work order" });
    await text("marketing");
    expect(sms).toHaveLength(1);
    await expect(mail("marketing", "ada@example.com")).rejects.toMatchObject({ reason: "no_consent" });
    await consent("all_commercial", { contact: "bo@example.com" });
    await mail("marketing", "bo@example.com");
    await expect(text("marketing", "+13125550177")).rejects.toThrow();            // different person, never consented
    await consent("all_commercial", { channel: "email", contact: "+13125550188".replace("+", "") + "@example.com" });
    await expect(text("marketing", "+13125550188")).rejects.toThrow();            // an email consent never becomes an SMS consent
  });
  it("expired and revoked consent stop authorizing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-05T16:00:00Z"));
    await consent("marketing", { expiresAt: new Date("2026-12-05T18:00:00Z") });
    await mail("marketing");
    vi.setSystemTime(new Date("2026-12-05T19:00:00Z"));
    await expect(mail("marketing")).rejects.toMatchObject({ reason: "no_consent" });          // expired
    vi.setSystemTime(new Date("2026-12-05T16:30:00Z"));
    await consent("marketing"); await mail("marketing");
    await revokeCommunicationConsent({ actorUserId: "o1", orgId: org, channel: "email", contact: MAIL, purpose: "marketing" });
    await expect(mail("marketing")).rejects.toMatchObject({ reason: "no_consent" });          // revoked
  });
  it("AI-generated follow-up gets no exemption: a sales follow-up without recorded consent is blocked on both channels", async () => {
    await expect(mail("sales_followup")).rejects.toMatchObject({ reason: "no_consent" });
    await expect(text("sales_followup")).rejects.toThrow();
    expect(sms).toHaveLength(0); expect(box.sent).toHaveLength(0);
  });
  it("suppression overrides every positive signal, and consent cannot be recorded over an opt-out", async () => {
    await known(MAIL); await consent("all_commercial");
    await mail("marketing");
    await withTenant(org, (t) => t.insert(suppressionList).values({ tenantId: org, channel: "email", value: MAIL, reason: "opt_out", addedBy: "test" }));
    for (const p of ["marketing", "customer_requested"] as const) await expect(mail(p)).rejects.toMatchObject({ reason: "suppressed" });
    await expect(consent("marketing")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(box.sent).toHaveLength(1);
  });
  it("unknown purposes fail closed", async () => {
    await expect(mail("transactional" as never)).rejects.toBeInstanceOf(MailBlocked);
  });
});
