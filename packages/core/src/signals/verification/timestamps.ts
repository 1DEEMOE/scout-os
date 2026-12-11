/**
 * Timestamp authority.
 *
 *   provider_authoritative  the provider stamped the event and the request was verified (signature) - may be old
 *   authenticated_mailbox   the authenticated mailbox's own internal date
 *   server_receipt          our clock when we received the request. Truthful about when WE saw it, never about when the
 *                           customer acted: a captured signed request replayed after its tombstone expires gets a new,
 *                           perfectly "fresh" receipt time. Operational processing only; it can NEVER establish fresh
 *                           verified buying intent, in live or reconciliation mode (P0-1 closure).
 *   untrusted_client        a browser/client-supplied time. NEVER used as occurred_at; ignored (and noted).
 *   unknown                 reconciliation of an event with no trustworthy time.
 *
 * Rules: an event whose occurrence time is unknown cannot establish fresh intent, and for intent-capable kinds it is
 * rejected outright. A provider/mailbox time later than receipt + 5 minutes is rejected (mirrors 0049's
 * occurred_at <= received_at + 5 min CHECK). Recovered historical events keep their ORIGINAL time; freshness is
 * measured from occurred_at, never received_at.
 *
 * LIMITATION: 0049 stores no provenance column, so provenance is not persisted. Phase 5 must derive eligibility from
 * (source_system, kind); unknown-time events are therefore never stored for intent-capable kinds.
 */
import { reject } from "./errors";
import { register, requireTrusted } from "./trust";

export const TIMESTAMP_PROVENANCE = ["provider_authoritative", "authenticated_mailbox", "server_receipt", "untrusted_client", "unknown"] as const;
export type TimestampProvenance = (typeof TIMESTAMP_PROVENANCE)[number];
export type DeliveryMode = "live" | "reconciliation";

export const FUTURE_SKEW_MS = 5 * 60_000;
export const DEFAULT_LIVE_TOLERANCE_MS = 24 * 3_600_000; // [A] default, owner-tunable

export interface OccurrenceDecision {
  readonly occurredAt: Date;
  readonly receivedAt: Date;
  readonly provenance: TimestampProvenance;
  readonly mode: DeliveryMode;
  /** Does the OCCURRENCE TIME have an authenticated source (provider/mailbox)? Necessary, not sufficient, for fresh verified intent. */
  readonly freshIntentEligible: boolean;
  /** True when a client-supplied time was offered and deliberately ignored. */
  readonly clientTimeIgnored: boolean;
}

/** A time attested by an authenticated source. `proof` must be a trusted verification result of this library. */
export interface AuthoritativeTime { source: "provider" | "mailbox"; time: Date; proof: object }

export interface OccurrenceInput {
  mode: DeliveryMode;
  receivedAt: Date;
  authority?: AuthoritativeTime;
  /** Offered by an untrusted client; recorded only as "ignored". */
  clientTime?: Date | null;
  /** Whether the event kind can create buying intent (not suppression/negative/retraction). */
  intentCapable: boolean;
  liveToleranceMs?: number;
}

const validDate = (d: unknown): d is Date => d instanceof Date && !Number.isNaN(d.getTime());

export function resolveOccurrence(i: OccurrenceInput): OccurrenceDecision {
  if (!validDate(i.receivedAt)) return reject("malformed_timestamp");
  const clientTimeIgnored = i.clientTime !== undefined && i.clientTime !== null;
  if (i.authority) {
    requireTrusted(i.authority.proof, ["twilio_verified", "webhook_verified"]);
    if (!validDate(i.authority.time)) return reject("malformed_timestamp");
    if (i.authority.time.getTime() > i.receivedAt.getTime() + FUTURE_SKEW_MS) return reject("timestamp_in_future");
    const tol = i.liveToleranceMs ?? DEFAULT_LIVE_TOLERANCE_MS;
    if (i.mode === "live" && i.receivedAt.getTime() - i.authority.time.getTime() > tol) return reject("stale_live_delivery");
    return register({
      occurredAt: new Date(i.authority.time.getTime()), receivedAt: new Date(i.receivedAt.getTime()), mode: i.mode, clientTimeIgnored,
      provenance: i.authority.source === "provider" ? "provider_authoritative" as const : "authenticated_mailbox" as const,
      freshIntentEligible: true,
    }, "occurrence");
  }
  if (i.mode === "live") {
    // Receipt time is operational only: it may order and expire processing but cannot establish fresh verified intent.
    return register({ occurredAt: new Date(i.receivedAt.getTime()), receivedAt: new Date(i.receivedAt.getTime()), mode: i.mode, clientTimeIgnored, provenance: "server_receipt" as const, freshIntentEligible: false }, "occurrence");
  }
  // Reconciliation without an authoritative time: our receipt time says nothing about when it happened.
  if (i.intentCapable) return reject("unknown_occurrence_time");
  return register({ occurredAt: new Date(i.receivedAt.getTime()), receivedAt: new Date(i.receivedAt.getTime()), mode: i.mode, clientTimeIgnored, provenance: "unknown" as const, freshIntentEligible: false }, "occurrence");
}

/**
 * Can an event whose time has this provenance support FRESH verified buying intent? Only an authenticated source's
 * occurrence time can; server receipt, client and unknown times never can, in either mode. `mode` is accepted for
 * API stability and deliberately does not widen the answer. Pure table, tested exhaustively.
 */
export function canEstablishFreshIntent(p: TimestampProvenance, _mode: DeliveryMode): boolean {
  switch (p) {
    case "provider_authoritative": case "authenticated_mailbox": return true;
    case "server_receipt": case "untrusted_client": case "unknown": return false;
  }
}

/** Immutable inputs for duplicate comparison; deliberately excludes receipt timestamps and anything we generated. */
export interface DuplicateComparable {
  sourceSystem: string; sourceRef: string; kind: string; externalEventId: string;
  /** Contact HMACs under every key version (rotation-safe); empty when the event has no contact key. */
  contactHmacs: readonly string[];
  /** Only when the time is provider/mailbox-attested; otherwise null (our receipt time is not comparable). */
  attestedOccurredAtMs: number | null;
}
export type DuplicateVerdict = "same" | "conflict" | "different_event";
export function compareDuplicate(a: DuplicateComparable, b: DuplicateComparable): DuplicateVerdict {
  if (a.sourceSystem !== b.sourceSystem || a.sourceRef !== b.sourceRef || a.externalEventId !== b.externalEventId) return "different_event";
  if (a.kind !== b.kind) return "conflict";
  const aHas = a.contactHmacs.length > 0, bHas = b.contactHmacs.length > 0;
  if (aHas !== bHas) return "conflict";
  if (aHas && !a.contactHmacs.some((h) => b.contactHmacs.includes(h))) return "conflict";
  if (a.attestedOccurredAtMs !== null && b.attestedOccurredAtMs !== null && a.attestedOccurredAtMs !== b.attestedOccurredAtMs) return "conflict";
  return "same";
}
