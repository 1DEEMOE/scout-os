/**
 * Contact keys, replay ids and purpose-separated sub-keys.
 *
 * Key separation (specification):
 *   master_vN  --HKDF-SHA256(salt = "wos:signals:v1", info = lp(purpose, "v"+N, ...scope))-->  sub-key
 * Purposes are distinct strings ("contact", "replay", "relay", "webhook"), so a key derived for one purpose can never
 * equal one derived for another, and a master per purpose is NOT required. The contact HMAC is
 *   HMAC-SHA256(subkey(contact, vN, tenant, channel), lp(channel, kind, canonicalValue))  -> 64 lowercase hex chars
 * which fits 0049's contact_key_hmac CHECK. Tenant, channel and version are all inside the derivation, so equal
 * contacts under different tenants, channels or versions produce unrelated values.
 *
 * A match of two keys is a CANDIDATE, never proof of identity (Phase 4). Keys are not reversible without the master,
 * but a low-entropy input (a phone number) can be brute-forced by anyone who holds the master: the master is the
 * secret, protect it accordingly.
 */
import { hkdfSha256, hmacSha256, lengthPrefixed, SecretKey } from "./crypto";
import { candidateForm, isCanonicalContact, type CanonicalContact } from "./normalize";
import { reject } from "./errors";

export const CONTACT_CHANNELS = ["email", "sms", "voice"] as const;
export type ContactChannel = (typeof CONTACT_CHANNELS)[number];
export const KEY_PURPOSES = ["contact", "replay", "relay", "webhook", "candidate"] as const;
export type KeyPurpose = (typeof KEY_PURPOSES)[number];

const SALT = "wos:signals:v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function assertTenantId(t: string): string {
  if (typeof t !== "string" || !UUID.test(t)) return reject("invalid_tenant");
  return t;
}
export function assertChannel(c: string): ContactChannel {
  if (!(CONTACT_CHANNELS as readonly string[]).includes(c)) return reject("invalid_channel");
  return c as ContactChannel;
}
/** 0049: contact_key_version smallint >= 1. */
export function assertKeyVersion(v: number): number {
  if (!Number.isInteger(v) || v < 1 || v > 32767) return reject("unsupported_key_version");
  return v;
}

/** The set of master keys by version. Lookups may try every held version; writes use the active one. */
export class Keyring {
  readonly #masters: ReadonlyMap<number, SecretKey>;
  readonly activeVersion: number;
  constructor(masters: ReadonlyMap<number, SecretKey> | Record<number, SecretKey>, activeVersion: number) {
    const m = new Map<number, SecretKey>();
    const entries = masters instanceof Map ? [...masters.entries()] : Object.entries(masters).map(([k, v]) => [Number(k), v] as const);
    for (const [v, k] of entries) {
      assertKeyVersion(v);
      if (!(k instanceof SecretKey)) reject("invalid_key_material");
      m.set(v, k);
    }
    if (m.size === 0) reject("missing_secret");
    assertKeyVersion(activeVersion);
    if (!m.has(activeVersion)) reject("unsupported_key_version");
    this.#masters = m;
    this.activeVersion = activeVersion;
  }
  versions(): number[] { return [...this.#masters.keys()].sort((a, b) => a - b); }
  /** @internal */ master(version: number): SecretKey {
    const k = this.#masters.get(assertKeyVersion(version));
    if (!k) return reject("unsupported_key_version");
    return k;
  }
  toJSON(): string { return "[Keyring]"; }
}

export function deriveSubkey(ring: Keyring, purpose: KeyPurpose, version: number, scope: readonly string[]): Buffer {
  if (!(KEY_PURPOSES as readonly string[]).includes(purpose)) return reject("invalid_key_material");
  return hkdfSha256(ring.master(version), SALT, [purpose, `v${assertKeyVersion(version)}`, ...scope]);
}

export interface ContactKey { hmac: string; version: number }

/** Contact HMAC under one explicit key version. */
export function contactKey(ring: Keyring, version: number, tenantId: string, channel: ContactChannel, contact: CanonicalContact): ContactKey {
  assertTenantId(tenantId);
  assertChannel(channel);
  if (!isCanonicalContact(contact)) return reject("invalid_key_material");
  // email channel <-> email contact; sms and voice <-> phone contact. A phone is never keyed under the email channel.
  if ((channel === "email") !== (contact.kind === "email")) return reject("channel_contact_mismatch");
  const sub = deriveSubkey(ring, "contact", version, [tenantId, channel]);
  return { hmac: hmacSha256(sub, lengthPrefixed([channel, contact.kind, contact.value])).toString("hex"), version };
}
export const contactKeyActive = (ring: Keyring, tenantId: string, channel: ContactChannel, contact: CanonicalContact): ContactKey =>
  contactKey(ring, ring.activeVersion, tenantId, channel, contact);
/** Historical matching: the key under every version the keyring holds, oldest first. */
export const contactKeysAllVersions = (ring: Keyring, tenantId: string, channel: ContactChannel, contact: CanonicalContact): ContactKey[] =>
  ring.versions().map((v) => contactKey(ring, v, tenantId, channel, contact));

/**
 * CANDIDATE keys: HMAC of the CASE-FOLDED value under a separate "candidate" sub-key. They locate POTENTIAL duplicates
 * (John@x vs john@x); a match is a lead for a human or Phase 4 resolution, NEVER an identity relationship. The value
 * space is disjoint from contact keys (different purpose, so different sub-key) and the type is distinct, so a
 * candidate key can never be stored or compared as an identity key by accident.
 */
export interface CandidateKey { readonly hmac: string; readonly version: number; readonly relationship: "candidate"; readonly identityEstablished: false }
export function candidateKey(ring: Keyring, version: number, tenantId: string, channel: ContactChannel, contact: CanonicalContact): CandidateKey {
  assertTenantId(tenantId);
  assertChannel(channel);
  if (!isCanonicalContact(contact)) return reject("invalid_key_material");
  if ((channel === "email") !== (contact.kind === "email")) return reject("channel_contact_mismatch");
  const sub = deriveSubkey(ring, "candidate", version, [tenantId, channel]);
  return Object.freeze({ hmac: hmacSha256(sub, lengthPrefixed([channel, contact.kind, candidateForm(contact)])).toString("hex"), version, relationship: "candidate" as const, identityEstablished: false as const });
}
export const candidateKeysAllVersions = (ring: Keyring, tenantId: string, channel: ContactChannel, contact: CanonicalContact): CandidateKey[] =>
  ring.versions().map((v) => candidateKey(ring, v, tenantId, channel, contact));

/**
 * SUPPRESSION lookup keys, conservative by construction: for a contact it returns the strict identity key AND the
 * case-folded candidate key under every held version, so a suppression recorded for ANY case variant of an address is
 * found when sending to ANY other variant (the safe direction: we may withhold a message from a different mailbox, we
 * never message someone who opted out). Suppression matching grants nothing and establishes no identity.
 */
export function suppressionKeys(ring: Keyring, tenantId: string, channel: ContactChannel, contact: CanonicalContact): { identity: ContactKey[]; folded: CandidateKey[] } {
  return { identity: contactKeysAllVersions(ring, tenantId, channel, contact), folded: candidateKeysAllVersions(ring, tenantId, channel, contact) };
}

/**
 * Replay id: an HMAC of the provider-assigned event id inside its namespace, under the REPLAY sub-key (never the
 * contact sub-key). It carries no contact data. Rotation: the id under every held version is checked on lookup.
 */
export function replayId(ring: Keyring, version: number, tenantId: string, sourceSystem: string, sourceRef: string, providerEventId: string): ContactKey {
  assertTenantId(tenantId);
  if (!/^[A-Za-z0-9:_./-]+$/.test(providerEventId) || providerEventId.length > 200) return reject("invalid_identifier");
  if (!/^[A-Za-z0-9:_./-]*$/.test(sourceRef) || sourceRef.length > 80) return reject("invalid_source_ref");
  if (!/^[a-z_]{1,32}$/.test(sourceSystem)) return reject("unsupported_source");
  const sub = deriveSubkey(ring, "replay", version, [tenantId]);
  return { hmac: hmacSha256(sub, lengthPrefixed([sourceSystem, sourceRef, providerEventId])).toString("hex"), version };
}
export const replayIdsAllVersions = (ring: Keyring, tenantId: string, sourceSystem: string, sourceRef: string, providerEventId: string): ContactKey[] =>
  ring.versions().map((v) => replayId(ring, v, tenantId, sourceSystem, sourceRef, providerEventId));
