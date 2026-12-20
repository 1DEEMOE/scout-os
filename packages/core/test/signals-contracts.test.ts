import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertNoClientTrustClaims, buildFormEvent, buildVerifiedEvent, classifyEvent, contactKeyActive, EVENT_KINDS, isCleanText, isTrusted, Keyring, normalizeEmail, normalizePhone,
  resolveOccurrence, SOURCE_CONTRACT, SOURCE_SYSTEMS, toInsertRow, validateConsentContext, validateContract, VERIFICATION_METHODS, type SignalEvent, type VerifiedEventInput,
} from "../src/signals/verification";
import { signWebhook, verifySignedWebhook } from "../src/signals/verification";
import { fakeKey, rejects, TENANT_A } from "./signals-helpers";

const ring = new Keyring({ 1: fakeKey(1) }, 1);
const RECV = new Date("2026-12-04T12:00:00.000Z");
const live = () => resolveOccurrence({ mode: "live", receivedAt: RECV, intentCapable: true });
const form = (over: Partial<Parameters<typeof buildFormEvent>[0]> = {}) =>
  buildFormEvent({ tenantId: TENANT_A, sourceSystem: "web_form", sourceRef: "form-1", kind: "quote_request", submissionId: "sub-1", occurrence: live(), ...over });

const sql = readFileSync(path.resolve(import.meta.dirname, "../../db/proposed/0049_lead_signal_events.sql"), "utf8");
const kindCheck = sql.match(/-- Kind contract[\s\S]*?\n {2}CHECK \(\n([\s\S]*?)\),\n/)![1]!;
describe("0049 contract parity (text of the accepted SQL)", () => {
  it("the kind list per source equals the SQL kind CHECK", () => {
    const parsed = new Map<string, Set<string>>();
    for (const m of kindCheck.matchAll(/source_system (?:IN \(([^)]*)\)|= '(\w+)') AND kind IN \(([^)]*)\)/g)) {
      const systems = m[1] ? [...m[1].matchAll(/'(\w+)'/g)].map((x) => x[1]!) : [m[2]!];
      const kinds = new Set([...m[3]!.matchAll(/'(\w+)'/g)].map((x) => x[1]!));
      for (const s of systems) parsed.set(s, kinds);
    }
    expect([...parsed.keys()].sort()).toEqual([...SOURCE_SYSTEMS].filter((s) => s !== "front_desk" || parsed.has("front_desk")).sort());
    for (const s of SOURCE_SYSTEMS) expect([...SOURCE_CONTRACT[s].kinds].sort(), s).toEqual([...parsed.get(s)!].sort());
  });
  it("source systems, kinds and verification methods equal the SQL enumerations", () => {
    const list = (col: string) => [...sql.match(new RegExp(`${col}\\s+text[^\\n]*?CHECK \\(${col} IN \\(([^)]*)\\)`))![1]!.matchAll(/'(\w+)'/g)].map((x) => x[1]!).sort();
    expect(list("source_system")).toEqual([...SOURCE_SYSTEMS].sort());
    expect(list("verification_method")).toEqual([...VERIFICATION_METHODS].sort());
    const kinds = [...sql.match(/\n {2}kind\s+text NOT NULL CHECK \(kind IN \(([\s\S]*?)\)\),?\n/)![1]!.matchAll(/'(\w+)'/g)].map((x) => x[1]!).sort();
    expect(kinds).toEqual([...EVENT_KINDS].sort());
  });
  it("evidence-summary hygiene mirrors lead_signal_text_clean; fixed summaries pass it", () => {
    for (const bad of ["call jane@example.com", "call 4155552671", "call 415 555 2671", "call (415) 555-2671", "id 1234567"]) expect(isCleanText(bad), bad).toBe(false);
    expect(isCleanText("Quote request received")).toBe(true);
    const e = form();
    expect(isCleanText(e.evidenceSummary)).toBe(true);
  });
});

const kindCheckPlaceholder = 0; void kindCheckPlaceholder;
describe("source/kind/verification contract (Phase 1 library view)", () => {
  it("validateContract accepts exactly the documented combinations and rejects the rest with distinct codes", () => {
    for (const s of SOURCE_SYSTEMS) for (const k of EVENT_KINDS) for (const v of SOURCE_CONTRACT[s].verifications) {
      const kindOk = SOURCE_CONTRACT[s].kinds.includes(k);
      let code = "";
      try { validateContract(s, k, v.status, v.method); } catch (e) { code = (e as { code: string }).code; }
      expect(code, `${s}/${k}`).toBe(kindOk ? "" : "unsupported_kind");
    }
    rejects(() => validateContract("web_form", "quote_request", "verified", "tenant_form_token"), "unsupported_verification"); // client cannot upgrade a form token to verified
    rejects(() => validateContract("twilio_sms", "inbound_message", "unverified", "provider_signature"), "unsupported_verification");
    rejects(() => validateContract("twilio_sms", "inbound_message", "verified", "staff_confirmed"), "unsupported_verification");
    rejects(() => validateContract("nope", "quote_request", "verified", "x"), "unsupported_source");
    rejects(() => validateContract("__proto__", "quote_request", "verified", "x"), "unsupported_source");
    rejects(() => validateContract("constructor", "quote_request", "verified", "x"), "unsupported_source");
  });
  it("only staff can retract; only messaging sources and staff can opt out; forms cannot create activity or positive responses", () => {
    for (const s of SOURCE_SYSTEMS) {
      expect(SOURCE_CONTRACT[s].kinds.includes("retraction")).toBe(s === "staff");
      expect(SOURCE_CONTRACT[s].kinds.includes("unsubscribe")).toBe(["twilio_sms", "mailbox_sync", "staff"].includes(s));
    }
    for (const k of ["inbound_call", "inbound_message", "reply", "positive_response", "unsubscribe", "retraction"] as const) rejects(() => form({ kind: k }), "unsupported_kind");
  });
});

describe("website form: a token identifies the form, not the customer", () => {
  it("is always unverified, form-token authenticated, an identity CANDIDATE at most, and authorizes nothing", () => {
    const e = form({ contact: { channel: "email", contact: normalizeEmail("a@example.com") }, keyring: ring });
    expect(e.verification).toEqual({ status: "unverified", method: "tenant_form_token" });
    expect(e.dimensions.authenticity).toEqual({ method: "tenant_form_token", level: "form_token_only" });
    expect(e.dimensions.identity).toEqual({ state: "contact_key_candidate", verifiedIdentityRelationship: false });
    expect(e.dimensions.intent).toMatchObject({ class: "explicit_request", strength: "possible" }); // unverified quote request = possible buying intent
    expect(e.dimensions.communication).toEqual({ state: "not_evaluated", authorizes: false });
    expect(e.contactChannel).toBe("email");
    expect(isTrusted(e)).toBe(true);
  });
  it("never emits positive-response or confirmed-identity evidence from ordinary submissions", () => {
    for (const k of EVENT_KINDS) {
      let e: SignalEvent | undefined;
      try { e = form({ kind: k }); } catch { /* disallowed kinds are rejected above */ }
      if (e) { expect(e.dimensions.intent.class).not.toBe("positive_intent"); expect(e.dimensions.identity.verifiedIdentityRelationship).toBe(false); expect(e.verification.status).toBe("unverified"); }
    }
  });
  it("refuses any client-claimed verification, score, classification, tenant, source or time (loudly, not silently ignored)", () => {
    for (const k of ["verified", "verification_status", "Verification-Method", "is_verified", "score", "intent_score", "confidence", "classification", "temperature", "priority", "tenant_id", "organization_id", "prospect_id", "source_system", "kind", "occurred_at", "received_at", "consent_context", "authorized", "contact_key_hmac", "hot"]) {
      rejects(() => assertNoClientTrustClaims({ name: "x", [k]: true }), "client_claimed_trust_field");
      rejects(() => form({ clientClaims: { message: "hi", [k]: "x" } }), "client_claimed_trust_field");
    }
    expect(() => assertNoClientTrustClaims({ name: "x", message: "hi", phone: "415" })).not.toThrow();
    rejects(() => assertNoClientTrustClaims([] as never), "invalid_metadata");
  });
  it("forms cannot carry an authoritative time and cannot be reconciled history", () => {
    rejects(() => form({ occurrence: resolveOccurrence({ mode: "reconciliation", receivedAt: RECV, intentCapable: false }) }), "unknown_occurrence_time");
  });
  it("validates identifiers and cannot be built for non-form sources", () => {
    rejects(() => form({ submissionId: "has space" }), "invalid_identifier");
    rejects(() => form({ submissionId: "" }), "invalid_identifier");
    rejects(() => form({ sourceRef: "bad ref" }), "invalid_source_ref");
    rejects(() => form({ sourceRef: "x".repeat(81) }), "invalid_source_ref");
    rejects(() => form({ tenantId: "nope" }), "invalid_tenant");
    rejects(() => form({ sourceSystem: "twilio_sms" as never }), "unsupported_source");
    expect(form({ sourceRef: "" }).sourceRef).toBe(""); // forms may omit a source ref (0049)
  });
});

describe("verified events need a trusted verification result", () => {
  const proofOk = { method: "signed_webhook" as const };
  it("a hand-made proof object is rejected; mailbox/staff have contracts but no Phase 1 builder", () => {
    const base: VerifiedEventInput = { tenantId: TENANT_A, sourceSystem: "signed_webhook", sourceRef: "crm-main", kind: "quote_request", externalEventId: "evt-1", proof: proofOk, occurrence: live(), evidenceRef: "evt-1" };
    rejects(() => buildVerifiedEvent(base), "not_a_trusted_result");
    for (const sourceSystem of ["mailbox_sync", "staff", "web_form"] as const) rejects(() => buildVerifiedEvent({ ...base, sourceSystem } as never), /* trusted check precedes */ "not_a_trusted_result");
  });
});

describe("verified events built from a REAL verification result", () => {
  const NOW = new Date("2026-12-04T12:00:00.000Z"), ts = String(Math.floor(NOW.getTime() / 1000));
  const endpoint = { id: "crm-main", path: "/hooks/crm", secrets: [fakeKey(4)] };
  const body = "{}";
  const proof = verifySignedWebhook({ endpoint, method: "POST", rawBody: body, signatureHeader: signWebhook(endpoint, endpoint.secrets[0]!, "POST", ts, body), timestampHeader: ts, now: NOW });
  const input = (o: Partial<VerifiedEventInput> = {}): VerifiedEventInput => ({ tenantId: TENANT_A, sourceSystem: "signed_webhook", sourceRef: "crm-main", kind: "quote_request", externalEventId: "evt-1", proof, occurrence: resolveOccurrence({ mode: "live", receivedAt: NOW, intentCapable: true }), evidenceRef: "evt-1", ...o });
  it("builds a verified, webhook-signed event whose four dimensions are independent", () => {
    const e = buildVerifiedEvent(input());
    expect(e.verification).toEqual({ status: "verified", method: "signed_webhook" });
    expect(e.dimensions.authenticity.level).toBe("webhook_signed");
    // receipt time alone: authentic request, but NOT verified-fresh intent (P0-1): strength is capped at "possible"
    expect(e.dimensions.intent).toMatchObject({ class: "explicit_request", strength: "possible", intentEligible: true, freshIntentEligible: false, verifiedFreshIntent: false });
    expect(e.dimensions.identity.verifiedIdentityRelationship).toBe(false); // verified event != verified identity relationship
    expect(e.dimensions.communication.authorizes).toBe(false);
  });
  it("a verified inbound call/reply is contact activity, not intent", () => {
    for (const kind of ["inbound_call", "inbound_message", "reply"] as const) expect(buildVerifiedEvent(input({ kind })).dimensions.intent).toMatchObject({ class: "contact_activity", intentEligible: false });
  });
  it("enforces the kind contract and refuses sources with no Phase 1 verifier even with a trusted proof", () => {
    rejects(() => buildVerifiedEvent(input({ kind: "unsubscribe" })), "unsupported_kind");
    rejects(() => buildVerifiedEvent(input({ kind: "retraction" })), "unsupported_kind");
    for (const sourceSystem of ["mailbox_sync", "staff", "web_form"] as const) rejects(() => buildVerifiedEvent(input({ sourceSystem } as never)), "unsupported_source");
    rejects(() => buildVerifiedEvent(input({ sourceRef: "" })), "invalid_source_ref"); // verified sources need a source_ref
  });
  it("a copied or mutated proof is not trusted; a webhook proof cannot vouch for a Twilio source (method must match the source)", () => {
    rejects(() => buildVerifiedEvent(input({ sourceSystem: "twilio_sms", kind: "inbound_message" })), "unsupported_verification");
    const fakeButTrusted = { ...proof, method: "provider_signature" } as never;
    rejects(() => buildVerifiedEvent(input({ proof: fakeButTrusted })), "not_a_trusted_result");
  });
  it("the library's parse of the SQL is not vacuous", () => {
    expect(kindCheck.length).toBeGreaterThan(300);
  });
});

describe("classification: four dimensions stay independent; generic activity is not intent", () => {
  it("contact activity never counts as intent, even when verified", () => {
    for (const k of ["inbound_call", "missed_call", "callback_after_missed", "inbound_message", "reply"] as const) {
      const c = classifyEvent(k, "verified");
      expect(c).toMatchObject({ class: "contact_activity", intentEligible: false, strength: "none" });
      expect(c.feeds).toEqual({ intent: false, contactability: true, lifecycle: false, suppression: false });
    }
  });
  it("explicit requests: strong only when verified; unverified is 'possible'", () => {
    for (const k of ["quote_request", "estimate_request", "appointment_request", "contact_form"] as const) {
      expect(classifyEvent(k, "verified")).toMatchObject({ class: "explicit_request", strength: "strong", intentEligible: true });
      expect(classifyEvent(k, "unverified")).toMatchObject({ class: "explicit_request", strength: "possible", intentEligible: true });
    }
  });
  it("positive intent needs verification; negatives, suppression and retraction carry no intent and never restore permission", () => {
    expect(classifyEvent("positive_response", "verified")).toMatchObject({ class: "positive_intent", intentEligible: true });
    expect(classifyEvent("positive_response", "unverified")).toMatchObject({ class: "positive_intent", intentEligible: false, strength: "none" });
    expect(classifyEvent("rejection", "verified")).toMatchObject({ class: "negative_evidence", intentEligible: false });
    for (const k of ["unsubscribe", "do_not_contact"] as const) expect(classifyEvent(k, "verified")).toMatchObject({ class: "suppression", feeds: { suppression: true, intent: false } });
    expect(classifyEvent("invalid_contact", "verified").class).toBe("contact_invalid");
    expect(classifyEvent("retraction", "verified")).toMatchObject({ class: "evidence_retraction", intentEligible: false });
    for (const k of EVENT_KINDS) for (const v of ["verified", "unverified"] as const) expect(classifyEvent(k, v).restoresPermission).toBe(false);
  });
  it("every kind is classified; no kind is both intent-eligible and suppression/negative", () => {
    for (const k of EVENT_KINDS) {
      const c = classifyEvent(k, "verified");
      if (c.class === "suppression" || c.class === "negative_evidence" || c.class === "contact_invalid" || c.class === "evidence_retraction") expect(c.intentEligible).toBe(false);
    }
  });
});

describe("consent context (descriptive metadata only)", () => {
  it("mirrors the SQL allowlist and size bound and never authorizes", () => {
    expect(validateConsentContext(undefined)).toEqual({});
    expect(validateConsentContext({ scope: "marketing_sms", basis: "keyword_start", channel: "sms", recorded_at: "2026-12-04T12:00:00Z", revoked: false, policy_version: "v1.2" })).toMatchObject({ scope: "marketing_sms" });
    for (const bad of [{ scope: "anything" }, { extra: 1 }, { revoked: "no" }, { policy_version: "1.0" }, { recorded_at: "yesterday" }, [], "str", null, { channel: "fax" }, { note: "x".repeat(500) }]) rejects(() => validateConsentContext(bad), "invalid_metadata");
    const e = form({ consentContext: undefined as never });
    expect(e.dimensions.communication.authorizes).toBe(false);
  });
});

describe("insert rows match the principal's grants", () => {
  it("app_user rows omit verification columns and only exist for unverified web_form events", () => {
    const e = form({ contact: { channel: "email", contact: normalizeEmail("a@example.com") }, keyring: ring });
    const row = toInsertRow(e, "app_user");
    for (const c of ["verification_status", "verification_method", "verified_at", "prospect_id"]) expect(row).not.toHaveProperty(c);
    expect(toInsertRow(e, "ingest")).toMatchObject({ verification_status: "unverified", verification_method: "tenant_form_token", verified_at: null });
    rejects(() => toInsertRow(form({ sourceSystem: "front_desk" }), "app_user"), "unsupported_source");
    rejects(() => toInsertRow({ ...e } as never), "not_a_trusted_result");
  });
  it("contact keys in rows are 64-hex with a version, matching 0049's CHECKs", () => {
    const e = form({ contact: { channel: "sms", contact: normalizePhone("+14155552671") }, keyring: ring });
    expect(e.contactKey).toEqual(contactKeyActive(ring, TENANT_A, "sms", normalizePhone("+14155552671")));
    expect(e.contactKey!.hmac).toMatch(/^[0-9a-f]{64}$/);
  });
});
