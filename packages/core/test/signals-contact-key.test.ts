import { createHmac, hkdfSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { contactKey, contactKeysAllVersions, Keyring, lengthPrefixed, normalizeEmail, normalizePhone, replayId, replayIdsAllVersions, SecretKey, contactKeyActive, deriveSubkey, assertKeyVersion, type CanonicalContact } from "../src/signals/verification";
import { fakeKey, rejects, TENANT_A, TENANT_B } from "./signals-helpers";

const ring = new Keyring({ 1: fakeKey(1), 2: fakeKey(2) }, 2);
const phone = normalizePhone("+14155552671");
const email = normalizeEmail("jane@example.com");

describe("contact key derivation (specification reproduced independently)", () => {
  it("equals an independent implementation of the documented construction", () => {
    const sub = Buffer.from(hkdfSync("sha256", Buffer.alloc(32, 2), Buffer.from("wos:signals:v1"), lengthPrefixed(["contact", "v2", TENANT_A, "sms"]), 32));
    const expected = createHmac("sha256", sub).update(lengthPrefixed(["sms", "phone", "+14155552671"])).digest("hex");
    expect(contactKey(ring, 2, TENANT_A, "sms", phone)).toEqual({ hmac: expected, version: 2 });
    expect(expected).toMatch(/^[0-9a-f]{64}$/); // fits 0049's contact_key_hmac CHECK
  });
  it("same canonical contact => same key, whatever the input spelling", () => {
    const a = contactKeyActive(ring, TENANT_A, "sms", normalizePhone("(415) 555-2671", { defaultRegion: "US" }));
    const b = contactKeyActive(ring, TENANT_A, "sms", normalizePhone("+1 415-555-2671"));
    expect(a).toEqual(b);
    // domain case and surrounding whitespace do not matter; local-part case DOES (strict identity, see signals-email-policy)
    expect(contactKeyActive(ring, TENANT_A, "email", normalizeEmail(" jane@EXAMPLE.com "))).toEqual(contactKeyActive(ring, TENANT_A, "email", email));
    expect(contactKeyActive(ring, TENANT_A, "email", normalizeEmail("Jane@example.com"))).not.toEqual(contactKeyActive(ring, TENANT_A, "email", email));
  });
  it("tenants, channels, versions and purposes are cryptographically separated", () => {
    const base = contactKey(ring, 2, TENANT_A, "sms", phone).hmac;
    expect(contactKey(ring, 2, TENANT_B, "sms", phone).hmac).not.toBe(base); // tenant
    expect(contactKey(ring, 2, TENANT_A, "voice", phone).hmac).not.toBe(base); // channel
    expect(contactKey(ring, 1, TENANT_A, "sms", phone).hmac).not.toBe(base); // version
    expect(contactKey(ring, 2, TENANT_A, "sms", normalizePhone("+14155552672")).hmac).not.toBe(base); // value
    // purpose: replay and contact sub-keys differ even for identical scope
    expect(deriveSubkey(ring, "replay", 2, [TENANT_A]).equals(deriveSubkey(ring, "contact", 2, [TENANT_A]))).toBe(false);
    expect(deriveSubkey(ring, "webhook", 2, [TENANT_A]).equals(deriveSubkey(ring, "relay", 2, [TENANT_A]))).toBe(false);
    // different master material => different key
    const other = new Keyring({ 2: fakeKey(9) }, 2);
    expect(contactKey(other, 2, TENANT_A, "sms", phone).hmac).not.toBe(base);
  });
  it("the version is inside the derivation: even a reused master yields different keys per version", () => {
    const same = new Keyring({ 1: fakeKey(3), 2: fakeKey(3) }, 2);
    expect(contactKey(same, 1, TENANT_A, "sms", phone).hmac).not.toBe(contactKey(same, 2, TENANT_A, "sms", phone).hmac);
    expect(replayId(same, 1, TENANT_A, "web_form", "", "x").hmac).not.toBe(replayId(same, 2, TENANT_A, "web_form", "", "x").hmac);
  });
  it("replay ids equal an independent construction under the REPLAY purpose (not the contact purpose)", () => {
    const sub = Buffer.from(hkdfSync("sha256", Buffer.alloc(32, 2), Buffer.from("wos:signals:v1"), lengthPrefixed(["replay", "v2", TENANT_A]), 32));
    const expected = createHmac("sha256", sub).update(lengthPrefixed(["twilio_sms", "acct-1", "SM1"])).digest("hex");
    expect(replayId(ring, 2, TENANT_A, "twilio_sms", "acct-1", "SM1")).toEqual({ hmac: expected, version: 2 });
  });
  it("an email and a phone can never collide or share a channel", () => {
    rejects(() => contactKey(ring, 2, TENANT_A, "email", phone), "channel_contact_mismatch");
    rejects(() => contactKey(ring, 2, TENANT_A, "sms", email), "channel_contact_mismatch");
    rejects(() => contactKey(ring, 2, TENANT_A, "voice", email), "channel_contact_mismatch");
  });
  it("historical matching tries every held version, oldest first", () => {
    const all = contactKeysAllVersions(ring, TENANT_A, "sms", phone);
    expect(all.map((k) => k.version)).toEqual([1, 2]);
    expect(all[0]!.hmac).not.toBe(all[1]!.hmac);
    expect(all[0]).toEqual(contactKey(ring, 1, TENANT_A, "sms", phone));
  });
  it("rejects unsupported versions, malformed tenants/channels and forged contacts", () => {
    rejects(() => contactKey(ring, 3, TENANT_A, "sms", phone), "unsupported_key_version");
    for (const v of [0, -1, 1.5, 32768, NaN]) rejects(() => assertKeyVersion(v), "unsupported_key_version");
    rejects(() => contactKey(ring, 2, "not-a-uuid", "sms", phone), "invalid_tenant");
    rejects(() => contactKey(ring, 2, "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", "sms", phone), "invalid_tenant"); // uppercase UUID is not canonical
    rejects(() => contactKey(ring, 2, TENANT_A, "web" as never, phone), "invalid_channel");
    // A hand-built object is not a CanonicalContact: keys are only derived from normalized values.
    rejects(() => contactKey(ring, 2, TENANT_A, "sms", { kind: "phone", value: "+14155552671" } as unknown as CanonicalContact), "invalid_key_material");
  });
  it("keyring configuration errors", () => {
    rejects(() => new Keyring({}, 1), "missing_secret");
    rejects(() => new Keyring({ 1: fakeKey(1) }, 2), "unsupported_key_version");
    rejects(() => new Keyring({ 0: fakeKey(1) }, 0), "unsupported_key_version");
    rejects(() => new Keyring({ 1: "plain string" as unknown as SecretKey }, 1), "invalid_key_material");
    expect(JSON.stringify(ring)).toBe('"[Keyring]"');
  });
  it("keys reveal nothing about the contact value", () => {
    const k = contactKey(ring, 2, TENANT_A, "sms", phone);
    expect(JSON.stringify(k)).not.toContain("4155552671");
  });
});

describe("replay ids", () => {
  it("are namespaced by tenant, source system, source ref and id; rotation-safe; separate from contact keys", () => {
    const base = replayId(ring, 2, TENANT_A, "twilio_sms", "acct-1", "SM" + "a".repeat(32)).hmac;
    expect(replayId(ring, 2, TENANT_A, "twilio_sms", "acct-1", "SM" + "a".repeat(32)).hmac).toBe(base);
    expect(replayId(ring, 2, TENANT_B, "twilio_sms", "acct-1", "SM" + "a".repeat(32)).hmac).not.toBe(base);
    expect(replayId(ring, 2, TENANT_A, "twilio_voice", "acct-1", "SM" + "a".repeat(32)).hmac).not.toBe(base);
    expect(replayId(ring, 2, TENANT_A, "twilio_sms", "acct-2", "SM" + "a".repeat(32)).hmac).not.toBe(base);
    expect(replayId(ring, 1, TENANT_A, "twilio_sms", "acct-1", "SM" + "a".repeat(32)).hmac).not.toBe(base);
    expect(replayIdsAllVersions(ring, TENANT_A, "twilio_sms", "acct-1", "SM" + "a".repeat(32)).map((r) => r.version)).toEqual([1, 2]);
    // Id/ref boundary ambiguity: ("a","bc") vs ("ab","c")
    expect(replayId(ring, 2, TENANT_A, "web_form", "a", "bc").hmac).not.toBe(replayId(ring, 2, TENANT_A, "web_form", "ab", "c").hmac);
    rejects(() => replayId(ring, 2, TENANT_A, "twilio_sms", "acct-1", "has space"), "invalid_identifier");
    rejects(() => replayId(ring, 2, TENANT_A, "twilio_sms", "bad ref", "x"), "invalid_source_ref");
    rejects(() => replayId(ring, 2, TENANT_A, "Twilio SMS", "r", "x"), "unsupported_source");
  });
  it("cannot be confused with a contact HMAC over the same bytes", () => {
    const asReplay = replayId(ring, 2, TENANT_A, "sms", "", "14155552671").hmac;
    expect(asReplay).not.toBe(contactKey(ring, 2, TENANT_A, "sms", phone).hmac);
  });
});
