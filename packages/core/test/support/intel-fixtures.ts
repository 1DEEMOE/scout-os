import type { EvaluationRequest, FirstPartyEvent, PublicRecord } from "../../src/intelligence/evaluate";

/** Synthetic fixtures only. No real names, contacts or tenants. */
export const T = "11111111-1111-4111-8111-111111111111";
export const P = "22222222-2222-4222-8222-222222222222";
export const ASOF = new Date("2030-06-15T16:00:00.000Z");
export const daysAgo = (d: number) => new Date(ASOF.getTime() - d * 86_400_000);
const all = <T,>(v: T) => ({ email: v, sms: v, voice: v }) as Record<"email" | "sms" | "voice", T>;
export const FULL_DIMS = { industry: 1, serviceRelevance: 0.9, geography: 0.9, businessType: 0.8, size: 0.7, valuePotential: 0.8, historicalSimilarity: 0.5 };

export const ev = (id: string, kind: FirstPartyEvent["kind"], o: Partial<FirstPartyEvent> = {}): FirstPartyEvent => ({
  id, kind, occurredAt: daysAgo(0.5), verificationStatus: "verified", verificationMethod: "provider_signature", timestampProvenance: "provider_authoritative", deliveryMode: "live", source: "twilio_sms", retracted: false, ...o,
});
export const pub = (id: string, kind: PublicRecord["kind"], o: Partial<PublicRecord> = {}): PublicRecord => ({ id, kind, observedAt: daysAgo(3), source: "synthetic_permit_feed", relevance: 0.9, demo: false, ...o });

export function req(o: Partial<EvaluationRequest> = {}): EvaluationRequest {
  return {
    tenantId: T, prospectId: P, asOf: ASOF,
    icp: { version: "icp.v1", hash: "a".repeat(64), input: { dims: { ...FULL_DIMS } } },
    identity: "verified", events: [], publicRecords: [],
    contact: { verification: { email: "unknown", sms: "verified", voice: "unknown" }, invalid: all(false), hasWebsite: true, hasAddress: true, dataAgeDays: 30, existingRelationship: false },
    suppression: all("none"), consent: all("none"), terminal: [], ...o,
  };
}
export const withContact = (c: Partial<EvaluationRequest["contact"]>): EvaluationRequest["contact"] => ({ ...req().contact, ...c });
export const allCh = all;
