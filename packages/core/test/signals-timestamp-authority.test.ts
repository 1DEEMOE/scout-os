/**
 * P0-1 closure: server receipt time alone can never establish fresh VERIFIED buying intent.
 * Pure-function / unit tests (no database, no network). Receipt-time operational processing is preserved.
 */
import twilio from "twilio";
import { describe, expect, it } from "vitest";
import {
  buildFormEvent, buildVerifiedEvent, configuredPublicUrl, Keyring, normalizePhone, resolveOccurrence, SecretKey, signWebhook,
  toInsertRow, twilioSmsEvent, verifySignedWebhook, verifyTwilioRequest, type VerifiedEventInput,
} from "../src/signals/verification";
import { fakeKey, rejects, TENANT_A } from "./signals-helpers";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const ts = String(Math.floor(NOW.getTime() / 1000));
const endpoint = { id: "crm-main", path: "/hooks/crm", secrets: [fakeKey(4)] };
const proof = verifySignedWebhook({ endpoint, method: "POST", rawBody: "{}", signatureHeader: signWebhook(endpoint, endpoint.secrets[0]!, "POST", ts, "{}"), timestampHeader: ts, now: NOW });
const occ = (o: Parameters<typeof resolveOccurrence>[0]) => resolveOccurrence(o);
const ev = (occurrence: ReturnType<typeof resolveOccurrence>, kind: VerifiedEventInput["kind"] = "quote_request") =>
  buildVerifiedEvent({ tenantId: TENANT_A, sourceSystem: "signed_webhook", sourceRef: "crm-main", kind, externalEventId: "evt-1", proof, occurrence, evidenceRef: "evt-1" });
const authority = (time: Date) => ({ source: "provider" as const, time, proof });

describe("P0-1 timestamp authority: the nine required cases", () => {
  it("1. provider-authenticated event with authoritative fresh time: the ONLY path to verified-fresh intent", () => {
    const e = ev(occ({ mode: "live", receivedAt: NOW, authority: authority(new Date(NOW.getTime() - 60_000)), intentCapable: true }));
    expect(e.timestampProvenance).toBe("provider_authoritative");
    expect(e.dimensions.intent).toMatchObject({ class: "explicit_request", strength: "strong", freshIntentEligible: true, verifiedFreshIntent: true });
  });
  it("2. provider-authenticated event WITHOUT authoritative time: authentic, operational, not verified-fresh", () => {
    const e = ev(occ({ mode: "live", receivedAt: NOW, intentCapable: true }));
    expect(e.verification.status).toBe("verified");
    expect(e.timestampProvenance).toBe("server_receipt");
    expect(e.dimensions.intent).toMatchObject({ intentEligible: true, strength: "possible", freshIntentEligible: false, verifiedFreshIntent: false });
  });
  it("3. an old signed request received again after tombstone expiry gets a NEW receipt time but no freshness", () => {
    const ring = new Keyring({ 1: fakeKey(1) }, 1);
    const TOKEN = "synthetic-twilio-auth-token-0001", url = "https://hooks.example.com/api/sms";
    const p = { AccountSid: "AC" + "0".repeat(32), MessageSid: "SM" + "a1".repeat(16), From: "+14155552671", To: "+14155550100", SmsStatus: "received" };
    const v = verifyTwilioRequest({ authToken: SecretKey.fromToken(TOKEN), url: configuredPublicUrl(url), contentType: "application/x-www-form-urlencoded", rawBody: new URLSearchParams(p).toString(), signatureHeader: twilio.getExpectedTwilioSignature(TOKEN, url, p) });
    const integ = { tenantId: TENANT_A, sourceRef: "acct", expectedAccountSid: p.AccountSid, expectedTo: normalizePhone(p.To), keyring: ring };
    const January = new Date("2026-01-05T09:00:00.000Z"), October = new Date("2026-10-10T09:00:00.000Z");
    const first = twilioSmsEvent(v, integ, { receivedAt: January }), replay = twilioSmsEvent(v, integ, { receivedAt: October });
    expect(replay.occurredAt.getTime()).toBe(October.getTime()); // the library cannot know it is a replay: signatures carry no time
    expect(replay.externalEventId).toBe(first.externalEventId); // replay detection is Phase 3 idempotency, NOT this library
    for (const e of [first, replay]) expect(e.dimensions.intent).toMatchObject({ freshIntentEligible: false, verifiedFreshIntent: false });
  });
  it("4. historical reconciliation keeps the ORIGINAL time; freshness is measured from occurredAt, never receipt", () => {
    const original = new Date("2026-06-01T00:00:00.000Z");
    const e = ev(occ({ mode: "reconciliation", receivedAt: NOW, authority: authority(original), intentCapable: true }));
    expect(e.occurredAt.getTime()).toBe(original.getTime());
    expect(e.receivedAt.getTime()).toBe(NOW.getTime());
    expect(e.dimensions.intent.verifiedFreshIntent).toBe(true); // time is authenticated; the ENGINE's decay (from occurredAt) makes it stale
  });
  it("5. unknown occurrence time: rejected for intent kinds; for other kinds never eligible", () => {
    rejects(() => occ({ mode: "reconciliation", receivedAt: NOW, intentCapable: true }), "unknown_occurrence_time");
    const e = ev(occ({ mode: "reconciliation", receivedAt: NOW, intentCapable: false }), "inbound_call");
    expect(e.timestampProvenance).toBe("unknown");
    expect(e.dimensions.intent).toMatchObject({ freshIntentEligible: false, verifiedFreshIntent: false });
  });
  it("6. an untrusted client timestamp is ignored: never occurredAt, never eligibility", () => {
    const d = occ({ mode: "live", receivedAt: NOW, clientTime: new Date("2020-01-01T00:00:00Z"), intentCapable: true });
    expect(d.clientTimeIgnored).toBe(true);
    expect(d.occurredAt.getTime()).toBe(NOW.getTime());
    expect(ev(d).dimensions.intent.verifiedFreshIntent).toBe(false);
  });
  it("7. an unverified form submission is possible intent for operations; never verified-fresh", () => {
    const e = buildFormEvent({ tenantId: TENANT_A, sourceSystem: "web_form", sourceRef: "form-1", kind: "quote_request", submissionId: "sub-1", occurrence: occ({ mode: "live", receivedAt: NOW, intentCapable: true }) });
    expect(e.verification.status).toBe("unverified");
    expect(e.dimensions.intent).toMatchObject({ class: "explicit_request", strength: "possible", intentEligible: true, freshIntentEligible: false, verifiedFreshIntent: false });
  });
  it("8. verified generic contact activity is never intent, with or without an authoritative time", () => {
    for (const authorityOpt of [undefined, authority(new Date(NOW.getTime() - 1000))]) {
      const e = ev(occ({ mode: "live", receivedAt: NOW, authority: authorityOpt, intentCapable: false }), "inbound_message");
      expect(e.dimensions.intent).toMatchObject({ class: "contact_activity", intentEligible: false, strength: "none", verifiedFreshIntent: false });
    }
  });
  it("9. explicit request with receipt time only: processed and insertable, strength capped, not verified-fresh", () => {
    const e = ev(occ({ mode: "live", receivedAt: NOW, intentCapable: true }));
    const row = toInsertRow(e, "ingest"); // operational processing is preserved
    expect(row).toMatchObject({ kind: "quote_request", verification_status: "verified" });
    expect(e.dimensions.intent.verifiedFreshIntent).toBe(false);
    expect(e.dimensions.intent.strength).not.toBe("strong");
  });
  it("mode never widens eligibility: receipt time is ineligible in BOTH modes", () => {
    for (const mode of ["live", "reconciliation"] as const) {
      const d = occ({ mode, receivedAt: NOW, intentCapable: false });
      expect(d.freshIntentEligible).toBe(false);
    }
  });
});
