import { createHash } from "node:crypto";
import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import { contacts, memoryRecords, suppressionList, webhookEvents, withGlobalOutOfBand, type Tx } from "@wos/db";
import { dispatchHeld } from "./dispatch-hold";
import { getContactKeyring, ledgerDecision, txLedgerPort } from "./ledger-adapter";
import { blocksCommunication } from "./ledger-state";
import { keyringSuppressionKeys } from "../demand/suppression-keys";
import { orgKeyOf } from "../demand/suppression";
import { normalizePhone } from "../speed/sms";
import { normalizePhone as strictPhone } from "../signals/verification/normalize";

/**
 * MANDATORY suppression gate (Phase 2). Not behind any feature flag: compliance receipts,
 * quiet hours, analytics and reporting are optional, a recorded opt-out is not.
 *
 * Fails CLOSED: an unparseable recipient, or any error reading the store, blocks the send.
 */
export class SuppressedRecipient extends Error {
  constructor(readonly reason: "opted_out" | "invalid_recipient" | "suppression_unreadable" | "no_consent" | "no_relationship") {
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
    // Recovery gate: an opt-out that could not be proven durable holds ALL dispatch for the tenant until reconciled.
    if (await dispatchHeld(tenantId)) throw new SuppressedRecipient("suppression_unreadable");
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
    // Organization-level suppression whose scope EXPLICITLY includes its contacts (`orgc:`) blocks every known contact of that organization.
    // A plain organization entry never does. Only reachable once the ledger is adopted; unreadable keys or a failing read fail closed above/below.
    if (!d.blocked && d.reason !== "inert") {
      const ring = getContactKeyring();
      if (!ring) throw new SuppressedRecipient("suppression_unreadable");
      const keys = keyringSuppressionKeys(ring);
      const port = txLedgerPort(tx, tenantId);
      const same = (v: string | null | undefined, c: "sms" | "email") => Boolean(v) && (c === "sms" ? [...phoneForms(v!)].some((x) => phoneForms(normalized).has(x)) : foldEmail(v!) === normalized);
      const rows = await tx.select({ e: contacts.email, p: contacts.phone, company: contacts.company }).from(contacts).where(eq(contacts.tenantId, tenantId));
      const orgs = new Set(rows.filter((r) => r.company && same(channel === "sms" ? r.p : r.e, channel)).map((r) => orgKeyOf(r.company!)));
      for (const o of orgs) if (blocksCommunication(await port.state("email", keys.orgContactSubjectKeys(tenantId, o)))) throw new SuppressedRecipient("opted_out");
    }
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

/**
 * RECORDED, PURPOSE-SPECIFIC CONSENT (all channels). Stored as `comm:consent:{channel}:{contact}:{purpose}` with {at, evidence, expiresAt?, revokedAt?}.
 * A record counts only if it is not revoked and not expired, and only for the purpose it names (or all_commercial). Public contact data,
 * lead scores, an unsubscribe header and customer status are NOT consent. Legacy SMS opt-ins (`speed:consent:`) count as all_commercial for SMS only
 * (they carry no purpose; documented limitation). Application-recorded consent is a staff attestation (accountable, audited), not authenticated evidence.
 */
export const CONSENT_PREFIX = "comm:consent:";
export type ConsentPurpose = "marketing" | "sales_followup" | "review_request" | "all_commercial";
export const consentRef = (channel: "sms" | "email", contact: string, purpose: ConsentPurpose) => `${CONSENT_PREFIX}${channel}:${contact}:${purpose}`;

export async function recordedConsent(tx: Tx, tenantId: string, channel: "sms" | "email", normalized: string, purpose: string, now: Date = new Date()): Promise<boolean> {
  if (channel === "sms" && (await smsConsentOnRecord(tx, tenantId, normalized))) return true; // legacy opt-in: all commercial SMS purposes
  const rows = await tx.select({ ref: memoryRecords.scopeRef, content: memoryRecords.content }).from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), like(memoryRecords.scopeRef, `${CONSENT_PREFIX}${channel}:%`)));
  const wanted = new Set<string>([purpose, "all_commercial"]);
  const forms = channel === "sms" ? phoneForms(normalized) : new Set([normalized]);
  return rows.some((r) => {
    const rest = r.ref.slice(`${CONSENT_PREFIX}${channel}:`.length);
    const cut = rest.lastIndexOf(":");
    const contact = rest.slice(0, cut), p = rest.slice(cut + 1);
    if (!wanted.has(p)) return false;
    const matches = channel === "sms" ? [...phoneForms(contact)].some((x) => forms.has(x)) : forms.has(contact);
    if (!matches) return false;
    try {
      const c = JSON.parse(r.content) as { revokedAt?: string; expiresAt?: string };
      if (c.revokedAt) return false;
      if (c.expiresAt && new Date(c.expiresAt).getTime() <= now.getTime()) return false;
      return true;
    } catch { return false; }
  });
}

/**
 * RELATIONSHIP ON RECORD (customer-driven purposes). customer_requested / appointment_update / service_notification stay within a real tenant
 * relationship: the recipient must appear in this tenant's own records (a CRM contact, a lead that contacted the business, a job, or a consent).
 * A caller's purpose label alone never creates a relationship. Fails closed if the store cannot be read (the caller's catch maps it).
 */
export async function relationshipOnRecord(tx: Tx, tenantId: string, channel: "sms" | "email", normalized: string): Promise<boolean> {
  const forms = channel === "sms" ? phoneForms(normalized) : new Set([normalized]);
  const same = (v: string | null | undefined) => Boolean(v) && (channel === "sms" ? [...phoneForms(v!)].some((x) => forms.has(x)) : foldEmail(v!) === normalized);
  const cs = await tx.select({ e: contacts.email, p: contacts.phone }).from(contacts).where(eq(contacts.tenantId, tenantId));
  if (cs.some((c) => same(channel === "sms" ? c.p : c.e))) return true;
  const rows = await tx.select({ content: memoryRecords.content }).from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), or(like(memoryRecords.scopeRef, "speed:lead:%"), like(memoryRecords.scopeRef, "job:%"))));
  return rows.some((r) => {
    try { const c = JSON.parse(r.content) as { email?: string | null; phone?: string | null; customerEmail?: string | null; customerPhone?: string | null }; return same(channel === "sms" ? (c.phone ?? c.customerPhone) : (c.email ?? c.customerEmail)); } catch { return false; }
  });
}
