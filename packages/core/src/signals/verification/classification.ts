/**
 * Signal classification contract (ISOLATED: nothing here is imported by the production scoring engine, and the engine
 * is not modified). It states, per 0049 event kind, WHAT KIND of evidence an event is, kept apart from authenticity,
 * identity and communication authorization:
 *
 *   explicit_request    the customer asked for something (quote, estimate, appointment, contact form)
 *   contact_activity    verified contact happened (call, message, reply, callback) - NOT buying intent by itself
 *   positive_intent     an explicit positive response (verified only; never emitted from ordinary inbound traffic)
 *   negative_evidence   the prospect rejected us (lifecycle)
 *   suppression         unsubscribe / do-not-contact (communication suppression; never reversed by a retraction)
 *   contact_invalid     the contact point does not work (contact validity, not intent)
 *   evidence_retraction staff withdrew an earlier event; restores NOTHING on its own (no consent, no permission)
 * Defined for the contract though not 0049 kinds (no event kind carries them yet): historical_customer (CRM history,
 * never current intent) and renewed_consent (an explicit, separately-evidenced action recorded in the suppression
 * ledger of Phase 2; a retraction or any event kind can never produce it).
 *
 * `strength` applies to intent only: requests are 'strong' when the source is verified and 'possible' when not (an
 * unverified quote request is possible buying intent, per the product rules); contact_form is 'possible' unless verified.
 */
export const EVENT_KINDS = [
  "quote_request", "estimate_request", "contact_form", "appointment_request",
  "inbound_call", "missed_call", "callback_after_missed",
  "inbound_message", "reply", "positive_response",
  "rejection", "unsubscribe", "do_not_contact", "invalid_contact", "retraction",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export type SignalClass = "explicit_request" | "contact_activity" | "positive_intent" | "negative_evidence" | "suppression" | "contact_invalid" | "evidence_retraction";
export type ContractOnlyClass = "historical_customer" | "renewed_consent";
export type IntentStrength = "none" | "possible" | "strong";
export type VerificationStatus = "verified" | "unverified";

export interface Classification {
  readonly class: SignalClass;
  /** May this event count toward current buying intent at all? */
  readonly intentEligible: boolean;
  readonly strength: IntentStrength;
  readonly feeds: { readonly intent: boolean; readonly contactability: boolean; readonly lifecycle: boolean; readonly suppression: boolean };
  /** No event, retraction or classification ever grants permission to contact. */
  readonly restoresPermission: false;
}

const feeds = (intent: boolean, contactability: boolean, lifecycle: boolean, suppression: boolean) => ({ intent, contactability, lifecycle, suppression });
const REQUEST = (verified: boolean): Classification => ({ class: "explicit_request", intentEligible: true, strength: verified ? "strong" : "possible", feeds: feeds(true, true, false, false), restoresPermission: false });
const ACTIVITY: Classification = { class: "contact_activity", intentEligible: false, strength: "none", feeds: feeds(false, true, false, false), restoresPermission: false };

export function classifyEvent(kind: EventKind, status: VerificationStatus): Classification {
  const verified = status === "verified";
  switch (kind) {
    case "quote_request": case "estimate_request": case "appointment_request": case "contact_form": return REQUEST(verified);
    case "inbound_call": case "missed_call": case "callback_after_missed": case "inbound_message": case "reply": return ACTIVITY;
    case "positive_response": return { class: "positive_intent", intentEligible: verified, strength: verified ? "strong" : "none", feeds: feeds(verified, true, false, false), restoresPermission: false };
    case "rejection": return { class: "negative_evidence", intentEligible: false, strength: "none", feeds: feeds(false, false, true, false), restoresPermission: false };
    case "unsubscribe": case "do_not_contact": return { class: "suppression", intentEligible: false, strength: "none", feeds: feeds(false, false, false, true), restoresPermission: false };
    case "invalid_contact": return { class: "contact_invalid", intentEligible: false, strength: "none", feeds: feeds(false, true, false, false), restoresPermission: false };
    case "retraction": return { class: "evidence_retraction", intentEligible: false, strength: "none", feeds: feeds(false, false, false, false), restoresPermission: false };
    default: { const never: never = kind; return never; }
  }
}

/**
 * Engine kind mapping. CURRENT is what scoring does today (verified in lead-engine/intelligence.ts SIGNAL_KINDS);
 * PROPOSED changes only the contact-activity kinds, to a new zero-intent engine kind. null = the engine has no such kind.
 */
export const CURRENT_ENGINE_KIND: Record<EventKind, string | null> = {
  quote_request: "quote_request", estimate_request: "estimate_request", contact_form: "contact_form", appointment_request: "appointment_request",
  inbound_call: "inbound_call", missed_call: null, callback_after_missed: "callback_after_missed",
  inbound_message: "inbound_message", reply: "reply", positive_response: "positive_response",
  rejection: "rejection", unsubscribe: "unsubscribe", do_not_contact: "do_not_contact", invalid_contact: "invalid_contact", retraction: null,
};
export const PROPOSED_ENGINE_KIND: Record<EventKind, string | null> = {
  ...CURRENT_ENGINE_KIND,
  inbound_call: "contact_activity", missed_call: "contact_activity", callback_after_missed: "contact_activity",
  inbound_message: "contact_activity", reply: "contact_activity",
};
