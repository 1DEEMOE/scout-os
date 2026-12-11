/**
 * Twilio request authentication (pure). Algorithm per Twilio's security documentation: HMAC-SHA1 (mandated by the
 * provider, not chosen here) over the full URL followed by every POST parameter sorted by name as name+value,
 * base64-encoded, keyed by the account auth token. tests/signals-twilio-oracle cross-checks this implementation
 * against the official `twilio` package's validateRequest on many inputs (the package is a devDependency used only as
 * an oracle; production code stays dependency-free).
 *
 * AUTHENTICATION IS NOT REPLAY PROTECTION. Twilio signatures contain no timestamp, so an old captured request stays
 * valid forever. Replay safety is idempotency (Phase 3), which keys on the provider's SID.
 *
 * URL: the signed URL must come from configuration (configuredPublicUrl), never from request headers. Forwarded
 * headers are attacker-influenced unless a trusted proxy overwrote them; deriving the URL from them is a deployment
 * decision for Phase 3 and is not offered here. As in the official helper, the exact URL and its port-toggled form
 * (explicit :443 added or removed) are both accepted.
 *
 * Only application/x-www-form-urlencoded bodies are supported (Twilio's voice/SMS webhooks). JSON webhooks
 * (bodySHA256) are rejected, not guessed at. Duplicate parameter names are rejected as ambiguous.
 */
import { createHmac } from "node:crypto";
import { decodeBase64Exact, secretBytes, timingSafeEqualBytes, type SecretKey } from "./crypto";
import { reject } from "./errors";
import { register } from "./trust";

const MAX_BODY_BYTES = 16_384; // matches the web app's PUBLIC_MAX_BODY_BYTES for Twilio webhooks

const urlBrand = Symbol("wos.trustedPublicUrl");
export class TrustedPublicUrl {
  readonly href: string;
  readonly [urlBrand] = true;
  private constructor(href: string) { this.href = href; Object.freeze(this); }
  static make(href: string): TrustedPublicUrl { return new TrustedPublicUrl(href); }
}
/** The URL configured in the provider console for this endpoint, exactly as configured. https only, no credentials/fragment. */
export function configuredPublicUrl(raw: string): TrustedPublicUrl {
  if (typeof raw !== "string" || raw.length > 2048) return reject("untrusted_url");
  let u: URL;
  try { u = new URL(raw); } catch { return reject("untrusted_url"); }
  if (u.protocol !== "https:" || u.username || u.password || u.hash || raw.includes("#") || !u.hostname) return reject("untrusted_url");
  return TrustedPublicUrl.make(raw);
}

function urlCandidates(href: string): string[] {
  const u = new URL(href);
  const out = [href];
  const hasExplicit443 = /^https:\/\/[^/?#]*:443(?=[/?#]|$)/.test(href);
  if (hasExplicit443) out.push(href.replace(/^(https:\/\/[^/?#]*):443/, "$1"));
  else if (u.port === "") out.push(href.replace(/^(https:\/\/[^/?#:]+)/, "$1:443"));
  return out;
}

function parseForm(raw: string): Record<string, string> {
  if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) return reject("malformed_body");
  if (/%(?![0-9A-Fa-f]{2})/.test(raw)) return reject("malformed_body");
  const sp = new URLSearchParams(raw);
  const out: Record<string, string> = Object.create(null);
  for (const k of new Set(sp.keys())) {
    const all = sp.getAll(k);
    if (all.length !== 1) return reject("ambiguous_parameters");
    out[k] = all[0]!;
  }
  return out;
}

function isFormContentType(ct: string | null | undefined): boolean {
  if (typeof ct !== "string") return false;
  const m = /^\s*application\/x-www-form-urlencoded\s*(;\s*charset\s*=\s*"?utf-8"?\s*)?$/i.exec(ct);
  return m !== null;
}

export interface VerifiedTwilioRequest {
  readonly kind: "twilio_verified";
  readonly provider: "twilio";
  readonly method: "provider_signature";
  /** Parameters exactly as signed. */
  readonly params: Readonly<Record<string, string>>;
}

export interface TwilioVerifyInput {
  authToken: SecretKey;
  url: TrustedPublicUrl;
  contentType: string | null | undefined;
  rawBody: string;
  signatureHeader: string | null | undefined;
}

export function expectedTwilioSignatureBytes(authToken: SecretKey, url: string, params: Record<string, string>): Buffer {
  const data = url + Object.keys(params).sort().map((k) => `${k}${params[k]}`).join("");
  return createHmac("sha1", secretBytes(authToken)).update(data).digest();
}

export function verifyTwilioRequest(i: TwilioVerifyInput): VerifiedTwilioRequest {
  if (!(i.url instanceof TrustedPublicUrl)) return reject("untrusted_url");
  if (i.signatureHeader === undefined || i.signatureHeader === null || i.signatureHeader === "") return reject("missing_signature");
  const got = decodeBase64Exact(i.signatureHeader, 20); // SHA-1 = 20 bytes
  if (!isFormContentType(i.contentType)) return reject("unsupported_content_type");
  const params = parseForm(i.rawBody);
  let match = false;
  for (const u of urlCandidates(i.url.href)) {
    // Evaluate every candidate; do not short-circuit on the first match to keep work independent of which one matched.
    if (timingSafeEqualBytes(expectedTwilioSignatureBytes(i.authToken, u, params), got)) match = true;
  }
  if (!match) return reject("signature_mismatch");
  return register({ kind: "twilio_verified" as const, provider: "twilio" as const, method: "provider_signature" as const, params: Object.freeze({ ...params }) }, "twilio_verified");
}
