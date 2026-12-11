import { sql } from "drizzle-orm";
import type { Tx } from "@wos/db";
import {
  Keyring, candidateKeysAllVersions, contactKeyActive, candidateKey, contactKeysAllVersions,
} from "../signals/verification/contact-key";
import { normalizeEmail, normalizePhone } from "../signals/verification/normalize";
import { combineLegacyAndLedger, type DualReadResult, type EffectiveState, type LedgerChannel } from "./ledger-state";

/**
 * Dual-read adapter for the PROPOSED communication ledger (packages/db/proposed/0050). It is INERT until the table exists
 * in the database (to_regclass), so adopting nothing changes nothing. Once adopted it is consulted next to the legacy
 * stores; any suppression wins; legacy-suppressed vs ledger-consented fails closed; an unreadable ledger (no keyring,
 * query error) fails closed. Keys come from Phase 1 and the ledger never holds a raw contact.
 *
 * KEY SCOPE (verified, not assumed): Phase 1 contact keys are derived per CHANNEL, so the same phone number has a different key
 * under 'sms' and under 'voice'. A phone-wide STOP therefore cannot be found by a voice lookup that only derives voice keys.
 * Writers record every phone entry under the SMS-channel "phone-group" key; readers derive BOTH channels' keys (all versions).
 * Email: writers record the CASE-FOLDED candidate key (so any case variant matches); readers pass identity AND folded keys.
 */
let ring: Keyring | undefined;
/** Production wiring is a Phase 3 deliverable (secret provisioning is out of scope). Tests inject a synthetic ring. */
export function setContactKeyring(r: Keyring | undefined): void { ring = r; }
export const getContactKeyring = (): Keyring | undefined => ring;

export interface LedgerPort {
  adopted(): Promise<boolean>;
  state(channel: LedgerChannel, keys: string[], purpose?: string): Promise<EffectiveState>;
}

export function txLedgerPort(tx: Tx, tenantId: string): LedgerPort {
  return {
    async adopted() {
      const r = await tx.execute(sql`select to_regclass('public.communication_ledger') is not null as ok`);
      return Boolean((r as unknown as { rows?: { ok: boolean }[] }).rows?.[0]?.ok ?? (r as unknown as { ok: boolean }[])[0]?.ok);
    },
    async state(channel, keys, purpose) {
      const r = await tx.execute(sql`select comm_effective_state(${tenantId}::uuid, ${channel}, ${keys}::text[], ${purpose ?? null}::text) as s`);
      const row = (r as unknown as { rows?: { s: string }[] }).rows?.[0] ?? (r as unknown as { s: string }[])[0];
      return String(row?.s) as EffectiveState;
    },
  };
}

/** Every key a lookup must try (all held versions). Pure. */
export function lookupKeys(r: Keyring, tenantId: string, channel: LedgerChannel, canonical: string): string[] {
  if (channel === "email") {
    const c = normalizeEmail(canonical);
    return [...contactKeysAllVersions(r, tenantId, "email", c).map((k) => k.hmac), ...candidateKeysAllVersions(r, tenantId, "email", c).map((k) => k.hmac)];
  }
  const c = normalizePhone(canonical, { defaultRegion: "US" });
  return [...contactKeysAllVersions(r, tenantId, "sms", c), ...contactKeysAllVersions(r, tenantId, "voice", c)].map((k) => k.hmac);
}

/** The single key a writer records for this contact (active version): phone-group key under 'sms'; folded candidate key for email. */
export function writeKey(r: Keyring, tenantId: string, channel: LedgerChannel, canonical: string): { hmac: string; version: number } {
  if (channel === "email") { const k = candidateKey(r, r.activeVersion, tenantId, "email", normalizeEmail(canonical)); return { hmac: k.hmac, version: k.version }; }
  const k = contactKeyActive(r, tenantId, "sms", normalizePhone(canonical, { defaultRegion: "US" }));
  return { hmac: k.hmac, version: k.version };
}

export type LedgerDecision = DualReadResult | { blocked: false; reason: "inert"; conflict: false };

/** Dual-read decision. `canonical` is the already-normalized recipient (strict E.164, or folded email). */
export async function ledgerDecision(port: LedgerPort, tenantId: string, channel: LedgerChannel, canonical: string, legacySuppressed: boolean, purpose?: string): Promise<LedgerDecision> {
  let adopted: boolean;
  try { adopted = await port.adopted(); } catch { return { blocked: true, reason: "ledger_unreadable", conflict: false }; }
  if (!adopted) return legacySuppressed ? { blocked: true, reason: "legacy_suppressed", conflict: false } : { blocked: false, reason: "inert", conflict: false };
  try {
    if (!ring) return { blocked: true, reason: "ledger_unreadable", conflict: false };
    return combineLegacyAndLedger(legacySuppressed, await port.state(channel, lookupKeys(ring, tenantId, channel, canonical), purpose));
  } catch {
    return { blocked: true, reason: "ledger_unreadable", conflict: false };
  }
}
