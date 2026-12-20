import { createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { decodeBase64Exact, decodeHexExact, hkdfSha256, hmacSha256, lengthPrefixed, SecretKey, sha256Hex, timingSafeEqualBytes } from "../src/signals/verification";
import { fakeKey, rejects } from "./signals-helpers";

describe("signals/crypto primitives", () => {
  it("HMAC-SHA256 and SHA-256 match published known-answer vectors", () => {
    // RFC 4231 test case 1
    expect(hmacSha256(Buffer.alloc(20, 0x0b), "Hi There").toString("hex")).toBe("b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("timing-safe comparison: equal, unequal, and different lengths", () => {
    const a = Buffer.from("aaaa"), b = Buffer.from("aaab");
    expect(timingSafeEqualBytes(a, Buffer.from("aaaa"))).toBe(true);
    expect(timingSafeEqualBytes(a, b)).toBe(false);
    expect(timingSafeEqualBytes(a, Buffer.from("aaa"))).toBe(false);
    expect(timingSafeEqualBytes(Buffer.alloc(0), Buffer.alloc(0))).toBe(true);
  });
  it("signature decoding is strict: wrong length, uppercase, prefixes, whitespace, bad base64", () => {
    const hex = "a".repeat(64);
    expect(decodeHexExact(hex, 32).length).toBe(32);
    for (const bad of [hex.slice(1), hex + "a", hex.toUpperCase(), "0x" + hex.slice(2), ` ${hex.slice(1)}`, "g".repeat(64)]) rejects(() => decodeHexExact(bad, 32), "malformed_signature");
    const b64 = Buffer.alloc(20, 1).toString("base64");
    expect(decodeBase64Exact(b64, 20).length).toBe(20);
    for (const bad of [b64.slice(0, -1), b64 + "=", b64.replace(/=+$/, ""), " " + b64, "!!!!", Buffer.alloc(19, 1).toString("base64"), b64.slice(0, -2) + "B="]) rejects(() => decodeBase64Exact(bad, 20), "malformed_signature");
  });
  it("length-prefixed encoding is injective across part boundaries and explicit about lengths", () => {
    expect(lengthPrefixed(["ab", "c"]).equals(lengthPrefixed(["a", "bc"]))).toBe(false);
    expect(lengthPrefixed(["", "a"]).equals(lengthPrefixed(["a", ""]))).toBe(false);
    expect(lengthPrefixed(["a"]).toString("hex")).toBe("0000000161");
    rejects(() => lengthPrefixed(["x".repeat(0x10000)]), "input_too_large");
  });
  it("HKDF matches an independent computation with Node's hkdfSync and separates by every info part and by salt", () => {
    const k = fakeKey(5);
    const expected = Buffer.from(hkdfSync("sha256", Buffer.alloc(32, 5), Buffer.from("salt"), lengthPrefixed(["a", "b"]), 32));
    expect(hkdfSha256(k, "salt", ["a", "b"]).equals(expected)).toBe(true);
    expect(hkdfSha256(k, "salt", ["a", "c"]).equals(expected)).toBe(false);
    expect(hkdfSha256(k, "salt2", ["a", "b"]).equals(expected)).toBe(false);
    expect(hkdfSha256(k, "salt", ["ab"]).equals(expected)).toBe(false);
    rejects(() => hkdfSha256(k, "s", ["a"], 8), "invalid_key_material");
  });
  it("SecretKey: validates material and never exposes it", () => {
    rejects(() => SecretKey.fromBase64(undefined), "missing_secret");
    rejects(() => SecretKey.fromBase64(""), "missing_secret");
    rejects(() => SecretKey.fromBase64("not base64!"), "malformed_secret");
    rejects(() => SecretKey.fromBase64(randomBytes(16).toString("base64")), "malformed_secret"); // too short
    rejects(() => SecretKey.fromBase64(Buffer.alloc(32, 0).toString("base64").replace("A=", "B=")), "malformed_secret"); // non-canonical padding bits
    rejects(() => SecretKey.fromBytes(Buffer.alloc(31)), "malformed_secret");
    rejects(() => SecretKey.fromBytes(Buffer.alloc(129)), "malformed_secret");
    rejects(() => SecretKey.fromToken("short"), "malformed_secret");
    rejects(() => SecretKey.fromToken("has whitespace in the token!!"), "malformed_secret");
    const raw = randomBytes(32), text = raw.toString("base64"), hex = raw.toString("hex");
    const k = SecretKey.fromBase64(text);
    const surfaces = [JSON.stringify(k), String(k), `${k}`, inspect(k, { depth: 5 }), JSON.stringify({ k, nested: [k] })];
    for (const s of surfaces) { expect(s).not.toContain(text); expect(s).not.toContain(hex); }
    // Errors never carry material either.
    const e = rejects(() => SecretKey.fromBase64(text.slice(0, 10) + "!"), "malformed_secret");
    expect(e.message).not.toContain(text.slice(0, 10));
    expect(Object.keys(k)).toEqual([]);
  });
  it("matches the independent construction of HMAC with Node for random inputs", () => {
    for (let i = 0; i < 20; i++) {
      const key = randomBytes(32), data = randomBytes(1 + i * 7);
      expect(hmacSha256(key, data).equals(createHmac("sha256", key).update(data).digest())).toBe(true);
      expect(sha256Hex(data)).toBe(createHash("sha256").update(data).digest("hex"));
    }
  });
});
