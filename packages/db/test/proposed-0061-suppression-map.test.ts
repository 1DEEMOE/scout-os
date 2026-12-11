import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { applyFile, expectPg, hex, urlFor, withP3Scratch } from "./p3-scratch";

/**
 * Suppression consolidation (proposed 0061 map + 0062 freeze), executed in a DISPOSABLE database with real login principals
 * (wos_owner, app_user, a superuser admin). Proves: completeness reporting, fail-closed guard, no un-suppression, tenant isolation,
 * append-only bridge, reversible freeze, and that app_user cannot forge a mapping.
 */
const LEDGER_COLS = "tenant_id, channel, scope, entry_kind, purpose_scope, contact_key, contact_key_version, source, independent_evidence, evidence_ref, idempotency_key, legacy_origin";
async function admin(db: string) { const c = new pg.Client({ connectionString: urlFor(db) }); await c.connect(); return c; }
async function applyAll(owner: pg.Client) {
  expect(await applyFile(owner, "0050_communication_ledger.sql")).toBeUndefined();
  expect(await applyFile(owner, "0060_demand_index.sql")).toBeUndefined();
  expect(await applyFile(owner, "0061_suppression_legacy_map.sql")).toBeUndefined();
}
/** Owner-side backfill of one legacy org suppression: the ledger entry plus its bridge row (what the application backfill does). */
async function backfill(owner: pg.Client, tenant: string, orgKey: string, n: number) {
  await owner.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]);
  const idem = `legacy-demand-${n}`;
  await owner.query(`INSERT INTO communication_ledger (${LEDGER_COLS}) VALUES ($1,'email','channel_only','suppress','all',$2,1,'import_legacy',false,NULL,$3,'demand_suppressions')`, [tenant, hex(String(n)), idem]);
  await owner.query("INSERT INTO suppression_legacy_map (tenant_id, legacy_store, legacy_key, ledger_idempotency_key) VALUES ($1,'demand_suppressions',$2,$3)", [tenant, orgKey, idem]);
}

describe("suppression consolidation (proposed 0061/0062) on a disposable database", () => {
  it("reports unmapped legacy rows per tenant, never across tenants, and the map is append-only and not forgeable", () => withP3Scratch(async (e) => {
    await applyAll(e.owner);
    const a = await e.login("app", e.tenantA), b = await e.login("app", e.tenantB);
    await a.query("INSERT INTO demand_suppressions (tenant_id, org_key, created_by) VALUES ($1,'acme roofing','u1'), ($1,'beta hvac','u1')", [e.tenantA]);
    await b.query("INSERT INTO demand_suppressions (tenant_id, org_key, created_by) VALUES ($1,'acme roofing','u2')", [e.tenantB]);
    expect((await a.query("SELECT * FROM suppression_legacy_unmapped() ORDER BY legacy_key")).rows).toEqual([
      { legacy_store: "demand_suppressions", legacy_key: "acme roofing" }, { legacy_store: "demand_suppressions", legacy_key: "beta hvac" }]);
    expect((await b.query("SELECT * FROM suppression_legacy_unmapped()")).rows).toEqual([{ legacy_store: "demand_suppressions", legacy_key: "acme roofing" }]);
    await backfill(e.owner, e.tenantA, "acme roofing", 1);
    expect((await a.query("SELECT legacy_key FROM suppression_legacy_unmapped()")).rows).toEqual([{ legacy_key: "beta hvac" }]);
    // B's identically named org is still unmapped: mapping is per tenant.
    expect((await b.query("SELECT legacy_key FROM suppression_legacy_unmapped()")).rows).toEqual([{ legacy_key: "acme roofing" }]);
    // Tenant isolation of the bridge itself.
    expect((await a.query("SELECT count(*)::int AS n FROM suppression_legacy_map")).rows[0].n).toBe(1);
    expect((await b.query("SELECT count(*)::int AS n FROM suppression_legacy_map")).rows[0].n).toBe(0);
    // app_user can read but never write the bridge (a forged mapping could hide an unmapped suppression).
    await expectPg(a, "INSERT INTO suppression_legacy_map (tenant_id, legacy_store, legacy_key, ledger_idempotency_key) VALUES ($1,'demand_suppressions','beta hvac','forged-key-001')", [e.tenantA], /permission denied/);
    await expectPg(e.owner, "UPDATE suppression_legacy_map SET legacy_key = 'x'", [], /append-only/);
    await expectPg(e.owner, "DELETE FROM suppression_legacy_map", [], /append-only/);
  }, { applyUp: false }));

  it("0062 fails closed for a non-administrative owner, refuses while anything is unmapped, and then only freezes writes (nothing un-suppressed)", () => withP3Scratch(async (e) => {
    await applyAll(e.owner);
    const a = await e.login("app", e.tenantA);
    await a.query("INSERT INTO demand_suppressions (tenant_id, org_key, created_by) VALUES ($1,'acme roofing','u1'), ($1,'beta hvac','u1')", [e.tenantA]);
    // wos_owner is NOSUPERUSER under FORCE RLS: it cannot see every tenant, so it must NOT be allowed to "verify" completeness vacuously.
    expect(await applyFile(e.owner, "0062_demand_suppressions_freeze.sql")).toMatch(/administrative principal/);
    const root = await admin(e.db);
    try {
      const run = async () => { await root.query("BEGIN"); try { const { statements } = await import("./proposed-sql"); for (const s of statements("0062_demand_suppressions_freeze.sql")) await root.query(s); await root.query("COMMIT"); return undefined; } catch (err) { await root.query("ROLLBACK"); return (err as Error).message; } };
      expect(await run()).toMatch(/2 demand_suppressions row\(s\) are not mapped/);
      await backfill(e.owner, e.tenantA, "acme roofing", 1);
      expect(await run()).toMatch(/1 demand_suppressions row\(s\) are not mapped/);
      // A bridge row whose ledger entry does not exist is also refused (a forged or dangling mapping).
      await e.owner.query("INSERT INTO suppression_legacy_map (tenant_id, legacy_store, legacy_key, ledger_idempotency_key) VALUES ($1,'demand_suppressions','beta hvac','dangling-key-001')", [e.tenantA]);
      expect(await run()).toMatch(/no matching suppress entry/);
    } finally { await root.end(); }
  }, { applyUp: false }));

  it("complete mapping lets 0062 freeze; every legacy row is still there and still readable; rollback restores writes; ledger carries each restriction", () => withP3Scratch(async (e) => {
    await applyAll(e.owner);
    const a = await e.login("app", e.tenantA);
    await a.query("INSERT INTO demand_suppressions (tenant_id, org_key, reason, created_by) VALUES ($1,'acme roofing','opt out','u1'), ($1,'beta hvac','complaint','u1')", [e.tenantA]);
    await backfill(e.owner, e.tenantA, "acme roofing", 1);
    await backfill(e.owner, e.tenantA, "beta hvac", 2);
    const before = (await a.query("SELECT org_key, reason FROM demand_suppressions ORDER BY org_key")).rows;
    const root = await admin(e.db);
    try {
      const { statements } = await import("./proposed-sql");
      await root.query("BEGIN");
      for (const s of statements("0062_demand_suppressions_freeze.sql")) await root.query(s);
      await root.query("COMMIT");
      expect((await a.query("SELECT org_key, reason FROM demand_suppressions ORDER BY org_key")).rows).toEqual(before);   // nothing lifted, nothing lost
      await expectPg(a, "INSERT INTO demand_suppressions (tenant_id, org_key, created_by) VALUES ($1,'gamma','u')", [e.tenantA], /permission denied/);
      expect((await a.query("SELECT legacy_key FROM suppression_legacy_unmapped()")).rows).toEqual([]);
      // The ledger now answers for both restrictions (the authority), independent of the frozen table.
      expect((await a.query("SELECT comm_effective_state($1::uuid,'email',ARRAY[$2]::text[],NULL) AS s", [e.tenantA, hex("1")])).rows[0].s).toBe("suppressed");
      expect((await a.query("SELECT comm_effective_state($1::uuid,'email',ARRAY[$2]::text[],NULL) AS s", [e.tenantA, hex("2")])).rows[0].s).toBe("suppressed");
      // Consent cannot override an applicable active suppression (ledger rule, unchanged).
      await expectPg(a, `INSERT INTO communication_ledger (tenant_id, channel, scope, entry_kind, purpose_scope, contact_key, contact_key_version, source, independent_evidence, evidence_ref, idempotency_key) VALUES ($1,'email','channel_only','consent_granted','all',$2,1,'app_form',false,NULL,'consent-over-supp-1')`, [e.tenantA, hex("1")], /independent evidence|check_violation|violates/);
      // Rollback is reversible and data-neutral.
      for (const s of statements("0062_demand_suppressions_freeze.down.sql")) await root.query(s);
      await a.query("INSERT INTO demand_suppressions (tenant_id, org_key, created_by) VALUES ($1,'gamma','u')", [e.tenantA]);
      for (const s of statements("0061_suppression_legacy_map.down.sql")) await root.query(s);
      expect((await root.query("SELECT to_regclass('public.suppression_legacy_map') AS t, to_regprocedure('public.suppression_legacy_unmapped()') AS f")).rows[0]).toEqual({ t: null, f: null });
      expect((await root.query("SELECT count(*)::int AS n FROM demand_suppressions")).rows[0].n).toBe(3);
      expect((await root.query("SELECT count(*)::int AS n FROM communication_ledger")).rows[0].n).toBe(2);   // the ledger keeps the restrictions after the bridge is dropped
    } finally { await root.end(); }
  }, { applyUp: false }));

  it("tenant erasure cascades through the append-only bridge", () => withP3Scratch(async (e) => {
    await applyAll(e.owner);
    const a = await e.login("app", e.tenantA);
    await a.query("INSERT INTO demand_suppressions (tenant_id, org_key, created_by) VALUES ($1,'acme','u')", [e.tenantA]);
    await backfill(e.owner, e.tenantA, "acme", 1);
    const root = await admin(e.db);
    try {
      await root.query("DELETE FROM communication_ledger WHERE tenant_id = $1", [e.tenantA]).catch(() => undefined);   // ledger purge needs a recorded reason; the cascade below is what is under test
      await root.query("SELECT set_config('app.comm_ledger_purge_reason','tenant_erasure',false)");
      await root.query("DELETE FROM organizations WHERE id = $1", [randomUUID()]);
      const r = await root.query("DELETE FROM organizations WHERE id = $1", [e.tenantA]).then(() => "ok", (err: Error) => err.message);
      expect(r).toBe("ok");
      expect((await root.query("SELECT count(*)::int AS n FROM suppression_legacy_map WHERE tenant_id = $1", [e.tenantA])).rows[0].n).toBe(0);
    } finally { await root.end(); }
  }, { applyUp: false }));
});

// ---- application-side backfill + resolver, end to end on a disposable database ------------------------------------------------------------------
import { Keyring } from "../../core/src/signals/verification/contact-key";
import { SecretKey } from "../../core/src/signals/verification/crypto";
import { backfillLegacySuppressions, keyringSuppressionKeys, orgWriteKey } from "../../core/src/demand/suppression-keys";
import { ledgerAuthority, resolveSuppression } from "../../core/src/demand/suppression";
import type { LedgerPort } from "../../core/src/compliance/ledger-adapter";

const ring = new Keyring({ 1: SecretKey.fromBytes(Buffer.alloc(32, 7)) }, 1);
const portFor = (c: pg.Client, tenant: string): LedgerPort => ({
  adopted: async () => true,
  state: async (channel, keys, purpose) => String((await c.query("SELECT comm_effective_state($1::uuid,$2,$3::text[],$4::text) AS s", [tenant, channel, keys, purpose ?? null])).rows[0].s) as never,
});

describe("legacy backfill carries every restriction into the ledger and the resolver enforces it", () => {
  it("is complete, idempotent, tenant-bound, never widens scope, and nothing suppressed becomes actionable", () => withP3Scratch(async (e) => {
    await applyAll(e.owner);
    expect(await applyFile(e.owner, "0062_demand_suppressions_freeze.sql")).toMatch(/administrative/);   // owner cannot freeze; admin does it after the backfill
    const a = await e.login("app", e.tenantA), b = await e.login("app", e.tenantB);
    await a.query("INSERT INTO demand_suppressions (tenant_id, org_key, reason, created_by) VALUES ($1,'acme roofing','opt out','u1'), ($1,'beta hvac',NULL,'u1')", [e.tenantA]);
    await a.query("INSERT INTO suppression_list (tenant_id, channel, value, reason, added_by) VALUES ($1,'email','owner@acme.test','opt_out','u1')", [e.tenantA]);
    await b.query("INSERT INTO demand_suppressions (tenant_id, org_key, created_by) VALUES ($1,'other co','u2')", [e.tenantB]);
    const run = (c: pg.Client) => (t: string, p: unknown[]) => c.query(t, p) as Promise<{ rows: Record<string, unknown>[] }>;
    // Owner connection with the tenant set: RLS scopes the read of the legacy stores.
    await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
    const first = await backfillLegacySuppressions(run(e.owner), ring, e.tenantA);
    expect(first).toEqual([{ store: "demand_suppressions", seen: 2, inserted: 2, alreadyMapped: 0 }, { store: "suppression_list", seen: 1, inserted: 1, alreadyMapped: 0 }]);
    const again = await backfillLegacySuppressions(run(e.owner), ring, e.tenantA);   // idempotent: concurrent or repeated runs add nothing
    expect(again.map((r) => r.inserted)).toEqual([0, 0]);
    expect((await a.query("SELECT count(*)::int AS n FROM communication_ledger")).rows[0].n).toBe(3);
    expect((await a.query("SELECT count(*)::int AS n FROM suppression_legacy_unmapped()")).rows[0].n).toBe(0);
    // Tenant B has not been backfilled: its own legacy row is still reported, and nothing of A is visible to it.
    expect((await b.query("SELECT legacy_key FROM suppression_legacy_unmapped()")).rows).toEqual([{ legacy_key: "other co" }]);
    expect((await b.query("SELECT count(*)::int AS n FROM communication_ledger")).rows[0].n).toBe(0);

    const authA = ledgerAuthority(portFor(a, e.tenantA), e.tenantA, keyringSuppressionKeys(ring));
    // Organization-level actions on the legacy-suppressed organizations are now blocked by the LEDGER alone (no legacy answer supplied).
    for (const action of ["discover_display", "match", "research", "crm_convert", "acquisition_review"] as const)
      for (const org of ["acme roofing", "beta hvac"]) expect(await resolveSuppression(authA, action, { tenantId: e.tenantA, orgKey: org })).toMatchObject({ allowed: false, reason: "ledger_suppressed" });
    // Unrelated organization stays clear; case/whitespace variants of a suppressed one do not escape.
    expect((await resolveSuppression(authA, "match", { tenantId: e.tenantA, orgKey: "gamma plumbing" })).allowed).toBe(true);
    expect((await resolveSuppression(authA, "match", { tenantId: e.tenantA, orgKey: "  ACME Roofing " })).allowed).toBe(false);
    // Scope is not widened: a plain org suppression does not block communicating with an unrelated contact at that org...
    expect((await resolveSuppression(authA, "communicate", { tenantId: e.tenantA, orgKey: "acme roofing", contact: { channel: "email", canonical: "someone@acme.test" } })).allowed).toBe(true);
    // ...but the individual email opt-out that was in suppression_list blocks that individual (any case).
    expect(await resolveSuppression(authA, "communicate", { tenantId: e.tenantA, contact: { channel: "email", canonical: "Owner@Acme.test" } })).toMatchObject({ allowed: false, reason: "ledger_suppressed" });
    // Tenant boundary: B's authority never sees A's suppression of the same organization name, and A's authority refuses B's tenant.
    const authB = ledgerAuthority(portFor(b, e.tenantB), e.tenantB, keyringSuppressionKeys(ring));
    expect((await resolveSuppression(authB, "match", { tenantId: e.tenantB, orgKey: "acme roofing" })).allowed).toBe(true);
    expect(await resolveSuppression(authA, "match", { tenantId: e.tenantB, orgKey: "acme roofing" })).toMatchObject({ allowed: false, reason: "tenant_mismatch" });
    // Keys are tenant-separated and org-namespace-separated (no cross-tenant signal, an org key is never a contact key).
    expect(orgWriteKey(ring, e.tenantA, "org", "x").hmac).not.toBe(orgWriteKey(ring, e.tenantB, "org", "x").hmac);
    expect(orgWriteKey(ring, e.tenantA, "org", "x").hmac).not.toBe(orgWriteKey(ring, e.tenantA, "orgc", "x").hmac);
    // Unavailable authority blocks (fail closed).
    const broken = ledgerAuthority({ adopted: async () => true, state: async () => { throw new Error("down"); } }, e.tenantA, keyringSuppressionKeys(ring));
    expect(await resolveSuppression(broken, "match", { tenantId: e.tenantA, orgKey: "gamma plumbing" })).toMatchObject({ allowed: false, failedClosed: true });
    // Withdrawal of an opt-out is a consent over a suppression and needs independent evidence the application cannot supply: it stays suppressed.
    const key = orgWriteKey(ring, e.tenantA, "org", "acme roofing");
    await expectPg(a, `INSERT INTO communication_ledger (tenant_id, channel, scope, entry_kind, purpose_scope, contact_key, contact_key_version, source, independent_evidence, evidence_ref, idempotency_key) VALUES ($1,'email','channel_only','consent_granted','all',$2,1,'app_form',false,NULL,'withdraw-attempt-1')`, [e.tenantA, key.hmac], /independent evidence|check_violation|violates/);
    expect((await resolveSuppression(authA, "match", { tenantId: e.tenantA, orgKey: "acme roofing" })).allowed).toBe(false);
    // Completeness proven in SQL, then the freeze is permitted (admin) and the legacy rows remain.
    const root = await admin(e.db);
    try {
      const { statements } = await import("./proposed-sql");
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantB]);
      await root.query("BEGIN"); let err: string | undefined;
      try { for (const s of statements("0062_demand_suppressions_freeze.sql")) await root.query(s); } catch (x) { err = (x as Error).message; }
      await root.query("ROLLBACK");
      expect(err).toMatch(/1 demand_suppressions row\(s\) are not mapped/);   // tenant B is not backfilled yet: the freeze correctly refuses
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantB]);
      await backfillLegacySuppressions(run(e.owner), ring, e.tenantB);
      await root.query("BEGIN");
      for (const s of statements("0062_demand_suppressions_freeze.sql")) await root.query(s);
      await root.query("COMMIT");
      expect((await root.query("SELECT count(*)::int AS n FROM demand_suppressions")).rows[0].n).toBe(3);
    } finally { await root.end(); }
  }, { applyUp: false }));
});
