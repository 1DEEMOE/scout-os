import type { Tx } from "@wos/db";
import {
  ALL_PURPOSES, COMMERCIAL_PURPOSES, AuthorizationInvalid, consumeAuthorization, fingerprintMessage, issueAuthorization, recipientKeyOf,
  type CommChannel, type CommPurpose, type CommunicationAuthorization,
} from "./authorization";
import { DispatchFailed, DispatchUncertain, attemptKey, beginDispatch, markAccepted, markFailed, markUncertain, recordBlocked } from "./dispatch-state";
import { SuppressedRecipient, checkSuppression, smsConsentOnRecord } from "./suppression-gate";
import { logger } from "../logger";

/**
 * The single authorize -> dispatch boundary. Provider send functions are passed in by the two gateway
 * modules only (speed/sms-registration.ts, mail/dispatch.ts); ordinary code has no way to reach a provider.
 *
 * Sequence, all under the per-recipient advisory lock that lasts until the caller's transaction ends:
 *   1 purpose valid     2 authoritative suppression check (AT dispatch, not earlier)     3 purpose rules (SMS opt-in)
 *   4 authorization issued/verified (bound to tenant, recipient, channel, purpose, message, state) and consumed
 *   5 dispatch claimed (append-only state)       6 provider call       7 provider_accepted recorded on the side pool
 *
 * Lock lifetime = the caller's transaction = bounded by the provider timeout (Twilio port: 15s; mail: provider's own).
 * Residual window: between step 6 returning and step 7 committing, a crash leaves "dispatching" = UNCERTAIN, never retried.
 */
export interface GatewayRequest<T> {
  tx: Tx; tenantId: string; channel: CommChannel; purpose: CommPurpose; recipient: string;
  /** Exactly the fields that identify the message content; fingerprinted into the authorization. */
  message: Record<string, string | undefined>;
  idempotencyKey?: string;
  /** Optional pre-issued authorization (e.g. prepared at approval time). It is re-verified here and cannot skip the recheck. */
  authorization?: CommunicationAuthorization;
  /** Receives the NORMALIZED recipient: what was checked is exactly what is sent (SMS gets the strict E.164 form). */
  send: (normalizedRecipient: string) => Promise<T>;
  /** True only for errors that prove the provider did NOT accept the message. Everything else is uncertain. */
  isDefinitiveRefusal?: (e: unknown) => boolean;
}

/** Issues an authorization after the mandatory checks. Exported so approval flows can pre-authorize; they still get rechecked at dispatch. */
export async function preAuthorize(tx: Tx, a: { tenantId: string; channel: CommChannel; purpose: CommPurpose; recipient: string; message: Record<string, string | undefined> }): Promise<CommunicationAuthorization> {
  if (!ALL_PURPOSES.has(a.purpose)) throw new AuthorizationInvalid("purpose_mismatch");
  const c = await checkSuppression(tx, a.tenantId, a.channel, a.recipient);
  return issueAuthorization({ tenantId: a.tenantId, channel: a.channel, purpose: a.purpose, recipientKey: recipientKeyOf(a.tenantId, a.channel, c.normalized), messageFingerprint: fingerprintMessage(a.message), stateVersion: c.stateVersion });
}

export async function dispatchCommunication<T>(r: GatewayRequest<T>): Promise<T> {
  if (!ALL_PURPOSES.has(r.purpose)) throw new AuthorizationInvalid("purpose_mismatch");
  const key = attemptKey(r.tenantId, r.channel, r.idempotencyKey ?? `once:${Math.random().toString(36).slice(2)}${Date.now()}`);
  let normalized: string, stateVersion: string;
  try {
    ({ normalized, stateVersion } = await checkSuppression(r.tx, r.tenantId, r.channel, r.recipient));
    if (r.channel === "sms" && COMMERCIAL_PURPOSES.has(r.purpose) && !(await smsConsentOnRecord(r.tx, r.tenantId, normalized))) throw new SuppressedRecipient("no_consent");
  } catch (e) {
    await recordBlocked(key).catch(() => undefined);
    throw e;
  }
  const expected = { tenantId: r.tenantId, channel: r.channel, purpose: r.purpose, recipientKey: recipientKeyOf(r.tenantId, r.channel, normalized), messageFingerprint: fingerprintMessage(r.message), stateVersion };
  const auth = r.authorization ?? issueAuthorization(expected);
  try { consumeAuthorization(auth, expected); } catch (e) { await recordBlocked(key).catch(() => undefined); throw e; }

  await beginDispatch(key); // throws DuplicateDispatch when an attempt is in flight / accepted / uncertain
  let out: T;
  try {
    out = await r.send(normalized);
  } catch (e) {
    if (r.isDefinitiveRefusal?.(e)) {
      await markFailed(key).catch(() => undefined);
      throw new DispatchFailed(e instanceof Error ? e.message.slice(0, 120) : "refused");
    }
    await markUncertain(key).catch(() => undefined);
    logger.warn({ orgId: r.tenantId, channel: r.channel, purpose: r.purpose }, "dispatch outcome uncertain; not retried");
    throw new DispatchUncertain(e instanceof Error ? e.message.slice(0, 120) : "unknown");
  }
  await markAccepted(key).catch((e) => logger.error({ err: e, orgId: r.tenantId }, "provider accepted but state write failed; attempt stays uncertain"));
  return out;
}
