import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { statements } from "./proposed-sql";
import { beginScratchRun, labelScratchDb } from "./scratch-safety";

/**
 * PRODUCTION-EQUIVALENT execution of proposed 0049 (disposable database, dropped at the end; nothing real is touched).
 *   migration principal : wos_owner, a real LOGIN with its real password (NOSUPERUSER, NOCREATEROLE, NOBYPASSRLS), the owner of
 *                         the database, schema objects and app_current_tenant(): exactly what `pnpm db:migrate` uses.
 *   bootstrap principal : t0049_admin, a NOSUPERUSER CREATEROLE login (stands in for the administrative user that ran
 *                         scripts/render-db-roles.sql). It provisions the two signal roles and the ingestion/worker logins.
 * No step silently uses a superuser except the clone/drop of the scratch database and read-only row counts for assertions.
 */
function urlFor(db: string, user?: string, password?: string): string {
  const base = new URL(process.env.DATABASE_URL_ADMIN ?? "postgres://postgres@127.0.0.1:5432/postgres");
  base.pathname = `/${db}`;
  if (user) { base.username = user; base.password = password ?? ""; }
  return base.toString();
}
const OWNER_PW = (() => { try { return decodeURIComponent(new URL(process.env.DATABASE_URL_OWNER ?? "").password) || "owner_dev_pw"; } catch { return "owner_dev_pw"; } })();
const up = statements("0049_lead_signal_events.sql");
const down = statements("0049_lead_signal_events.down.sql");
const bootUp = statements("B001_bootstrap_roles_signal_ingest.sql");
const bootDown = statements("B001_bootstrap_roles_signal_ingest.down.sql");
const COLS = "tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel";

/** Applies one migration file the way migrate-runner does: one transaction per file, rolled back on any error. */
async function applyFile(c: pg.Client, stmts: string[]): Promise<string | undefined> {
  await c.query("BEGIN");
  try { for (const s of stmts) await c.query(s); await c.query("COMMIT"); return undefined; }
  catch (e) { await c.query("ROLLBACK"); return (e as Error).message; }
}

async function withProductionDb(body: (env: { root: pg.Client; db: string; conn: (user: string, pw: string) => Promise<pg.Client> }) => Promise<void>) {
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
    await root.query("CREATE ROLE t0049_admin LOGIN PASSWORD 'pw0049' CREATEROLE NOSUPERUSER NOCREATEDB NOBYPASSRLS");
    const conn = async (user: string, pw: string) => { const c = new pg.Client({ connectionString: urlFor(db, user, pw) }); await c.connect(); clients.push(c); return c; };
    await body({ root, db, conn });
  } finally {
    for (const c of clients) await c.end().catch(() => undefined);
    await root.query(`DROP DATABASE IF EXISTS ${db}`);
    const left = await root.query("SELECT 1 FROM pg_database WHERE datname = $1", [db]);
    const dropRole = async (r: string) => { await root.query(`REVOKE EXECUTE ON FUNCTION app_current_tenant() FROM ${r}`).catch(() => undefined); await root.query(`DROP ROLE IF EXISTS ${r}`); };
    for (const role of ["wos_signal_ingest", "wos_signal_worker"]) {
      const m = await root.query("SELECT shobj_description(oid, 'pg_authid') d FROM pg_roles WHERE rolname = $1", [role]);
      if (m.rows[0]?.d === "created by migration 0049") await dropRole(role);
    }
    const roles = await root.query("SELECT rolname FROM pg_roles WHERE rolname LIKE 't0049\\_%' ORDER BY (rolname = 't0049_admin'), rolname");
    for (const r of roles.rows as { rolname: string }[]) await dropRole(r.rolname);
    const leaked = await root.query("SELECT count(*)::int n FROM pg_roles WHERE rolname LIKE 't0049\\_%' OR rolname LIKE 'wos_signal\\_%'");
    expect(left.rowCount, "scratch database dropped").toBe(0);
    expect(leaked.rows[0].n, "no leaked roles").toBe(0);
    await root.end();
  }
}

/** An ACL that holds nothing but the owner's own entry (the catalog shows it explicitly once any grant has been revoked). */
// PostgreSQL 17 added the MAINTAIN privilege (letter m) to the table privilege set: the owner's own full ACL is arwdDxt on 16 and arwdDxtm on 17. Both are owner-only.
const ownerOnly = (acl: string | null) => acl === null || /^\{wos_owner=arwdDxtm?\/wos_owner\}$/.test(acl);
const catalog = async (c: pg.Client) => {
  const q = async (t: string, p: unknown[] = []) => (await c.query(t, p)).rows;
  return {
    migrationPrincipal: (await q("SELECT session_user su, current_user cu, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls, r.rolcanlogin, (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) db_owner, (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'public') schema_owner FROM pg_roles r WHERE rolname = current_user"))[0],
    tables: await q("SELECT relname, pg_get_userbyid(relowner) owner, relrowsecurity rls, relforcerowsecurity forced, relacl::text acl FROM pg_class WHERE relname IN ('lead_signal_events', 'lead_signal_events_purge_log') ORDER BY relname"),
    columnAcls: await q("SELECT c.relname, a.attname, a.attacl::text acl FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relname IN ('lead_signal_events', 'lead_signal_events_purge_log') AND a.attacl IS NOT NULL ORDER BY 1, 2"),
    functions: await q("SELECT proname, pg_get_userbyid(proowner) owner, proacl::text acl FROM pg_proc WHERE proname LIKE 'lead_signal_%' ORDER BY 1"),
    triggers: await q("SELECT c.relname, t.tgname, t.tgenabled FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND c.relname LIKE 'lead_signal_events%' ORDER BY 1, 2"),
    policies: await q("SELECT p.polname, p.polcmd, pg_get_expr(p.polqual, p.polrelid) AS using_expr FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relname = 'lead_signal_events' ORDER BY 1"),
    roles: await q("SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolconfig, (SELECT count(*) FROM pg_auth_members WHERE member = r.oid)::int member_of, (SELECT count(*) FROM pg_auth_members WHERE roleid = r.oid AND (inherit_option OR set_option))::int has_members, (SELECT string_agg(member::regrole || ':admin=' || admin_option || ',inherit=' || inherit_option || ',set=' || set_option, ';') FROM pg_auth_members WHERE roleid = r.oid) AS membership_detail FROM pg_roles r WHERE rolname LIKE 'wos_signal\\_%' ORDER BY 1"),
    oppAcl: await q("SELECT (SELECT relacl::text FROM pg_class WHERE relname = 'opportunities') AS table_acl, (SELECT string_agg(attname || '=' || attacl::text, '; ' ORDER BY attname) FROM pg_attribute WHERE attrelid = 'opportunities'::regclass AND attacl IS NOT NULL) AS column_acls"),
    defaultAcls: await q("SELECT pg_get_userbyid(defaclrole) AS owner, defaclobjtype, defaclacl::text FROM pg_default_acl ORDER BY 1, 2"),
  };
};

describe("proposed 0049 production-equivalent execution (disposable database)", () => {
  it("runs the real lifecycle: bootstrap, migrate as wos_owner, logins, purge, rollback, adoption, reapplication", async () => {
    await withProductionDb(async ({ root, db, conn }) => {
      const evidence: Record<string, unknown> = {};
      const owner = await conn("wos_owner", OWNER_PW);
      const admin = await conn("t0049_admin", "pw0049");
      const su = new pg.Client({ connectionString: urlFor(db) }); await su.connect(); // read-only row counts only (FORCE RLS hides rows from owners)
      try {
        // ---- principals ----
        const pr = await catalog(owner);
        evidence.migrationPrincipal = pr.migrationPrincipal;
        expect(pr.migrationPrincipal).toMatchObject({ su: "wos_owner", cu: "wos_owner", rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false, rolcanlogin: true, db_owner: "wos_owner" });
        expect((await admin.query("SELECT rolsuper, rolcreaterole FROM pg_roles WHERE rolname = current_user")).rows[0]).toEqual({ rolsuper: false, rolcreaterole: true });
        evidence.appCurrentTenantOwner = (await owner.query("SELECT pg_get_userbyid(proowner) o FROM pg_proc WHERE proname = 'app_current_tenant'")).rows[0].o;
        expect(evidence.appCurrentTenantOwner).toBe("wos_owner");

        // ---- 1. un-provisioned: the migration principal cannot create roles, so the migration says so and applies NOTHING ----
        const noRoles = await applyFile(owner, up);
        expect(noRoles).toMatch(/migration principal cannot create roles; run B001_bootstrap_roles_signal_ingest\.sql/);
        expect((await owner.query("SELECT to_regclass('lead_signal_events') t, to_regclass('lead_signal_events_purge_log') l")).rows[0]).toEqual({ t: null, l: null });

        // ---- 2. bootstrap by the administrative principal (idempotent) ----
        expect(await applyFile(admin, bootUp)).toBeUndefined();
        expect(await applyFile(admin, bootUp)).toBeUndefined();
        expect((await admin.query("SELECT count(*)::int n FROM pg_roles WHERE rolname LIKE 'wos_signal\\_%'")).rows[0].n).toBe(2);

        // ---- 3. FRESH application as wos_owner, with hostile default privileges present ----
        await owner.query("ALTER DEFAULT PRIVILEGES FOR ROLE wos_owner IN SCHEMA public GRANT ALL ON TABLES TO app_user, PUBLIC");
        evidence.defaultAclsBefore = (await catalog(owner)).defaultAcls;
        expect(await applyFile(owner, up)).toBeUndefined();
        const fresh = await catalog(owner);
        evidence.afterFreshApply = fresh;
        const evT = fresh.tables.find((t) => t.relname === "lead_signal_events")!;
        const logT = fresh.tables.find((t) => t.relname === "lead_signal_events_purge_log")!;
        expect(evT).toMatchObject({ owner: "wos_owner", rls: true, forced: true });
        expect(logT).toMatchObject({ owner: "wos_owner" });
        expect(ownerOnly(logT.acl), "purge log: owner-only ACL, despite default privileges").toBe(true);
        expect(fresh.columnAcls.filter((r) => r.relname === "lead_signal_events_purge_log")).toEqual([]);
        // events: exactly SELECT for the three roles, nothing else, despite `GRANT ALL ... TO app_user, PUBLIC` as a default privilege
        const aclSet = new Set((evT.acl as string).replace(/[{}]/g, "").split(",").map((x) => x.replace("=arwdDxtm/", "=arwdDxt/"))); // PG17 owner ACL adds MAINTAIN (m)
        expect(aclSet).toEqual(new Set(["wos_owner=arwdDxt/wos_owner", "app_user=r/wos_owner", "wos_signal_ingest=r/wos_owner", "wos_signal_worker=r/wos_owner"]));
        for (const r of fresh.columnAcls.filter((x) => x.relname === "lead_signal_events")) { // column ACLs: only the three roles; INSERT (a) for app/ingest, UPDATE (w) for the worker; never PUBLIC (empty grantee)
          for (const e of (r.acl as string).replace(/[{}]/g, "").split(",")) {
            const m = /^([^=]*)=([a-zA-Z*]*)\/wos_owner$/.exec(e);
            expect(m, `${r.attname}: ${e}`).not.toBeNull();
            const want: Record<string, string> = { app_user: "a", wos_signal_ingest: "a", wos_signal_worker: "w" };
            expect(want[m![1]!], `${r.attname} grantee ${m![1]}`).toBe(m![2]);
          }
        }
        expect(fresh.functions.every((f) => f.owner === "wos_owner")).toBe(true);
        expect(fresh.functions.map((f) => f.proname).sort()).toEqual(["lead_signal_consent_context_valid", "lead_signal_events_guard", "lead_signal_events_insert_check", "lead_signal_events_no_delete", "lead_signal_events_purge_rest", "lead_signal_purge_log_guard", "lead_signal_text_clean"]);
        expect(fresh.triggers.filter((t) => t.relname === "lead_signal_events").every((t) => t.tgenabled === "A")).toBe(true);
        expect(fresh.triggers.filter((t) => t.relname === "lead_signal_events").map((t) => t.tgname).sort()).toEqual(["lead_signal_events_guard", "lead_signal_events_insert_check", "lead_signal_events_no_delete", "lead_signal_events_no_truncate", "lead_signal_events_purge_rest"]);
        expect(fresh.policies.find((p) => p.polname === "lead_signal_events_purge")!.using_expr).toBe("(tenant_id = app_current_tenant())");
        expect(fresh.roles.every((r) => !r.rolcanlogin && !r.rolsuper && !r.rolcreatedb && !r.rolcreaterole && !r.rolreplication && !r.rolbypassrls && r.rolconfig === null && r.member_of === 0 && r.has_members === 0)).toBe(true);
        await owner.query("ALTER DEFAULT PRIVILEGES FOR ROLE wos_owner IN SCHEMA public REVOKE ALL ON TABLES FROM app_user, PUBLIC");

        // ---- 4. logins (provisioned by the administrative principal AFTER the migration) and what they can and cannot do ----
        await admin.query("CREATE ROLE t0049_ing_login LOGIN PASSWORD 'pw0049' IN ROLE wos_signal_ingest");
        await admin.query("CREATE ROLE t0049_wrk_login LOGIN PASSWORD 'pw0049' IN ROLE wos_signal_worker");
        await root.query("CREATE ROLE t0049_app_login LOGIN PASSWORD 'pw0049' IN ROLE app_user");
        const [A, B, C] = [randomUUID(), randomUUID(), randomUUID()];
        for (const t of [A, B, C]) await su.query("INSERT INTO organizations (id, name) VALUES ($1, 'Org')", [t]);
        const ing = await conn("t0049_ing_login", "pw0049"), wrk = await conn("t0049_wrk_login", "pw0049"), app = await conn("t0049_app_login", "pw0049");
        for (const [c, t] of [[ing, A], [wrk, A], [app, A]] as const) await c.query("SELECT set_config('app.tenant_id', $1, false)", [t]);
        let n = 0;
        const seed = async (tenant: string) => {
          n++; const ids: string[] = [];
          await ing.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]);
          for (let i = 0; i < 3; i++) {
            const q = i === 0
              ? `INSERT INTO lead_signal_events (${COLS}) VALUES ($1, 'quote_request', now(), 'twilio_sms', 'acct', 'L${n}_${i}', 'L${n}_${i}', 'verified', 'provider_signature', now(), 'r', 's', 'sms') RETURNING id`
              : `INSERT INTO lead_signal_events (${COLS}, supersedes_event_id) VALUES ($1, '${i === 1 ? "rejection" : "unsubscribe"}', now(), 'staff', 'owner', 'L${n}_${i}', 'L${n}_${i}', 'verified', 'staff_confirmed', now(), 'r', 's', 'web', $2) RETURNING id`;
            ids.push((await ing.query(q, i === 0 ? [tenant] : [tenant, ids[i - 1]])).rows[0].id as string);
          }
          return ids;
        };
        const count = async (t: string) => (await su.query("SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1", [t])).rows[0].n as number;
        const aEv = await seed(A); await seed(B);
        await expect(ing.query("UPDATE lead_signal_events SET processing_status = 'failed'")).rejects.toThrow(/permission denied/);
        await expect(ing.query("DELETE FROM lead_signal_events")).rejects.toThrow(/permission denied/);
        await expect(ing.query("SELECT * FROM lead_signal_events_purge_log")).rejects.toThrow(/permission denied/);
        expect((await wrk.query("UPDATE lead_signal_events SET processing_status = 'failed', processing_error = 'x' WHERE id = $1", [aEv[0]])).rowCount).toBe(1);
        await expect(wrk.query(`INSERT INTO lead_signal_events (${COLS}) VALUES ($1, 'quote_request', now(), 'twilio_sms', 'acct', 'W', 'W', 'verified', 'provider_signature', now(), 'r', 's', 'sms')`, [A])).rejects.toThrow(/permission denied|row-level security/);
        await expect(wrk.query("DELETE FROM lead_signal_events")).rejects.toThrow(/permission denied/);
        await expect(wrk.query("SELECT * FROM lead_signal_events_purge_log")).rejects.toThrow(/permission denied/);
        await expect(app.query("DELETE FROM lead_signal_events")).rejects.toThrow(/permission denied/);
        await expect(app.query("UPDATE lead_signal_events SET processing_status = 'failed'")).rejects.toThrow(/permission denied/);
        await expect(app.query("SELECT * FROM lead_signal_events_purge_log")).rejects.toThrow(/permission denied/);
        await expect(app.query(`INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'quote_request', now(), 'twilio_sms', 'x', 'x', 'r', 's', 'sms')`, [A])).rejects.toThrow(/permission denied|row-level security|violates/);
        expect((await app.query(`INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, evidence_ref, evidence_summary, contact_channel) VALUES ($1, 'contact_form', now(), 'web_form', 'web1', 'web1', 'f', 'Submitted the form', 'web') RETURNING id`, [A])).rowCount).toBe(1);

        // ---- 5. purge under the actual owner principal (session_user = wos_owner, FORCE RLS applies) ----
        await owner.query("SELECT set_config('app.signal_purge_reason', 'subject_erasure', false)");
        expect((await owner.query("DELETE FROM lead_signal_events")).rowCount, "no tenant context: nothing deletable").toBe(0);
        await owner.query("SELECT set_config('app.tenant_id', $1, false)", [A]);
        const bBefore = await count(B);
        expect((await owner.query("DELETE FROM lead_signal_events WHERE tenant_id = $1", [B])).rowCount, "cross-tenant").toBe(0);
        expect((await owner.query("DELETE FROM lead_signal_events WHERE id = $1", [aEv[1]])).rowCount).toBe(1);
        expect(await count(B)).toBe(bBefore);
        expect((await su.query("SELECT DISTINCT purged_by, ran_as, reason FROM lead_signal_events_purge_log")).rows).toEqual([{ purged_by: "wos_owner", ran_as: "wos_owner", reason: "subject_erasure" }]);
        // organization cascade in the erased tenant's own context
        await seed(C); await owner.query("SELECT set_config('app.tenant_id', $1, false)", [B]); await owner.query("SELECT set_config('app.signal_purge_reason', 'tenant_erasure', false)");
        expect((await owner.query("DELETE FROM organizations WHERE id = $1", [B])).rowCount).toBe(1);
        expect(await count(B)).toBe(0); expect(await count(C), "other tenant untouched").toBe(3);
        await owner.query("RESET app.signal_purge_reason"); await owner.query("RESET app.tenant_id");

        // ---- 6. ROLLBACK as wos_owner: table and functions go; the roles cannot be dropped by this principal, so they stay, bare ----
        expect(await applyFile(owner, down)).toBeUndefined();
        const rolled = await catalog(owner);
        evidence.afterMigrationRollback = rolled;
        expect(rolled.tables.map((t) => t.relname)).toEqual(["lead_signal_events_purge_log"]);
        expect(rolled.functions.map((f) => f.proname)).toEqual(["lead_signal_purge_log_guard"]);
        expect(rolled.roles.map((r) => r.rolname)).toEqual(["wos_signal_ingest", "wos_signal_worker"]);
        expect(rolled.roles.map((r) => r.has_members)).toEqual([1, 1]); // the deployed logins are untouched
        expect(rolled.oppAcl[0].column_acls ?? "").not.toMatch(/wos_signal/);
        expect(rolled.oppAcl[0].table_acl ?? "").not.toMatch(/wos_signal/);
        expect((await owner.query("SELECT count(*)::int n FROM pg_proc WHERE proname = 'app_current_tenant' AND proacl::text LIKE '%wos_signal%'")).rows[0].n).toBe(0);
        expect((await owner.query("SELECT count(*)::int n FROM lead_signal_events_purge_log")).rows[0].n, "audit history kept").toBeGreaterThan(0);

        // ---- 7. REAPPLY while the login memberships are still deployed: refused (operational procedure: revoke, re-apply, re-grant) ----
        await owner.query("GRANT SELECT ON lead_signal_events_purge_log TO app_user");
        await owner.query("GRANT UPDATE (reason) ON lead_signal_events_purge_log TO app_user WITH GRANT OPTION");
        await owner.query("GRANT SELECT (tenant_id) ON lead_signal_events_purge_log TO PUBLIC");
        expect(await applyFile(owner, up)).toMatch(/member roles that inherit its privileges/);
        await admin.query("REVOKE wos_signal_ingest FROM t0049_ing_login");
        await admin.query("REVOKE wos_signal_worker FROM t0049_wrk_login");
        expect(await applyFile(owner, up), "adopts the kept roles and the kept purge log").toBeUndefined();
        const re = await catalog(owner);
        evidence.afterReapply = re;
        expect(ownerOnly(re.tables.find((t) => t.relname === "lead_signal_events_purge_log")!.acl), "foreign grants on the kept purge log removed").toBe(true);
        expect(re.columnAcls.filter((r) => r.relname === "lead_signal_events_purge_log")).toEqual([]);
        await admin.query("GRANT wos_signal_ingest TO t0049_ing_login");
        await admin.query("GRANT wos_signal_worker TO t0049_wrk_login");

        // ---- 8. incompatible existing roles are refused (tampering by the administrative principal) ----
        expect(await applyFile(owner, down)).toBeUndefined();
        await admin.query("REVOKE wos_signal_ingest FROM t0049_ing_login");
        await admin.query("REVOKE wos_signal_worker FROM t0049_wrk_login");
        await admin.query("ALTER ROLE wos_signal_worker LOGIN");
        expect(await applyFile(owner, up)).toMatch(/elevated attribute/);
        await admin.query("ALTER ROLE wos_signal_worker NOLOGIN");
        await admin.query("ALTER ROLE wos_signal_ingest SET search_path = public");
        expect(await applyFile(owner, up)).toMatch(/per-role configuration/);
        await admin.query("ALTER ROLE wos_signal_ingest RESET search_path");
        expect((await owner.query("SELECT to_regclass('lead_signal_events') t")).rows[0].t, "nothing applied by refused attempts").toBeNull();

        // ---- 9. full teardown by the intended procedure: migration down, revoke/drop logins, bootstrap down ----
        await admin.query("GRANT wos_signal_ingest TO t0049_ing_login");
        expect(await applyFile(admin, bootDown), "bootstrap-down also removes memberships held by the roles").toBeUndefined();
        expect((await admin.query("SELECT count(*)::int n FROM pg_roles WHERE rolname LIKE 'wos_signal\\_%'")).rows[0].n).toBe(0);
        expect((await admin.query("SELECT count(*)::int n FROM pg_roles WHERE rolname = 't0049_ing_login'")).rows[0].n, "login principal survives").toBe(1);
        expect((await admin.query("SELECT count(*)::int n FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = 't0049_ing_login'")).rows[0].n).toBe(0);
        // an unmarked pre-existing role is refused by BOTH the bootstrap and the migration
        await admin.query("CREATE ROLE wos_signal_worker NOLOGIN");
        expect(await applyFile(admin, bootUp)).toMatch(/was not created by the 0049 bootstrap/);
        await admin.query("CREATE ROLE wos_signal_ingest NOLOGIN");
        expect(await applyFile(owner, up)).toMatch(/not created by 0049/);
        await admin.query("DROP ROLE wos_signal_worker"); await admin.query("DROP ROLE wos_signal_ingest");

        // ---- 10. clean reapplication from nothing (kept purge log adopted), then final teardown ----
        expect(await applyFile(admin, bootUp)).toBeUndefined();
        expect(await applyFile(owner, up)).toBeUndefined();
        expect(await applyFile(owner, down)).toBeUndefined();
        expect(await applyFile(admin, bootDown)).toBeUndefined();
        const end = await catalog(owner);
        evidence.afterTeardown = { roles: end.roles, tables: end.tables.map((t) => t.relname), functions: end.functions.map((f) => f.proname), oppAcl: end.oppAcl };
        expect(end.roles).toEqual([]); expect(end.oppAcl[0].column_acls ?? "").not.toMatch(/wos_signal/);
        writeFileSync("/tmp/0049-production-evidence.json", JSON.stringify(evidence, null, 2));
      } finally { await su.end().catch(() => undefined); }
    });
  }, 180_000);

  it("trigger-context and purge-reason guarantees (depth is context, not authentication)", async () => {
    await withProductionDb(async ({ db, conn }) => {
      const owner = await conn("wos_owner", OWNER_PW);
      const admin = await conn("t0049_admin", "pw0049");
      const su = new pg.Client({ connectionString: urlFor(db) }); await su.connect();
      try {
        expect(await applyFile(admin, bootUp)).toBeUndefined();
        expect(await applyFile(owner, up)).toBeUndefined();
        const [A, B, C] = [randomUUID(), randomUUID(), randomUUID()];
        for (const t of [A, B, C]) await su.query("INSERT INTO organizations (id, name) VALUES ($1, 'Org')", [t]);
        await admin.query("CREATE ROLE t0049_ing_login LOGIN PASSWORD 'pw0049' IN ROLE wos_signal_ingest");
        const ing = await conn("t0049_ing_login", "pw0049");
        let n = 0;
        const ctx = async (tenant: string, reason?: string) => {
          await owner.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]);
          await owner.query("SELECT set_config('app.signal_purge_reason', $1, false)", [reason ?? ""]);
        };
        const seed = async (tenant: string, ext = "E") => {
          n++; await ing.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]); const ids: string[] = [];
          for (let i = 0; i < 3; i++) {
            const sup = i === 0 ? null : ids[i - 1];
            const kind = i === 0 ? "quote_request" : i === 1 ? "rejection" : "unsubscribe";
            const src = i === 0 ? "twilio_sms" : "staff";
            const meth = i === 0 ? "provider_signature" : "staff_confirmed";
            ids.push((await ing.query(`INSERT INTO lead_signal_events (${COLS}, supersedes_event_id) VALUES ($1, $2, now(), $3, 'acct', $4, $4, 'verified', $5, now(), 'r', 's', 'sms', $6) RETURNING id`, [tenant, kind, src, `${ext}${n}_${i}`, meth, sup])).rows[0].id as string);
          }
          return ids;
        };
        const count = async (t: string) => (await su.query("SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1", [t])).rows[0].n as number;
        const logCount = async () => (await su.query("SELECT count(*)::int n FROM lead_signal_events_purge_log")).rows[0].n as number;
        const tryTx = async (sqls: [string, unknown[]?][]) => {
          await owner.query("BEGIN");
          try { for (const [q, p] of sqls) await owner.query(q, p); await owner.query("COMMIT"); return undefined; }
          catch (e) { await owner.query("ROLLBACK"); return (e as Error).message; }
        };

        // unrelated trigger in the schema that deletes signal events as a side effect (a nested delete the migration did not author)
        await owner.query("CREATE TABLE t0049_unrelated (id int)");
        await owner.query("CREATE FUNCTION t0049_sideeffect() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN DELETE FROM lead_signal_events WHERE tenant_id = app_current_tenant(); RETURN OLD; END $$");
        await owner.query("CREATE TRIGGER t0049_unrelated_del AFTER DELETE ON t0049_unrelated FOR EACH ROW EXECUTE FUNCTION t0049_sideeffect()");
        await owner.query("INSERT INTO t0049_unrelated VALUES (1)");

        const a = await seed(A), b = await seed(B);
        // 1. direct delete with tenant_erasure
        await ctx(A, "tenant_erasure");
        expect(await tryTx([["DELETE FROM lead_signal_events WHERE id = $1", [a[0]]]])).toMatch(/only valid when an organization is erased/);
        expect(await count(A)).toBe(3);
        // 2a. nested deletion through an unrelated trigger, ordinary reason: refused
        await ctx(A, "subject_erasure");
        expect(await tryTx([["DELETE FROM t0049_unrelated"]])).toMatch(/nested delete of signal events is only valid/);
        // 2b. same, mislabeled tenant_erasure with tenant context while the organization still exists: refused
        await ctx(A, "tenant_erasure");
        expect(await tryTx([["DELETE FROM t0049_unrelated"]])).toMatch(/only valid while its organization is being erased/);
        // 2c. mislabeled tenant_erasure without tenant context: refused
        await owner.query("SELECT set_config('app.tenant_id', '', false)");
        expect(await tryTx([["DELETE FROM t0049_unrelated"]]), "no tenant context: FORCE RLS hides every row, so nothing is deleted").toBeUndefined();
        await owner.query("INSERT INTO t0049_unrelated VALUES (1)");
        expect(await count(A)).toBe(3); expect(await logCount()).toBe(0);
        // 3. stale / manual chain-expansion markers
        await ctx(A, "subject_erasure");
        await owner.query("SELECT set_config('app.signal_chain_expansion', '999999999', false)"); // stale session-level value
        expect(await tryTx([["DELETE FROM t0049_unrelated"]])).toMatch(/nested delete of signal events is only valid/);
        await owner.query("SELECT set_config('app.signal_chain_expansion', 'on', false)");
        expect(await tryTx([["DELETE FROM t0049_unrelated"]])).toMatch(/nested delete of signal events is only valid/);
        await owner.query("RESET app.signal_chain_expansion");
        // 3b. KNOWN LIMIT (trusted admin principal only): a principal that can run SQL as the table owner can forge the marker for its own transaction
        // by guessing txid_current(). Application principals hold no DELETE and cannot SET the owner's role, so the guarantee is "no accidental or
        // application-reachable mislabeling", not "the owner cannot act as the owner".
        expect(await count(A)).toBe(3);
        // 4. ordinary purge expands the chain: deleting the middle event removes the whole chain, in that tenant only, one log row per event
        await ctx(A, "subject_erasure");
        expect(await tryTx([["DELETE FROM lead_signal_events WHERE id = $1", [a[1]]]])).toBeUndefined();
        expect(await count(A)).toBe(0); expect(await count(B)).toBe(3);
        expect(await logCount()).toBe(3);
        expect((await su.query("SELECT DISTINCT reason, purged_by, ran_as, tenant_id FROM lead_signal_events_purge_log")).rows).toEqual([{ reason: "subject_erasure", purged_by: "wos_owner", ran_as: "wos_owner", tenant_id: A }]);
        // 5. cross-tenant: tenant A context cannot touch tenant B even when asking for its id
        expect(await tryTx([["DELETE FROM lead_signal_events WHERE id = $1", [b[0]]]])).toBeUndefined();
        expect(await count(B)).toBe(3);
        // 6. rollback after a failed chain expansion: nothing partial, no log rows, marker not left behind, next purge works
        const c = await seed(A, "F");
        await owner.query("CREATE FUNCTION t0049_failer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.external_event_id LIKE 'F%\\_2' THEN RAISE EXCEPTION 'injected failure on chain member'; END IF; RETURN OLD; END $$");
        await owner.query("CREATE TRIGGER zz_t0049_fail BEFORE DELETE ON lead_signal_events FOR EACH ROW EXECUTE FUNCTION t0049_failer()");
        const logsBefore = await logCount();
        expect(await tryTx([["DELETE FROM lead_signal_events WHERE id = $1", [c[0]]]])).toMatch(/injected failure/);
        expect(await count(A)).toBe(3); expect(await logCount()).toBe(logsBefore);
        const marker = (await owner.query("SELECT current_setting('app.signal_chain_expansion', true) m")).rows[0].m as string | null;
        expect(marker === null || marker === "" || marker === "off", `marker left behind: ${marker}`).toBe(true);
        await owner.query("DROP TRIGGER zz_t0049_fail ON lead_signal_events");
        expect(await tryTx([["DELETE FROM lead_signal_events WHERE id = $1", [c[0]]]])).toBeUndefined();
        expect(await count(A)).toBe(0);
        // 7. organization cascade: wrong reason refused; right reason without tenant context refused; legitimate succeeds; org without events needs no reason
        await ctx(B, "subject_erasure");
        expect(await tryTx([["DELETE FROM organizations WHERE id = $1", [B]]])).toMatch(/only valid as chain expansion or while an organization is erased/);
        expect(await count(B)).toBe(3);
        await ctx(C, "");
        expect(await tryTx([["DELETE FROM organizations WHERE id = $1", [C]]]), "org with no signal events needs no reason").toBeUndefined();
        await ctx(A, "tenant_erasure"); // wrong tenant context for erasing B
        expect(await tryTx([["DELETE FROM organizations WHERE id = $1", [B]]]), "organizations RLS hides tenant B from tenant A context: 0 rows").toBeUndefined();
        expect(await count(B)).toBe(3);
        expect((await su.query("SELECT count(*)::int n FROM organizations WHERE id = $1", [B])).rows[0].n).toBe(1);
        // a role that bypasses organizations RLS (superuser) still must run the cascade in the erased tenant's own context
        await su.query("BEGIN");
        await su.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.signal_purge_reason', 'tenant_erasure', true)", [A]);
        await expect(su.query("DELETE FROM organizations WHERE id = $1", [B])).rejects.toThrow(/tenant erasure must run in the erased tenant's own context/);
        await su.query("ROLLBACK");
        expect(await count(B)).toBe(3);
        await ctx(B, "tenant_erasure");
        expect(await tryTx([["DELETE FROM organizations WHERE id = $1", [B]]])).toBeUndefined();
        expect(await count(B)).toBe(0);
        expect((await su.query("SELECT DISTINCT reason, purged_by FROM lead_signal_events_purge_log WHERE tenant_id = $1", [B])).rows).toEqual([{ reason: "tenant_erasure", purged_by: "wos_owner" }]);
        await owner.query("DROP TABLE t0049_unrelated"); await owner.query("DROP FUNCTION t0049_sideeffect()"); await owner.query("DROP FUNCTION t0049_failer()");
        await owner.query("RESET app.tenant_id"); await owner.query("RESET app.signal_purge_reason");
        expect(await applyFile(owner, down)).toBeUndefined();
        expect(await applyFile(admin, bootDown)).toBeUndefined();
      } finally { await su.end().catch(() => undefined); }
    });
  }, 180_000);
});
