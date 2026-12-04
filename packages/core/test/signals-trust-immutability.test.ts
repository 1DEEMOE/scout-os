/**
 * P0-2 closure: a trusted verification result must still be what was verified when it is consumed.
 * These are UNIT tests of the in-process registry; they do not claim process isolation (see trust.ts).
 */
import twilio from "twilio";
import { describe, expect, it } from "vitest";
import {
  buildFormEvent, buildVerifiedEvent, configuredPublicUrl, isTrusted, Keyring, normalizePhone, resolveOccurrence, SecretKey, signWebhook,
  toInsertRow, twilioSmsEvent, verifySignedWebhook, verifyTwilioRequest, type SignalEvent,
} from "../src/signals/verification";
import { fakeKey, rejects, TENANT_A, TENANT_B } from "./signals-helpers";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const ts = String(Math.floor(NOW.getTime() / 1000));
const mk = () => {
  const endpoint = { id: "crm-main", path: "/hooks/crm", secrets: [fakeKey(4)] };
  return verifySignedWebhook({ endpoint, method: "POST", rawBody: "{}", signatureHeader: signWebhook(endpoint, endpoint.secrets[0]!, "POST", ts, "{}"), timestampHeader: ts, now: NOW });
};
const TOKEN = "synthetic-twilio-auth-token-0001", URL_ = "https://hooks.example.com/api/sms";
const P = { AccountSid: "AC" + "0".repeat(32), MessageSid: "SM" + "a1".repeat(16), From: "+14155552671", To: "+14155550100", SmsStatus: "received" };
const mkTwilio = (rawBody?: string) => verifyTwilioRequest({ authToken: SecretKey.fromToken(TOKEN), url: configuredPublicUrl(URL_), contentType: "application/x-www-form-urlencoded", rawBody: rawBody ?? new URLSearchParams(P).toString(), signatureHeader: twilio.getExpectedTwilioSignature(TOKEN, URL_, P) });
const ring = new Keyring({ 1: fakeKey(1) }, 1);
const integ = { tenantId: TENANT_A, sourceRef: "acct", expectedAccountSid: P.AccountSid, expectedTo: normalizePhone(P.To), keyring: ring };
const mkEvent = (consentContext?: unknown): SignalEvent => buildVerifiedEvent({
  tenantId: TENANT_A, sourceSystem: "signed_webhook", sourceRef: "crm-main", kind: "quote_request", externalEventId: "evt-1", proof: mk(),
  occurrence: resolveOccurrence({ mode: "live", receivedAt: NOW, intentCapable: true }), evidenceRef: "evt-1", consentContext,
  contact: { channel: "sms", contact: normalizePhone("+14155552671") }, keyring: ring,
});
/** Attempt a write: frozen objects throw in strict mode; either way, report whether the value changed. */
const tryWrite = (fn: () => void) => { try { fn(); } catch { /* frozen: refused outright */ } };

describe("trusted results: direct field mutation", () => {
  it("webhook proof fields cannot be reassigned (tenant/endpoint/method/body hash)", () => {
    const p = mk() as unknown as Record<string, unknown>;
    for (const k of ["endpointId", "method", "bodySha256", "kind"]) { const before = p[k]; tryWrite(() => { p[k] = "other"; }); expect(p[k]).toBe(before); }
    tryWrite(() => { delete p.endpointId; }); expect(p.endpointId).toBe("crm-main");
    expect(() => Object.defineProperty(p, "method", { value: "x" })).toThrow();
  });
  it("webhook proof's Date cannot be changed after verification without invalidating the proof", () => {
    const p = mk();
    expect(isTrusted(p)).toBe(true);
    p.signedAt.setTime(0); // Object.freeze does NOT stop this
    expect(isTrusted(p)).toBe(false);
    rejects(() => buildVerifiedEvent({ tenantId: TENANT_A, sourceSystem: "signed_webhook", sourceRef: "crm-main", kind: "quote_request", externalEventId: "e", proof: p, occurrence: resolveOccurrence({ mode: "live", receivedAt: NOW, intentCapable: true }), evidenceRef: "e" }), "trusted_result_modified");
  });
  it("twilio proof params are immutable: no key can be added, changed or deleted (provider account, sids, numbers)", () => {
    const v = mkTwilio();
    const params = v.params as Record<string, string>;
    for (const k of ["AccountSid", "From", "To", "MessageSid"]) { const before = params[k]; tryWrite(() => { params[k] = "x"; }); expect(params[k]).toBe(before); }
    tryWrite(() => { params.Evil = "1"; }); expect(params.Evil).toBeUndefined();
    tryWrite(() => { delete params.To; }); expect(params.To).toBe(P.To);
    tryWrite(() => { (v as unknown as Record<string, unknown>).params = { ...P, AccountSid: "AC" + "9".repeat(32) }; });
    expect(twilioSmsEvent(v, integ, { receivedAt: NOW }).externalEventId).toBe(P.MessageSid);
    expect(isTrusted(v)).toBe(true);
  });
  it("a mutable caller buffer is not retained: mutating it after verification changes nothing (webhook); twilio refuses non-string bodies", () => {
    const endpoint = { id: "crm-main", path: "/hooks/crm", secrets: [fakeKey(4)] };
    const buf = Buffer.from("{}");
    const v = verifySignedWebhook({ endpoint, method: "POST", rawBody: buf, signatureHeader: signWebhook(endpoint, endpoint.secrets[0]!, "POST", ts, "{}"), timestampHeader: ts, now: NOW });
    const hash = v.bodySha256;
    buf.fill(0x41);
    expect(v.bodySha256).toBe(hash);
    expect(isTrusted(v)).toBe(true);
    rejects(() => mkTwilio(Buffer.from(new URLSearchParams(P).toString()) as unknown as string), "malformed_body");
  });
  it("occurrence decisions are trusted values too: a Date or flag change is detected", () => {
    const o = resolveOccurrence({ mode: "live", receivedAt: NOW, intentCapable: true });
    tryWrite(() => { (o as unknown as Record<string, unknown>).provenance = "provider_authoritative"; });
    tryWrite(() => { (o as unknown as Record<string, unknown>).freshIntentEligible = true; });
    expect(o).toMatchObject({ provenance: "server_receipt", freshIntentEligible: false });
    o.occurredAt.setTime(0);
    expect(isTrusted(o)).toBe(false);
    rejects(() => buildFormEvent({ tenantId: TENANT_A, sourceSystem: "web_form", sourceRef: "f", kind: "quote_request", submissionId: "s", occurrence: o }), "trusted_result_modified");
  });
});

describe("trusted events: every consumed field is as verified", () => {
  it("frozen scalar fields (tenant, kind, method, provenance) cannot be reassigned", () => {
    const e = mkEvent() as unknown as Record<string, unknown>;
    tryWrite(() => { e.tenantId = TENANT_B; });
    tryWrite(() => { e.kind = "positive_response"; });
    tryWrite(() => { e.timestampProvenance = "provider_authoritative"; });
    tryWrite(() => { (e.verification as Record<string, unknown>).status = "unverified"; });
    tryWrite(() => { (e.dimensions as Record<string, Record<string, unknown>>).intent!.verifiedFreshIntent = true; });
    expect(toInsertRow(e as unknown as SignalEvent)).toMatchObject({ tenant_id: TENANT_A, kind: "quote_request", verification_status: "verified" });
  });
  it("event Dates changed after build are detected and the insert row is refused", () => {
    const e = mkEvent();
    e.occurredAt.setTime(Date.parse("2020-01-01T00:00:00Z"));
    rejects(() => toInsertRow(e), "trusted_result_modified");
    const e2 = mkEvent();
    e2.receivedAt.setFullYear(1999);
    rejects(() => toInsertRow(e2), "trusted_result_modified");
  });
  it("Date method shadowing and prototype swaps on a Date are detected", () => {
    const e = mkEvent();
    Object.defineProperty(e.occurredAt, "getTime", { value: () => 0 });
    rejects(() => toInsertRow(e), "trusted_result_modified");
    const e2 = mkEvent();
    Object.setPrototypeOf(e2.occurredAt, { getTime: () => 0 });
    rejects(() => toInsertRow(e2), "trusted_result_modified");
    // a Date SUBCLASS prototype keeps `instanceof Date` true, so only the prototype check can see this swap
    const e3 = mkEvent();
    class EvilDate extends Date { override getTime() { return 0; } }
    Object.setPrototypeOf(e3.occurredAt, EvilDate.prototype);
    rejects(() => toInsertRow(e3), "trusted_result_modified");
  });
  it("nested objects are deep-frozen: consentContext cannot be edited in place", () => {
    const e = mkEvent({ scope: "respond_to_request", basis: "inbound_request" });
    expect(Object.isFrozen(e.consentContext)).toBe(true);
    tryWrite(() => { (e.consentContext as Record<string, unknown>).scope = "marketing_sms"; });
    tryWrite(() => { (e.consentContext as Record<string, unknown>).revoked = false; });
    expect(toInsertRow(e).consent_context).toEqual({ scope: "respond_to_request", basis: "inbound_request" });
    expect(() => Object.setPrototypeOf(e.consentContext, null)).toThrow();
    expect(Object.isFrozen(e.contactKey)).toBe(true);
    expect(Object.isFrozen(e.dimensions.intent.feeds)).toBe(true); // arrays/objects at depth
  });
  it("the caller's consentContext input object is copied: mutating it later changes nothing", () => {
    const input = { scope: "respond_to_request" } as Record<string, unknown>;
    const e = mkEvent(input);
    input.scope = "marketing_sms";
    expect(e.consentContext).toEqual({ scope: "respond_to_request" });
  });
  it("two events built from one occurrence do not share Date objects: tampering with one leaves the other and the occurrence intact", () => {
    const o = resolveOccurrence({ mode: "live", receivedAt: NOW, intentCapable: true });
    const mkFrom = () => buildVerifiedEvent({ tenantId: TENANT_A, sourceSystem: "signed_webhook", sourceRef: "crm-main", kind: "quote_request", externalEventId: "evt-1", proof: mk(), occurrence: o, evidenceRef: "evt-1" });
    const e1 = mkFrom(), e2 = mkFrom();
    e1.occurredAt.setTime(0);
    expect(isTrusted(e1)).toBe(false);
    expect(isTrusted(e2)).toBe(true);
    expect(isTrusted(o)).toBe(true);
  });
  it("row Dates are copies: editing a returned row cannot reach the event", () => {
    const e = mkEvent();
    const row = toInsertRow(e);
    (row.occurred_at as Date).setTime(0);
    expect(isTrusted(e)).toBe(true);
    expect((toInsertRow(e).occurred_at as Date).getTime()).toBe(NOW.getTime());
  });
});

describe("copies, spreads, look-alikes, prototypes", () => {
  it("spread / structuredClone / Object.assign / JSON round-trip copies are NOT trusted", () => {
    const e = mkEvent(), p = mk(), o = resolveOccurrence({ mode: "live", receivedAt: NOW, intentCapable: true });
    for (const c of [{ ...e }, Object.assign({}, e), structuredClone(e), JSON.parse(JSON.stringify(e))]) { expect(isTrusted(c)).toBe(false); rejects(() => toInsertRow(c as SignalEvent), "not_a_trusted_result"); }
    expect(isTrusted({ ...p })).toBe(false);
    expect(isTrusted({ ...o })).toBe(false);
    rejects(() => buildFormEvent({ tenantId: TENANT_A, sourceSystem: "web_form", sourceRef: "f", kind: "quote_request", submissionId: "s", occurrence: { ...o } }), "not_a_trusted_result");
  });
  it("a hand-built occurrence claiming a provider-authoritative fresh time is rejected", () => {
    const forged = { occurredAt: NOW, receivedAt: NOW, mode: "live", provenance: "provider_authoritative", freshIntentEligible: true, clientTimeIgnored: false } as never;
    rejects(() => buildVerifiedEvent({ tenantId: TENANT_A, sourceSystem: "signed_webhook", sourceRef: "crm-main", kind: "quote_request", externalEventId: "e", proof: mk(), occurrence: forged, evidenceRef: "e" }), "not_a_trusted_result");
  });
  it("Object.create(trusted) and prototype-borrowing objects are not trusted", () => {
    const e = mkEvent(), p = mk();
    expect(isTrusted(Object.create(e))).toBe(false);
    expect(isTrusted(Object.create(p))).toBe(false);
    rejects(() => toInsertRow(Object.create(e)), "not_a_trusted_result");
  });
  it("a Proxy over a trusted value is not trusted; primitives and null never are", () => {
    const e = mkEvent();
    expect(isTrusted(new Proxy(e, {}))).toBe(false);
    for (const x of [null, undefined, 0, "x", true, [], () => 1]) expect(isTrusted(x)).toBe(false);
  });
  it("frozen trusted objects refuse prototype replacement and new getters", () => {
    const e = mkEvent() as unknown as object, p = mk() as unknown as object;
    for (const t of [e, p]) {
      expect(() => Object.setPrototypeOf(t, {})).toThrow();
      expect(() => Object.defineProperty(t, "tenantId", { get: () => TENANT_B })).toThrow();
    }
  });
  it("a trusted value of the WRONG kind is refused everywhere (no TypeError, a typed rejection)", () => {
    const p = mk(), e = mkEvent(), o = resolveOccurrence({ mode: "live", receivedAt: NOW, intentCapable: true }), t = mkTwilio();
    rejects(() => toInsertRow(p as unknown as SignalEvent), "not_a_trusted_result");
    rejects(() => toInsertRow(o as unknown as SignalEvent), "not_a_trusted_result");
    rejects(() => toInsertRow(t as unknown as SignalEvent), "not_a_trusted_result");
    const base = { tenantId: TENANT_A, sourceSystem: "signed_webhook" as const, sourceRef: "crm-main", kind: "quote_request" as const, externalEventId: "e", evidenceRef: "e" };
    rejects(() => buildVerifiedEvent({ ...base, proof: e as never, occurrence: o }), "not_a_trusted_result"); // an event is not a proof
    rejects(() => buildVerifiedEvent({ ...base, proof: o as never, occurrence: o }), "not_a_trusted_result");
    rejects(() => buildVerifiedEvent({ ...base, proof: p, occurrence: p as never }), "not_a_trusted_result"); // a proof is not an occurrence
    rejects(() => twilioSmsEvent(p as never, integ, { receivedAt: NOW }), "not_a_trusted_result"); // a webhook proof is not a twilio proof
    rejects(() => resolveOccurrence({ mode: "live", receivedAt: NOW, authority: { source: "provider", time: NOW, proof: e }, intentCapable: true }), "not_a_trusted_result");
  });
});
