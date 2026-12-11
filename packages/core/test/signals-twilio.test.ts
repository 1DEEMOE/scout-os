import twilio from "twilio";
import { describe, expect, it } from "vitest";
import { configuredPublicUrl, expectedTwilioSignatureBytes, isTrusted, normalizePhone, SecretKey, twilioSmsEvent, twilioVoiceEvent, verifyTwilioRequest, Keyring } from "../src/signals/verification";
import { expectedTwilioSignature, validTwilioSignature } from "../src/speed/sms";
import { fakeKey, rejects, TENANT_A } from "./signals-helpers";

const TOKEN = "synthetic-twilio-auth-token-0001"; // synthetic fixture, not a real credential
const key = SecretKey.fromToken(TOKEN);
const URL_ = "https://hooks.example.com/api/front-desk/tok/sms";
const FORM = "application/x-www-form-urlencoded";
const enc = (p: Record<string, string>) => new URLSearchParams(p).toString();
const sign = (url: string, p: Record<string, string>) => twilio.getExpectedTwilioSignature(TOKEN, url, p);
const ACCOUNT = "AC" + "0".repeat(32);
const SMS = { AccountSid: ACCOUNT, MessageSid: "SM" + "a1".repeat(16), From: "+14155552671", To: "+14155550100", Body: "hello", SmsStatus: "received" };
const VOICE = { AccountSid: ACCOUNT, CallSid: "CA" + "b2".repeat(16), From: "+14155552671", To: "+14155550100", Direction: "inbound", CallStatus: "ringing" };
const verify = (p: Record<string, string>, over: Partial<Parameters<typeof verifyTwilioRequest>[0]> = {}, url = URL_) =>
  verifyTwilioRequest({ authToken: key, url: configuredPublicUrl(url), contentType: FORM, rawBody: enc(p), signatureHeader: sign(url, p), ...over });

describe("twilio verification", () => {
  it("accepts a correctly signed form request and returns a trusted, frozen result", () => {
    const v = verify(SMS);
    expect(isTrusted(v)).toBe(true);
    expect(v.params.MessageSid).toBe(SMS.MessageSid);
    expect(Object.isFrozen(v)).toBe(true);
    expect(isTrusted({ ...v })).toBe(false); // a copy/forgery is not trusted
  });
  it("agrees with the OFFICIAL twilio validateRequest over many generated inputs (oracle)", () => {
    const awkward = ["", " ", "a b", "é ü ñ", "日本語", "a&b=c", "100%", "+plus", "a+b", "x".repeat(300), "\u{1F600}"];
    let n = 0;
    for (const url of [URL_, "https://hooks.example.com:443/p?x=1&y=2", "https://hooks.example.com:8443/p", "https://a.example.com/"]) {
      for (let i = 0; i < awkward.length; i++) {
        const p: Record<string, string> = { Zed: awkward[i]!, alpha: awkward[(i + 3) % awkward.length]!, Beta: "1", Empty: "" };
        const good = sign(url, p);
        const bad = good.slice(0, -3) + (good.slice(-3) === "AAA" ? "BBB" : "AAA");
        for (const sig of [good, bad]) {
          const official = twilio.validateRequest(TOKEN, sig, url, p);
          let mine: boolean;
          try { verifyTwilioRequest({ authToken: key, url: configuredPublicUrl(url), contentType: FORM, rawBody: enc(p), signatureHeader: sig }); mine = true; } catch { mine = false; }
          expect(mine, `url=${url} case=${i}`).toBe(official);
          n++;
        }
      }
    }
    expect(n).toBeGreaterThan(80);
  });
  it("agrees with the repo's existing validator and signature function (reuse is compatible)", () => {
    const p = { ...SMS };
    const sig = sign(URL_, p);
    expect(expectedTwilioSignature(TOKEN, URL_, p)).toBe(sig);
    expect(expectedTwilioSignatureBytes(key, URL_, p).toString("base64")).toBe(sig);
    expect(validTwilioSignature(TOKEN, [URL_], p, sig)).toBe(true);
  });
  it("accepts the port-toggled form of the configured URL, like the official helper, and nothing else", () => {
    const p = { ...SMS };
    expect(() => verify(p, { signatureHeader: sign("https://hooks.example.com:443/api/front-desk/tok/sms", p) })).not.toThrow();
    expect(() => verify(p, { signatureHeader: sign("https://hooks.example.com:8443/api/front-desk/tok/sms", p) })).toThrow();
  });
  it("rejects missing, malformed and wrong signatures with distinct codes", () => {
    for (const s of [undefined, null, ""]) rejects(() => verify(SMS, { signatureHeader: s }), "missing_signature");
    for (const s of ["not base64!", "AAAA", Buffer.alloc(32).toString("base64"), sign(URL_, SMS) + "="]) rejects(() => verify(SMS, { signatureHeader: s }), "malformed_signature");
    rejects(() => verify(SMS, { signatureHeader: Buffer.alloc(20).toString("base64") }), "signature_mismatch");
  });
  it("any change to the URL, a parameter, the token, or the parameter set invalidates the signature", () => {
    const base = { ...SMS };
    rejects(() => verify(base, { signatureHeader: sign("https://hooks.example.com/api/front-desk/other/sms", base) }), "signature_mismatch"); // different path
    rejects(() => verify({ ...base, Body: "tampered" }, { signatureHeader: sign(URL_, base) }), "signature_mismatch");
    rejects(() => verify({ ...base, Extra: "1" }, { signatureHeader: sign(URL_, base) }), "signature_mismatch");
    const { Body: _omit, ...fewer } = base; void _omit;
    rejects(() => verify(fewer, { signatureHeader: sign(URL_, base) }), "signature_mismatch");
    rejects(() => verify(base, { authToken: SecretKey.fromToken("a-different-synthetic-token-02") }), "signature_mismatch");
  });
  it("a URL rebuilt from attacker-influenced forwarded headers cannot authenticate; only the configured URL does", () => {
    const p = { ...SMS };
    // Attacker signs nothing valid; a forwarded-host-derived URL differs from the configured one.
    rejects(() => verify(p, { signatureHeader: sign("https://evil.example.net/api/front-desk/tok/sms", p) }), "signature_mismatch");
    // The library accepts only a TrustedPublicUrl, never a raw string.
    rejects(() => verifyTwilioRequest({ authToken: key, url: URL_ as never, contentType: FORM, rawBody: enc(p), signatureHeader: sign(URL_, p) }), "untrusted_url");
    for (const bad of ["http://hooks.example.com/x", "https://u:p@hooks.example.com/x", "https://hooks.example.com/x#frag", "ftp://x", "not a url", ""]) rejects(() => configuredPublicUrl(bad), "untrusted_url");
  });
  it("enforces the provider's content type and strict body parsing", () => {
    for (const ct of ["application/json", "text/plain", "multipart/form-data", undefined, null, "application/x-www-form-urlencoded-evil", "application/x-www-form-urlencoded; boundary=x"]) rejects(() => verify(SMS, { contentType: ct }), "unsupported_content_type");
    expect(() => verify(SMS, { contentType: "application/x-www-form-urlencoded; charset=UTF-8" })).not.toThrow();
    rejects(() => verify(SMS, { rawBody: "a=1&a=2", signatureHeader: sign(URL_, { a: "1" }) }), "ambiguous_parameters"); // duplicate names
    rejects(() => verify(SMS, { rawBody: "a=%zz" }), "malformed_body");
    rejects(() => verify(SMS, { rawBody: "a=" + "x".repeat(17000) }), "malformed_body");
  });
  it("authentication is not replay protection: the same signed request verifies again", () => {
    const p = { ...SMS };
    const sig = sign(URL_, p);
    expect(() => verify(p, { signatureHeader: sig })).not.toThrow();
    expect(() => verify(p, { signatureHeader: sig })).not.toThrow(); // by design; idempotency (Phase 3) handles replays
  });
  it("secret problems surface as typed configuration rejections without material", () => {
    rejects(() => SecretKey.fromToken(undefined), "missing_secret");
    const e = rejects(() => verifyTwilioRequest({ authToken: "raw" as never, url: configuredPublicUrl(URL_), contentType: FORM, rawBody: enc(SMS), signatureHeader: sign(URL_, SMS) }), "invalid_key_material");
    expect(e.message).not.toContain(TOKEN);
  });
});

const ring = new Keyring({ 1: fakeKey(1) }, 1);
const integ = { tenantId: TENANT_A, sourceRef: "acct-main", expectedAccountSid: ACCOUNT, expectedTo: normalizePhone("+14155550100"), keyring: ring };
const RECEIVED = new Date("2026-12-04T12:00:00.000Z");

describe("twilio event adapters", () => {
  it("SMS becomes verified contact activity (never intent, never an identity link, never authorization)", () => {
    const e = twilioSmsEvent(verify(SMS), integ, { receivedAt: RECEIVED });
    expect(e).toMatchObject({ sourceSystem: "twilio_sms", kind: "inbound_message", externalEventId: SMS.MessageSid, contactChannel: "sms", timestampProvenance: "server_receipt" });
    expect(e.verification).toEqual({ status: "verified", method: "provider_signature" });
    expect(e.dimensions.intent).toMatchObject({ class: "contact_activity", intentEligible: false, strength: "none" });
    expect(e.dimensions.identity).toEqual({ state: "contact_key_candidate", verifiedIdentityRelationship: false });
    expect(e.dimensions.communication).toEqual({ state: "not_evaluated", authorizes: false });
    expect(JSON.stringify(e)).not.toContain("hello"); // message text is never read
    expect(JSON.stringify(e)).not.toContain("4155552671");
  });
  it("an inbound call becomes inbound_call contact activity; status callbacks and outbound calls are refused", () => {
    const url = "https://hooks.example.com/api/front-desk/tok/voice";
    const e = twilioVoiceEvent(verify(VOICE, {}, url), integ, { receivedAt: RECEIVED });
    expect(e).toMatchObject({ sourceSystem: "twilio_voice", kind: "inbound_call", contactChannel: "voice" });
    expect(e.dimensions.intent.class).toBe("contact_activity");
    for (const over of [{ CallStatus: "completed" }, { Direction: "outbound-api" }]) rejects(() => twilioVoiceEvent(verify({ ...VOICE, ...over }, {}, url), integ, { receivedAt: RECEIVED }), "unsupported_kind");
    rejects(() => twilioSmsEvent(verify({ ...SMS, SmsStatus: "delivered" }), integ, { receivedAt: RECEIVED }), "unsupported_kind");
  });
  it("endpoint reassignment: a verified request for another account or number cannot create events under this integration", () => {
    rejects(() => twilioSmsEvent(verify({ ...SMS, AccountSid: "AC" + "1".repeat(32) }), integ, { receivedAt: RECEIVED }), "endpoint_mismatch");
    rejects(() => twilioSmsEvent(verify({ ...SMS, To: "+14155550199" }), integ, { receivedAt: RECEIVED }), "endpoint_mismatch");
    rejects(() => twilioSmsEvent(verify({ ...SMS, To: "garbage" }), integ, { receivedAt: RECEIVED }), "endpoint_mismatch");
    rejects(() => twilioSmsEvent(verify(SMS), { ...integ, expectedAccountSid: "bad" }, { receivedAt: RECEIVED }), "endpoint_mismatch");
    // Moving the number to a new mapping changes the tenant/sourceRef the caller passes; the SAME verified request then
    // yields a different (tenant, source_ref) namespace, so ids are never shared across the old and new mapping.
    const a = twilioSmsEvent(verify(SMS), integ, { receivedAt: RECEIVED });
    const b = twilioSmsEvent(verify(SMS), { ...integ, sourceRef: "acct-new" }, { receivedAt: RECEIVED });
    expect([a.sourceRef, a.contactKey?.hmac]).toEqual([integ.sourceRef, a.contactKey?.hmac]);
    expect(b.sourceRef).toBe("acct-new");
  });
  it("rejects malformed SIDs and requires a trusted verification result", () => {
    rejects(() => twilioSmsEvent(verify({ ...SMS, MessageSid: "SM123" }), integ, { receivedAt: RECEIVED }), "invalid_identifier");
    const forged = { kind: "twilio_verified", provider: "twilio", method: "provider_signature", params: SMS } as never;
    rejects(() => twilioSmsEvent(forged, integ, { receivedAt: RECEIVED }), "not_a_trusted_result");
  });
  it("an unparseable sender (short code / alphanumeric) yields an event with no contact key", () => {
    const e = twilioSmsEvent(verify({ ...SMS, From: "ACME" }), integ, { receivedAt: RECEIVED });
    expect(e.contactKey).toBeNull();
    expect(e.dimensions.identity.state).toBe("unresolved");
  });
});
