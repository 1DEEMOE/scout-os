/**
 * Canonical evaluation fingerprint: identity of the COMPLETE scoring input, not of a list of event ids.
 *
 * The input covers (all required): prospect attributes, ICP config identity, geography and service relevance, public
 * evidence, first-party events (included AND excluded with reason codes), contact verification, model/config version
 * and hash, suppression and consent state per channel, evidence freshness, and the evaluation time context (`asOf`).
 * Raw contact values are never part of it: attributes are screened for email/phone-like strings and rejected.
 *
 * Reproduction vs recalculation: `asOf` is part of the input. Re-running a HISTORICAL evaluation means feeding the
 * stored input (same asOf) and expecting the same hash and output. Recalculating the CURRENT score uses a new asOf,
 * which by construction yields a different hash. A retry of the same work item reuses its stored asOf, so it is idempotent.
 *
 * Unordered members (public evidence, events) are CanonSets keyed by their own canonical bytes; ordered arrays are
 * never reordered. Decimals have a fixed scale of 4. This module does not read or write the database.
 */
import { types } from "node:util";
import { lengthPrefixed, sha256Hex } from "./crypto";
import { assertTenantId } from "./contact-key";
import { canonicalBytes, CanonDecimal, CanonSet, CanonTimestamp, type CanonValue } from "./canonical";
import { reject } from "./errors";
import { isCleanText } from "./contracts";

export const FINGERPRINT_SCHEMA_VERSION = 1;
const SCALE = 4;
const CHANNELS = ["email", "sms", "voice"] as const;
type Channel = (typeof CHANNELS)[number];

export interface PublicEvidenceInput { id: string; kind: string; observedAt: Date; magnitude: string | null; distanceKm: string | null; demo: boolean }
export interface IncludedEventInput { id: string; kind: string; mappedKind: string | null; occurredAt: Date; verificationStatus: "verified" | "unverified"; verificationMethod: string; timestampProvenance: string }
export interface ExcludedEventInput { id: string; reason: string }
export type PerChannel<T extends string> = Readonly<Record<Channel, T>>;

export interface EvaluationInput {
  tenantId: string;
  prospectId: string;
  /** The evaluation time context: freshness and decay are measured from here. */
  asOf: Date;
  model: { version: string; configVersion: string; configHash: string };
  /** Attribute names to scalar values. No raw contact data (rejected if it looks like an email or phone number). */
  prospectAttributes: Readonly<Record<string, string | number | boolean | null>>;
  icp: { version: string; hash: string };
  geography: Readonly<Record<string, string | number | boolean | null>>;
  serviceRelevance: Readonly<Record<string, string | number | boolean | null>>;
  publicEvidence: readonly PublicEvidenceInput[];
  firstPartyEvents: { included: readonly IncludedEventInput[]; excluded: readonly ExcludedEventInput[] };
  contactVerification: PerChannel<"verified" | "unverified" | "unknown" | "absent">;
  suppression: PerChannel<"none" | "suppressed" | "unknown">;
  consent: PerChannel<"granted" | "revoked" | "none" | "unknown">;
  evidenceFreshness: { windowDays: number; newestEvidenceAt: Date | null };
  /** Prior stored fit dimensions the engine may reuse. `undefined` = not applicable (absent); `null` = explicitly none. */
  priorDims?: Readonly<Record<string, number | string | boolean | null>> | null;
}

const bad = (): never => reject("invalid_fingerprint_input");
const HEX64 = /^[0-9a-f]{64}$/;
const TOKEN = /^[A-Za-z0-9:_./-]{1,200}$/;
const token = (s: unknown): string => (typeof s === "string" && TOKEN.test(s) ? s : bad());
const dec = (s: string | null): CanonValue => (s === null ? null : CanonDecimal.of(s, SCALE));
const ts = (d: Date): CanonTimestamp => CanonTimestamp.of(d);
const oneOf = <T extends string>(v: unknown, set: readonly T[]): T => (typeof v === "string" && (set as readonly string[]).includes(v) ? (v as T) : bad());

function scalars(o: Readonly<Record<string, string | number | boolean | null>>): CanonValue {
  if (typeof o !== "object" || o === null || Array.isArray(o)) return bad();
  const out: Record<string, CanonValue> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined) return bad(); // absent keys must be omitted, not undefined
    if (v !== null && typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") return bad(); // scalars only: no sequences or nested objects
    if (typeof v === "string" && (!isCleanText(v) || v.length > 200)) return bad(); // raw contact-like data
    if (typeof v === "number" && !Number.isSafeInteger(v)) return bad(); // decimals must be pre-formatted strings upstream
    out[k] = v;
  }
  return out;
}
const perChannel = <T extends string>(o: PerChannel<T>, set: readonly T[]): CanonValue => {
  if (typeof o !== "object" || o === null) return bad();
  const keys = Object.keys(o).sort();
  if (keys.join(",") !== [...CHANNELS].sort().join(",")) return bad();
  return Object.fromEntries(CHANNELS.map((c) => [c, oneOf(o[c], set)]));
};
function uniqueIds(ids: string[]): void { if (new Set(ids).size !== ids.length) bad(); }

/**
 * Takes ONE detached, plain-data snapshot of the caller's input before anything is validated, so validation and
 * serialization see the same values (no accessor or Proxy can answer differently on a second read) and the caller can
 * mutate its object afterwards without effect. Accessors, Proxies, symbols, non-enumerable properties, sparse arrays,
 * custom prototypes, cycles and over-deep graphs are rejected, not transformed. Dates are copied.
 */
function detach(v: unknown, depth = 0): unknown {
  if (depth > 12) return bad();
  if (v === null || typeof v === "string" || typeof v === "boolean" || typeof v === "undefined") return v;
  if (typeof v === "number") return v;
  if (typeof v !== "object") return bad();
  if (types.isProxy(v)) return bad();
  if (v instanceof Date) {
    if (Object.getPrototypeOf(v) !== Date.prototype || Object.getOwnPropertyNames(v).length > 0) return bad();
    return new Date(Date.prototype.getTime.call(v));
  }
  if (Array.isArray(v)) {
    if (Object.getPrototypeOf(v) !== Array.prototype || Object.getOwnPropertyNames(v).length !== v.length + 1 || Object.getOwnPropertySymbols(v).length > 0) return bad();
    return Array.from({ length: v.length }, (_, k) => {
      const d = Object.getOwnPropertyDescriptor(v, k);
      if (!d || !("value" in d) || !d.enumerable) return bad();
      return detach(d.value, depth + 1);
    });
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return bad();
  const keys = Object.keys(v);
  if (Object.getOwnPropertyNames(v).length !== keys.length || Object.getOwnPropertySymbols(v).length > 0) return bad();
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (k === "__proto__") return bad();
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (!d || !("value" in d)) return bad();
    out[k] = detach(d.value, depth + 1);
  }
  return out;
}

/** Validates and converts to the canonical value model. Unknown or missing fields are rejected. */
export function toCanonicalEvaluationInput(raw: EvaluationInput): CanonValue {
  const i = detach(raw) as EvaluationInput;
  if (typeof i !== "object" || i === null) return bad();
  assertTenantId(i.tenantId); assertTenantId(i.prospectId);
  if (!(i.asOf instanceof Date)) return bad();
  if (!HEX64.test(i.model?.configHash) || !HEX64.test(i.icp?.hash)) return bad();
  const allowed = new Set(["tenantId", "prospectId", "asOf", "model", "prospectAttributes", "icp", "geography", "serviceRelevance", "publicEvidence", "firstPartyEvents", "contactVerification", "suppression", "consent", "evidenceFreshness", "priorDims"]);
  for (const k of Object.keys(i)) if (!allowed.has(k)) return bad();
  uniqueIds(i.publicEvidence.map((e) => e.id));
  const inc = i.firstPartyEvents.included, exc = i.firstPartyEvents.excluded;
  uniqueIds([...inc.map((e) => e.id), ...exc.map((e) => e.id)]); // an event is included or excluded, never both
  const win = i.evidenceFreshness?.windowDays;
  if (!Number.isInteger(win) || win < 1 || win > 3650) return bad();
  const out: Record<string, CanonValue> = {
    schema: FINGERPRINT_SCHEMA_VERSION,
    tenantId: i.tenantId, prospectId: i.prospectId, asOf: ts(i.asOf),
    model: { version: token(i.model.version), configVersion: token(i.model.configVersion), configHash: i.model.configHash },
    prospectAttributes: scalars(i.prospectAttributes),
    icp: { version: token(i.icp.version), hash: i.icp.hash },
    geography: scalars(i.geography), serviceRelevance: scalars(i.serviceRelevance),
    publicEvidence: CanonSet.of(i.publicEvidence.map((e) => ({ id: token(e.id), kind: token(e.kind), observedAt: ts(e.observedAt), magnitude: dec(e.magnitude), distanceKm: dec(e.distanceKm), demo: typeof e.demo === "boolean" ? e.demo : bad() }))),
    firstPartyEvents: {
      included: CanonSet.of(inc.map((e) => ({ id: token(e.id), kind: token(e.kind), mappedKind: e.mappedKind === null ? null : token(e.mappedKind), occurredAt: ts(e.occurredAt), verificationStatus: oneOf(e.verificationStatus, ["verified", "unverified"] as const), verificationMethod: token(e.verificationMethod), timestampProvenance: token(e.timestampProvenance) }))),
      excluded: CanonSet.of(exc.map((e) => ({ id: token(e.id), reason: token(e.reason) }))),
    },
    contactVerification: perChannel(i.contactVerification, ["verified", "unverified", "unknown", "absent"] as const),
    suppression: perChannel(i.suppression, ["none", "suppressed", "unknown"] as const),
    consent: perChannel(i.consent, ["granted", "revoked", "none", "unknown"] as const),
    evidenceFreshness: { windowDays: win, newestEvidenceAt: i.evidenceFreshness.newestEvidenceAt === null ? null : ts(i.evidenceFreshness.newestEvidenceAt) },
  };
  if (i.priorDims !== undefined) out.priorDims = i.priorDims === null ? null : scalars(i.priorDims as Record<string, string | number | boolean | null>);
  return out;
}

export interface EvaluationFingerprint { hash: string; schemaVersion: number; canonical: Buffer }
export function evaluationFingerprint(i: EvaluationInput): EvaluationFingerprint {
  const canonical = canonicalBytes(toCanonicalEvaluationInput(i));
  return { hash: sha256Hex(lengthPrefixed(["wos-eval-fp", `v${FINGERPRINT_SCHEMA_VERSION}`, canonical])), schemaVersion: FINGERPRINT_SCHEMA_VERSION, canonical };
}
