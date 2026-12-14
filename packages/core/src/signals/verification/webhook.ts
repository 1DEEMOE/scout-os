/**
 * Generic signed webhook. Contract (version "v1"):
 *   headers  X-Nodwright-Signature: v1=<64 lowercase hex>     X-Nodwright-Timestamp: <10-digit unix seconds>
 *   signed   HMAC-SHA256( HKDF(endpointSecret, info = lp("webhook-v1", endpointId)),
 *                         lp("wos-webhook-v1", endpointId, METHOD, path, timestamp, sha256hex(body)) )
 * The endpoint id and path are inside both the key derivation and the signed string, so a signature made for one
 * endpoint cannot verify on another even if two endpoints (mistakenly) share a secret. A secret is REQUIRED per
 * endpoint; there is no default and no global secret. One or two secrets may be held to allow rotation overlap.
 * The timestamp must be exactly ten digits (13-digit milliseconds, decimals, signs, spaces are ambiguous and rejected)
 * and within +/- tolerance (default 300 s, max 900 s) of the receipt time.
 *
 * Authentication only: a valid signature inside the window can still be replayed within it; idempotency (Phase 3)
 * handles that.
 */
import { decodeHexExact, hkdfSha256, hmacSha256, lengthPrefixed, secretBytes, sha256Hex, SecretKey, timingSafeEqualBytes } from "./crypto";
import { reject } from "./errors";
import { register } from "./trust";

const MAX_BODY = 256 * 1024;
const ID = /^[A-Za-z0-9:_./-]{1,80}$/;

export interface WebhookEndpoint { id: string; path: string; secrets: readonly SecretKey[] }

export interface VerifiedSignedWebhook {
  readonly kind: "webhook_verified";
  readonly method: "signed_webhook";
  readonly endpointId: string;
  /** The sender's signed timestamp (authenticated; the time of SENDING, not necessarily of the underlying event). */
  readonly signedAt: Date;
  readonly bodySha256: string;
}

export interface WebhookVerifyInput {
  endpoint: WebhookEndpoint;
  method: string;
  rawBody: Uint8Array | string;
  signatureHeader: string | null | undefined;
  timestampHeader: string | null | undefined;
  now: Date;
  toleranceSeconds?: number;
}

export function webhookSigningKey(secret: SecretKey, endpointId: string): Buffer {
  return hkdfSha256(secret, "wos:webhook:v1", ["webhook-v1", endpointId]);
}
export function webhookSignedString(endpointId: string, method: string, path: string, timestamp: string, bodySha256: string): Buffer {
  return lengthPrefixed(["wos-webhook-v1", endpointId, method.toUpperCase(), path, timestamp, bodySha256]);
}
/** Sender-side helper (tests and the future outbound sender share one definition). */
export function signWebhook(endpoint: { id: string; path: string }, secret: SecretKey, method: string, timestamp: string, rawBody: Uint8Array | string): string {
  const body = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : Buffer.from(rawBody);
  return `v1=${hmacSha256(webhookSigningKey(secret, endpoint.id), webhookSignedString(endpoint.id, method, endpoint.path, timestamp, sha256Hex(body))).toString("hex")}`;
}

export function verifySignedWebhook(i: WebhookVerifyInput): VerifiedSignedWebhook {
  const ep = i.endpoint;
  if (!ep || !ID.test(ep.id) || typeof ep.path !== "string" || !ep.path.startsWith("/") || ep.path.length > 512) return reject("endpoint_mismatch");
  if (!Array.isArray(ep.secrets) || ep.secrets.length < 1 || ep.secrets.length > 2) return reject("missing_secret");
  for (const s of ep.secrets) secretBytes(s); // throws invalid_key_material for non-SecretKey
  if (typeof i.signatureHeader !== "string" || i.signatureHeader === "") return reject("missing_signature");
  if (!/^v1=[0-9a-f]{64}$/.test(i.signatureHeader)) return reject("malformed_signature");
  const got = decodeHexExact(i.signatureHeader.slice(3), 32);
  if (typeof i.timestampHeader !== "string" || !/^[0-9]{10}$/.test(i.timestampHeader)) return reject("malformed_timestamp");
  const tol = i.toleranceSeconds ?? 300;
  if (!Number.isInteger(tol) || tol < 1 || tol > 900) return reject("timestamp_outside_window");
  const sentMs = Number(i.timestampHeader) * 1000;
  if (!(i.now instanceof Date) || Number.isNaN(i.now.getTime())) return reject("malformed_timestamp");
  if (Math.abs(i.now.getTime() - sentMs) > tol * 1000) return reject("timestamp_outside_window");
  const body = typeof i.rawBody === "string" ? Buffer.from(i.rawBody, "utf8") : Buffer.from(i.rawBody);
  if (body.length > MAX_BODY) return reject("input_too_large");
  const bodyHash = sha256Hex(body);
  const signed = webhookSignedString(ep.id, i.method, ep.path, i.timestampHeader, bodyHash);
  let match = false;
  for (const s of ep.secrets) if (timingSafeEqualBytes(hmacSha256(webhookSigningKey(s, ep.id), signed), got)) match = true;
  if (!match) return reject("signature_mismatch");
  return register({ kind: "webhook_verified" as const, method: "signed_webhook" as const, endpointId: ep.id, signedAt: new Date(sentMs), bodySha256: bodyHash }, "webhook_verified");
}
