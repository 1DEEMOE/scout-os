/**
 * P1-1 closure: email canonicalization policy "email-strict-v1".
 * strict identity (local part preserved) / candidate matching (case-folded, never identity) / suppression (conservative).
 */
import { describe, expect, it } from "vitest";
import { buildFormEvent, candidateKey, candidateKeysAllVersions, contactKey, contactKeyActive, Keyring, normalizeEmail, normalizePhone, resolveOccurrence, suppressionKeys, type CandidateKey, type ContactKey } from "../src/signals/verification";
import { candidateForm } from "../src/signals/verification/normalize";
import { fakeKey, rejects, TENANT_A, TENANT_B } from "./signals-helpers";

const ring = new Keyring({ 1: fakeKey(1), 2: fakeKey(2) }, 2);
const strict = (e: string, t = TENANT_A) => contactKeyActive(ring, t, "email", normalizeEmail(e)).hmac;
const cand = (e: string, t = TENANT_A) => candidateKey(ring, 2, t, "email", normalizeEmail(e)).hmac;

describe("strict identity representation", () => {
  it("preserves local-part case: John@example.com and john@example.com are DIFFERENT identity keys", () => {
    expect(normalizeEmail("John@example.com").value).toBe("John@example.com");
    expect(strict("John@example.com")).not.toBe(strict("john@example.com"));
    expect(strict("JOHN@example.com")).not.toBe(strict("John@example.com"));
  });
  it("domain case, whitespace and IDN spelling still collapse", () => {
    expect(strict("john@EXAMPLE.COM")).toBe(strict(" john@example.com "));
    expect(normalizeEmail("a@BÜCHER.example").value).toBe("a@xn--bcher-kva.example");
    expect(strict("a@bücher.example")).toBe(strict("a@xn--bcher-kva.example"));
  });
  it("plus-addressing and dots are preserved: aliases and distinct local parts are distinct identities", () => {
    expect(normalizeEmail("john+news@example.com").value).toBe("john+news@example.com");
    expect(strict("john+a@example.com")).not.toBe(strict("john+b@example.com"));
    expect(strict("john+a@example.com")).not.toBe(strict("john@example.com"));
    expect(strict("j.ohn@example.com")).not.toBe(strict("john@example.com"));
    expect(strict("john@example.com")).not.toBe(strict("jon@example.com"));
  });
  it("unsupported forms stay rejected (quoted, display name, SMTPUTF8 local part, IP literal, comments)", () => {
    for (const raw of ['"John"@example.com', "John <john@example.com>", "jöhn@example.com", "john@[192.0.2.1]", "john(c)@example.com"]) rejects(() => normalizeEmail(raw), "unsupported_email");
    rejects(() => normalizeEmail("john@@example.com"), "invalid_email");
  });
  it("tenants stay separated for identical addresses", () => {
    expect(strict("john@example.com", TENANT_A)).not.toBe(strict("john@example.com", TENANT_B));
  });
});

describe("candidate matching representation", () => {
  it("case variants share a CANDIDATE key but never an identity key", () => {
    expect(cand("John@example.com")).toBe(cand("john@example.com"));
    expect(cand("JOHN@EXAMPLE.COM")).toBe(cand("john@example.com"));
    expect(strict("John@example.com")).not.toBe(strict("john@example.com"));
  });
  it("aliases and distinct local parts are NOT candidates of each other", () => {
    expect(cand("john+a@example.com")).not.toBe(cand("john@example.com"));
    expect(cand("j.ohn@example.com")).not.toBe(cand("john@example.com"));
    expect(cand("john@example.com")).not.toBe(cand("jon@example.com"));
  });
  it("the candidate value space is disjoint from the identity space (a candidate hmac never equals a contact hmac)", () => {
    for (const e of ["john@example.com", "John@example.com", "x@y.example"]) expect(cand(e)).not.toBe(strict(e));
  });
  it("candidate keys are typed as candidates, frozen, and carry identityEstablished:false", () => {
    const k: CandidateKey = candidateKey(ring, 2, TENANT_A, "email", normalizeEmail("a@example.com"));
    expect(k).toMatchObject({ relationship: "candidate", identityEstablished: false, version: 2 });
    expect(Object.isFrozen(k)).toBe(true);
    expect(candidateKeysAllVersions(ring, TENANT_A, "email", normalizeEmail("a@example.com")).map((x) => x.version)).toEqual([1, 2]);
    expect(candidateKey(ring, 1, TENANT_A, "email", normalizeEmail("a@example.com")).hmac).not.toBe(k.hmac); // versions separated
  });
  it("candidate form is a plain string, so it cannot be passed to contactKey() as a contact", () => {
    expect(candidateForm(normalizeEmail("John@Example.com"))).toBe("john@example.com");
    expect(typeof candidateForm(normalizeEmail("a@example.com"))).toBe("string");
    rejects(() => contactKey(ring, 2, TENANT_A, "email", candidateForm(normalizeEmail("a@example.com")) as never), "invalid_key_material");
  });
  it("phones have no case: candidate and strict forms coincide in value; channel/contact mismatch still refused", () => {
    expect(candidateForm(normalizePhone("+14155552671"))).toBe("+14155552671");
    rejects(() => candidateKey(ring, 2, TENANT_A, "email", normalizePhone("+14155552671")), "channel_contact_mismatch");
    rejects(() => candidateKey(ring, 2, TENANT_A, "sms", normalizeEmail("a@example.com")), "channel_contact_mismatch");
  });
  it("a case-folded candidate match does NOT make an event's identity verified", () => {
    const e = buildFormEvent({ tenantId: TENANT_A, sourceSystem: "web_form", sourceRef: "f", kind: "quote_request", submissionId: "s1", occurrence: resolveOccurrence({ mode: "live", receivedAt: new Date("2026-12-04T12:00:00Z"), intentCapable: true }), contact: { channel: "email", contact: normalizeEmail("John@example.com") }, keyring: ring });
    expect(e.dimensions.identity).toEqual({ state: "contact_key_candidate", verifiedIdentityRelationship: false });
    expect(e.contactKey?.hmac).toBe(strict("John@example.com")); // stored key is the STRICT one
    expect(e.contactKey?.hmac).not.toBe(cand("John@example.com"));
  });
});

describe("suppression representation (conservative)", () => {
  const covers = (suppressed: string, target: string) => {
    const s = suppressionKeys(ring, TENANT_A, "email", normalizeEmail(suppressed)), t = suppressionKeys(ring, TENANT_A, "email", normalizeEmail(target));
    return t.identity.some((k: ContactKey) => s.identity.some((x) => x.hmac === k.hmac)) || t.folded.some((k) => s.folded.some((x) => x.hmac === k.hmac));
  };
  it("a suppression recorded for one case variant is found when checking any other case variant", () => {
    expect(covers("John@example.com", "john@example.com")).toBe(true);
    expect(covers("john@example.com", "JOHN@EXAMPLE.COM")).toBe(true);
  });
  it("covers the same address under every held key version (rotation-safe)", () => {
    const r = suppressionKeys(ring, TENANT_A, "email", normalizeEmail("a@example.com"));
    expect(r.identity.map((k) => k.version)).toEqual([1, 2]);
    expect(r.folded.map((k) => k.version)).toEqual([1, 2]);
  });
  it("does not over-reach: aliases, other local parts, other tenants are not covered", () => {
    expect(covers("john@example.com", "john+x@example.com")).toBe(false);
    expect(covers("john@example.com", "jon@example.com")).toBe(false);
    const other = suppressionKeys(ring, TENANT_B, "email", normalizeEmail("john@example.com"));
    const mine = suppressionKeys(ring, TENANT_A, "email", normalizeEmail("john@example.com"));
    expect(other.folded[0]!.hmac).not.toBe(mine.folded[0]!.hmac);
  });
  it("suppression lookup output carries no authorization or identity claim", () => {
    const r = suppressionKeys(ring, TENANT_A, "email", normalizeEmail("a@example.com"));
    expect(r.folded.every((k) => k.identityEstablished === false && k.relationship === "candidate")).toBe(true);
    expect(JSON.stringify(r)).not.toContain("a@example.com");
  });
});
