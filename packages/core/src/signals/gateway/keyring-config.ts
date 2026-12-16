import { Keyring } from "../verification/contact-key";
import { reject } from "../verification/errors";
import { SecretKey, secretBytes } from "../verification/crypto";

/**
 * Signal key configuration. FAIL CLOSED: every keyring must be present, valid, and distinct; nothing has a default, and a
 * missing value is `missing_secret`, never a weak fallback. Purpose separation is by SEPARATE master material (one env var per
 * purpose group), on top of HKDF purpose/tenant/channel derivation inside the library.
 *
 *   WOS_SIGNAL_KEYRING_CONTACT   contact + candidate (suppression/identity-candidate) keys
 *   WOS_SIGNAL_KEYRING_REPLAY    provider-event replay identifiers
 *   WOS_SIGNAL_KEYRING_ENDPOINT  provider endpoint (account/number) lookup keys
 *
 * Value (JSON): {"active": 2, "keys": {"1": "<base64, >=32 bytes>", "2": "<base64>"}}
 * Rotation: add the new version, set "active" to it (all NEW writes use it), keep old versions listed so historical lookups
 * still match. Removing a version that rows still use makes those rows unmatchable: do that only after a re-key or deliberate erasure.
 * Webhook (generic signed webhook) and relay keys are not used by any Phase 3 path and are deliberately not loaded.
 */
export interface SignalKeyrings { readonly contact: Keyring; readonly replay: Keyring; readonly endpoint: Keyring }
const NAMES = { contact: "WOS_SIGNAL_KEYRING_CONTACT", replay: "WOS_SIGNAL_KEYRING_REPLAY", endpoint: "WOS_SIGNAL_KEYRING_ENDPOINT" } as const;

function parseOne(raw: string | undefined): Keyring {
  if (raw === undefined || raw.trim() === "") return reject("missing_secret");
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return reject("malformed_secret"); }
  if (typeof j !== "object" || j === null || Array.isArray(j)) return reject("malformed_secret");
  const o = j as { active?: unknown; keys?: unknown };
  if (typeof o.active !== "number" || !Number.isInteger(o.active)) return reject("malformed_secret");
  if (typeof o.keys !== "object" || o.keys === null || Array.isArray(o.keys)) return reject("malformed_secret");
  const keys = new Map<number, SecretKey>();
  for (const [k, v] of Object.entries(o.keys as Record<string, unknown>)) {
    if (!/^[1-9][0-9]{0,2}$/.test(k)) return reject("unsupported_key_version");
    if (typeof v !== "string") return reject("malformed_secret");
    keys.set(Number(k), SecretKey.fromBase64(v));
  }
  return new Keyring(keys, o.active);
}

export const CONTACT_KEYRING_ENV = NAMES.contact;

/**
 * Only the contact keyring (communication ledger reads/writes in the web process and the worker, which need no replay/endpoint keys).
 * Same strict parsing as loadSignalKeyrings: missing => missing_secret, malformed => malformed_secret; never a default.
 */
export function loadContactKeyringFromEnv(env: Record<string, string | undefined> = process.env): Keyring {
  return parseOne(env[NAMES.contact]);
}

export function loadSignalKeyrings(env: Record<string, string | undefined> = process.env): SignalKeyrings {
  const rings = { contact: parseOne(env[NAMES.contact]), replay: parseOne(env[NAMES.replay]), endpoint: parseOne(env[NAMES.endpoint]) };
  // One master value must never serve two purposes: a leak of one keyring must not expose another's identifiers.
  const seen = new Map<string, string>();
  for (const [name, ring] of Object.entries(rings)) {
    for (const v of ring.versions()) {
      const fp = Buffer.from(secretBytes(ring.master(v))).toString("base64");
      const prev = seen.get(fp);
      if (prev !== undefined) return reject("invalid_key_material");
      seen.set(fp, name);
    }
  }
  return Object.freeze(rings);
}
