import { createHash } from "node:crypto";
import { deriveSubkey, type Keyring } from "../signals/verification/contact-key";
import { hmacSha256, lengthPrefixed } from "../signals/verification/crypto";
import { lookupKeys, writeKey } from "../compliance/ledger-adapter";
import type { LedgerChannel } from "../compliance/ledger-state";

/**
 * Key derivation for the ONE suppression ledger (Convergence A+). Organization subjects live in the same ledger as contacts, in separate key
 * namespaces, derived from the SAME keyring so a ledger holds no readable identifier:
 *   org subject         HMAC( subkey(candidate, vN, [tenant, "org"]),  lp("org",  orgKey) )   -> blocks organization-level actions
 *   org+contacts scope  HMAC( subkey(candidate, vN, [tenant, "orgc"]), lp("orgc", orgKey) )   -> explicit scope: also blocks its known contacts
 * The "candidate" sub-key purpose is reused with a scope tag that no contact derivation uses (those are [tenant, channel]), so an org key can never
 * equal a contact key. Tenant and key version are inside the derivation: equal org names in two tenants give unrelated keys (no cross-tenant signal).
 * org keys are lower-cased + trimmed first, matching demand_suppressions.org_key.
 */
export type OrgNamespace = "org" | "orgc";
const canonOrg = (orgKey: string): string => orgKey.trim().toLowerCase();

export function orgKeyAt(ring: Keyring, version: number, tenantId: string, ns: OrgNamespace, orgKey: string): string {
  return hmacSha256(deriveSubkey(ring, "candidate", version, [tenantId, ns]), lengthPrefixed([ns, canonOrg(orgKey)])).toString("hex");
}
/** Every held key version, so a rotated keyring still finds historical entries. */
export const orgKeysAllVersions = (ring: Keyring, tenantId: string, ns: OrgNamespace, orgKey: string): string[] =>
  ring.versions().map((v) => orgKeyAt(ring, v, tenantId, ns, orgKey));
export const orgWriteKey = (ring: Keyring, tenantId: string, ns: OrgNamespace, orgKey: string): { hmac: string; version: number } =>
  ({ hmac: orgKeyAt(ring, ring.activeVersion, tenantId, ns, orgKey), version: ring.activeVersion });

/** The `keys` argument of ledgerAuthority, backed by a keyring. */
export function keyringSuppressionKeys(ring: Keyring) {
  return {
    orgSubjectKeys: (t: string, o: string) => orgKeysAllVersions(ring, t, "org", o),
    orgContactSubjectKeys: (t: string, o: string) => orgKeysAllVersions(ring, t, "orgc", o),
    contactKeys: (t: string, channel: LedgerChannel, c: string) => lookupKeys(ring, t, channel, c),
  };
}

// ---- legacy backfill (OWNER principal, application side: SQL cannot derive keys) -------------------------------------------------------------

/** Minimal driver-neutral query function so the same code runs on the owner pool in operations and on a pg client in tests. */
export type SqlRun = (text: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
export interface BackfillResult { store: "demand_suppressions" | "suppression_list"; seen: number; inserted: number; alreadyMapped: number }

const idem = (store: string, tenantId: string, key: string) => `legacy-${store === "demand_suppressions" ? "demand" : "list"}-${createHash("sha256").update(`${tenantId}\u0000${key}`).digest("hex").slice(0, 40)}`;
const LEDGER_INSERT = `INSERT INTO communication_ledger (tenant_id, channel, scope, entry_kind, purpose_scope, contact_key, contact_key_version, source, independent_evidence, evidence_ref, idempotency_key, legacy_origin)
  VALUES ($1,'email','channel_only','suppress','all',$2,$3,'import_legacy',false,NULL,$4,$5) ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`;
const MAP_INSERT = `INSERT INTO suppression_legacy_map (tenant_id, legacy_store, legacy_key, legacy_reason, legacy_created_by, legacy_created_at, ledger_idempotency_key)
  VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id, legacy_store, legacy_key) DO NOTHING`;

/**
 * Carries one tenant's legacy suppressions into the ledger, idempotently. The caller must have set app.tenant_id for `tenantId` (RLS) on a connection
 * that is the table owner (import_legacy rows are owner-only). Never deletes or edits a legacy row. A legacy organization suppression becomes an `org:`
 * entry (organization-level actions only); the older store had no contact scope, so nothing is widened and nothing is narrowed.
 * Order is ledger entry first, then the bridge row, in the caller's transaction, so a bridge row never exists without its ledger entry.
 */
export async function backfillLegacySuppressions(run: SqlRun, ring: Keyring, tenantId: string): Promise<BackfillResult[]> {
  const out: BackfillResult[] = [];
  const org = await run("SELECT org_key, reason, created_by, created_at FROM demand_suppressions WHERE tenant_id = $1 ORDER BY org_key", [tenantId]);
  const r1: BackfillResult = { store: "demand_suppressions", seen: org.rows.length, inserted: 0, alreadyMapped: 0 };
  for (const row of org.rows) {
    const k = String(row.org_key), key = orgWriteKey(ring, tenantId, "org", k), id = idem("demand_suppressions", tenantId, k);
    await run(LEDGER_INSERT, [tenantId, key.hmac, key.version, id, "demand_suppressions"]);
    const m = await run(MAP_INSERT + " RETURNING 1 AS ok", [tenantId, "demand_suppressions", k, row.reason ?? null, row.created_by ?? null, row.created_at ?? null, id]);
    if (m.rows.length) r1.inserted++; else r1.alreadyMapped++;
  }
  out.push(r1);
  const list = await run("SELECT value, reason, added_by, created_at FROM suppression_list WHERE tenant_id = $1 AND channel = 'email' ORDER BY value", [tenantId]);
  const r2: BackfillResult = { store: "suppression_list", seen: list.rows.length, inserted: 0, alreadyMapped: 0 };
  for (const row of list.rows) {
    const v = String(row.value), key = writeKey(ring, tenantId, "email", v), id = idem("suppression_list", tenantId, String(row.value));
    await run(LEDGER_INSERT, [tenantId, key.hmac, key.version, id, "suppression_list"]);
    const m = await run(MAP_INSERT + " RETURNING 1 AS ok", [tenantId, "suppression_list", String(row.value), row.reason ?? null, row.added_by ?? null, row.created_at ?? null, id]);
    if (m.rows.length) r2.inserted++; else r2.alreadyMapped++;
  }
  out.push(r2);
  return out;
}
