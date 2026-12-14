import { randomUUID } from "node:crypto";
import { contacts, memoryRecords, type Tx } from "@wos/db";
import { sql } from "drizzle-orm";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { AppError } from "../errors";
import { getElitePack, validateIntake, type Answers } from "../industries/elite";
import { readPackId } from "../industries/store";
import { createJob } from "../jobs/service";
import { inOrg, requireRole, STAFF } from "../org/access";
import { lookupZip } from "../onboarding/zip-to-county";
import { CITY_CENTERS } from "../discovery/acquisition-onboarding";
import { deriveChecks } from "./verify";
import type { DemandIndex, IngestInput } from "./index-store";

/**
 * First-party quote capture for Ascend Auto Glass (prepared, NOT live).
 *
 * Real consumer collection is DISABLED: there is no public endpoint and no code path that accepts a request from an anonymous visitor. The only
 * way a request exists today is a signed-in team member entering a PRACTICE request, which is always labelled synthetic. Turning real collection on is
 * a separate, explicit authorization (see docs/apex/readiness/QUOTE-CAPTURE.md).
 *
 * Flow: practice request -> (staff attests the customer confirmed by callback) -> shows in Find customers as a first-party quote request ->
 * save as prospect (existing CRM) -> start quote (existing jobs workspace: estimate, approval, booking, completion) -> revenue is the completed job's estimate.
 */
export const QUOTE_CAPTURE = { realConsumerCollection: "disabled", mode: "practice (synthetic) only" } as const;
const REF = "quotereq:";
type User = { actorUserId: string; orgId: string };

export interface QuoteRequest {
  v: 1; id: string; synthetic: true; customerName: string; customerEmail: string; customerPhone: string | null; answers: Answers; zip: string;
  place: { lat: number; lon: number; label: string } | null;
  verification: { status: "unverified" | "verified"; method?: "callback_attested"; by?: string; at?: string; note?: string };
  createdAt: string; createdBy: string; jobId?: string; contactId?: string;
}

const parse = (s: string): QuoteRequest | null => { try { const q = JSON.parse(s) as QuoteRequest; return q?.v === 1 ? q : null; } catch { return null; } };
export async function listQuoteRequestsTx(tx: Tx): Promise<QuoteRequest[]> {
  const r = await tx.select({ content: memoryRecords.content }).from(memoryRecords).where(sql`${memoryRecords.layer} = 'org' AND ${memoryRecords.scopeRef} LIKE ${REF + "%"}`);
  return r.map((x) => parse(x.content)).filter((q): q is QuoteRequest => q !== null).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
const write = async (tx: Tx, tenantId: string, q: QuoteRequest, userId: string) => {
  await tx.delete(memoryRecords).where(sql`${memoryRecords.tenantId} = ${tenantId} AND ${memoryRecords.layer} = 'org' AND ${memoryRecords.scopeRef} = ${REF + q.id}`);
  await tx.insert(memoryRecords).values({ tenantId, layer: "org", scopeRef: REF + q.id, content: JSON.stringify(q), trust: "user", createdByUser: userId });
};
const SERVICE_WORDS: Record<string, string> = { chip_repair: "chip repair", windshield: "windshield replacement", side_rear: "side window replacement" };
export const serviceWords = (answers: Answers): string => SERVICE_WORDS[String(answers.glass_service)] ?? "auto glass";

async function requireAutoGlass(tx: Tx) {
  const id = await readPackId(tx);
  const pack = id ? getElitePack(id) : undefined;
  if (id !== "auto_glass" || !pack) throw new AppError("VALIDATION", "Quote capture is prepared for auto glass workspaces. Choose Auto glass as the business type first.");
  return pack;
}

export async function recordPracticeQuoteRequest(input: User & { customerName: string; customerEmail: string; customerPhone?: string; answers: Answers }): Promise<{ id: string }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "quote.practice.record"); await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "quote.practice.record");
    const pack = await requireAutoGlass(tx);
    const name = input.customerName.trim().slice(0, 120);
    const email = input.customerEmail.trim().toLowerCase().slice(0, 200);
    if (!name) throw new AppError("VALIDATION", "Customer name is required.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError("VALIDATION", "Enter a valid email address.");
    const r = validateIntake(pack, input.answers);
    if (!r.ok) throw new AppError("VALIDATION", `Request incomplete: ${[...r.missing, ...r.errors].join("; ")}`);
    const zip = String(input.answers.service_zip ?? "").trim().slice(0, 10);
    const z = lookupZip(zip);
    if (!z) throw new AppError("VALIDATION", "That ZIP code is not one Nodwright can place yet, so the request cannot be matched to your service area.");
    const place = CITY_CENTERS[`${(z.city ?? "").toLowerCase()},${z.state}`] ?? null;
    const q: QuoteRequest = {
      v: 1, id: randomUUID(), synthetic: true, customerName: name, customerEmail: email, customerPhone: input.customerPhone?.trim().slice(0, 40) || null, answers: input.answers, zip,
      place: place ? { lat: place.lat, lon: place.lon, label: `${place.name}, ${z.state}` } : null, verification: { status: "unverified" }, createdAt: new Date().toISOString(), createdBy: input.actorUserId,
    };
    await write(tx, input.orgId, q, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "quote.practice.record", target: `quotereq:${q.id}`, tier: 1, outcome: "success", metadata: { synthetic: true } });
    return { id: q.id };
  });
}

/** Staff attests that the customer confirmed the request by a callback to the number or address given. Honest: this is an attestation, not an automatic check. */
export async function verifyQuoteRequest(input: User & { requestId: string; note?: string }): Promise<{ ok: true }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "quote.verify"); await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "quote.verify");
    const q = (await listQuoteRequestsTx(tx)).find((x) => x.id === input.requestId);
    if (!q) throw new AppError("NOT_FOUND", "Quote request not found.");
    if (q.verification.status === "verified") return { ok: true };
    await write(tx, input.orgId, { ...q, verification: { status: "verified", method: "callback_attested", by: input.actorUserId, at: new Date().toISOString(), note: (input.note ?? "").slice(0, 200) } }, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "quote.verify", target: `quotereq:${q.id}`, tier: 1, outcome: "success", metadata: { method: "callback_attested" } });
    return { ok: true };
  });
}

/** Adds this workspace's practice requests to a SYNTHETIC index (fixture mode only), so they appear next to the rest of the results. Unverified requests are ingested but never verified. */
export function addQuoteRequests(idx: DemandIndex, tenantId: string, requests: QuoteRequest[], now: string): void {
  const checks = deriveChecks({ sourceKnown: true, sourceUsable: true, evidenceUrlPresentOrNotRequired: true, open: true, serviceMatches: true, withinArea: true, publishedWithinFreshness: true, duplicateOf: null, expired: false, suppressed: false });
  for (const q of requests) {
    const svc = serviceWords(q.answers);
    const input: IngestInput = {
      tenantId, sourceId: "fixture_first_party", sourceRecordId: `qr-${q.id}`, evidenceKind: "quote_request", issuerIsIndividual: true,
      title: `Quote request: ${svc} — ${q.answers.vehicle_year} ${q.answers.vehicle_make} ${q.answers.vehicle_model}`.slice(0, 160),
      evidenceExcerpt: `Practice request (synthetic): ${svc}; ${q.answers.mobile_service ? "wants mobile service" : "will bring the vehicle"}; prefers ${q.answers.preferred_window} on ${q.answers.preferred_date}; contact by ${q.answers.contact_preference}.`,
      evidenceUrl: null, requestedService: svc, organizationName: q.customerName, areaText: q.place?.label ?? q.zip, location: q.place ? { lat: q.place.lat, lon: q.place.lon } : null,
      publishedAt: q.createdAt, eventAt: null, expiresAt: new Date(Date.parse(q.createdAt) + 14 * 86_400_000).toISOString(), retrievedAt: now, commercial: false,
    };
    const r = idx.ingest(input);
    if (!r.ok) continue;
    if (q.verification.status === "verified") { idx.apply(tenantId, r.record.id, { type: "begin_verification" }, now); idx.apply(tenantId, r.record.id, { type: "verify", checks }, now); }
    idx.apply(tenantId, r.record.id, { type: "set_compatibility", value: "compatible" }, now);
  }
}

/** Start the quote: creates the job in the existing jobs workspace from the request's own answers, links it, and links the CRM contact when one exists. */
export async function startQuoteFromRequest(input: User & { requestId: string }): Promise<{ jobId: string }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "quote.start"); await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "quote.start");
    const q = (await listQuoteRequestsTx(tx)).find((x) => x.id === input.requestId);
    if (!q) throw new AppError("NOT_FOUND", "Quote request not found.");
    if (q.jobId) return { jobId: q.jobId };
    if (q.verification.status !== "verified") throw new AppError("VALIDATION", "Confirm the request with the customer first. A quote is only prepared for a verified request.");
    const [c] = await tx.select({ id: contacts.id }).from(contacts).where(sql`lower(${contacts.email}) = ${q.customerEmail}`).limit(1);
    const { jobId } = await createJob({ actorUserId: input.actorUserId, orgId: input.orgId, customerName: q.customerName, customerEmail: q.customerEmail, customerPhone: q.customerPhone ?? undefined, answers: q.answers });
    await write(tx, input.orgId, { ...q, jobId, ...(c ? { contactId: c.id } : {}) }, input.actorUserId);
    return { jobId };
  });
}

export async function listQuoteRequestsForOrg(input: User): Promise<QuoteRequest[]> {
  return inOrg(input.orgId, async (tx) => { await requireRole(tx, input.orgId, input.actorUserId, STAFF, "quote.list"); await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "quote.list"); return listQuoteRequestsTx(tx); });
}
