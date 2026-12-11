import { EvalStoreError, type EvalStore, type EvalWork } from "@wos/db";
import { EVENT_KINDS, type EventKind } from "../signals/verification/classification";
import { TIMESTAMP_PROVENANCE, type TimestampProvenance } from "../signals/verification/timestamps";
import { evaluateOpportunity, CHANNELS, type Channel, type EvaluationRequest, type FirstPartyEvent, type IdentityState } from "./evaluate";
import { IcpProfileSchema, icpDimensions, icpHash, usableForScoring, type IcpProfile } from "./icp";

/**
 * Evaluation worker (Phase 5). Claims coalesced per-prospect work through the lease-gated store, builds a request from ONE lease-gated snapshot, evaluates
 * deterministically at an explicit asOf, and asks the database to commit atomically (it re-checks the lease under the prospect lock, compares the expected
 * sequence, and refuses stale work). Failures are classified: a lost lease is never retried with another token; a vanished prospect parks; invalid input
 * parks (a permanent condition); lock conflicts and database errors retry with a stable code. Nothing but a code leaves this module.
 * Default OFF: nothing starts this unless WOS_INTELLIGENCE_WORKER=on (see apps/web/worker.ts).
 */
export interface PassResult { claimed: number; committed: number; duplicate: number; superseded: number; staleTime: number; retried: number; parked: number; leaseLost: number }
const IDENT: readonly IdentityState[] = ["verified", "staff_confirmed", "candidate", "ambiguous", "conflicting", "unresolved"];
const VER = ["verified", "unverified", "unknown", "absent"] as const;
const SUP = ["none", "suppressed", "unknown"] as const;
const CONS = ["granted", "revoked", "none", "unknown"] as const;
class InvalidSnapshot extends Error {}
const bad = (): never => { throw new InvalidSnapshot("invalid_snapshot"); };
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : bad());
const str = (v: unknown): string => (typeof v === "string" ? v : bad());
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : str(v));
const oneOf = <T extends string>(v: unknown, set: readonly T[]): T => (typeof v === "string" && (set as readonly string[]).includes(v) ? (v as T) : bad());
const perCh = <T extends string>(v: unknown, set: readonly T[]): Record<Channel, T> => { const o = obj(v); return { email: oneOf(o.email, set), sms: oneOf(o.sms, set), voice: oneOf(o.voice, set) }; };

/** Parses the reviewed ICP stored under business_profiles.settings.icp (if any). A draft or invalid profile is NOT used for scoring. */
export function profileFromSettings(settings: unknown): IcpProfile | null {
  const raw = typeof settings === "object" && settings !== null ? (settings as Record<string, unknown>).icp : undefined;
  if (raw === undefined) return null;
  const p = IcpProfileSchema.safeParse(raw);
  return p.success && usableForScoring(p.data) ? p.data : null;
}

export function snapshotToRequest(snapshot: Record<string, unknown>, tenantId: string, asOf: Date): EvaluationRequest {
  const pr = obj(snapshot.prospect), prof = snapshot.profile === null ? null : obj(snapshot.profile);
  const attrs: Record<string, string> = {};
  if (!Array.isArray(snapshot.attributes)) bad();
  for (const a of snapshot.attributes as unknown[]) { const o = obj(a); attrs[str(o.attribute)] = str(o.value); }
  const icp = profileFromSettings(prof?.settings);
  const area = prof && prof.serviceArea !== null && prof.serviceArea !== undefined ? obj(prof.serviceArea) : null;
  const effective: IcpProfile = icp ?? IcpProfileSchema.parse({
    version: "icp.none", origin: "manual", status: "reviewed", reviewedBy: "system:service_area_only",
    geography: area ? { states: Array.isArray(area.states) ? area.states : [], counties: Array.isArray(area.counties) ? area.counties : [], center: area.center ?? null, radiusMiles: null } : undefined,
  });
  const input = icpDimensions(effective, { state: strOrNull(pr.state), county: strOrNull(pr.county), lat: typeof pr.lat === "number" ? pr.lat : null, lon: typeof pr.lon === "number" ? pr.lon : null, attributes: attrs });
  if (!Array.isArray(snapshot.events)) bad();
  const events: FirstPartyEvent[] = (snapshot.events as unknown[]).map((e) => {
    const o = obj(e);
    return { id: str(o.id), kind: oneOf<EventKind>(o.kind, EVENT_KINDS), occurredAt: new Date(str(o.occurredAt)), verificationStatus: oneOf(o.verificationStatus, ["verified", "unverified"] as const), verificationMethod: str(o.verificationMethod),
      timestampProvenance: oneOf<TimestampProvenance>(o.provenance, TIMESTAMP_PROVENANCE), deliveryMode: oneOf(o.deliveryMode, ["live", "reconciliation"] as const), source: str(o.source), retracted: o.retracted === true };
  });
  const verification = perCh(snapshot.verification, VER);
  const invalid = { email: false, sms: false, voice: false } as Record<Channel, boolean>;
  for (const e of snapshot.events as unknown[]) { const o = obj(e); if (o.kind === "invalid_contact" && o.retracted !== true && (o.channel === "email" || o.channel === "sms" || o.channel === "voice")) invalid[o.channel] = true; }
  const createdAt = new Date(str(pr.createdAt));
  const dataAgeDays = Number.isFinite(createdAt.getTime()) ? Math.max(0, Math.floor((asOf.getTime() - createdAt.getTime()) / 86_400_000)) : null;
  return {
    tenantId, prospectId: str(pr.id), asOf, icp: { version: effective.version, hash: icpHash(effective), input }, identity: oneOf(snapshot.identity, IDENT), events, publicRecords: [],
    contact: { verification, invalid, hasWebsite: null, hasAddress: pr.hasAddress === true, dataAgeDays, existingRelationship: false },
    suppression: perCh(snapshot.suppression, SUP), consent: perCh(snapshot.consent, CONS),
    terminal: Array.isArray(snapshot.terminal) ? (snapshot.terminal as unknown[]).map(str) : bad(),
    attributes: { demo: pr.demo === true },
  };
}

/** Serializable form of a request: this is what the ledger stores, so any evaluation can be reproduced from it. */
export function requestToJson(r: EvaluationRequest): unknown {
  return JSON.parse(JSON.stringify(r, function (this: Record<string, unknown>, k: string, v: unknown) { const raw = this[k]; return raw instanceof Date ? { $date: raw.toISOString() } : v; }));
}
export function requestFromJson(j: unknown): EvaluationRequest {
  return JSON.parse(JSON.stringify(j), (_k, v) => (v && typeof v === "object" && "$date" in v ? new Date((v as { $date: string }).$date) : v)) as EvaluationRequest;
}

export interface EvalWorkerDeps { store: EvalStore; workerId: string; now: () => Date; leaseSeconds?: number; limit?: number }
export async function runEvaluationPass(d: EvalWorkerDeps): Promise<PassResult> {
  const out: PassResult = { claimed: 0, committed: 0, duplicate: 0, superseded: 0, staleTime: 0, retried: 0, parked: 0, leaseLost: 0 };
  const work = await d.store.claim(d.workerId, d.leaseSeconds ?? 60, d.limit ?? 10);
  out.claimed = work.length;
  for (const w of work) {
    try {
      const snap = await d.store.snapshot(w);
      const asOf = d.now();
      const req = snapshotToRequest(snap, w.tenantId, asOf);
      const ev = evaluateOpportunity(req);
      const res = await d.store.commit({
        work: w, expectedSeq: Number(snap.latestSeq), asOf, fingerprint: ev.fingerprint, fingerprintSchema: ev.fingerprintSchema, modelVersion: ev.modelVersion, configVersion: ev.configVersion, configHash: ev.configHash,
        result: { ...ev, includedEvidence: ev.evidence.filter((r) => r.status === "included").map((r) => ({ id: r.id, kind: r.kind, points: r.points, reason: r.reason })), excludedEvidence: ev.excludedEvidence }, snapshot: requestToJson(req), actorRef: `worker:${d.workerId}`.slice(0, 120),
      });
      if (res.outcome === "committed") out.committed++; else if (res.outcome === "duplicate") out.duplicate++; else if (res.outcome === "superseded") out.superseded++; else out.staleTime++;
    } catch (e) { await fail(d.store, w, e, out); }
  }
  return out;
}
async function fail(store: EvalStore, w: EvalWork, e: unknown, out: PassResult): Promise<void> {
  const code = e instanceof EvalStoreError ? e.code : e instanceof InvalidSnapshot || (e as { name?: string }).name === "ZodError" || /invalid_fingerprint_input|invalid scoring/.test((e as Error)?.message ?? "") || (e as { code?: string }).code === "invalid_fingerprint_input" ? "invalid_input" : "evaluation_error";
  try {
    if (code === "stale_lease") { out.leaseLost++; return; }
    if (code === "prospect_gone") { await store.finish(w, "parked", "prospect_gone", 0); out.parked++; return; }
    if (code === "invalid_input") { await store.finish(w, "parked", "invalid_input", 0); out.parked++; return; }
    await store.finish(w, "retry", code === "deadlock" || code === "serialization" ? code : code === "database_error" ? "evaluation_store_error" : "evaluation_error", code === "deadlock" || code === "serialization" ? 2 : 60); out.retried++;
  } catch { out.leaseLost++; }
}

/** The CURRENT recommendation: the stored request re-evaluated now against LIVE suppression, so a STOP after the stored evaluation is always honoured. History is untouched. */
export function currentRecommendation(stored: unknown, live: { suppression: Record<Channel, "none" | "suppressed" | "unknown">; now: Date }) {
  const req = requestFromJson(stored);
  for (const ch of CHANNELS) if (live.suppression[ch] === undefined) throw new Error("live suppression is required for every channel");
  return evaluateOpportunity({ ...req, asOf: live.now, suppression: live.suppression });
}
