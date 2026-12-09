import { createHash } from "node:crypto";
import type { GeoPoint } from "./types";
import type { IngestInput } from "./index-store";

/**
 * Proprietary demand network FOUNDATION: synthetic fixtures and contracts only.
 * Nothing here collects real consumer requests. Every request must carry synthetic=true; real input is refused.
 * Privacy architecture (proposed, not live): requester contact details live in a separate sealed record and are never part of the
 * discoverable record; providers see a redacted view; contact is released only after the requester accepts that provider.
 */
export interface Consent { scope: "share_with_matched_providers"; grantedAt: string; expiresAt: string; withdrawnAt: string | null; policyVersion: string }
export interface SyntheticRequest {
  requestId: string; synthetic: true; service: string; summary: string; urgency: "emergency" | "this_week" | "flexible";
  areaText: string; exactLocation: GeoPoint; consent: Consent; createdAt: string;
  /** Sealed: never copied into the index, never part of a disclosure view before acceptance. */
  sealedContact: { name: string; phoneOrEmail: string };
  acceptedProviders: string[];
}
export interface DisclosureView { requestId: string; service: string; summary: string; urgency: SyntheticRequest["urgency"]; coarseArea: string; coarseLocation: GeoPoint; consentExpiresAt: string; contact: { name: string; phoneOrEmail: string } | null }
export type DisclosureResult = { ok: true; view: DisclosureView } | { ok: false; reason: string };

const COARSE = 0.1; // ~7 miles: coarse enough that a provider cannot locate a household before acceptance
const coarsen = (p: GeoPoint): GeoPoint => ({ lat: Math.round(p.lat / COARSE) * COARSE, lon: Math.round(p.lon / COARSE) * COARSE });
const CONTACT = /\b[\w.+-]+@[\w-]+\.[\w.-]+\b|\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/g;
const STREET = /\b\d{1,5}\s+[A-Za-z0-9.\s]{2,30}\b(?:street|st|avenue|ave|road|rd|lane|ln|drive|dr|court|ct|blvd|boulevard|way)\b/gi;
export const redact = (t: string): string => t.replace(CONTACT, "[removed]").replace(STREET, "[address removed]");

export function createSyntheticRequest(input: Omit<SyntheticRequest, "acceptedProviders" | "synthetic" | "consent"> & { synthetic: boolean; consentGrantedAt: string | null; consentDays?: number }): { ok: true; request: SyntheticRequest } | { ok: false; reason: string } {
  if (input.synthetic !== true) return { ok: false, reason: "real consumer requests are not collected in Wave 1; only synthetic fixtures are accepted" };
  if (!input.consentGrantedAt) return { ok: false, reason: "no recorded consent: a request without consent is not stored" };
  const days = Math.min(Math.max(input.consentDays ?? 30, 1), 90);
  const exp = new Date(Date.parse(input.consentGrantedAt) + days * 86_400_000).toISOString();
  return { ok: true, request: { requestId: input.requestId, synthetic: true, service: input.service, summary: input.summary, urgency: input.urgency, areaText: input.areaText, exactLocation: input.exactLocation, createdAt: input.createdAt, sealedContact: input.sealedContact, acceptedProviders: [], consent: { scope: "share_with_matched_providers", grantedAt: input.consentGrantedAt, expiresAt: exp, withdrawnAt: null, policyVersion: "2026-12-09.1" } } };
}

export const consentActive = (r: SyntheticRequest, now: string): boolean => r.consent.withdrawnAt === null && Date.parse(r.consent.expiresAt) > Date.parse(now);
export const withdrawConsent = (r: SyntheticRequest, now: string): SyntheticRequest => ({ ...r, consent: { ...r.consent, withdrawnAt: r.consent.withdrawnAt ?? now }, acceptedProviders: [] });
export const acceptProvider = (r: SyntheticRequest, providerTenantId: string, now: string): { ok: true; request: SyntheticRequest } | { ok: false; reason: string } => consentActive(r, now) ? { ok: true, request: { ...r, acceptedProviders: [...new Set([...r.acceptedProviders, providerTenantId])] } } : { ok: false, reason: "consent is withdrawn or expired" };

/** What a matched provider may see. Contact is released only after the requester accepted this exact provider. */
export function discloseTo(r: SyntheticRequest, providerTenantId: string, now: string, matched: boolean): DisclosureResult {
  if (!matched) return { ok: false, reason: "provider is not a match for this request" };
  if (!consentActive(r, now)) return { ok: false, reason: "consent is withdrawn or expired" };
  const accepted = r.acceptedProviders.includes(providerTenantId);
  return { ok: true, view: { requestId: r.requestId, service: r.service, summary: redact(r.summary), urgency: r.urgency, coarseArea: r.areaText, coarseLocation: coarsen(r.exactLocation), consentExpiresAt: r.consent.expiresAt, contact: accepted ? r.sealedContact : null } };
}

/** Index input for a synthetic request: contains only the redacted, coarse view, never sealed contact. */
export function toIngest(r: SyntheticRequest, tenantId: string, retrievedAt: string): IngestInput {
  return {
    tenantId, sourceId: "fixture_first_party", sourceRecordId: r.requestId, evidenceKind: "quote_request", issuerIsIndividual: true,
    title: `${r.service} request`, evidenceExcerpt: redact(r.summary), evidenceUrl: null, requestedService: r.service, organizationName: null, areaText: r.areaText,
    location: coarsen(r.exactLocation), publishedAt: r.createdAt, eventAt: null, expiresAt: r.consent.expiresAt, retrievedAt, commercial: false,
  };
}
export const pseudonym = (id: string): string => "req_" + createHash("sha256").update(id).digest("hex").slice(0, 10);
