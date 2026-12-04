/**
 * Public surface of the signal verification library (Phase 1). Pure: no database, network, endpoints or workers.
 * Deliberately NOT exported: trust.register (the trust registry's write side), crypto.secretBytes.
 * Not re-exported from the package root; consumers import "@wos/core/..." paths explicitly in later phases.
 */
export * from "./errors";
export { SecretKey, sha256Hex, hmacSha256, timingSafeEqualBytes, hkdfSha256, lengthPrefixed, decodeHexExact, decodeBase64Exact } from "./crypto";
export { CanonicalContact, isCanonicalContact, normalizeEmail, normalizePhone, type ContactKind, type PhoneOptions } from "./normalize";
export * from "./contact-key";
export { isTrusted, type TrustKind } from "./trust";
export * from "./timestamps";
export * from "./twilio";
export * from "./twilio-events";
export * from "./webhook";
export * from "./classification";
export * from "./contracts";
export * from "./canonical";
export * from "./fingerprint";
