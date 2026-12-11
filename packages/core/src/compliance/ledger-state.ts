/**
 * Reference implementation of the M-E ledger's effective-state rule (packages/db/proposed/0050_communication_ledger.sql,
 * comm_effective_state and the insert guard). Pure. It is the contract the SQL function is tested against (parity test)
 * and the calculator the dual-read adapter uses. Nothing here reads or writes a database.
 *
 * suppress => suppressed; consent_revoked => revoked; consent_granted / consent_renewed => consented, except that while the
 * state is suppressed or revoked ONLY an entry with independentEvidence lifts it. A suppression's scope can reach other
 * channels (phone_sms_voice: sms<->voice; all_channels); consent entries never leave their own channel. There is no
 * retraction entry: nothing "un-suppresses" except the subscriber's own independent consent.
 */
export type LedgerChannel = "email" | "sms" | "voice";
export type LedgerScope = "channel_only" | "phone_sms_voice" | "all_channels";
export type LedgerKind = "suppress" | "consent_granted" | "consent_revoked" | "consent_renewed";
export type EffectiveState = "no_record" | "suppressed" | "revoked" | "consented";

export type LedgerPurposeScope = "marketing" | "sales_followup" | "review_request" | "customer_requested" | "all_commercial" | "all";
export interface LedgerEntry {
  seq: number; channel: LedgerChannel; scope: LedgerScope; kind: LedgerKind; independentEvidence: boolean; contactKey: string;
  /** What a CONSENT covers. Absent means "all" (suppression entries are always all purposes). */
  purposeScope?: LedgerPurposeScope;
}

/** Does a consent of `scope` cover the requested purpose? An undefined purpose means "any" (purpose-agnostic lookup). */
export const coversPurpose = (scope: LedgerPurposeScope | undefined, purpose: string | undefined): boolean =>
  purpose === undefined || scope === undefined || scope === "all" || scope === purpose ||
  (scope === "all_commercial" && (purpose === "marketing" || purpose === "sales_followup" || purpose === "review_request"));

const reaches = (e: LedgerEntry, channel: LedgerChannel): boolean =>
  e.channel === channel ||
  ((e.kind === "suppress" || e.kind === "consent_revoked") &&
    (e.scope === "all_channels" || (e.scope === "phone_sms_voice" && (e.channel === "sms" || e.channel === "voice") && (channel === "sms" || channel === "voice"))));

export function effectiveState(entries: readonly LedgerEntry[], channel: LedgerChannel, keys: readonly string[], purpose?: string): EffectiveState {
  const keySet = new Set(keys);
  let st: EffectiveState = "no_record";
  for (const e of [...entries].sort((a, b) => a.seq - b.seq)) {
    if (!keySet.has(e.contactKey) || !reaches(e, channel)) continue;
    if (e.kind === "suppress") st = "suppressed";
    else if (e.kind === "consent_revoked") st = "revoked";
    else if (!coversPurpose(e.purposeScope, purpose)) continue; // consent for another purpose is not consent for this one
    else if (st === "suppressed" || st === "revoked") { if (e.independentEvidence) st = "consented"; }
    else st = "consented";
  }
  return st;
}

/** Would the database reject this new entry? Consent over an active suppression needs independent evidence. */
export function insertWouldBeRejected(existing: readonly LedgerEntry[], next: Omit<LedgerEntry, "seq">): boolean {
  if ((next.kind === "consent_granted" || next.kind === "consent_renewed") && !next.independentEvidence) {
    const st = effectiveState(existing, next.channel, [next.contactKey]);
    return st === "suppressed" || st === "revoked";
  }
  return false;
}

/** Authorization view: suppressed and revoked block. no_record is NOT permission; purpose rules decide. */
export const blocksCommunication = (s: EffectiveState): boolean => s === "suppressed" || s === "revoked";

/**
 * Dual-read during migration: a legacy store and the ledger are both consulted. Any suppression wins. A legacy
 * suppression that the ledger contradicts with consent is an UNRESOLVED CONFLICT and fails closed (blocked) until a reviewed
 * backfill or reconciliation records the subscriber's independent consent in the ledger.
 */
export type DualReadResult = { blocked: boolean; reason: "ledger_suppressed" | "legacy_suppressed" | "conflict_fail_closed" | "ledger_unreadable" | "clear"; conflict: boolean };
export function combineLegacyAndLedger(legacySuppressed: boolean, ledger: EffectiveState | "unreadable"): DualReadResult {
  if (ledger === "unreadable") return { blocked: true, reason: "ledger_unreadable", conflict: false };
  if (blocksCommunication(ledger)) return { blocked: true, reason: "ledger_suppressed", conflict: false };
  if (legacySuppressed && ledger === "consented") return { blocked: true, reason: "conflict_fail_closed", conflict: true };
  if (legacySuppressed) return { blocked: true, reason: "legacy_suppressed", conflict: false };
  return { blocked: false, reason: "clear", conflict: false };
}
