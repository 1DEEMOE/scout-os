import { randomUUID, createHash } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { effectiveState, insertWouldBeRejected, type LedgerChannel, type LedgerEntry, type LedgerKind, type LedgerScope } from "../../core/src/compliance/ledger-state";
import { statements } from "./proposed-sql";
import { beginScratchRun, labelScratchDb } from "./scratch-safety";

/**
 * Proposed 0050 (communication ledger) executed in a DISPOSABLE database cloned from wos_test and dropped at the end.
 * Principals: wos_owner (the migration/erasure owner, real login), app_user (the real restricted application role),
 * t0049_ledger_noaccess (a login with no grants). Nothing real is touched; cleanup is asserted.
 */
const urlFor = (db: string, user?: string, pw?: string) => { const b = new URL(process.env.DATABASE_URL_ADMIN ?? "postgres://postgres@127.0.0.1:5432/postgres"); b.pathname = `/${db}`; if (user) { b.username = user; b.password = pw ?? ""; } return b.toString(); };
const pwOf = (envName: string, fallback: string) => { try { return decodeURIComponent(new URL(process.env[envName] ?? "").password) || fallback; } catch { return fallback; } };
const OWNER_PW = pwOf("DATABASE_URL_OWNER", "owner_dev_pw"), APP_PW = pwOf("DATABASE_URL", "app_dev_pw");
const up = statements("0050_communication_ledger.sql"), down = statements("0050_communication_ledger.down.sql");
/** Autocommit connections: a failing statement leaves nothing behind, so no savepoint is needed. */
async function expectPg(c: pg.Client, sqlText: string, params: unknown[], pattern: RegExp) {
  const err = await c.query(sqlText, params).then(() => undefined, (e: unknown) => e as { message: string });
  expect(err, `expected the statement to fail: ${sqlText.slice(0, 90)}`).toBeDefined();
  expect(err?.message).toMatch(pattern);
}
const key = (s: string) => createHash("sha256").update(s).digest("hex");

async function applyFile(c: pg.Client, stmts: string[]): Promise<string | undefined> {
  await c.query("BEGIN");
  try { for (const s of stmts) await c.query(s); await c.query("COMMIT"); return undefined; } catch (e) { await c.query("ROLLBACK"); return (e as Error).message; }
}

type Env = { db: string; root: pg.Client; owner: pg.Client; app: (tenant?: string) => Promise<pg.Client>; noaccess: pg.Client; evidence: pg.Client; tenantA: string; tenantB: string };
async function withScratch(body: (e: Env) => Promise<void>) {
  const db = `wos_scratch_0049_${randomUUID().slice(0, 8)}`;
  const root = new pg.Client({ connectionString: urlFor("postgres") });
  await root.connect();
  const clients: pg.Client[] = [];
  try {
    await beginScratchRun(root, urlFor("postgres"), db);
    let created = false;
    for (let i = 0; i < 10 && !created; i++) {
      try { await root.query(`CREATE DATABASE ${db} OWNER wos_owner TEMPLATE wos_test`); created = true; await labelScratchDb(root, db); }
      catch (e) { if (!/being accessed by other users/.test((e as Error).message)) throw e; await new Promise((r) => setTimeout(r, 500)); }
    }
    expect(created).toBe(true);
    await root.query("DROP ROLE IF EXISTS t0049_ledger_noaccess");
    await root.query("DROP ROLE IF EXISTS t0049_ledger_evidence");
    await root.query("CREATE ROLE t0049_ledger_noaccess LOGIN PASSWORD 'pwnoaccess' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS");
    await root.query("CREATE ROLE t0049_ledger_evidence LOGIN PASSWORD 'pwevidence' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS");
    const connect = async (user: string, pw: string) => { const c = new pg.Client({ connectionString: urlFor(db, user, pw) }); await c.connect(); clients.push(c); return c; };
    const owner = await connect("wos_owner", OWNER_PW);
    const noaccess = await connect("t0049_ledger_noaccess", "pwnoaccess");
    const evidence = await connect("t0049_ledger_evidence", "pwevidence");
    const tenantA = randomUUID(), tenantB = randomUUID();
    for (const [id, n] of [[tenantA, "A"], [tenantB, "B"]]) { await root.query("SELECT 1"); const r = new pg.Client({ connectionString: urlFor(db) }); await r.connect(); await r.query("INSERT INTO organizations (id, name) VALUES ($1, $2)", [id, `ledger-${n}`]); await r.end(); }
    expect(await applyFile(owner, up)).toBeUndefined();
    // The migration grants the evidence function to the fixed bootstrap role `comm_evidence_authenticator` when it exists. Roles are cluster-wide, so
    // the test stands in with its own disposable principal and grants it exactly what the bootstrap role would receive.
    await owner.query(`GRANT EXECUTE ON FUNCTION comm_record_authenticated_evidence(uuid, text, text, text, text, text, smallint, text, text, text) TO t0049_ledger_evidence`);
    await owner.query(`GRANT EXECUTE ON FUNCTION comm_effective_state(uuid, text, text[], text) TO t0049_ledger_evidence`);
    const app = async (tenant?: string) => { const c = await connect("app_user", APP_PW); if (tenant) await c.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]); return c; };
    await body({ db, root, owner, app, noaccess, evidence, tenantA, tenantB });
  } finally {
    for (const c of clients) await c.end().catch(() => undefined);
    await root.query(`DROP DATABASE IF EXISTS ${db}`);
    const left = await root.query("SELECT 1 FROM pg_database WHERE datname = $1", [db]);
    await root.query("DROP ROLE IF EXISTS t0049_ledger_noaccess");
    await root.query("DROP ROLE IF EXISTS t0049_ledger_evidence");
    const leaked = await root.query("SELECT count(*)::int n FROM pg_roles WHERE rolname LIKE 't0049\\_ledger\\_%'");
    expect(left.rowCount, "scratch database dropped").toBe(0);
    expect(leaked.rows[0].n, "no leaked roles").toBe(0);
    await root.end();
  }
}

const COLS = "tenant_id, channel, scope, entry_kind, purpose_scope, contact_key, contact_key_version, source, independent_evidence, evidence_ref, idempotency_key";
let n = 0;
const ins = (c: pg.Client, t: string, o: Partial<{ channel: string; scope: string; kind: string; purpose: string; k: string; ver: number; source: string; indep: boolean; ref: string | null; idem: string; legacy: string | null }> = {}) => {
  const idem = o.idem ?? `idem-${++n}-${randomUUID().slice(0, 6)}`;
  return c.query(`INSERT INTO communication_ledger (${COLS}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
    [t, o.channel ?? "sms", o.scope ?? "phone_sms_voice", o.kind ?? "suppress", o.purpose ?? "all", o.k ?? key("c1"), o.ver ?? 1, o.source ?? "stop_keyword", o.indep ?? false, o.ref ?? null, idem]);
};
const state = async (c: pg.Client, t: string, channel: string, keys: string[], purpose: string | null = null) => (await c.query("SELECT comm_effective_state($1,$2,$3,$4) s", [t, channel, keys, purpose])).rows[0].s as string;
/** The only legitimate path for authenticated evidence: the SECURITY DEFINER function, as the evidence principal. */
const authEvidence = (c: pg.Client, t: string, o: { kind?: string; k?: string; ref: string; source?: string; purpose?: string; channel?: string; idem?: string }) =>
  c.query("SELECT comm_record_authenticated_evidence($1,$2,'channel_only',$3,$4,$5,1::smallint,$6,$7,$8) seq", [t, o.channel ?? "sms", o.kind ?? "consent_renewed", o.purpose ?? "all", o.k ?? key("c1"), o.source ?? "start_keyword", o.ref, o.idem ?? `ev-${o.ref}-${++n}`]);

describe("proposed 0050 communication ledger (disposable database)", () => {
  it("migration cycle: up, down, up again; the legacy tables are untouched", () => withScratch(async ({ owner, root }) => {
    const legacyBefore = (await root.query("SELECT count(*)::int n FROM pg_tables WHERE tablename IN ('suppression_list','memory_records')")).rows[0].n;
    expect(await applyFile(owner, down)).toBeUndefined();
    const gone = await owner.query("SELECT to_regclass('communication_ledger') r");
    expect(gone.rows[0].r).toBeNull();
    expect(await applyFile(owner, up)).toBeUndefined();
    expect((await owner.query("SELECT to_regclass('communication_ledger') r")).rows[0].r).not.toBeNull();
    expect((await root.query("SELECT count(*)::int n FROM pg_tables WHERE tablename IN ('suppression_list','memory_records')")).rows[0].n).toBe(legacyBefore);
  }));

  it("restricted app role: tenant-scoped insert only, column-limited, no UPDATE/DELETE/TRUNCATE, no import_legacy", () => withScratch(async ({ app, noaccess, evidence, tenantA, tenantB }) => {
    const a = await app(tenantA);
    await ins(a, tenantA);                                                               // own tenant: ok
    await expectPg(a, `INSERT INTO communication_ledger (${COLS}) VALUES ($1,'sms','channel_only','suppress','all',$2,1,'stop_keyword',false,NULL,'wrong-tenant-1')`, [tenantB, key("c1")], /row-level security/);
    const none = await app();                                                            // no tenant setting: fails closed
    await expectPg(none, `INSERT INTO communication_ledger (${COLS}) VALUES ($1,'sms','channel_only','suppress','all',$2,1,'stop_keyword',false,NULL,'no-tenant-set')`, [tenantA, key("c1")], /row-level security/);
    for (const col of ["recorded_at", "recorded_principal", "id", "seq"]) {
      await expectPg(a, `INSERT INTO communication_ledger (${COLS}, ${col}) VALUES ($1,'sms','channel_only','suppress','all',$2,1,'stop_keyword',false,NULL,'col-${col}-12', ${col === "recorded_at" ? "now()" : col === "recorded_principal" ? "'x'" : col === "id" ? "gen_random_uuid()" : "1"})`, [tenantA, key("c9")], /permission denied|cannot insert/);
    }
    await expectPg(a, "UPDATE communication_ledger SET source = 'staff'", [], /permission denied/);
    await expectPg(a, "DELETE FROM communication_ledger", [], /permission denied/);
    await expectPg(a, "TRUNCATE communication_ledger", [], /permission denied/);
    await expectPg(a, `INSERT INTO communication_ledger (${COLS}, legacy_origin) VALUES ($1,'sms','channel_only','suppress','all',$2,1,'import_legacy',false,NULL,'legacy-by-app-1','suppression_list')`, [tenantA, key("c2")], /permission denied|row-level security/);
    for (const [src, kind, indep, ref] of [["start_keyword", "consent_renewed", "true", "'SM-forged'"], ["provider_webhook", "consent_granted", "false", "NULL"], ["staff", "consent_renewed", "false", "NULL"], ["form_checkbox", "consent_granted", "true", "'FORM-forged'"]] as const) {
      await expectPg(a, `INSERT INTO communication_ledger (${COLS}) VALUES ($1,'sms','channel_only','${kind}','all',$2,1,'${src}',${indep},${ref},'forge-${src}-${kind}-1')`, [tenantA, key("c7")], /row-level security/);   // forged evidence, fabricated provider identity, manufactured renewal
    }
    await expectPg(a, "SELECT comm_record_authenticated_evidence($1,'sms','channel_only','consent_renewed','all',$2,1::smallint,'start_keyword','SMx','app-calls-evidence-1')", [tenantA, key("c8")], /permission denied/);
    await expectPg(noaccess, "SELECT comm_record_authenticated_evidence($1,'sms','channel_only','consent_renewed','all',$2,1::smallint,'start_keyword','SMy','noaccess-evidence-1')", [tenantA, key("c8")], /permission denied/);
    await expectPg(noaccess, "SELECT * FROM communication_ledger", [], /permission denied/);
    await expectPg(noaccess, "SELECT comm_effective_state($1,'sms',ARRAY['x'],NULL)", [tenantA], /permission denied/);
    // the evidence principal itself has no table privileges: it can call the function and nothing else
    await expectPg(evidence, `INSERT INTO communication_ledger (${COLS}) VALUES ($1,'sms','channel_only','consent_granted','all',$2,1,'staff',false,NULL,'ev-direct-insert-1')`, [tenantA, key("c9")], /permission denied/);
    await expectPg(evidence, "SELECT * FROM communication_ledger", [], /permission denied/);
    await expectPg(evidence, "DELETE FROM communication_ledger", [], /permission denied/);
    await expectPg(evidence, "UPDATE communication_ledger SET source = 'staff'", [], /permission denied/);
    await expectPg(evidence, "TRUNCATE communication_ledger", [], /permission denied/);
  }));

  it("provenance is stamped by the database and idempotent writes do not duplicate", () => withScratch(async ({ app, owner, tenantA }) => {
    const a = await app(tenantA);
    await ins(a, tenantA, { idem: "provider-sid-hash-1" }); await ins(a, tenantA, { idem: "provider-sid-hash-1" });
    const rows = (await a.query("SELECT recorded_principal, recorded_at, seq FROM communication_ledger")).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].recorded_principal).toBe("app_user");
    expect(Math.abs(Date.now() - new Date(rows[0].recorded_at).getTime())).toBeLessThan(60_000);
    void owner;
  }));

  it("append-only: owner cannot UPDATE; DELETE needs a purge reason and the owner; cascade needs the reason too", () => withScratch(async ({ app, owner, tenantA, tenantB, db }) => {
    const a = await app(tenantA); await ins(a, tenantA);
    await owner.query("SELECT set_config('app.tenant_id', $1, false)", [tenantA]);
    expect((await owner.query("UPDATE communication_ledger SET source = 'staff'")).rowCount).toBe(0); // no UPDATE policy: no row is ever updatable, even by the owner under FORCE RLS
    const su = new pg.Client({ connectionString: urlFor(db) }); await su.connect();                      // a superuser bypasses RLS: the trigger is the second line of defence
    await expectPg(su, "UPDATE communication_ledger SET source = 'staff'", [], /append-only/);
    await su.end();
    await expectPg(owner, "DELETE FROM communication_ledger", [], /purge reason/);
    await owner.query("SELECT set_config('app.comm_ledger_purge_reason', 'tenant_erasure', false)");
    expect((await owner.query("DELETE FROM communication_ledger")).rowCount).toBe(1);
    await owner.query("SELECT set_config('app.comm_ledger_purge_reason', '', false)");
    const b = await app(tenantB); await ins(b, tenantB);
    await owner.query("SELECT set_config('app.tenant_id', $1, false)", [tenantB]);
    await expectPg(owner, "DELETE FROM organizations WHERE id = $1", [tenantB], /purge reason|violates|row-level/);
  }));

  it("effective state rules: suppress beats consent; only independent evidence lifts; staff/legacy cannot; revoke; idempotent re-suppress", () => withScratch(async ({ app, evidence, tenantA }) => {
    const a = await app(tenantA), k = [key("p1")];
    expect(await state(a, tenantA, "sms", k)).toBe("no_record");                         // absence is not permission
    await ins(a, tenantA, { kind: "consent_granted", source: "form_checkbox", scope: "channel_only", k: k[0], purpose: "marketing" });
    expect(await state(a, tenantA, "sms", k)).toBe("consented");
    await ins(a, tenantA, { kind: "suppress", source: "stop_keyword", k: k[0] });
    expect(await state(a, tenantA, "sms", k)).toBe("suppressed");
    await expectPg(a, `INSERT INTO communication_ledger (${COLS}) VALUES ($1,'sms','channel_only','consent_granted','all',$2,1,'staff',false,NULL,'staff-over-stop-1')`, [tenantA, k[0]], /independent evidence/);
    await expectPg(a, `INSERT INTO communication_ledger (${COLS}) VALUES ($1,'sms','channel_only','consent_renewed','all',$2,1,'start_keyword',false,'SMabc','nonindep-start-1')`, [tenantA, k[0]], /row-level security|independent evidence/);
    await expectPg(a, `INSERT INTO communication_ledger (${COLS}) VALUES ($1,'sms','channel_only','consent_renewed','all',$2,1,'start_keyword',true,'SMforged','forged-indep-1')`, [tenantA, k[0]], /row-level security|independent evidence/);
    await expectPg(evidence, `SELECT comm_record_authenticated_evidence($1,'sms','channel_only','consent_renewed','all',$2,1::smallint,'staff','REF1','indep-staff-1')`, [tenantA, k[0]], /subscriber source/);
    await expectPg(evidence, `SELECT comm_record_authenticated_evidence($1,'sms','channel_only','suppress','all',$2,1::smallint,'start_keyword','REF2','indep-kind-1')`, [tenantA, k[0]], /only grant consent/);
    expect(await state(a, tenantA, "sms", k)).toBe("suppressed");
    await authEvidence(evidence, tenantA, { ref: "SM-start-1", k: k[0] });
    expect(await state(a, tenantA, "sms", k)).toBe("consented");                          // the subscriber's own START, via the evidence principal
    await ins(a, tenantA, { kind: "suppress", source: "stop_keyword", k: k[0] });
    expect(await state(a, tenantA, "sms", k)).toBe("suppressed");                         // a later STOP wins again
    await ins(a, tenantA, { kind: "consent_revoked", source: "staff", k: k[0], scope: "channel_only" });
    expect(await state(a, tenantA, "sms", k)).toBe("revoked");
    expect((await a.query("SELECT count(*)::int n FROM communication_ledger")).rows[0].n).toBe(5);   // history kept: 5 accepted entries, the 4 rejected ones left nothing
  }));

  it("scope: a phone STOP reaches sms AND voice, never email; consent does not spill across channels; all_channels reaches everything", () => withScratch(async ({ app, evidence, tenantA }) => {
    const a = await app(tenantA), k = [key("p2")];
    await ins(a, tenantA, { channel: "sms", scope: "phone_sms_voice", k: k[0] });
    expect(await state(a, tenantA, "sms", k)).toBe("suppressed");
    expect(await state(a, tenantA, "voice", k)).toBe("suppressed");
    expect(await state(a, tenantA, "email", k)).toBe("no_record");
    await authEvidence(evidence, tenantA, { ref: "SM-s1", k: k[0] });
    expect(await state(a, tenantA, "sms", k)).toBe("consented");
    expect(await state(a, tenantA, "voice", k)).toBe("suppressed");                       // voice needs its own renewed consent
    const k2 = [key("p3")];
    await ins(a, tenantA, { channel: "email", scope: "all_channels", source: "complaint", k: k2[0] });
    for (const ch of ["sms", "voice", "email"]) expect(await state(a, tenantA, ch, k2)).toBe("suppressed");
    await expectPg(a, `INSERT INTO communication_ledger (${COLS}) VALUES ($1,'email','phone_sms_voice','suppress','all',$2,1,'email_optout',false,NULL,'bad-scope-1')`, [tenantA, key("x")], /check|violates/);
  }));

  it("key rotation: a suppression under key version 1 is found by a lookup that passes every held version", () => withScratch(async ({ app, tenantA }) => {
    const a = await app(tenantA), v1 = key("rot-v1"), v2 = key("rot-v2");
    await ins(a, tenantA, { k: v1, ver: 1 });
    expect(await state(a, tenantA, "sms", [v2])).toBe("no_record");                       // only the new version: would be a bypass
    expect(await state(a, tenantA, "sms", [v2, v1])).toBe("suppressed");                  // callers MUST pass all versions (Phase 1 suppressionKeys)
  }));

  it("tenant isolation: tenant B sees none of A's rows and A's suppression does not apply to B", () => withScratch(async ({ app, tenantA, tenantB }) => {
    const a = await app(tenantA), b = await app(tenantB), k = [key("shared-contact")];
    await ins(a, tenantA, { k: k[0] });
    expect((await b.query("SELECT count(*)::int n FROM communication_ledger")).rows[0].n).toBe(0);
    expect(await state(b, tenantB, "sms", k)).toBe("no_record");
    expect(await state(b, tenantA, "sms", k)).toBe("no_record");                          // B cannot read A's state even by naming A
  }));

  it("hygiene: raw phone numbers or addresses cannot be stored in summaries or refs", () => withScratch(async ({ app, tenantA }) => {
    const a = await app(tenantA);
    const base = `INSERT INTO communication_ledger (tenant_id, channel, scope, entry_kind, purpose_scope, contact_key, contact_key_version, source, idempotency_key, `;
    for (const v of ["texted from 312-555-0100", "a@b.com asked", "call +1 312 555 0100 back"]) {
      await expectPg(a, `${base}evidence_summary) VALUES ($1,'sms','channel_only','suppress','all',$2,1,'stop_keyword','hyg-sum-001', $3)`, [tenantA, key("h"), v], /check|violates/);
    }
    for (const v of ["+13125550100", "a@b.com", "x y"]) {
      await expectPg(a, `${base}evidence_ref) VALUES ($1,'sms','channel_only','suppress','all',$2,1,'stop_keyword','hyg-ref-001', $3)`, [tenantA, key("h"), v], /check|violates/);
    }
    await a.query(`${base}evidence_ref) VALUES ($1,'sms','channel_only','suppress','all',$2,1,'stop_keyword','hyg-ok-0001', 'SM1234abcd')`, [tenantA, key("h")]);
  }));

  it("EVIDENCE INTEGRITY: replay, duplicates, purpose and channel mismatch, cross-tenant, concurrent STOP vs consent", () => withScratch(async ({ app, evidence, owner, tenantA, tenantB }) => {
    const a = await app(tenantA), b = await app(tenantB), k = [key("ev1")];
    await ins(a, tenantA, { k: k[0] });                                                   // STOP
    await authEvidence(evidence, tenantA, { ref: "SM-once", k: k[0], purpose: "marketing" });
    expect(await state(a, tenantA, "sms", k, "marketing")).toBe("consented");
    expect(await state(a, tenantA, "sms", k, "review_request")).toBe("suppressed");       // permission for one purpose is not permission for another
    expect(await state(a, tenantA, "email", k, "marketing")).toBe("no_record");           // nor for another channel
    await ins(a, tenantA, { k: k[0], idem: "stop-again-0001" });
    expect(await state(a, tenantA, "sms", k, "marketing")).toBe("suppressed");            // consent PREDATING the later suppression does not survive it
    await expectPg(evidence, "SELECT comm_record_authenticated_evidence($1,'sms','channel_only','consent_renewed','all',$2,1::smallint,'start_keyword','SM-once','another-idem-0001')", [tenantA, k[0]], /duplicate key|unique/);   // replayed provider event, new idempotency key
    const same = await authEvidence(evidence, tenantA, { ref: "SM-fresh", k: k[0], idem: "idem-same-00001" });
    const again = await authEvidence(evidence, tenantA, { ref: "SM-fresh", k: k[0], idem: "idem-same-00001" });
    expect(same.rows[0].seq).not.toBeNull(); expect(again.rows[0].seq).toBeNull();        // idempotent: duplicate evidence is a no-op
    expect((await b.query("SELECT count(*)::int n FROM communication_ledger")).rows[0].n).toBe(0);   // tenant B sees none of it
    await expectPg(b, `INSERT INTO communication_ledger (${COLS}) VALUES ($1,'sms','channel_only','suppress','all',$2,1,'stop_keyword',false,NULL,'x-tenant-0001')`, [tenantA, k[0]], /row-level security/);
    // concurrent suppression and authenticated consent: the final state always equals the deterministic seq-order result
    await owner.query("SELECT set_config('app.tenant_id', $1, false)", [tenantA]);
    for (let i = 0; i < 12; i++) {
      const kk = key(`race${i}`);
      await Promise.all([ins(a, tenantA, { k: kk, idem: `race-stop-${i}-aaaa` }), authEvidence(evidence, tenantA, { ref: `SM-race-${i}`, k: kk })]);
      const rows = (await owner.query("SELECT seq::int, entry_kind, independent_evidence, channel, scope, purpose_scope FROM communication_ledger WHERE contact_key = $1 AND tenant_id = $2 ORDER BY seq", [kk, tenantA])).rows;
      const mem: LedgerEntry[] = rows.map((r) => ({ seq: r.seq, kind: r.entry_kind, independentEvidence: r.independent_evidence, channel: r.channel, scope: r.scope, contactKey: kk, purposeScope: r.purpose_scope }));
      expect(await state(a, tenantA, "sms", [kk])).toBe(effectiveState(mem, "sms", [kk]));
    }
  }));

  it("an unauthorized purge or a rewrite by the application or evidence principals is impossible; unauthorized legacy import is rejected", () => withScratch(async ({ app, evidence, tenantA }) => {
    const a = await app(tenantA);
    await ins(a, tenantA);
    for (const q of ["DELETE FROM communication_ledger", "UPDATE communication_ledger SET source = 'staff'", "TRUNCATE communication_ledger"]) { await expectPg(a, q, [], /permission denied/); await expectPg(evidence, q, [], /permission denied/); }
    await expectPg(a, `INSERT INTO communication_ledger (${COLS}, legacy_origin) VALUES ($1,'sms','channel_only','consent_granted','all',$2,1,'import_legacy',false,NULL,'fake-import-001','memory_records:speed:consent')`, [tenantA, key("imp")], /row-level security|permission denied/);
  }));

  it("PARITY: the SQL effective-state function equals the TypeScript reference over 400 randomized histories (including rejected inserts)", () => withScratch(async ({ owner, tenantA }) => {
    let seed = 20261204; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    const keys = [key("a"), key("b")];
    await owner.query("SELECT set_config('app.tenant_id', $1, false)", [tenantA]);
    await owner.query("BEGIN");
    const mem: LedgerEntry[] = []; let seq = 0, rejected = 0;
    const PURPOSES = ["all", "all_commercial", "marketing", "review_request", "customer_requested"] as const;
    for (let i = 0; i < 400; i++) {
      const kind: LedgerKind = pick(["suppress", "suppress", "consent_granted", "consent_renewed", "consent_revoked"]);
      const channel: LedgerChannel = pick(["email", "sms", "voice"]);
      const scope: LedgerScope = channel === "email" ? pick(["channel_only", "all_channels"] as const) : pick(["channel_only", "phone_sms_voice", "all_channels"] as const);
      const consent = kind === "consent_granted" || kind === "consent_renewed";
      const indep = consent && rnd() < 0.4;
      const source = kind === "suppress" || kind === "consent_revoked" ? pick(["stop_keyword", "staff", "complaint"] as const) : indep ? pick(["start_keyword", "form_checkbox"] as const) : pick(["staff", "form_checkbox", "start_keyword"] as const);
      const k = pick(keys);
      const purposeScope = kind === "suppress" || kind === "consent_revoked" ? "all" : pick(PURPOSES);
      const cand = { channel, scope, kind, independentEvidence: indep, contactKey: k, purposeScope };
      const predictReject = insertWouldBeRejected(mem, cand);
      await owner.query("SAVEPOINT s");
      const err = await owner.query(`INSERT INTO communication_ledger (${COLS}) VALUES ($1,$2,$3,$4,$10,$5,1,$6,$7,$8,$9)`,
        [tenantA, channel, scope, kind, k, source, indep, indep ? `ref-${i}` : null, `par-${i}-xxxx`, purposeScope]).then(() => undefined, (e: Error) => e);
      if (err) { await owner.query("ROLLBACK TO SAVEPOINT s"); expect(/independent evidence/.test(err.message), `unexpected rejection: ${err.message}`).toBe(true); rejected++; expect(predictReject).toBe(true); }
      else { expect(predictReject).toBe(false); mem.push({ ...cand, seq: ++seq }); }
      if (i % 8 === 0) for (const ch of ["email", "sms", "voice"] as const) for (const set of [[keys[0]!], [keys[1]!], keys]) {
        for (const purpose of [undefined, "marketing", "review_request", "customer_requested"]) {
          const sql = (await owner.query("SELECT comm_effective_state($1,$2,$3,$4) s", [tenantA, ch, set, purpose ?? null])).rows[0].s;
          expect(sql, `step ${i} ${ch} ${purpose}`).toBe(effectiveState(mem, ch, set, purpose));
        }
      }
    }
    await owner.query("COMMIT");
    expect(rejected).toBeGreaterThan(5);
  }), 120_000);
});
