/**
 * Typed rejections for the signal verification library.
 *
 * Messages are fixed strings keyed by code. They never interpolate input, secrets, contact values, signatures or
 * payload fragments, so a rejection is always safe to log. Detail that could identify a person never goes in here.
 */
export const REJECTION_CODES = [
  // configuration / secrets
  "missing_secret", "malformed_secret", "unsupported_key_version", "invalid_key_material",
  // signatures
  "missing_signature", "malformed_signature", "signature_mismatch", "unsupported_content_type", "malformed_body",
  "ambiguous_parameters", "body_hash_mismatch", "endpoint_mismatch", "untrusted_url",
  // timestamps
  "malformed_timestamp", "timestamp_outside_window", "timestamp_in_future", "unknown_occurrence_time", "stale_live_delivery",
  // contacts
  "invalid_phone", "ambiguous_phone", "invalid_email", "unsupported_email", "channel_contact_mismatch", "invalid_channel",
  // contracts
  "unsupported_source", "unsupported_kind", "unsupported_verification", "invalid_identifier", "invalid_tenant", "invalid_source_ref",
  "invalid_evidence", "invalid_metadata", "client_claimed_trust_field", "unverified_source", "not_a_trusted_result", "trusted_result_modified",
  // canonical serialization
  "unsupported_value", "ambiguous_value", "input_too_large", "invalid_fingerprint_input",
] as const;
export type RejectionCode = (typeof REJECTION_CODES)[number];

const MESSAGES: Record<RejectionCode, string> = {
  missing_secret: "a required secret is not configured",
  malformed_secret: "a secret has an invalid format or is too short",
  unsupported_key_version: "the key version is not supported",
  invalid_key_material: "key material is invalid",
  missing_signature: "the request carries no signature",
  malformed_signature: "the signature is not in the expected encoding",
  signature_mismatch: "the signature does not match",
  unsupported_content_type: "the content type is not supported for verification",
  malformed_body: "the request body cannot be interpreted unambiguously",
  ambiguous_parameters: "the request parameters are ambiguous",
  body_hash_mismatch: "the body hash does not match",
  endpoint_mismatch: "the request does not belong to the configured integration",
  untrusted_url: "the request URL is not a trusted configured URL",
  malformed_timestamp: "the timestamp is not in the expected encoding",
  timestamp_outside_window: "the timestamp is outside the accepted window",
  timestamp_in_future: "the timestamp is later than the receipt time allows",
  unknown_occurrence_time: "no trustworthy occurrence time is available for this kind of event",
  stale_live_delivery: "the delivery is too old to be a live delivery",
  invalid_phone: "the phone number is not valid",
  ambiguous_phone: "the phone number is ambiguous without an explicit country",
  invalid_email: "the email address is not valid",
  unsupported_email: "the email address form is not supported",
  channel_contact_mismatch: "the contact does not belong to this channel",
  invalid_channel: "the contact channel is not supported",
  unsupported_source: "the source system is not supported",
  unsupported_kind: "the event kind is not allowed for this source",
  unsupported_verification: "the verification method is not allowed for this source",
  invalid_identifier: "an identifier has an invalid format",
  invalid_tenant: "the tenant identifier is not valid",
  invalid_source_ref: "the source reference is not valid",
  invalid_evidence: "the evidence reference or summary is not valid",
  invalid_metadata: "the metadata is not in the allowed shape",
  client_claimed_trust_field: "the request attempted to set a field only the server may set",
  unverified_source: "the source was not verified",
  not_a_trusted_result: "the value was not produced by a verifier of this library",
  trusted_result_modified: "a verified result was modified after verification",
  unsupported_value: "the value cannot be serialized canonically",
  ambiguous_value: "the value has more than one possible canonical form",
  input_too_large: "the input exceeds the size limit",
  invalid_fingerprint_input: "the evaluation input is incomplete or malformed",
};

export class SignalRejection extends Error {
  readonly code: RejectionCode;
  constructor(code: RejectionCode) {
    super(MESSAGES[code]);
    this.name = "SignalRejection";
    this.code = code;
  }
}

export function reject(code: RejectionCode): never {
  throw new SignalRejection(code);
}

/** A result type for the non-throwing entry points. */
export type Result<T> = { ok: true; value: T } | { ok: false; code: RejectionCode };
export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (code: RejectionCode): Result<never> => ({ ok: false, code });

/** Runs a throwing function and converts only SignalRejection into a Result; anything else is a bug and propagates. */
export function attempt<T>(fn: () => T): Result<T> {
  try { return ok(fn()); } catch (e) { if (e instanceof SignalRejection) return fail(e.code); throw e; }
}
