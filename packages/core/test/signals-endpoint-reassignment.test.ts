/**
 * P1-2 closure (pure contract tests): AccountSid + called-number checks establish endpoint COMPATIBILITY, not
 * historical tenant ownership. No persistent endpoint assignments exist in Phase 1; Phase 3 must enforce them.
 */
import twilio from "twilio";
import { describe, expect, it } from "vitest";
import { configuredPublicUrl, Keyring, normalizePhone, SecretKey, twilioSmsEvent, verifyTwilioRequest } from "../src/signals/verification";
import { fakeKey, rejects, TENANT_A, TENANT_B } from "./signals-helpers";

const TOKEN = "synthetic-twilio-auth-token-0001", URL_ = "https://hooks.example.com/api/sms";
const ACCOUNT = "AC" + "0".repeat(32);
const P = { AccountSid: ACCOUNT, MessageSid: "SM" + "a1".repeat(16), From: "+14155552671", To: "+14155550100", SmsStatus: "received" };
const verified = () => verifyTwilioRequest({ authToken: SecretKey.fromToken(TOKEN), url: configuredPublicUrl(URL_), contentType: "application/x-www-form-urlencoded", rawBody: new URLSearchParams(P).toString(), signatureHeader: twilio.getExpectedTwilioSignature(TOKEN, URL_, P) });
const ring = new Keyring({ 1: fakeKey(1) }, 1);
const integ = (tenantId: string, sourceRef: string) => ({ tenantId, sourceRef, expectedAccountSid: ACCOUNT, expectedTo: normalizePhone(P.To), keyring: ring });
const T0 = new Date("2026-01-05T09:00:00.000Z"), T1 = new Date("2026-10-10T09:00:00.000Z");

describe("endpoint compatibility is not historical ownership", () => {
  it("a verified request is accepted under EVERY integration whose account and number match, whichever tenant owns the number now", () => {
    const v = verified();
    const underA = twilioSmsEvent(v, integ(TENANT_A, "acct-main-a"), { receivedAt: T0 });
    const underB = twilioSmsEvent(v, integ(TENANT_B, "acct-main-b"), { receivedAt: T0 });
    expect(underA.tenantId).toBe(TENANT_A);
    expect(underB.tenantId).toBe(TENANT_B); // the library cannot tell which tenant owned the number
    expect(underA.contactKey?.hmac).not.toBe(underB.contactKey?.hmac); // at least the two tenants never share contact keys
  });
  it("a historically valid request replayed later under the number's NEW tenant still yields an event: ownership is the caller's trusted input", () => {
    const v = verified();
    const old = twilioSmsEvent(v, integ(TENANT_A, "acct-main-a"), { receivedAt: T0 });
    const afterMove = twilioSmsEvent(v, integ(TENANT_B, "acct-main-b"), { receivedAt: T1 });
    expect(old.externalEventId).toBe(afterMove.externalEventId);
    expect(afterMove.tenantId).toBe(TENANT_B);
    expect(afterMove.dimensions.intent.verifiedFreshIntent).toBe(false); // and it is never fresh intent (P0-1)
  });
  it("the request itself carries no tenant, generation or interval: the event's tenant comes only from the supplied integration", () => {
    const v = verified();
    expect(Object.keys(v.params).sort()).toEqual(["AccountSid", "From", "MessageSid", "SmsStatus", "To"]);
    const e = twilioSmsEvent(v, integ(TENANT_A, "acct-main-a"), { receivedAt: T0 });
    expect(Object.keys(e)).not.toEqual(expect.arrayContaining(["endpointGeneration", "ownershipInterval", "assignmentId"]));
  });
  it("compatibility still rejects other accounts and other numbers (what it DOES establish)", () => {
    const v = verified();
    rejects(() => twilioSmsEvent(v, { ...integ(TENANT_A, "x"), expectedAccountSid: "AC" + "1".repeat(32) }, { receivedAt: T0 }), "endpoint_mismatch");
    rejects(() => twilioSmsEvent(v, { ...integ(TENANT_A, "x"), expectedTo: normalizePhone("+14155550199") }, { receivedAt: T0 }), "endpoint_mismatch");
  });
  it("an account-only mapping (no number) is compatible with every number on the account: documented as the weakest mapping", () => {
    const v = verified();
    const e = twilioSmsEvent(v, { ...integ(TENANT_A, "x"), expectedTo: null }, { receivedAt: T0 });
    expect(e.tenantId).toBe(TENANT_A);
  });
});
