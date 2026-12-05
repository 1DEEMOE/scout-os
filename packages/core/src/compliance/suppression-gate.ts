import { createHash } from "node:crypto";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { memoryRecords, suppressionList, webhookEvents, withGlobalOutOfBand, type Tx } from "@wos/db";
import { ledgerDecision, txLedgerPort } from "./ledger-adapter";
import { normalizePhone } from "../speed/sms";
import { normalizePhone as strictPhone } from "../signals/verification/normalize";

/**
 * MANDATORY suppression gate (Phase 2). Not behind any feature flag: compliance receipts,
 * quiet hours, analytics and reporting are optional, a recorded opt-out is not.
 *
 * Fails CLOSED: an unparseable recipient, or any error reading the store, blocks the send.
 */
export class SuppressedRecipient extends Error {
  constructor(readonly reason: "opted_out" | "invalid_recipient" | "suppression_unreadable" | "no_consent") {
    super(`Communication blocked: ${reason}`);
    this.name = "SuppressedRecipient";
  }
}

export const STOP_SCOPE_PREFIX = "speed:stop:";

/** Serialises a STOP against an in-flight send for the same tenant + recipient (held until the tx ends). */
export async function lockRecipient(tx: Tx, tenantId: string, channelGroup: "phone" | "email", key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`recipient:${tenantId}:${channelGroup}:${key}`}, 0))`);
}

/** Strict US-default canonical form, or null. Never throws. */
export function strictCanonical(raw: string): string | null {
  try { return strictPhone(raw, { defaultRegion: "US" }).value; } catch { return null; }
}
/** Every representation a stored legacy record might use for this number (strict canonical and the legacy loose form). */
export function phoneForms(raw: string): Set<string> {
  const f = new Set<string>(); const s = strictCanonical(raw); const l = normalizePhone(raw);
  if (s) f.add(s); if (l) f.add(l);
  return f;
}
/** The key two writers/readers must lock on: strict canonical when valid, else the loose form. */
export const phoneLockKey = (raw: string): string | null => strictCanonical(raw) ?? normalizePhone(raw);
export const START_SCOPE_PREFIX = "speed:start:";

/**
 * Legacy phone state with HISTORY. A STOP stays on record forever; a START lifts it only if it was recorded AFTER the
 * latest STOP (by database insertion time; equal time fails closed). A STOP after a START suppresses again.
 */
export async function legacyPhoneSuppressed(tx: Tx, tenantId: string, rawPhone: string): Promise<boolean> {
  const forms = phoneForms(rawPhone);
  if (forms.size === 0) return true; // unparseable: fail closed
  const rows = await tx.select({ scopeRef: memoryRecords.scopeRef, at: memoryRecords.createdAt }).from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), sql`(${memoryRecords.scopeRef} like ${STOP_SCOPE_PREFIX + "%"} or ${memoryRecords.scopeRef} like ${START_SCOPE_PREFIX + "%"})`));
  const matches = (ref: string, prefix: string) => { const ph = ref.slice(prefix.length); return [...phoneForms(ph)].some((x) => forms.has(x)); };
  let stopAt = -Infinity, startAt = -Infinity;
  for (const r of rows) {
    const t = r.at.getTime();
    if (r.scopeRef.startsWith(STOP_SCOPE_PREFIX) && matches(r.scopeRef, STOP_SCOPE_PREFIX)) stopAt = Math.max(stopAt, t);
    else if (r.scopeRef.startsWith(START_SCOPE_PREFIX) && matches(r.scopeRef, START_SCOPE_PREFIX)) startAt = Math.max(startAt, t);
  }
  if (stopAt === -Infinity) return false;
  return !(startAt > stopAt);
}

export interface SuppressionCheck { normalized: string; stateVersion: string }
const ver = (parts: unknown) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const foldEmail = (raw: string): string | null => {
  if (/[\r\n]/.test(raw)) return null;
  const a = ((raw.match(/<([^>]+)>/)?.[1]) ?? raw).trim().toLowerCase();
  return /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(a) ? a : null;
};

/**
 * Authoritative suppression decision for one recipient, under the per-recipient lock. Fails closed.
 * Returns the normalized recipient and a state version; throws SuppressedRecipient otherwise.
 */
export async function checkSuppression(tx: Tx, tenantId: string, channel: "sms" | "email", raw: string): Promise<SuppressionCheck> {
  // SMS and voice use ONE phone key. The recipient must parse under the STRICT Phase 1 rules (a number the legacy
  // loose normalizer would accept but strict rejects, e.g. "312-555-0100 x23", is refused rather than guessed at).
  // The strict canonical form is what is checked AND what is sent; stored legacy STOPs match on either form.
  const normalized = channel === "sms" ? strictCanonical(raw) : foldEmail(raw);
  if (!normalized) throw new SuppressedRecipient("invalid_recipient");
  try {
    let legacy = false;
    await lockRecipient(tx, tenantId, channel === "sms" ? "phone" : "email", normalized);
    if (channel === "sms") {
      legacy = (await legacyPhoneSuppressed(tx, tenantId, raw)) || (await hasPendingStop(tenantId, normalized));
    } else {
      const hit = await tx.select({ v: suppressionList.value }).from(suppressionList)
        .where(and(eq(suppressionList.tenantId, tenantId), eq(suppressionList.channel, "email"), inArray(suppressionList.value, [normalized])));
      legacy = hit.length > 0;
    }
    // Dual-read with the proposed ledger (inert until adopted). Any suppression wins; conflicts and unreadable fail closed.
    const d = await ledgerDecision(txLedgerPort(tx, tenantId), tenantId, channel, normalized, legacy);
    if (d.blocked) throw new SuppressedRecipient(d.reason === "ledger_suppressed" || d.reason === "legacy_suppressed" ? "opted_out" : "suppression_unreadable");
  } catch (e) {
    if (e instanceof SuppressedRecipient) throw e;
    throw new SuppressedRecipient("suppression_unreadable");
  }
  return { normalized, stateVersion: ver({ channel, suppressed: false }) };
}

export async function assertSmsNotSuppressed(tx: Tx, tenantId: string, to: string): Promise<void> {
  await checkSuppression(tx, tenantId, "sms", to);
}

/** Stored SMS opt-in on record for this number (legacy store; dual-read with the ledger once adopted). */
export async function smsConsentOnRecord(tx: Tx, tenantId: string, phone: string): Promise<boolean> {
  const rows = await tx.select({ scopeRef: memoryRecords.scopeRef }).from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), like(memoryRecords.scopeRef, "speed:consent:%")));
  const target = phoneForms(phone);
  return rows.some((r) => [...phoneForms(r.scopeRef.slice("speed:consent:".length))].some((x) => target.has(x)));
}

/**
 * Pending-STOP marker. If the durable tenant write of a STOP fails, this marker is written on the
 * separate global side pool so sends to that recipient stay blocked until the STOP is reconciled.
 * The event id is a hash, so the phone number is not stored.
 */
export const PENDING_STOP_PROVIDER = "wos_sms_stop_pending";
export const pendingStopId = (tenantId: string, phone: string) => createHash("sha256").update(`${tenantId}\n${phone}`).digest("hex");

export async function markPendingStop(tenantId: string, phone: string): Promise<void> {
  await withGlobalOutOfBand((tx) => tx.insert(webhookEvents).values({ provider: PENDING_STOP_PROVIDER, eventId: pendingStopId(tenantId, phone), eventType: "sms.stop.pending" }).onConflictDoNothing());
}
export async function clearPendingStop(tenantId: string, phone: string): Promise<void> {
  await withGlobalOutOfBand((tx) => tx.delete(webhookEvents).where(and(eq(webhookEvents.provider, PENDING_STOP_PROVIDER), eq(webhookEvents.eventId, pendingStopId(tenantId, phone)))));
}
export async function hasPendingStop(tenantId: string, phone: string): Promise<boolean> {
  const rows = await withGlobalOutOfBand((tx) => tx.select({ e: webhookEvents.eventId }).from(webhookEvents).where(and(eq(webhookEvents.provider, PENDING_STOP_PROVIDER), eq(webhookEvents.eventId, pendingStopId(tenantId, phone)))));
  return rows.length > 0;
}
