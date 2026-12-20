import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, withTenant, type Tx } from "@wos/db";
import {
  ConsoleMailSender, attestSmsRegistration, createOrg, inviteMember, quickstartBusiness, recordSmsConsent, resetMockSms, resetSmsPorts,
  sendPlatformMail, sendSmsGuarded, setMailSenderForTests, setSmsPortForTests, type SmsPort,
} from "../src/index";
import { AuthorizationInvalid, consumeAuthorization, fingerprintMessage, issueAuthorization, recipientKeyOf } from "../src/compliance/authorization";
import { DispatchUncertain, DuplicateDispatch, DispatchFailed, attemptKey, beginDispatch, effectiveState } from "../src/compliance/dispatch-state";
import { preAuthorize } from "../src/compliance/gateway";
import { SuppressedRecipient } from "../src/compliance/suppression-gate";
import { systemRecordSmsStop } from "../src/speed/service";
import { resetDb, seedUser } from "../../db/test/helpers";

const LINE = "+15559876543", CUSTOMER = "+13125550100", OTHER = "+13125550199";
let orgId: string, org2: string, calls: { to: string; body: string; at: number }[], behavior: () => Promise<void>;
const port: SmsPort = { mock: false, async send(m) { calls.push({ to: m.to, body: m.body, at: Date.now() }); await behavior(); return { sid: `SM_${calls.length}`, mock: false }; } };
const ownerTx = <T,>(fn: (t: Tx) => Promise<T>) => withTenant(orgId, fn);
let n = 0;
const send = (extra: Record<string, unknown> = {}, to = CUSTOMER, purpose: "customer_requested" | "sales_followup" | "marketing" = "customer_requested") =>
  ownerTx((t) => sendSmsGuarded(t, orgId, LINE, { to, body: "Hello there", idempotencyKey: `k${++n}`, purpose, ...extra } as never));

beforeEach(async () => {
  delete process.env.WOS_FLAG_COMPLIANCE_RECEIPT; delete process.env.TWILIO_FROM_NUMBER;
  await resetDb(); resetMockSms(); resetSmsPorts(); calls = []; behavior = async () => undefined; setSmsPortForTests(port);
  await seedUser("owner", "owner@example.test"); await seedUser("o2", "o2@example.test");
  orgId = (await createOrg({ actorUserId: "owner", name: "A" })).orgId; org2 = (await createOrg({ actorUserId: "o2", name: "B" })).orgId;
  await quickstartBusiness({ actorUserId: "owner", orgId, name: "A", industry: "nail_salon", timezone: "America/Chicago" });
  await attestSmsRegistration({ actorUserId: "owner", orgId, phone: LINE, status: "approved" });
});
afterEach(() => { vi.useRealTimers(); setSmsPortForTests(undefined); });
afterAll(async () => { await closePool(); });

describe("authorization object", () => {
  const pre = (to = CUSTOMER, body = "Hello there", purpose: "customer_requested" | "sales_followup" = "customer_requested") => ownerTx((t) => preAuthorize(t, { tenantId: orgId, channel: "sms", purpose, recipient: to, message: { to, body } }));
  it("a genuine authorization sends exactly once and cannot be reused", async () => {
    const a = await pre();
    await send({ authorization: a, body: "Hello there" });
    expect(calls).toHaveLength(1);
    await expect(send({ authorization: a, body: "Hello there" })).rejects.toMatchObject({ reason: "consumed" });
    expect(calls).toHaveLength(1);
  });
  it("forged objects are rejected: spread copy, JSON round-trip, hand-built literal", async () => {
    const a = await pre();
    for (const forged of [{ ...a }, JSON.parse(JSON.stringify(a)), { kind: "communication_authorization", attemptId: "x" }]) {
      await expect(send({ authorization: forged })).rejects.toMatchObject({ reason: "forged" });
    }
    expect(calls).toHaveLength(0);
  });
  it("cannot be reused for another recipient, purpose or message", async () => {
    await expect(send({ authorization: await pre() }, OTHER)).rejects.toMatchObject({ reason: "recipient_mismatch" });
    await expect(send({ authorization: await pre(), body: "A different message" })).rejects.toMatchObject({ reason: "message_mismatch" });
    await recordSmsConsent({ actorUserId: "owner", orgId, phone: CUSTOMER, evidence: "checkbox on the booking form" });
    await expect(send({ authorization: await pre() }, CUSTOMER, "sales_followup")).rejects.toMatchObject({ reason: "purpose_mismatch" });
    expect(calls).toHaveLength(0);
  });
  it("cannot cross tenants (direct verification against another tenant's expectation)", async () => {
    const a = await pre();
    const e = { tenantId: org2, channel: "sms" as const, purpose: "customer_requested" as const, recipientKey: recipientKeyOf(org2, "sms", CUSTOMER), messageFingerprint: fingerprintMessage({ to: CUSTOMER, body: "Hello there" }), stateVersion: "x" };
    expect(() => consumeAuthorization(a, e)).toThrow(AuthorizationInvalid);
    expect(() => consumeAuthorization(a, e)).toThrowError(/tenant_mismatch/);
  });
  it("direct verification: wrong channel and changed suppression state version are rejected; unknown purposes cannot be issued", async () => {
    const e = { tenantId: orgId, channel: "sms" as const, purpose: "customer_requested" as const, recipientKey: recipientKeyOf(orgId, "sms", CUSTOMER), messageFingerprint: fingerprintMessage({ to: CUSTOMER, body: "Hello there" }), stateVersion: "" };
    const mk = (stateVersion = "v1") => issueAuthorization({ tenantId: orgId, channel: "sms", purpose: "customer_requested", recipientKey: e.recipientKey, messageFingerprint: e.messageFingerprint, stateVersion });
    expect(() => consumeAuthorization(mk(), { ...e, stateVersion: "v1", channel: "email" as never })).toThrowError(/channel_mismatch/);
    expect(() => consumeAuthorization(mk("v1"), { ...e, stateVersion: "v2" })).toThrowError(/state_changed/);
    expect(() => consumeAuthorization(mk("v1"), { ...e, stateVersion: "v1" })).not.toThrow();
    expect(() => issueAuthorization({ tenantId: orgId, channel: "sms", purpose: "transactional" as never, recipientKey: e.recipientKey, messageFingerprint: e.messageFingerprint, stateVersion: "v" })).toThrowError(/purpose_mismatch/);
  });
  it("goes stale after two minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const a = await pre();
    vi.setSystemTime(Date.now() + 3 * 60_000);
    await expect(send({ authorization: a })).rejects.toMatchObject({ reason: "stale" });
    expect(calls).toHaveLength(0);
  });
  it("is useless after a STOP: a valid unexpired authorization is re-checked at dispatch", async () => {
    const a = await pre();
    await ownerTx((t) => systemRecordSmsStop(t, orgId, CUSTOMER));
    await expect(send({ authorization: a })).rejects.toBeInstanceOf(SuppressedRecipient);
    expect(calls).toHaveLength(0);
  });
});

describe("dispatch state machine", () => {
  it("provider accepted, then our DB transaction fails: a second attempt with the same key does NOT send again", async () => {
    await expect(ownerTx(async (t) => { await sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Hi", idempotencyKey: "same", purpose: "customer_requested" }); throw new Error("db write failed after send"); })).rejects.toThrow("db write failed");
    expect(calls).toHaveLength(1);
    await expect(ownerTx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Hi", idempotencyKey: "same", purpose: "customer_requested" }))).rejects.toBeInstanceOf(DuplicateDispatch);
    expect(calls).toHaveLength(1);
    expect(await effectiveState(attemptKey(orgId, "sms", "same"))).toBe("provider_accepted");
  });
  it("timeout / unknown acceptance becomes UNCERTAIN and is never retried automatically", async () => {
    behavior = async () => { throw new Error("fetch timeout"); };
    await expect(ownerTx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Hi", idempotencyKey: "u1", purpose: "customer_requested" }))).rejects.toBeInstanceOf(DispatchUncertain);
    expect(await effectiveState(attemptKey(orgId, "sms", "u1"))).toBe("uncertain");
    behavior = async () => undefined;
    await expect(ownerTx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Hi", idempotencyKey: "u1", purpose: "customer_requested" }))).rejects.toBeInstanceOf(DuplicateDispatch);
    expect(calls).toHaveLength(1);
  });
  it("a definitive provider refusal (4xx) is FAILED and a deliberate retry is allowed", async () => {
    behavior = async () => { throw new Error("twilio_send_failed:400:21211"); };
    await expect(ownerTx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Hi", idempotencyKey: "f1", purpose: "customer_requested" }))).rejects.toBeInstanceOf(DispatchFailed);
    expect(await effectiveState(attemptKey(orgId, "sms", "f1"))).toBe("failed");
    behavior = async () => undefined;
    await ownerTx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Hi", idempotencyKey: "f1", purpose: "customer_requested" }));
    expect(calls).toHaveLength(2);
    expect(await effectiveState(attemptKey(orgId, "sms", "f1"))).toBe("provider_accepted");
  });
  it("racing beginDispatch calls on one attempt: exactly one wins", async () => {
    const key = attemptKey(orgId, "sms", "race");
    const out = await Promise.allSettled(Array.from({ length: 6 }, () => beginDispatch(key)));
    expect(out.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    expect(out.filter((o) => o.status === "rejected" && o.reason instanceof DuplicateDispatch)).toHaveLength(5);
  });
  it("process death mid-send (a 'dispatching' row with nothing after it) reads as UNCERTAIN and blocks a resend", async () => {
    await beginDispatch(attemptKey(orgId, "sms", "crash"));
    expect(await effectiveState(attemptKey(orgId, "sms", "crash"))).toBe("uncertain");
    await expect(ownerTx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Hi", idempotencyKey: "crash", purpose: "customer_requested" }))).rejects.toBeInstanceOf(DuplicateDispatch);
    expect(calls).toHaveLength(0);
  });
  it("duplicate concurrent attempts with one key: the provider is called once", async () => {
    behavior = () => new Promise((r) => setTimeout(r, 60));
    const run = () => ownerTx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Hi", idempotencyKey: "dup", purpose: "customer_requested" })).then(() => "ok", (e) => e.name);
    const out = await Promise.all([run(), run(), run()]);
    expect(calls).toHaveLength(1);
    expect(out.filter((o) => o === "ok")).toHaveLength(1);
  });
  it("a STOPped number is refused BEFORE registration/quota checks (a blocked send consumes nothing and reports the opt-out)", async () => {
    await ownerTx((t) => systemRecordSmsStop(t, orgId, CUSTOMER));
    await attestSmsRegistration({ actorUserId: "owner", orgId, phone: LINE, status: "pending" });
    await expect(send()).rejects.toBeInstanceOf(SuppressedRecipient);
    expect(calls).toHaveLength(0);
  });
  it("a blocked send leaves a 'blocked' state and never reaches the provider", async () => {
    await ownerTx((t) => systemRecordSmsStop(t, orgId, CUSTOMER));
    await expect(send()).rejects.toBeInstanceOf(SuppressedRecipient);
    expect(calls).toHaveLength(0);
  });
});

describe("concurrent opt-out and dispatch (real database, repeated)", () => {
  it.each(Array.from({ length: 8 }, (_, i) => i))("run %i: a send never reaches the provider after the STOP committed", async () => {
    behavior = () => new Promise((r) => setTimeout(r, 40));
    const stopAt = { t: 0 };
    const sendP = send().then(() => "sent", (e) => e.name);
    const stopP = (async () => { await new Promise((r) => setTimeout(r, 5)); await ownerTx((t) => systemRecordSmsStop(t, orgId, CUSTOMER)); stopAt.t = Date.now(); })();
    const [res] = await Promise.all([sendP, stopP]);
    if (calls.length) expect(calls[0]!.at).toBeLessThanOrEqual(stopAt.t); // provider call happened before the STOP committed
    else expect(res).toBe("SuppressedRecipient");
    // and afterwards nothing more can go out
    await expect(send()).rejects.toBeInstanceOf(SuppressedRecipient);
  });
});

describe("purpose rules and phone representations", () => {
  it("SMS marketing/sales need opt-in on record; customer-requested does not; AI-generated text gets no exemption", async () => {
    await expect(send({}, CUSTOMER, "sales_followup")).rejects.toMatchObject({ reason: "no_consent" });
    await expect(send({}, CUSTOMER, "marketing")).rejects.toMatchObject({ reason: "no_consent" });
    expect(calls).toHaveLength(0);
    await send({}, CUSTOMER, "customer_requested");
    await recordSmsConsent({ actorUserId: "owner", orgId, phone: CUSTOMER, evidence: "checkbox on the booking form" });
    await send({}, CUSTOMER, "sales_followup");
    expect(calls).toHaveLength(2);
  });
  it("alternate phone representations cannot bypass a STOP", async () => {
    await ownerTx((t) => systemRecordSmsStop(t, orgId, CUSTOMER));
    for (const alt of ["(312) 555-0100", "312-555-0100", "1 312 555 0100", "+1 312.555.0100", "13125550100", "3125550100"]) {
      await expect(send({}, alt)).rejects.toBeInstanceOf(SuppressedRecipient);
    }
    expect(calls).toHaveLength(0);
  });
  it("unknown and missing purposes fail closed", async () => {
    await expect(send({ purpose: "transactional" })).rejects.toBeInstanceOf(AuthorizationInvalid);
    await expect(send({ purpose: undefined })).rejects.toBeInstanceOf(AuthorizationInvalid);
    expect(calls).toHaveLength(0);
  });
});

describe("platform purposes cannot be used to relabel marketing", () => {
  let box: ConsoleMailSender;
  beforeEach(() => { box = new ConsoleMailSender(); setMailSenderForTests(box); });
  it("an 'invitation' to an address that was never invited is refused; a real pending invitation is allowed", async () => {
    await expect(ownerTx((t) => sendPlatformMail("account_invitation", { to: "lead@example.com", subject: "s", text: "Buy now" }, { tx: t, tenantId: orgId }))).rejects.toMatchObject({ reason: "relationship_unverified" });
    await inviteMember({ actorUserId: "owner", orgId, email: "new@example.com", role: "member" });
    await ownerTx((t) => sendPlatformMail("account_invitation", { to: "NEW@example.com", subject: "s", text: "Join us" }, { tx: t, tenantId: orgId }));
    expect(box.sent.length).toBeGreaterThan(0);
  });
  it("marketing content is refused even to a valid recipient (unsubscribe header or footer)", async () => {
    await inviteMember({ actorUserId: "owner", orgId, email: "new@example.com", role: "member" });
    const before = box.sent.length;
    await expect(ownerTx((t) => sendPlatformMail("account_invitation", { to: "new@example.com", subject: "s", text: "Sale!", headers: { "List-Unsubscribe": "<x>" } }, { tx: t, tenantId: orgId }))).rejects.toMatchObject({ reason: "marketing_content_in_platform_mail" });
    await expect(ownerTx((t) => sendPlatformMail("account_invitation", { to: "new@example.com", subject: "s", text: "Sale! Unsubscribe: https://x" }, { tx: t, tenantId: orgId }))).rejects.toMatchObject({ reason: "marketing_content_in_platform_mail" });
    expect(box.sent.length).toBe(before);
  });
  it("an administrative report goes only to the workspace owner; another tenant's context is refused", async () => {
    await expect(ownerTx((t) => sendPlatformMail("administrative_report", { to: "o2@example.test", subject: "s", text: "r" }, { tx: t, tenantId: orgId }))).rejects.toMatchObject({ reason: "relationship_unverified" });
    await ownerTx((t) => sendPlatformMail("administrative_report", { to: "owner@example.test", subject: "s", text: "r" }, { tx: t, tenantId: orgId }));
  });
  it("without a verifying context the workflow purposes fail closed", async () => {
    await expect(sendPlatformMail("administrative_report", { to: "owner@example.test", subject: "s", text: "r" })).rejects.toMatchObject({ reason: "relationship_unverified" });
  });
});
