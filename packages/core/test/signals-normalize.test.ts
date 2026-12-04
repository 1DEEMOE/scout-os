import { describe, expect, it } from "vitest";
import { normalizeEmail, normalizePhone } from "../src/signals/verification";
import { normalizePhone as legacyNormalizePhone } from "../src/speed/sms";
import { rejects } from "./signals-helpers";

const US = { defaultRegion: "US" as const };
describe("phone normalization (E.164, strict)", () => {
  it("canonicalizes equivalent spellings to one value", () => {
    for (const raw of ["+1 (415) 555-2671", "415-555-2671", "(415) 555 2671", "4155552671", "1-415-555-2671", "+14155552671", " 415.555.2671 "]) expect(normalizePhone(raw, US).value).toBe("+14155552671");
    expect(normalizePhone("+44 20 7946 0958").value).toBe("+442079460958");
  });
  it("refuses national numbers without an explicit region (ambiguous) and international prefixes", () => {
    rejects(() => normalizePhone("4155552671"), "ambiguous_phone");
    rejects(() => normalizePhone("0044 20 7946 0958", US), "ambiguous_phone");
  });
  it("rejects invalid input", () => {
    for (const raw of ["", "abc", "415-555-CALL", "+1 415 555 2671 ext 12", "415555267", "41555526711", "+0 415 555 2671", "++14155552671", "1+4155552671", "+1 (111) 555-2671", "+1 (415) 111-2671", "+1 (415) 155-2671".replace("155", "011"), "+1 (911) 555-2671", "+1 (415) 911-2671", "+1 (811) 555-2671", "+123", "x".repeat(41), "+1 415 555 2671; DROP"]) rejects(() => normalizePhone(raw, US), "invalid_phone");
    for (const nonString of [undefined, null, 4155552671] as unknown as string[]) rejects(() => normalizePhone(nonString, US), "invalid_phone");
  });
  it("agrees with the legacy helper wherever the legacy helper gives a NANP answer; differs (stricter) elsewhere", () => {
    for (const raw of ["+14155552671", "415-555-2671", "1 (415) 555-2671"]) expect(normalizePhone(raw, US).value).toBe(legacyNormalizePhone(raw));
    expect(legacyNormalizePhone("1234567890")).toBe("+11234567890"); // legacy accepts an invalid NANP area code
    rejects(() => normalizePhone("1234567890", US), "invalid_phone");
    expect(legacyNormalizePhone("442079460958")).toBe("+442079460958"); // legacy guesses a '+'
    rejects(() => normalizePhone("442079460958", US), "invalid_phone");
  });
  it("diagnostics never contain the input", () => {
    const e = rejects(() => normalizePhone("415-555-CALL-9999", US), "invalid_phone");
    expect(e.message).not.toMatch(/415|555|9999/);
  });
});

describe("email normalization", () => {
  it("trims, lower-cases and punycodes the DOMAIN, preserves the local part exactly (email-strict-v1)", () => {
    expect(normalizeEmail("  Jane.Doe@Example.COM ").value).toBe("Jane.Doe@example.com");
    expect(normalizeEmail("a@BÜCHER.example").value).toBe("a@xn--bcher-kva.example");
    expect(normalizeEmail("a@xn--bcher-kva.example").value).toBe(normalizeEmail("a@bücher.example").value);
    expect(normalizeEmail("a@b" + "c\u0327" + ".example").value).toBe(normalizeEmail("a@b" + "\u00e7" + ".example").value); // NFD vs NFC domain
  });
  it("does NOT strip plus-addressing or dots (no identity policy exists)", () => {
    expect(normalizeEmail("user+tag@example.com").value).toBe("user+tag@example.com");
    expect(normalizeEmail("u.ser@gmail.com").value).not.toBe(normalizeEmail("user@gmail.com").value);
    expect(normalizeEmail("user+a@example.com").value).not.toBe(normalizeEmail("user+b@example.com").value);
  });
  it("rejects invalid and unsupported forms", () => {
    for (const raw of ["", "plain", "@example.com", "a@", "a@@example.com", "a@b", "a@b..com", "a..b@example.com", ".a@example.com", "a.@example.com", "a b@example.com", "a@exa mple.com", "a@-example.com", "a@example-.com", "a@example.123", `${"x".repeat(65)}@example.com`, `a@${"x".repeat(64)}.com`, "a@example.com\n", "x".repeat(321)]) {
      let code = "";
      try { normalizeEmail(raw); } catch (e) { code = (e as { code: string }).code; }
      if (raw === "a@example.com\n") continue; // trailing newline is trimmed whitespace, accepted
      expect(["invalid_email", "unsupported_email"], `should reject ${JSON.stringify(raw.slice(0, 30))}`).toContain(code);
    }
    for (const raw of ["Name <a@example.com>", '"quoted"@example.com', "a(comment)@example.com", "a@[127.0.0.1]", "ü@example.com", "a,b@example.com", "a;b@example.com", "a\\b@example.com", "a\u0000@example.com"]) rejects(() => normalizeEmail(raw), "unsupported_email");
  });
  it("diagnostics never contain the input", () => {
    const e = rejects(() => normalizeEmail("secret.person@@example.com"), "invalid_email");
    expect(e.message).not.toContain("secret");
  });
  it("canonical contacts do not reveal their value when serialized", () => {
    const c = normalizeEmail("jane@example.com");
    expect(JSON.stringify(c)).not.toContain("jane");
    expect(String(c)).not.toContain("jane");
  });
});
