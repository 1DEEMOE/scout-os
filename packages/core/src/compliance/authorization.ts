import { createHash, randomBytes } from "node:crypto";

/**
 * Communication authorization object (Phase 2).
 *
 * Issued ONLY by issueAuthorization() after the mandatory suppression/consent checks pass, and
 * registered in a module-private WeakMap. A structurally identical object (spread copy, JSON
 * round-trip, hand-built literal) is not in the registry and is rejected as forged. TypeScript
 * types are not the boundary; the registry is.
 *
 * Bound to: tenant, recipient key (hash, not the raw contact), channel, purpose, message
 * fingerprint, authorization time, suppression-state version, and a per-attempt id. Single use.
 * This is tamper-evidence inside one process, NOT isolation from hostile code in the same process.
 */
export type CommChannel = "sms" | "email";
export type CommPurpose =
  | "marketing" | "sales_followup" | "review_request" | "customer_requested" | "appointment_update" | "service_notification"
  | "authentication" | "security_notification" | "account_invitation" | "administrative_report";

/** Purposes that are commercial: they need channel-specific authorization and cannot be relabelled away. */
/** Purposes that stay within a tenant relationship with the recipient (a stranger cannot be reached under these labels). */
export const CUSTOMER_DRIVEN_PURPOSES: ReadonlySet<CommPurpose> = new Set(["customer_requested", "appointment_update", "service_notification"]);
export const COMMERCIAL_PURPOSES: ReadonlySet<CommPurpose> = new Set(["marketing", "sales_followup", "review_request"]);
export const ALL_PURPOSES: ReadonlySet<string> = new Set<CommPurpose>([
  "marketing", "sales_followup", "review_request", "customer_requested", "appointment_update", "service_notification",
  "authentication", "security_notification", "account_invitation", "administrative_report",
]);

export class AuthorizationInvalid extends Error {
  constructor(readonly reason: "forged" | "tenant_mismatch" | "recipient_mismatch" | "channel_mismatch" | "purpose_mismatch" | "message_mismatch" | "stale" | "consumed" | "state_changed") {
    super(`Communication authorization rejected: ${reason}`);
    this.name = "AuthorizationInvalid";
  }
}

export interface CommunicationAuthorization {
  readonly kind: "communication_authorization";
  readonly attemptId: string;
}
interface Bound {
  tenantId: string; channel: CommChannel; purpose: CommPurpose; recipientKey: string;
  messageFingerprint: string; authorizedAt: number; stateVersion: string; consumed: boolean;
}
const registry = new WeakMap<object, Bound>();

/** Max age of an authorization. Past this it must be re-issued (and so re-checked against suppression). */
export const AUTHORIZATION_MAX_AGE_MS = 120_000;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const recipientKeyOf = (tenantId: string, channel: CommChannel, normalizedRecipient: string) => sha(`rcpt\n${tenantId}\n${channel}\n${normalizedRecipient}`);
export const fingerprintMessage = (parts: Record<string, string | undefined>) =>
  sha(JSON.stringify(Object.keys(parts).sort().map((k) => [k, parts[k] ?? null])));

export interface IssueInput {
  tenantId: string; channel: CommChannel; purpose: CommPurpose; recipientKey: string;
  messageFingerprint: string; stateVersion: string; now?: number;
}
/** Internal to the gateway. Callers never construct authorizations. */
export function issueAuthorization(i: IssueInput): CommunicationAuthorization {
  if (!ALL_PURPOSES.has(i.purpose)) throw new AuthorizationInvalid("purpose_mismatch");
  const attemptId = randomBytes(16).toString("hex");
  const auth = Object.freeze({ kind: "communication_authorization" as const, attemptId });
  registry.set(auth, { tenantId: i.tenantId, channel: i.channel, purpose: i.purpose, recipientKey: i.recipientKey, messageFingerprint: i.messageFingerprint, authorizedAt: i.now ?? Date.now(), stateVersion: i.stateVersion, consumed: false });
  return auth;
}

export interface Expected { tenantId: string; channel: CommChannel; purpose: CommPurpose; recipientKey: string; messageFingerprint: string; stateVersion: string; now?: number }
/** Verifies binding, freshness and state, then consumes (single use). Throws AuthorizationInvalid. */
export function consumeAuthorization(auth: unknown, e: Expected): { attemptId: string } {
  const b = typeof auth === "object" && auth !== null ? registry.get(auth) : undefined;
  if (!b) throw new AuthorizationInvalid("forged");
  if (b.consumed) throw new AuthorizationInvalid("consumed");
  if (b.tenantId !== e.tenantId) throw new AuthorizationInvalid("tenant_mismatch");
  if (b.channel !== e.channel) throw new AuthorizationInvalid("channel_mismatch");
  if (b.recipientKey !== e.recipientKey) throw new AuthorizationInvalid("recipient_mismatch");
  if (b.purpose !== e.purpose) throw new AuthorizationInvalid("purpose_mismatch");
  if (b.messageFingerprint !== e.messageFingerprint) throw new AuthorizationInvalid("message_mismatch");
  const age = (e.now ?? Date.now()) - b.authorizedAt;
  if (age > AUTHORIZATION_MAX_AGE_MS || age < -5_000) throw new AuthorizationInvalid("stale");
  if (b.stateVersion !== e.stateVersion) throw new AuthorizationInvalid("state_changed");
  b.consumed = true;
  return { attemptId: (auth as CommunicationAuthorization).attemptId };
}
