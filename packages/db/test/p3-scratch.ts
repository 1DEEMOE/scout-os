import { randomUUID } from "node:crypto";
import pg from "pg";
import { expect } from "vitest";
import { statements } from "./proposed-sql";
import { beginScratchRun, labelScratchDb } from "./scratch-safety";

/**
 * Disposable database for Phase 3 tests: a clone of wos_test with proposed 0049 (+bootstrap roles) and 0051 (+bootstrap role) applied by the real
 * owner, and REAL login principals for every role. Dropped (with the cluster-wide test roles) at the end; cleanup is asserted.
 */
export const urlFor = (db: string, user?: string, pw?: string) => {
  const b = new URL(process.env.DATABASE_URL_ADMIN ?? "postgres://postgres@127.0.0.1:5432/postgres"); b.pathname = `/${db}`;
  if (user) { b.username = user; b.password = pw ?? ""; } return b.toString();
};
const pwOf = (envName: string, fallback: string) => { try { return decodeURIComponent(new URL(process.env[envName] ?? "").password) || fallback; } catch { return fallback; } };
export const OWNER_PW = pwOf("DATABASE_URL_OWNER", "owner_dev_pw"), APP_PW = pwOf("DATABASE_URL", "app_dev_pw");

export async function expectPg(c: pg.Client, sqlText: string, params: unknown[], pattern: RegExp) {
  const err = await c.query(sqlText, params).then(() => undefined, (e: unknown) => e as { message: string; code?: string });
  expect(err, `expected the statement to fail: ${sqlText.slice(0, 100)}`).toBeDefined();
  expect(`${err?.message} ${err?.code ?? ""}`).toMatch(pattern);
}
export async function applyFile(c: pg.Client, file: string): Promise<string | undefined> {
  await c.query("BEGIN");
  let cur = ""; try { for (const s of statements(file)) { cur = s; await c.query(s); } await c.query("COMMIT"); return undefined; } catch (e) { await c.query("ROLLBACK"); return `${(e as Error).message} [in: ${cur.slice(0, 160).replace(/\s+/g, " ")}]`; }
}

export interface P3Env {
  db: string; root: pg.Client; owner: pg.Client; tenantA: string; tenantB: string;
  login: (who: "app" | "ingest" | "worker" | "recon" | "noaccess", tenant?: string) => Promise<pg.Client>;
}
const ROLES = ["wos_signal_ingest", "wos_signal_worker", "wos_signal_reconciler"];
const LOGINS = { ingest: ["t0049_p3_ingest", "wos_signal_ingest"], worker: ["t0049_p3_worker", "wos_signal_worker"], recon: ["t0049_p3_recon", "wos_signal_reconciler"], noaccess: ["t0049_p3_noaccess", null] } as const;

export async function withP3Scratch(body: (e: P3Env) => Promise<void>, opts: { applyUp?: boolean } = {}) {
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
    for (const f of ["B001_bootstrap_roles_signal_ingest.sql", "B002_bootstrap_roles_signal_reconciler.sql"]) for (const s of statements(f)) await root.query(s);
    const connect = async (user: string, pw: string) => { const c = new pg.Client({ connectionString: urlFor(db, user, pw) }); await c.connect(); clients.push(c); return c; };
    const owner = await connect("wos_owner", OWNER_PW);
    const tenantA = randomUUID(), tenantB = randomUUID();
    const admin = new pg.Client({ connectionString: urlFor(db) }); await admin.connect();
    for (const [id, n] of [[tenantA, "A"], [tenantB, "B"]]) await admin.query("INSERT INTO organizations (id, name) VALUES ($1, $2)", [id, `Org ${n}`]);
    await admin.end();
    if (opts.applyUp !== false) {
      expect(await applyFile(owner, "0049_lead_signal_events.sql")).toBeUndefined();
      expect(await applyFile(owner, "0051_signal_ingestion_foundation.sql")).toBeUndefined();
    }
    // Logins join the NOLOGIN roles only AFTER 0049 ran: the migration refuses roles that already have members.
    for (const [name, role] of Object.values(LOGINS)) {
      await root.query(`DROP ROLE IF EXISTS ${name}`);
      await root.query(`CREATE ROLE ${name} LOGIN PASSWORD 'pw${name}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS${role ? ` IN ROLE ${role}` : ""}`);
    }
    const login = async (who: "app" | "ingest" | "worker" | "recon" | "noaccess", tenant?: string) => {
      const c = who === "app" ? await connect("app_user", APP_PW) : await connect(LOGINS[who][0], `pw${LOGINS[who][0]}`);
      if (tenant) await c.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]);
      return c;
    };
    await body({ db, root, owner, tenantA, tenantB, login });
  } finally {
    for (const c of clients) await c.end().catch(() => undefined);
    // A test that failed before closing its own pools must not leak the scratch database: end remaining sessions on THIS scratch database only.
    await root.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [db]);
    await root.query(`DROP DATABASE IF EXISTS ${db}`);
    for (const [name] of Object.values(LOGINS)) await root.query(`DROP ROLE IF EXISTS ${name}`);
    for (const r of [...ROLES].reverse()) { await root.query(`DROP ROLE IF EXISTS ${r}`).catch(() => undefined); }
    const left = await root.query("SELECT 1 FROM pg_database WHERE datname = $1", [db]);
    const leaked = await root.query("SELECT count(*)::int n FROM pg_roles WHERE rolname LIKE 't0049\\_%' OR rolname LIKE 'wos_signal\\_%'");
    expect(left.rowCount, "scratch database dropped").toBe(0);
    expect(leaked.rows[0].n, "no leaked roles").toBe(0);
    await root.end();
  }
}

export const hex = (c: string) => c.repeat(64).slice(0, 64);
