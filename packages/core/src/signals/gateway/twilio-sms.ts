import { createHash } from "node:crypto";
import type { CounterOutcome, IngestStore } from "@wos/db";
import { SecretKey, hmacSha256, lengthPrefixed } from "../verification/crypto";
import { deriveSubkey, replayIdsAllVersions, type Keyring } from "../verification/contact-key";
import { SignalRejection, type RejectionCode } from "../verification/errors";
import { normalizePhone } from "../verification/normalize";
import { toInsertRow } from "../verification/contracts";
import { twilioSmsEvent } from "../verification/twilio-events";
import { configuredPublicUrl, verifyTwilioRequest, type VerifiedTwilioRequest } from "../verification/twilio";
import type { SignalKeyrings } from "./keyring-config";

/**
 * Authenticated signal gateway: Twilio inbound SMS. The six dimensions stay independent:
 *   source authenticity   the caller passes a VerifiedTwilioRequest (library-verified signature); this module never verifies from raw input
 *   tenant ownership      resolved SERVER-SIDE from the endpoint registry (account + destination number); the URL token's tenant must AGREE
 *   contact identity      a versioned contact key only (a candidate; never a verified identity relationship)
 *   occurrence-time       Twilio sends none: server receipt, never fresh-intent eligible
 *   buying intent         inbound_message / unsubscribe are not requests; no content analysis of any kind
 *   communication auth.   not evaluated here; provider authentication proves where the message came from, not who the person is or what they allow
 * Durable acceptance happens in ONE database transaction; the caller acknowledges only after `accepted`/`duplicate`.
 */
export type GatewayResult =
  | { status: "accepted" | "duplicate"; eventId?: string }
  | { status: "rejected"; reason: string; retryable: false }
  | { status: "failed"; reason: "acceptance_failed" | "store_unavailable" };

export interface SmsGatewayDeps { store: IngestStore; rings: SignalKeyrings }
export interface SmsGatewayInput {
  proof: VerifiedTwilioRequest;
  /** The tenant named by the legacy channel token in the URL. It must equal the endpoint registry's tenant; it never selects the tenant by itself. */
  expectedTenantId: string;
  receivedAt: Date;
  /** The caller's deterministic opt-out keyword recognition (isStopKeyword). Not a content classifier. */
  isOptOut: boolean;
}

/** Endpoint lookup key: HMAC of the canonical destination under every held ENDPOINT-ring version, ACTIVE version first. */
export function endpointHmacs(ring: Keyring, accountSid: string, toValue: string): string[] {
  const out = [ring.activeVersion, ...ring.versions().filter((v) => v !== ring.activeVersion)];
  return out.map((v) => hmacSha256(deriveSubkey(ring, "relay", v, ["endpoint", "twilio", accountSid]), lengthPrefixed(["twilio", accountSid, toValue])).toString("hex"));
}
export function endpointHmacsForActivation(ring: Keyring, accountSid: string, toValue: string) { return { hmacs: endpointHmacs(ring, accountSid, toValue), version: ring.activeVersion }; }

const REASON_COUNTER: Partial<Record<RejectionCode, CounterOutcome>> = {
  endpoint_mismatch: "destination_mismatch", unknown_occurrence_time: "time_untrusted", stale_live_delivery: "time_untrusted",
};
const bestEffort = (p: Promise<void>) => p.catch(() => undefined);

export async function ingestTwilioSms(deps: SmsGatewayDeps, input: SmsGatewayInput): Promise<GatewayResult> {
  const { store, rings } = deps;
  const params = input.proof.params;
  const accountSid = params.AccountSid ?? "";
  let to;
  try { to = normalizePhone(params.To ?? ""); } catch {
    await bestEffort(store.count(null, "twilio_sms", "malformed"));
    return { status: "rejected", reason: "malformed", retryable: false };
  }
  if (!/^AC[0-9a-f]{32}$/.test(accountSid)) {
    await bestEffort(store.count(null, "twilio_sms", "account_mismatch"));
    return { status: "rejected", reason: "account_mismatch", retryable: false };
  }
  let resolved;
  try { resolved = await store.resolveEndpoint("twilio", accountSid, endpointHmacs(rings.endpoint, accountSid, to.value), null); } catch {
    return { status: "failed", reason: "store_unavailable" };
  }
  if (resolved.verdict !== "ok" || !resolved.tenantId || resolved.generation === null || !resolved.sourceRef) {
    const outcome: CounterOutcome = resolved.verdict === "ambiguous" ? "endpoint_ambiguous" : resolved.verdict === "inactive" ? "endpoint_inactive" : "tenant_unattributed";
    await bestEffort(store.count(null, "twilio_sms", outcome));
    return { status: "rejected", reason: outcome, retryable: false };
  }
  if (resolved.tenantId !== input.expectedTenantId) {
    // The URL names one tenant, the registry another (endpoint reassigned, or a cross-tenant attempt). Nothing is attributed to either.
    await bestEffort(store.count(null, "twilio_sms", "tenant_unattributed"));
    return { status: "rejected", reason: "tenant_mismatch", retryable: false };
  }
  let event;
  try {
    event = twilioSmsEvent(input.proof, { tenantId: resolved.tenantId, sourceRef: resolved.sourceRef, expectedAccountSid: accountSid, expectedTo: to, keyring: rings.contact },
      { receivedAt: input.receivedAt, mode: "live", kind: input.isOptOut ? "unsubscribe" : "inbound_message" });
  } catch (e) {
    const code = e instanceof SignalRejection ? e.code : null;
    const outcome = (code && REASON_COUNTER[code]) || "malformed";
    await bestEffort(store.count(resolved.tenantId, "twilio_sms", outcome));
    return { status: "rejected", reason: outcome, retryable: false };
  }
  const replayRing = rings.replay;
  const ids = replayIdsAllVersions(replayRing, resolved.tenantId, "twilio_sms", resolved.sourceRef, event.externalEventId);
  const ordered = [...ids].sort((a, b) => (b.version === replayRing.activeVersion ? 1 : 0) - (a.version === replayRing.activeVersion ? 1 : 0));
  const fingerprint = createHash("sha256").update(lengthPrefixed(Object.keys(params).sort().flatMap((k) => [k, params[k]!]))).digest("hex");
  try {
    const r = await store.accept({
      tenantId: resolved.tenantId, generation: resolved.generation, sourceSystem: "twilio_sms",
      replayHmacs: ordered.map((x) => x.hmac), replayKeyVersion: replayRing.activeVersion, bodyFingerprint: fingerprint,
      row: toInsertRow(event, "ingest"),
      provenance: { provenance: event.timestampProvenance, deliveryMode: "live", providerTime: null, serverReceiptAt: event.receivedAt, freshIntentEligible: event.dimensions.intent.freshIntentEligible },
    });
    if (r.outcome === "accepted") return { status: "accepted", eventId: r.eventId };
    if (r.outcome === "duplicate") return { status: "duplicate" };
    return { status: "rejected", reason: "replay_conflict", retryable: false };
  } catch {
    await bestEffort(store.count(resolved.tenantId, "twilio_sms", "acceptance_failed"));
    return { status: "failed", reason: "acceptance_failed" };
  }
}

/** Request-level entry: verify with the Phase 1 library (trying each candidate public URL), then ingest. A verification failure is counted and rejected; it never reaches the store as a tenant claim. */
export interface SmsRequestInput {
  rawBody: string; contentType: string | null; signatureHeader: string | null;
  /** Candidate public URLs for this endpoint as the provider may have signed them (https only). */
  urlCandidates: readonly string[];
  authToken: string | undefined;
  expectedTenantId: string; isOptOut: boolean; receivedAt: Date;
}
export async function ingestTwilioSmsRequest(deps: SmsGatewayDeps, i: SmsRequestInput): Promise<GatewayResult> {
  let proof: VerifiedTwilioRequest | null = null;
  try {
    const key = SecretKey.fromToken(i.authToken);
    for (const raw of i.urlCandidates) {
      let url;
      try { url = configuredPublicUrl(raw); } catch { continue; }
      try { proof = verifyTwilioRequest({ authToken: key, url, contentType: i.contentType, rawBody: i.rawBody, signatureHeader: i.signatureHeader }); break; } catch (e) {
        if (e instanceof SignalRejection && e.code === "signature_mismatch") continue;
        throw e;
      }
    }
  } catch {
    proof = null;
  }
  if (!proof) {
    await deps.store.count(null, "twilio_sms", "signature_invalid").catch(() => undefined);
    return { status: "rejected", reason: "signature_invalid", retryable: false };
  }
  return ingestTwilioSms(deps, { proof, expectedTenantId: i.expectedTenantId, isOptOut: i.isOptOut, receivedAt: i.receivedAt });
}
