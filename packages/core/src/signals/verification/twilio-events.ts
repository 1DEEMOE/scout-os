/**
 * Event adapters for VERIFIED Twilio requests (inbound SMS and the initial inbound-voice webhook only).
 * The tenant and source_ref come from the caller's trusted integration mapping, never from the payload; the payload
 * must agree with that mapping (AccountSid, and the called number when configured) or the request is rejected as
 * belonging to another integration.
 *
 * ENDPOINT COMPATIBILITY IS NOT HISTORICAL OWNERSHIP (P1-2). Matching AccountSid and the called number proves only that
 * a verified request is COMPATIBLE with the integration the caller supplied. It does not prove that the integration's
 * tenant owned that number at the time of the request: a managed number moved between tenants under one provider
 * account still matches both mappings, and a captured old request still verifies. This library takes the
 * tenant-to-endpoint mapping as a TRUSTED INPUT and cannot check its currency. Phase 3 must supply and enforce it:
 * endpoint assignment generations (a monotonically increasing generation per (provider account, number), bumped on every
 * reassignment) or ownership intervals [valid_from, valid_to) per tenant, resolved server-side at receipt, with requests
 * for a number evaluated against the assignment current at receipt (and, for reconciliation, at the provider-attested
 * time). Persistent assignments are NOT implemented in Phase 1.
 *
 * Message text (Body) is never read. SMS becomes `inbound_message` (contact activity); a call becomes `inbound_call`.
 * Opt-out keywords (STOP) stay with the existing synchronous handler and the Phase 2 suppression gate; this adapter
 * neither emits nor interprets them. Voice status callbacks reuse one CallSid across many events, so they are out of
 * scope here (only CallStatus=ringing on direction=inbound is accepted).
 */
import type { Keyring } from "./contact-key";
import { buildVerifiedEvent, type SignalEvent } from "./contracts";
import { reject } from "./errors";
import { normalizePhone, type CanonicalContact } from "./normalize";
import { resolveOccurrence, type DeliveryMode } from "./timestamps";
import { requireTrusted } from "./trust";
import type { VerifiedTwilioRequest } from "./twilio";

export interface TwilioIntegration {
  tenantId: string;
  /** Opaque id of this connected account/number (0049 source_ref); chosen by us, not taken from the payload. */
  sourceRef: string;
  expectedAccountSid: string;
  /** The number this integration owns, if the mapping is per-number. */
  expectedTo?: CanonicalContact | null;
  keyring: Keyring;
}
/** `kind` lets a caller that has ALREADY recognised an opt-out keyword record it as an unsubscribe instead of a generic inbound message. Nothing else is selectable. */
export interface TwilioEventOptions { receivedAt: Date; mode?: DeliveryMode; kind?: "inbound_message" | "unsubscribe" }

const ACCOUNT = /^AC[0-9a-f]{32}$/;
function common(v: VerifiedTwilioRequest, i: TwilioIntegration) {
  requireTrusted(v, ["twilio_verified"]);
  if (!ACCOUNT.test(i.expectedAccountSid)) return reject("endpoint_mismatch");
  if (v.params.AccountSid !== i.expectedAccountSid) return reject("endpoint_mismatch");
  if (i.expectedTo) {
    let to: CanonicalContact;
    try { to = normalizePhone(v.params.To ?? ""); } catch { return reject("endpoint_mismatch"); }
    if (to.value !== i.expectedTo.value) return reject("endpoint_mismatch");
  }
  let from: CanonicalContact | null;
  try { from = normalizePhone(v.params.From ?? ""); } catch { from = null; } // short codes / alphanumeric senders: no contact key
  return from;
}

export function twilioSmsEvent(v: VerifiedTwilioRequest, i: TwilioIntegration, o: TwilioEventOptions): SignalEvent {
  const from = common(v, i);
  const sid = v.params.MessageSid ?? "";
  if (!/^(SM|MM)[0-9a-f]{32}$/.test(sid)) return reject("invalid_identifier");
  if (v.params.SmsStatus !== undefined && v.params.SmsStatus !== "received") return reject("unsupported_kind"); // delivery receipts are not inbound messages
  const occurrence = resolveOccurrence({ mode: o.mode ?? "live", receivedAt: o.receivedAt, intentCapable: false }); // Twilio sends no timestamp
  return buildVerifiedEvent({ tenantId: i.tenantId, sourceSystem: "twilio_sms", sourceRef: i.sourceRef, kind: o.kind === "unsubscribe" ? "unsubscribe" : "inbound_message", externalEventId: sid, proof: v, occurrence, evidenceRef: sid, contact: from ? { channel: "sms", contact: from } : null, keyring: i.keyring });
}

export function twilioVoiceEvent(v: VerifiedTwilioRequest, i: TwilioIntegration, o: TwilioEventOptions): SignalEvent {
  const from = common(v, i);
  const sid = v.params.CallSid ?? "";
  if (!/^CA[0-9a-f]{32}$/.test(sid)) return reject("invalid_identifier");
  if (v.params.Direction !== "inbound" || v.params.CallStatus !== "ringing") return reject("unsupported_kind");
  const occurrence = resolveOccurrence({ mode: o.mode ?? "live", receivedAt: o.receivedAt, intentCapable: false });
  return buildVerifiedEvent({ tenantId: i.tenantId, sourceSystem: "twilio_voice", sourceRef: i.sourceRef, kind: "inbound_call", externalEventId: sid, proof: v, occurrence, evidenceRef: sid, contact: from ? { channel: "voice", contact: from } : null, keyring: i.keyring });
}
