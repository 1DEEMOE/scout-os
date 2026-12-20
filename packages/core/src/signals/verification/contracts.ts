/**
 * Event contracts, mirroring the CHECK constraints of the accepted 0049 migration (a test parses the SQL file and
 * fails on drift, and a database test inserts every combination into a scratch database).
 *
 * Every event carries FOUR independent dimensions; none is derived from another and none is collapsed into a score:
 *   authenticity   how we know the source is what it says (verification method)
 *   identity       how well the event is tied to a person: Phase 1 can only say "unresolved" or "a contact key
 *                  candidate exists". A candidate is NOT a verified identity relationship (Phase 4 decides links).
 *   intent         what kind of evidence this is (classification.ts)
 *   communication  whether we may contact: ALWAYS "not_evaluated / authorizes:false". An event never authorizes
 *                  contact; consent_context is descriptive metadata only (0049 says the same).
 *
 * A SignalEvent can only be produced by buildVerifiedEvent (requires a trusted verification result, from verifiers in
 * this library) or buildFormEvent (always unverified). Neither accepts client-supplied verification, scores or
 * classifications. NOTE: this is an API-misuse guard, not a security boundary; the boundary is the database.
 */
import { contactKeyActive, assertTenantId, type ContactChannel, type ContactKey, type Keyring } from "./contact-key";
import { isCanonicalContact, type CanonicalContact } from "./normalize";
import { classifyEvent, EVENT_KINDS, type Classification, type EventKind, type SignalClass, type VerificationStatus } from "./classification";
import { reject } from "./errors";
import { canEstablishFreshIntent, type OccurrenceDecision, type TimestampProvenance } from "./timestamps";
import { register, requireTrusted } from "./trust";

export const SOURCE_SYSTEMS = ["web_form", "front_desk", "twilio_voice", "twilio_sms", "mailbox_sync", "signed_webhook", "staff"] as const;
export type SourceSystem = (typeof SOURCE_SYSTEMS)[number];
export const VERIFICATION_METHODS = ["provider_signature", "authenticated_mailbox", "signed_webhook", "tenant_form_token", "contact_confirmation", "staff_confirmed"] as const;
export type VerificationMethod = (typeof VERIFICATION_METHODS)[number];

const FORM_KINDS = ["contact_form", "quote_request", "estimate_request", "appointment_request"] as const;
const MESSAGING_KINDS = ["inbound_message", "reply", "positive_response", "rejection", "unsubscribe", "do_not_contact", "invalid_contact", "quote_request", "estimate_request", "appointment_request"] as const;

interface SourceContract {
  verifications: readonly { status: VerificationStatus; method: VerificationMethod }[];
  kinds: readonly EventKind[];
  sourceRefRequired: boolean;
  /** Which Phase 1 constructor can build it. `none` = contract only; no verifier exists in this repository yet. */
  phase1Builder: "form" | "twilio" | "webhook" | "none";
}
export const SOURCE_CONTRACT: Readonly<Record<SourceSystem, SourceContract>> = {
  web_form: { verifications: [{ status: "unverified", method: "tenant_form_token" }, { status: "verified", method: "contact_confirmation" }], kinds: FORM_KINDS, sourceRefRequired: false, phase1Builder: "form" },
  front_desk: { verifications: [{ status: "unverified", method: "tenant_form_token" }, { status: "verified", method: "contact_confirmation" }], kinds: FORM_KINDS, sourceRefRequired: false, phase1Builder: "form" },
  twilio_voice: { verifications: [{ status: "verified", method: "provider_signature" }], kinds: ["inbound_call", "missed_call", "callback_after_missed", "quote_request", "appointment_request", "invalid_contact"], sourceRefRequired: true, phase1Builder: "twilio" },
  twilio_sms: { verifications: [{ status: "verified", method: "provider_signature" }], kinds: MESSAGING_KINDS, sourceRefRequired: true, phase1Builder: "twilio" },
  mailbox_sync: { verifications: [{ status: "verified", method: "authenticated_mailbox" }], kinds: MESSAGING_KINDS, sourceRefRequired: true, phase1Builder: "none" },
  signed_webhook: { verifications: [{ status: "verified", method: "signed_webhook" }], kinds: [...FORM_KINDS, "inbound_call", "missed_call", "inbound_message", "reply"], sourceRefRequired: true, phase1Builder: "webhook" },
  staff: { verifications: [{ status: "verified", method: "staff_confirmed" }], kinds: ["unsubscribe", "do_not_contact", "rejection", "invalid_contact", "retraction"], sourceRefRequired: true, phase1Builder: "none" },
};

export function validateContract(source: string, kind: string, status: string, method: string): void {
  const c = (SOURCE_CONTRACT as Record<string, SourceContract | undefined>)[source];
  if (!c || !Object.hasOwn(SOURCE_CONTRACT, source)) return reject("unsupported_source");
  if (!(EVENT_KINDS as readonly string[]).includes(kind) || !c.kinds.includes(kind as EventKind)) return reject("unsupported_kind");
  if (!c.verifications.some((v) => v.status === status && v.method === method)) return reject("unsupported_verification");
}

/* ---------- field validators mirroring 0049 ---------- */
const ID_RE = /^[A-Za-z0-9:_./-]+$/;
export function assertExternalId(s: string): string { if (typeof s !== "string" || s.length < 1 || s.length > 200 || !ID_RE.test(s)) return reject("invalid_identifier"); return s; }
export function assertSourceRef(s: string, required: boolean): string {
  if (typeof s !== "string" || s.length > 80 || !/^[A-Za-z0-9:_./-]*$/.test(s) || (required && s === "")) return reject("invalid_source_ref");
  return s;
}
/** Mirror of lead_signal_text_clean: no email address, phone-number pattern or 7+ digit run. */
export function isCleanText(t: string): boolean {
  return !/[^\s@]+@[^\s@]+\.[^\s@]+/.test(t) && !/[0-9]{7,}/.test(t) && !/\(?[0-9]{3}\)?[ .-][0-9]{3}[ .-][0-9]{4}/.test(t);
}
export function assertEvidence(ref: string, summary: string): void {
  if (typeof ref !== "string" || !/^[A-Za-z0-9:_./-]{1,200}$/.test(ref)) return reject("invalid_evidence");
  if (typeof summary !== "string" || summary.length < 1 || summary.length > 300 || !isCleanText(summary)) return reject("invalid_evidence");
}

export interface ConsentContext { scope?: "respond_to_request" | "marketing_email" | "marketing_sms" | "none"; basis?: "inbound_request" | "form_checkbox" | "keyword_start" | "staff_recorded" | "none"; channel?: ContactChannel | "web"; recorded_at?: string; revoked?: boolean; policy_version?: string }
/** Mirror of lead_signal_consent_context_valid (shape only; it authorizes nothing). */
export function validateConsentContext(c: unknown): ConsentContext {
  if (c === undefined) return {};
  if (typeof c !== "object" || c === null || Array.isArray(c)) return reject("invalid_metadata");
  const allowed = new Set(["scope", "basis", "channel", "recorded_at", "revoked", "policy_version"]);
  const o = c as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!allowed.has(k)) return reject("invalid_metadata");
  const oneOf = (v: unknown, set: readonly string[]) => typeof v === "string" && set.includes(v);
  if ("scope" in o && !oneOf(o.scope, ["respond_to_request", "marketing_email", "marketing_sms", "none"])) return reject("invalid_metadata");
  if ("basis" in o && !oneOf(o.basis, ["inbound_request", "form_checkbox", "keyword_start", "staff_recorded", "none"])) return reject("invalid_metadata");
  if ("channel" in o && !oneOf(o.channel, ["email", "sms", "voice", "web"])) return reject("invalid_metadata");
  if ("recorded_at" in o && !(typeof o.recorded_at === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$/.test(o.recorded_at))) return reject("invalid_metadata");
  if ("revoked" in o && typeof o.revoked !== "boolean") return reject("invalid_metadata");
  if ("policy_version" in o && !(typeof o.policy_version === "string" && /^v[0-9]{1,3}(\.[0-9]{1,3}){0,2}$/.test(o.policy_version))) return reject("invalid_metadata");
  if (JSON.stringify(o).length > 400) return reject("invalid_metadata");
  return { ...o } as ConsentContext;
}

/** Fixed summaries (never message text). Each passes isCleanText (tested). */
const SUMMARY: Record<EventKind, string> = {
  quote_request: "Quote request received", estimate_request: "Estimate request received", contact_form: "Contact form submitted", appointment_request: "Appointment request received",
  inbound_call: "Inbound call received", missed_call: "Missed call recorded", callback_after_missed: "Callback after a missed call",
  inbound_message: "Inbound message received", reply: "Reply received", positive_response: "Positive response recorded",
  rejection: "Rejection recorded", unsubscribe: "Unsubscribe recorded", do_not_contact: "Do-not-contact recorded", invalid_contact: "Invalid contact recorded", retraction: "Earlier event retracted",
};

/* ---------- the event ---------- */
export type AuthenticityLevel = "provider_signed" | "webhook_signed" | "form_token_only" | "contact_confirmed" | "mailbox_authenticated" | "staff_confirmed";
export interface EventDimensions {
  readonly authenticity: { readonly method: VerificationMethod; readonly level: AuthenticityLevel };
  readonly identity: { readonly state: "unresolved" | "contact_key_candidate"; readonly verifiedIdentityRelationship: false };
  /** `freshIntentEligible`: the occurrence time has an authenticated source. `verifiedFreshIntent`: verified AND authenticated time AND an intent-capable kind: the ONLY prerequisite Hot may rely on. */
  readonly intent: Classification & { readonly freshIntentEligible: boolean; readonly verifiedFreshIntent: boolean };
  readonly communication: { readonly state: "not_evaluated"; readonly authorizes: false };
}
export interface SignalEvent {
  readonly tenantId: string;
  readonly sourceSystem: SourceSystem;
  readonly sourceRef: string;
  readonly kind: EventKind;
  readonly externalEventId: string;
  readonly idempotencyKey: string;
  readonly verification: { readonly status: VerificationStatus; readonly method: VerificationMethod };
  readonly occurredAt: Date;
  readonly receivedAt: Date;
  readonly timestampProvenance: TimestampProvenance;
  readonly contactChannel: ContactChannel | "web";
  readonly contactKey: ContactKey | null;
  readonly evidenceRef: string;
  readonly evidenceSummary: string;
  readonly consentContext: ConsentContext;
  readonly dimensions: EventDimensions;
}

const LEVEL: Record<VerificationMethod, AuthenticityLevel> = {
  provider_signature: "provider_signed", signed_webhook: "webhook_signed", tenant_form_token: "form_token_only",
  contact_confirmation: "contact_confirmed", authenticated_mailbox: "mailbox_authenticated", staff_confirmed: "staff_confirmed",
};

interface Assemble {
  tenantId: string; sourceSystem: SourceSystem; sourceRef: string; kind: EventKind; externalEventId: string;
  status: VerificationStatus; method: VerificationMethod; occurrence: OccurrenceDecision;
  contact: { channel: ContactChannel; contact: CanonicalContact } | null; keyring: Keyring | null;
  defaultChannel: ContactChannel | "web"; evidenceRef: string; consentContext?: unknown;
}

function assemble(a: Assemble): SignalEvent {
  assertTenantId(a.tenantId);
  validateContract(a.sourceSystem, a.kind, a.status, a.method);
  const contract = SOURCE_CONTRACT[a.sourceSystem];
  assertSourceRef(a.sourceRef, contract.sourceRefRequired);
  assertExternalId(a.externalEventId);
  const summary = SUMMARY[a.kind];
  assertEvidence(a.evidenceRef, summary);
  let channel: ContactChannel | "web" = a.defaultChannel;
  let key: ContactKey | null = null;
  if (a.contact) {
    if (!isCanonicalContact(a.contact.contact) || !a.keyring) return reject("invalid_key_material");
    key = contactKeyActive(a.keyring, a.tenantId, a.contact.channel, a.contact.contact);
    channel = a.contact.channel;
  }
  // Each source speaks for exactly one channel (forms may carry an email/sms contact or none).
  const required: Partial<Record<SourceSystem, ContactChannel>> = { twilio_sms: "sms", twilio_voice: "voice", mailbox_sync: "email" };
  const req = required[a.sourceSystem];
  if (req && channel !== req) return reject("channel_contact_mismatch");
  const cls = classifyEvent(a.kind, a.status);
  requireTrusted(a.occurrence, ["occurrence"]); // a hand-built or modified occurrence cannot claim an authoritative time
  const timeAuthoritative = canEstablishFreshIntent(a.occurrence.provenance, a.occurrence.mode) && a.occurrence.freshIntentEligible;
  // Verified-fresh intent needs verified authenticity AND an authenticated occurrence time. Anything else may still be
  // operationally processed and, if the kind is a request, counted as at most POSSIBLE intent (strength is capped).
  const verifiedFresh = cls.intentEligible && a.status === "verified" && timeAuthoritative;
  const strength = verifiedFresh ? cls.strength : cls.strength === "strong" ? "possible" as const : cls.strength;
  const event: SignalEvent = {
    tenantId: a.tenantId, sourceSystem: a.sourceSystem, sourceRef: a.sourceRef, kind: a.kind,
    externalEventId: a.externalEventId, idempotencyKey: a.externalEventId,
    verification: Object.freeze({ status: a.status, method: a.method }),
    occurredAt: new Date(a.occurrence.occurredAt.getTime()), receivedAt: new Date(a.occurrence.receivedAt.getTime()), timestampProvenance: a.occurrence.provenance,
    contactChannel: channel, contactKey: key ? Object.freeze(key) : null,
    evidenceRef: a.evidenceRef, evidenceSummary: summary, consentContext: validateConsentContext(a.consentContext),
    dimensions: Object.freeze({
      authenticity: Object.freeze({ method: a.method, level: LEVEL[a.method] }),
      identity: Object.freeze({ state: key ? "contact_key_candidate" as const : "unresolved" as const, verifiedIdentityRelationship: false as const }),
      intent: Object.freeze({ ...cls, strength, freshIntentEligible: timeAuthoritative, verifiedFreshIntent: verifiedFresh }),
      communication: Object.freeze({ state: "not_evaluated" as const, authorizes: false as const }),
    }),
  };
  return register(event, "signal_event");
}

/** A verified event. `proof` must be a trusted result of verifyTwilioRequest / verifySignedWebhook. */
export interface VerifiedEventInput {
  tenantId: string; sourceSystem: Extract<SourceSystem, "twilio_voice" | "twilio_sms" | "signed_webhook">; sourceRef: string;
  kind: EventKind; externalEventId: string; proof: { readonly method: "provider_signature" | "signed_webhook" };
  occurrence: OccurrenceDecision; evidenceRef: string;
  contact?: { channel: ContactChannel; contact: CanonicalContact } | null; keyring?: Keyring | null; consentContext?: unknown;
}
export function buildVerifiedEvent(i: VerifiedEventInput): SignalEvent {
  requireTrusted(i.proof, ["twilio_verified", "webhook_verified"]);
  requireTrusted(i.occurrence, ["occurrence"]);
  const c = (SOURCE_CONTRACT as Record<string, SourceContract | undefined>)[i.sourceSystem];
  if (!c || c.phase1Builder === "none" || c.phase1Builder === "form") return reject("unsupported_source"); // mailbox/staff/form: no verifier in Phase 1
  const method = i.proof.method;
  const status: VerificationStatus = "verified";
  const defaultChannel: ContactChannel | "web" = i.sourceSystem === "twilio_sms" ? "sms" : i.sourceSystem === "twilio_voice" ? "voice" : "web";
  return assemble({ tenantId: i.tenantId, sourceSystem: i.sourceSystem, sourceRef: i.sourceRef, kind: i.kind, externalEventId: i.externalEventId, status, method, occurrence: i.occurrence, contact: i.contact ?? null, keyring: i.keyring ?? null, defaultChannel, evidenceRef: i.evidenceRef, consentContext: i.consentContext });
}

/* ---------- website form: unverified by construction ---------- */
/** Client-supplied names that would claim trust, identity, scores, tenancy or time. Rejected loudly, never ignored. */
const TRUST_FIELDS = new Set([
  "verified", "verification", "verification_status", "verification_method", "verified_at", "is_verified", "trusted",
  "score", "scores", "intent", "intent_score", "confidence", "classification", "temperature", "priority", "class", "strength", "hot", "fit",
  "tenant", "tenant_id", "organization_id", "org_id", "prospect_id", "contact_id", "source", "source_system", "source_ref", "kind", "kind_override",
  "occurred_at", "created_at", "received_at", "timestamp", "consent", "consent_context", "authorized", "authorizes", "opted_in", "contact_key", "contact_key_hmac",
]);
export function assertNoClientTrustClaims(claims: Record<string, unknown> | undefined | null): void {
  if (claims === undefined || claims === null) return;
  if (typeof claims !== "object" || Array.isArray(claims)) return reject("invalid_metadata");
  for (const k of Object.keys(claims)) if (TRUST_FIELDS.has(k.toLowerCase().replace(/[\s-]+/g, "_"))) return reject("client_claimed_trust_field");
}

export interface FormEventInput {
  tenantId: string; sourceSystem: Extract<SourceSystem, "web_form" | "front_desk">;
  /** The server-resolved form/channel id behind the token. The token identifies the FORM, not the customer. */
  sourceRef: string;
  /** The kind the SERVER's form definition assigns (never read from the submission). */
  kind: EventKind;
  /** Server-generated submission id. */
  submissionId: string;
  occurrence: OccurrenceDecision;
  contact?: { channel: ContactChannel; contact: CanonicalContact } | null; keyring?: Keyring | null;
  /** The raw client-controlled fields, inspected only to refuse trust claims. */
  clientClaims?: Record<string, unknown>;
  /** Server-built descriptive metadata (e.g. the form showed a consent checkbox). Never read from the submission; authorizes nothing. */
  consentContext?: unknown;
}
export function buildFormEvent(i: FormEventInput): SignalEvent {
  assertNoClientTrustClaims(i.clientClaims);
  if (i.sourceSystem !== "web_form" && i.sourceSystem !== "front_desk") return reject("unsupported_source");
  requireTrusted(i.occurrence, ["occurrence"]);
  if (i.occurrence.provenance !== "server_receipt" || i.occurrence.mode !== "live") return reject("unknown_occurrence_time"); // forms have no authoritative time
  return assemble({ tenantId: i.tenantId, sourceSystem: i.sourceSystem, sourceRef: i.sourceRef, kind: i.kind, externalEventId: i.submissionId, status: "unverified", method: "tenant_form_token", occurrence: i.occurrence, contact: i.contact ?? null, keyring: i.keyring ?? null, defaultChannel: "web", evidenceRef: `form:${i.submissionId}`, consentContext: i.consentContext });
}

/**
 * Column values for the INSERT, shaped to the grants of the principal that will run it (0049): the ingest role may set
 * the verification columns; `app_user` may insert ONLY unverified `web_form` rows and is not granted the verification
 * columns at all (they come from column defaults). Requires a SignalEvent built by this library.
 */
export function toInsertRow(e: SignalEvent, as: "ingest" | "app_user" = "ingest"): Record<string, unknown> {
  requireTrusted(e, ["signal_event"]);
  const row: Record<string, unknown> = {
    tenant_id: e.tenantId, kind: e.kind, occurred_at: new Date(e.occurredAt.getTime()), source_system: e.sourceSystem, source_ref: e.sourceRef,
    external_event_id: e.externalEventId, idempotency_key: e.idempotencyKey,
    evidence_ref: e.evidenceRef, evidence_summary: e.evidenceSummary, contact_channel: e.contactChannel,
    contact_key_hmac: e.contactKey?.hmac ?? null, contact_key_version: e.contactKey?.version ?? null, consent_context: e.consentContext,
  };
  if (as === "app_user") {
    if (e.sourceSystem !== "web_form" || e.verification.status !== "unverified") return reject("unsupported_source");
    return row;
  }
  return { ...row, verification_status: e.verification.status, verification_method: e.verification.method, verified_at: e.verification.status === "verified" ? new Date(e.receivedAt.getTime()) : null };
}
export type { SignalClass };
