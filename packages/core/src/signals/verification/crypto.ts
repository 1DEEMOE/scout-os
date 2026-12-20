/**
 * Cryptographic primitives. Only Node's vetted implementations are used (HMAC-SHA256, HKDF-SHA256, SHA-256,
 * timingSafeEqual). Nothing here invents an algorithm; it fixes encodings and refuses malformed input.
 *
 * Secrets are wrapped in SecretKey, which cannot be serialized, inspected or stringified by accident, and whose
 * errors never carry material.
 */
import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { inspect } from "node:util";
import { reject } from "./errors";

const MIN_SECRET_BYTES = 32;
const MAX_SECRET_BYTES = 128;
const keyBytes = new WeakMap<SecretKey, Buffer>();

export class SecretKey {
  private constructor() {}
  /** Raw bytes, at least 32. Callers hold the bytes only transiently. */
  static fromBytes(bytes: Uint8Array): SecretKey {
    if (!(bytes instanceof Uint8Array)) return reject("malformed_secret");
    if (bytes.length < MIN_SECRET_BYTES || bytes.length > MAX_SECRET_BYTES) return reject("malformed_secret");
    const k = new SecretKey();
    keyBytes.set(k, Buffer.from(bytes));
    return k;
  }
  /** Standard base64 (padding required, no whitespace). Undefined or empty is a missing secret, not a weak one. */
  static fromBase64(s: string | undefined | null): SecretKey {
    if (s === undefined || s === null || s === "") return reject("missing_secret");
    if (typeof s !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length % 4 !== 0) return reject("malformed_secret");
    const b = Buffer.from(s, "base64");
    if (b.toString("base64") !== s) return reject("malformed_secret");
    return SecretKey.fromBytes(b);
  }
  /** A UTF-8 token (e.g. a provider auth token). Must still be at least 16 characters; providers' tokens are shorter than 32 bytes. */
  static fromToken(s: string | undefined | null): SecretKey {
    if (s === undefined || s === null || s === "") return reject("missing_secret");
    // eslint-disable-next-line no-control-regex -- control characters must be rejected in tokens
    if (typeof s !== "string" || s.length < 16 || s.length > 256 || /[\s\u0000-\u001f]/.test(s)) return reject("malformed_secret");
    const k = new SecretKey();
    keyBytes.set(k, Buffer.from(s, "utf8"));
    return k;
  }
  toJSON(): string { return "[SecretKey]"; }
  toString(): string { return "[SecretKey]"; }
  [inspect.custom](): string { return "[SecretKey]"; }
}

/** Library-internal accessor. Not exported from the package index. */
export function secretBytes(k: SecretKey): Buffer {
  const b = keyBytes.get(k);
  if (!b) return reject("invalid_key_material");
  return b;
}

export const sha256 = (data: Uint8Array | string): Buffer => createHash("sha256").update(data).digest();
export const sha256Hex = (data: Uint8Array | string): string => sha256(data).toString("hex");

export function hmacSha256(key: Uint8Array, data: Uint8Array | string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

/** Constant-time for equal lengths. Different lengths are simply unequal: the length is not secret for fixed-size MACs. */
export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Strict lowercase hex of an exact byte length. Anything else (uppercase, 0x, whitespace, wrong length) is malformed. */
export function decodeHexExact(s: string, bytes: number): Buffer {
  if (typeof s !== "string" || s.length !== bytes * 2 || !/^[0-9a-f]+$/.test(s)) return reject("malformed_signature");
  return Buffer.from(s, "hex");
}

/** Standard base64 with required padding; the decoded bytes must re-encode to the same text (no non-canonical padding bits). */
export function decodeBase64Exact(s: string, bytes: number): Buffer {
  if (typeof s !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return reject("malformed_signature");
  const b = Buffer.from(s, "base64");
  if (b.length !== bytes || b.toString("base64") !== s) return reject("malformed_signature");
  return b;
}

/**
 * Canonical length-prefixed encoding: each part is a 4-byte big-endian length followed by its bytes. Unambiguous for
 * any parts (no delimiter can be smuggled inside a part), which is what makes the derivation info and signed strings
 * injective: ("ab","c") and ("a","bc") never encode alike.
 */
export function lengthPrefixed(parts: readonly (string | Uint8Array)[]): Buffer {
  const chunks: Buffer[] = [];
  for (const p of parts) {
    const b = typeof p === "string" ? Buffer.from(p, "utf8") : Buffer.from(p);
    if (b.length > 0xffff) return reject("input_too_large");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(b.length);
    chunks.push(len, b);
  }
  return Buffer.concat(chunks);
}

/** HKDF-SHA256 (RFC 5869). `info` is length-prefixed from parts so every dimension of separation is unambiguous. */
export function hkdfSha256(ikm: SecretKey, salt: string, infoParts: readonly string[], length = 32): Buffer {
  if (length < 16 || length > 64) return reject("invalid_key_material");
  return Buffer.from(hkdfSync("sha256", secretBytes(ikm), Buffer.from(salt, "utf8"), lengthPrefixed(infoParts), length));
}
