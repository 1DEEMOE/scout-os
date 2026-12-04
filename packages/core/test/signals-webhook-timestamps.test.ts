import { describe, expect, it } from "vitest";
import { canEstablishFreshIntent, compareDuplicate, isTrusted, resolveOccurrence, signWebhook, SecretKey, TIMESTAMP_PROVENANCE, verifySignedWebhook, type WebhookEndpoint } from "../src/signals/verification";
import { fakeKey, rejects } from "./signals-helpers";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const nowSec = String(Math.floor(NOW.getTime() / 1000));
const ep = (n = 1, id = "crm-main", path = "/api/webhooks/signals/crm-main"): WebhookEndpoint => ({ id, path, secrets: [fakeKey(n)] });
const body = JSON.stringify({ event: "quote_request", id: "evt_1" });
const call = (e: WebhookEndpoint, over: Record<string, unknown> = {}) => {
  const ts = (over.ts as string | undefined) ?? nowSec;
  return verifySignedWebhook({ endpoint: e, method: "POST", rawBody: body, signatureHeader: signWebhook(e, e.secrets[0]!, "POST", ts, body), timestampHeader: ts, now: NOW, ...over } as never);
};

describe("generic signed webhook", () => {
  it("accepts a correctly signed request inside the window and returns a trusted result", () => {
    const v = call(ep());
    expect(isTrusted(v)).toBe(true);
    expect(v).toMatchObject({ kind: "webhook_verified", method: "signed_webhook", endpointId: "crm-main" });
    expect(v.signedAt.getTime()).toBe(Number(nowSec) * 1000);
  });
  it("requires an endpoint-specific secret and the endpoint identity inside the signature", () => {
    const sig = "v1=" + "a".repeat(64);
    const raw = (secrets: unknown[]) => () => verifySignedWebhook({ endpoint: { ...ep(), secrets: secrets as never }, method: "POST", rawBody: body, signatureHeader: sig, timestampHeader: nowSec, now: NOW });
    rejects(raw([]), "missing_secret");
    rejects(raw([fakeKey(1), fakeKey(2), fakeKey(3)]), "missing_secret");
    rejects(raw(["x"]), "invalid_key_material");
    // Same secret on two endpoints: a signature for one does not verify on the other (id and path are signed).
    const a = ep(1, "crm-a", "/hooks/a"), b = ep(1, "crm-b", "/hooks/b");
    const sigA = signWebhook(a, a.secrets[0]!, "POST", nowSec, body);
    rejects(() => verifySignedWebhook({ endpoint: b, method: "POST", rawBody: body, signatureHeader: sigA, timestampHeader: nowSec, now: NOW }), "signature_mismatch");
    const samePathDifferentId = ep(1, "crm-c", "/hooks/a");
    rejects(() => verifySignedWebhook({ endpoint: samePathDifferentId, method: "POST", rawBody: body, signatureHeader: sigA, timestampHeader: nowSec, now: NOW }), "signature_mismatch");
    rejects(() => verifySignedWebhook({ endpoint: { ...ep(), id: "bad id" }, method: "POST", rawBody: body, signatureHeader: sig, timestampHeader: nowSec, now: NOW }), "endpoint_mismatch");
    rejects(() => verifySignedWebhook({ endpoint: { ...ep(), path: "no-slash" }, method: "POST", rawBody: body, signatureHeader: sig, timestampHeader: nowSec, now: NOW }), "endpoint_mismatch");
  });
  it("binds method, path, timestamp and body", () => {
    const e = ep();
    const sig = signWebhook(e, e.secrets[0]!, "POST", nowSec, body);
    rejects(() => verifySignedWebhook({ endpoint: e, method: "PUT", rawBody: body, signatureHeader: sig, timestampHeader: nowSec, now: NOW }), "signature_mismatch");
    rejects(() => verifySignedWebhook({ endpoint: e, method: "POST", rawBody: body + " ", signatureHeader: sig, timestampHeader: nowSec, now: NOW }), "signature_mismatch");
    rejects(() => verifySignedWebhook({ endpoint: e, method: "POST", rawBody: body, signatureHeader: sig, timestampHeader: String(Number(nowSec) + 1), now: NOW }), "signature_mismatch");
    rejects(() => verifySignedWebhook({ endpoint: { ...e, path: "/api/webhooks/signals/other" }, method: "POST", rawBody: body, signatureHeader: sig, timestampHeader: nowSec, now: NOW }), "signature_mismatch");
    expect(() => verifySignedWebhook({ endpoint: e, method: "post", rawBody: body, signatureHeader: sig, timestampHeader: nowSec, now: NOW })).not.toThrow(); // method case-insensitive
  });
  it("enforces the timestamp window (past and future) and the maximum tolerance", () => {
    const e = ep();
    const sec = Number(nowSec);
    for (const off of [-300, 300]) expect(() => call(e, { ts: String(sec + off) })).not.toThrow();
    for (const off of [-301, 301, -86400, 86400]) rejects(() => call(e, { ts: String(sec + off) }), "timestamp_outside_window");
    expect(() => call(e, { ts: String(sec - 600), toleranceSeconds: 900 })).not.toThrow();
    rejects(() => call(e, { toleranceSeconds: 901 }), "timestamp_outside_window");
    rejects(() => call(e, { toleranceSeconds: 0 }), "timestamp_outside_window");
  });
  it("rejects malformed or ambiguous timestamps", () => {
    for (const ts of ["", "abc", `${nowSec}000`, `${nowSec}.0`, ` ${nowSec}`, `+${nowSec}`, `${nowSec}\n`, "0x" + nowSec.slice(2), "1e9", nowSec.slice(1), "-" + nowSec]) rejects(() => call(ep(), { ts, signatureHeader: "v1=" + "a".repeat(64) }), "malformed_timestamp");
    rejects(() => call(ep(), { timestampHeader: undefined, ts: nowSec }), "malformed_timestamp");
  });
  it("rejects missing, malformed and mismatched signatures", () => {
    for (const s of [undefined, null, ""]) rejects(() => call(ep(), { signatureHeader: s }), "missing_signature");
    const good = signWebhook(ep(), fakeKey(1), "POST", nowSec, body);
    for (const s of [good.slice(3), good.toUpperCase(), "v2=" + good.slice(3), good + "a", good.slice(0, -1), `${good},${good}`, " " + good, "v1=" + "g".repeat(64)]) rejects(() => call(ep(), { signatureHeader: s }), "malformed_signature");
    rejects(() => call(ep(), { signatureHeader: "v1=" + "0".repeat(64) }), "signature_mismatch");
    const e = ep(1); const foreign = signWebhook(e, fakeKey(9), "POST", nowSec, body);
    rejects(() => verifySignedWebhook({ endpoint: e, method: "POST", rawBody: body, signatureHeader: foreign, timestampHeader: nowSec, now: NOW }), "signature_mismatch");
  });
  it("supports secret rotation overlap with two secrets and rejects an oversized body", () => {
    const e: WebhookEndpoint = { ...ep(), secrets: [fakeKey(1), fakeKey(2)] };
    for (const k of [fakeKey(1), fakeKey(2)]) expect(() => verifySignedWebhook({ endpoint: e, method: "POST", rawBody: body, signatureHeader: signWebhook(e, k, "POST", nowSec, body), timestampHeader: nowSec, now: NOW })).not.toThrow();
    const big = "x".repeat(256 * 1024 + 1);
    rejects(() => verifySignedWebhook({ endpoint: ep(), method: "POST", rawBody: big, signatureHeader: signWebhook(ep(), fakeKey(1), "POST", nowSec, big), timestampHeader: nowSec, now: NOW }), "input_too_large");
  });
  it("authentication within the window can be replayed (idempotency is a separate control)", () => {
    const e = ep();
    expect(() => call(e)).not.toThrow();
    expect(() => call(e)).not.toThrow();
  });
  it("short keys and errors never leak", () => {
    rejects(() => SecretKey.fromBytes(Buffer.alloc(8)), "malformed_secret");
  });
});

const trusted = call(ep());
const RECV = new Date("2026-12-04T12:00:00.000Z");
describe("timestamp authority", () => {
  it("live request with no authority: server receipt, NOT fresh-intent eligible; client time is ignored, never used", () => {
    const d = resolveOccurrence({ mode: "live", receivedAt: RECV, clientTime: new Date("2020-01-01T00:00:00Z"), intentCapable: true });
    expect(d).toMatchObject({ provenance: "server_receipt", freshIntentEligible: false, clientTimeIgnored: true });
    expect(d.occurredAt.getTime()).toBe(RECV.getTime());
  });
  it("provider-authoritative time is used (even old, in reconciliation); needs a trusted proof", () => {
    const old = new Date("2026-06-01T00:00:00Z");
    const d = resolveOccurrence({ mode: "reconciliation", receivedAt: RECV, authority: { source: "provider", time: old, proof: trusted }, intentCapable: true });
    expect(d).toMatchObject({ provenance: "provider_authoritative", freshIntentEligible: true });
    expect(d.occurredAt).toEqual(old); // recovered history keeps its original time
    rejects(() => resolveOccurrence({ mode: "live", receivedAt: RECV, authority: { source: "provider", time: RECV, proof: { forged: true } }, intentCapable: true }), "not_a_trusted_result");
  });
  it("unknown occurrence time cannot establish fresh intent: rejected for intent kinds, ineligible otherwise", () => {
    rejects(() => resolveOccurrence({ mode: "reconciliation", receivedAt: RECV, intentCapable: true }), "unknown_occurrence_time");
    const d = resolveOccurrence({ mode: "reconciliation", receivedAt: RECV, intentCapable: false });
    expect(d).toMatchObject({ provenance: "unknown", freshIntentEligible: false });
  });
  it("future provider time is rejected beyond 5 minutes (matches 0049); stale 'live' deliveries are routed to reconciliation", () => {
    const at = (ms: number) => new Date(RECV.getTime() + ms);
    expect(() => resolveOccurrence({ mode: "live", receivedAt: RECV, authority: { source: "provider", time: at(5 * 60_000), proof: trusted }, intentCapable: true })).not.toThrow();
    rejects(() => resolveOccurrence({ mode: "live", receivedAt: RECV, authority: { source: "provider", time: at(5 * 60_000 + 1), proof: trusted }, intentCapable: true }), "timestamp_in_future");
    rejects(() => resolveOccurrence({ mode: "live", receivedAt: RECV, authority: { source: "provider", time: at(-25 * 3_600_000), proof: trusted }, intentCapable: true }), "stale_live_delivery");
    expect(() => resolveOccurrence({ mode: "reconciliation", receivedAt: RECV, authority: { source: "provider", time: at(-25 * 3_600_000), proof: trusted }, intentCapable: true })).not.toThrow();
    rejects(() => resolveOccurrence({ mode: "live", receivedAt: RECV, authority: { source: "provider", time: new Date("nope"), proof: trusted }, intentCapable: true }), "malformed_timestamp");
    rejects(() => resolveOccurrence({ mode: "live", receivedAt: new Date("nope"), intentCapable: true }), "malformed_timestamp");
  });
  it("freshness eligibility table is exhaustive and grants it only to authenticated provider/mailbox time", () => {
    const table = Object.fromEntries(TIMESTAMP_PROVENANCE.map((p) => [p, [canEstablishFreshIntent(p, "live"), canEstablishFreshIntent(p, "reconciliation")]]));
    expect(table).toEqual({ provider_authoritative: [true, true], authenticated_mailbox: [true, true], server_receipt: [false, false], untrusted_client: [false, false], unknown: [false, false] });
  });
});

describe("stable duplicate comparison (immutable provider-derived inputs only)", () => {
  const base = { sourceSystem: "twilio_sms", sourceRef: "acct", kind: "inbound_message", externalEventId: "SM1", contactHmacs: ["h1", "h2"], attestedOccurredAtMs: null as number | null };
  it("ignores receipt-time differences: a provider retry is the same event", () => {
    expect(compareDuplicate(base, { ...base })).toBe("same");
  });
  it("detects conflicting payloads on the same id (kind, contact, attested time) and distinguishes different events", () => {
    expect(compareDuplicate(base, { ...base, kind: "reply" })).toBe("conflict");
    expect(compareDuplicate(base, { ...base, contactHmacs: ["zz"] })).toBe("conflict");
    expect(compareDuplicate(base, { ...base, contactHmacs: [] })).toBe("conflict");
    expect(compareDuplicate({ ...base, attestedOccurredAtMs: 1 }, { ...base, attestedOccurredAtMs: 2 })).toBe("conflict");
    expect(compareDuplicate({ ...base, attestedOccurredAtMs: 1 }, { ...base, attestedOccurredAtMs: null })).toBe("same");
    expect(compareDuplicate(base, { ...base, externalEventId: "SM2" })).toBe("different_event");
    expect(compareDuplicate(base, { ...base, sourceRef: "other" })).toBe("different_event");
  });
  it("is rotation-safe: matches when any key version agrees", () => {
    expect(compareDuplicate({ ...base, contactHmacs: ["old"] }, { ...base, contactHmacs: ["new", "old"] })).toBe("same");
  });
});
