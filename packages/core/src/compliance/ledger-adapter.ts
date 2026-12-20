import { sql } from "drizzle-orm";
import { logger } from "../logger";
import type { Tx } from "@wos/db";
import {
  Keyring, candidateKeysAllVersions, contactKeyActive, candidateKey, contactKeysAllVersions,
} from "../signals/verification/contact-key";
import { normalizeEmail, normalizePhone } from "../signals/verification/normalize";
import { combineLegacyAndLedger, type DualReadResult, type EffectiveState, type LedgerChannel } from "./ledger-state";
import { CONTACT_KEYRING_ENV, loadContactKeyringFromEnv } from "../signals/gateway/keyring-config";
import { SignalRejection } from "../signals/verification/errors";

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
/**
 * CONTACT KEYRING (runtime wiring). The keys the ledger is read and written with come from configuration: WOS_SIGNAL_KEYRING_CONTACT, the same
 * JSON keyring ({"active":1,"keys":{"1":"<base64, >=32 bytes>"}}) and the same master the signal gateway and web forms already use, so every
 * path derives identical contact keys. It is loaded lazily from process.env on first use (web and worker alike) and re-parsed only when the
 * value changes. Missing or malformed configuration is a CONFIGURATION ERROR: it is logged (variable name and error code, never the value) and,
 * once the ledger is adopted, recipients are refused with reason "ledger_unreadable" / detail "keyring_unconfigured" (fail closed; a missing
 * key never turns into "no suppression on record"). Before the ledger is adopted the keyring is not consulted, so nothing changes.
 * Tests (or a host) may inject a ring with setContactKeyring (an injected "undefined" means "explicitly no keyring"); resetContactKeyring()
 * returns to configuration loading.
 */
type KeyringSource = { kind: "override"; ring: Keyring | undefined } | { kind: "env" };
let source: KeyringSource = { kind: "env" };
let envCache: { raw: string | undefined; ring?: Keyring; error?: string } | undefined;
const reported = new Set<string>();
/** Inject a keyring (tests, or a host that provisions secrets another way). "undefined" = explicitly none (fails closed once adopted). */
export function setContactKeyring(r: Keyring | undefined): void { source = { kind: "override", ring: r }; }
/** Back to the runtime default: load WOS_SIGNAL_KEYRING_CONTACT from the environment. */
export function resetContactKeyring(): void { source = { kind: "env" }; envCache = undefined; reported.clear(); }

function fromEnv(env: Record<string, string | undefined>): { ring?: Keyring; error?: string } {
  const raw = env[CONTACT_KEYRING_ENV];
  if (envCache && envCache.raw === raw) return envCache;
  try { envCache = { raw, ring: loadContactKeyringFromEnv(env) }; }
  catch (e) { envCache = { raw, error: e instanceof SignalRejection ? e.code : "invalid_key_material" }; }
  return envCache;
}

export const getContactKeyring = (): Keyring | undefined => (source.kind === "override" ? source.ring : fromEnv(process.env).ring);

export type ContactKeyringStatus =
  | { ok: true; source: "override" | "env"; activeVersion: number; versions: number[] }
  | { ok: false; source: "override" | "env"; variable: typeof CONTACT_KEYRING_ENV; error: string };

/** Is the ledger keyring usable? Names and versions only, never key material. */
export function contactKeyringStatus(): ContactKeyringStatus {
  const r = source.kind === "override" ? { ring: source.ring, error: source.ring ? undefined : "missing_secret" } : fromEnv(process.env);
  return r.ring
    ? { ok: true, source: source.kind, activeVersion: r.ring.activeVersion, versions: r.ring.versions() }
    : { ok: false, source: source.kind, variable: CONTACT_KEYRING_ENV, error: r.error ?? "missing_secret" };
}

interface KeyringLog { info(obj: object, msg: string): void; error(obj: object, msg: string): void }

/** Startup report for the web process and the worker: says plainly whether outbound sends can pass the ledger check once it is adopted. */
export function logContactKeyringStatus(log: KeyringLog): ContactKeyringStatus {
  const st = contactKeyringStatus();
  if (st.ok) log.info({ variable: CONTACT_KEYRING_ENV, activeVersion: st.activeVersion, versions: st.versions }, "communication ledger keyring loaded");
  else log.error({ variable: st.variable, code: st.error }, "config error: WOS_SIGNAL_KEYRING_CONTACT is missing or invalid; once the communication ledger (0050) is adopted every outbound email/SMS is refused until it is set");
  return st;
}

/** Logged once per process and error code when a ledger read is refused for lack of a keyring. */
function reportUnconfigured(): void {
  const st = contactKeyringStatus();
  const code = st.ok ? "missing_secret" : st.error;
  if (reported.has(code)) return;
  reported.add(code);
  logger.error({ variable: CONTACT_KEYRING_ENV, code }, "config error: communication ledger is adopted but WOS_SIGNAL_KEYRING_CONTACT is missing or invalid; outbound email/SMS is refused (fail closed) until it is set");
}

const EFFECTIVE_STATES: ReadonlySet<string> = new Set<EffectiveState>(["no_record", "suppressed", "revoked", "consented"]);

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
      // One bound parameter per key inside an ARRAY constructor. Interpolating the JS array directly makes drizzle expand it into a row
      // constructor ("($3, $4)::text[]", which Postgres rejects), so every adopted-ledger lookup failed and was treated as unreadable.
      const arr = sql`array[${sql.join(keys.map((k) => sql`${k}`), sql`, `)}]::text[]`;
      const r = await tx.execute(sql`select comm_effective_state(${tenantId}::uuid, ${channel}, ${arr}, ${purpose ?? null}::text) as s`);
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

export type LedgerDecision =
  | DualReadResult
  | { blocked: false; reason: "inert"; conflict: false }
  /** Fail-closed refusals with the cause spelled out for operators (still reason "ledger_unreadable"). */
  | { blocked: true; reason: "ledger_unreadable"; conflict: false; detail: "keyring_unconfigured" | "unexpected_state" };

/** Dual-read decision. `canonical` is the already-normalized recipient (strict E.164, or folded email). */
export async function ledgerDecision(port: LedgerPort, tenantId: string, channel: LedgerChannel, canonical: string, legacySuppressed: boolean, purpose?: string): Promise<LedgerDecision> {
  let adopted: boolean;
  try { adopted = await port.adopted(); } catch { return { blocked: true, reason: "ledger_unreadable", conflict: false }; }
  if (!adopted) return legacySuppressed ? { blocked: true, reason: "legacy_suppressed", conflict: false } : { blocked: false, reason: "inert", conflict: false };
  try {
    const ring = getContactKeyring();
    if (!ring) { reportUnconfigured(); return { blocked: true, reason: "ledger_unreadable", conflict: false, detail: "keyring_unconfigured" }; }
    const state: unknown = await port.state(channel, lookupKeys(ring, tenantId, channel, canonical), purpose);
    // Anything but a known state (null, garbage, a tampered function result) is unreadable, never "clear".
    if (typeof state !== "string" || !EFFECTIVE_STATES.has(state)) return { blocked: true, reason: "ledger_unreadable", conflict: false, detail: "unexpected_state" };
    return combineLegacyAndLedger(legacySuppressed, state as EffectiveState);
  } catch {
    return { blocked: true, reason: "ledger_unreadable", conflict: false };
  }
}
