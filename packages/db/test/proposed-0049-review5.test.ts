import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { adminUrl, statements } from "./proposed-sql";

/** Review-5 corrections for proposed 0049. Every case runs in a transaction that is rolled back; nothing is committed. */
const up = statements("0049_lead_signal_events.sql");
const down = statements("0049_lead_signal_events.down.sql");

async function withTx<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: adminUrl() });
  await c.connect();
  try { await c.query("BEGIN"); return await fn(c); }
  finally { await c.query("ROLLBACK"); await c.end(); }
}
/** Runs setup SQL, then the whole up migration; returns the error message, or undefined if it applied. */
async function attempt(c: pg.Client, setup: string[]): Promise<string | undefined> {
  await c.query("SAVEPOINT att");
  try {
    for (const s of setup) await c.query(s);
    for (const s of up) await c.query(s);
    return undefined;
  } catch (e) { await c.query("ROLLBACK TO SAVEPOINT att"); return (e as Error).message; }
}
const MARK = "COMMENT ON ROLE wos_signal_worker IS 'created by migration 0049'";
const LOG_DDL = (extra = "") => `CREATE TABLE lead_signal_events_purge_log (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id uuid NOT NULL, event_id uuid NOT NULL, purged_by text NOT NULL, ran_as text NOT NULL, client_addr inet, backend_pid integer NOT NULL, txid bigint NOT NULL, reason text NOT NULL CHECK (reason IN ('retention_expiry', 'tenant_erasure', 'subject_erasure', 'legal_hold_release', 'owner_correction')), purged_at timestamptz NOT NULL DEFAULT clock_timestamp())${extra}`;
const nonOwnerAcl = `SELECT (SELECT count(*) FROM (SELECT (aclexplode(relacl)).grantee g FROM pg_class WHERE oid = 'lead_signal_events_purge_log'::regclass UNION ALL SELECT (aclexplode(attacl)).grantee FROM pg_attribute WHERE attrelid = 'lead_signal_events_purge_log'::regclass AND attacl IS NOT NULL) x WHERE g <> (SELECT relowner FROM pg_class WHERE oid = 'lead_signal_events_purge_log'::regclass))::int n`;

describe("proposed 0049 review 5 (rolled back, never applied)", () => {
  it("P0-1: adopts only a marked role that is also in the exact state the migration creates", async () => {
    await withTx(async (c) => {
      const cases: [string, string[], RegExp][] = [
        ["unmarked pre-existing role", ["CREATE ROLE wos_signal_worker NOLOGIN"], /not created by 0049/],
        ["forged marker + LOGIN", ["CREATE ROLE wos_signal_worker LOGIN", MARK], /elevated attribute/],
        ["forged marker + SUPERUSER", ["CREATE ROLE wos_signal_worker NOLOGIN SUPERUSER", MARK], /elevated attribute/],
        ["forged marker + CREATEDB", ["CREATE ROLE wos_signal_worker NOLOGIN CREATEDB", MARK], /elevated attribute/],
        ["forged marker + CREATEROLE", ["CREATE ROLE wos_signal_worker NOLOGIN CREATEROLE", MARK], /elevated attribute/],
        ["forged marker + REPLICATION", ["CREATE ROLE wos_signal_worker NOLOGIN REPLICATION", MARK], /elevated attribute/],
        ["forged marker + BYPASSRLS", ["CREATE ROLE wos_signal_worker NOLOGIN BYPASSRLS", MARK], /elevated attribute/],
        ["forged marker + membership in app_user", ["CREATE ROLE wos_signal_worker NOLOGIN", MARK, "GRANT app_user TO wos_signal_worker"], /member of other roles/],
        ["forged marker + membership in a built-in role", ["CREATE ROLE wos_signal_worker NOLOGIN", MARK, "GRANT pg_read_all_data TO wos_signal_worker"], /member of other roles/],
        ["forged marker + per-role setting", ["CREATE ROLE wos_signal_worker NOLOGIN", MARK, "ALTER ROLE wos_signal_worker SET search_path = public"], /per-role configuration/],
        ["marked ingest role with LOGIN", ["CREATE ROLE wos_signal_ingest LOGIN", "COMMENT ON ROLE wos_signal_ingest IS 'created by migration 0049'"], /elevated attribute/],
        ["forged marker + another role is a member of it (worker)", ["CREATE ROLE wos_signal_worker NOLOGIN", MARK, "CREATE ROLE t_member NOLOGIN IN ROLE wos_signal_worker"], /member roles that inherit its privileges/],
        ["marked ingest role that another role is a member of", ["CREATE ROLE wos_signal_ingest NOLOGIN", "COMMENT ON ROLE wos_signal_ingest IS 'created by migration 0049'", "CREATE ROLE t_member NOLOGIN IN ROLE wos_signal_ingest"], /member roles that inherit its privileges/],
        ["forged marker + member that may only SET ROLE (no inherit)", ["CREATE ROLE wos_signal_worker NOLOGIN", MARK, "CREATE ROLE t_member NOLOGIN", "GRANT wos_signal_worker TO t_member WITH INHERIT FALSE, SET TRUE"], /member roles that inherit its privileges/],
        ["marked ingest role with a membership", ["CREATE ROLE wos_signal_ingest NOLOGIN", "COMMENT ON ROLE wos_signal_ingest IS 'created by migration 0049'", "GRANT app_user TO wos_signal_ingest"], /member of other roles/],
      ];
      for (const [name, setup, re] of cases) expect(await attempt(c, setup), name).toMatch(re);
      // the roles never leaked from refused attempts
      expect((await c.query("SELECT count(*)::int n FROM pg_roles WHERE rolname LIKE 'wos_signal_%'")).rows[0].n).toBe(0);
      // an ADMIN-only membership (inherit false, set false) is what PostgreSQL 16 gives a CREATEROLE creator: tolerated
      expect(await attempt(c, ["CREATE ROLE wos_signal_worker NOLOGIN", MARK, "CREATE ROLE t_adm_only NOLOGIN", "GRANT wos_signal_worker TO t_adm_only WITH ADMIN OPTION, INHERIT FALSE, SET FALSE"])).toBeUndefined();
      for (const s of down) await c.query(s);
      // a correctly marked, clean role IS adopted (this is what a rollback-then-reapply produces)
      expect(await attempt(c, ["CREATE ROLE wos_signal_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS", MARK])).toBeUndefined();
      // and a fresh apply leaves both roles in exactly the validated state
      const st = await c.query("SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolconfig, (SELECT count(*) FROM pg_auth_members WHERE member = r.oid)::int AS memberships FROM pg_roles r WHERE rolname LIKE 'wos_signal_%' ORDER BY rolname");
      expect(st.rows).toEqual([
        { rolname: "wos_signal_ingest", rolcanlogin: false, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false, rolconfig: null, memberships: 0 },
        { rolname: "wos_signal_worker", rolcanlogin: false, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false, rolconfig: null, memberships: 0 },
      ]);
    });
  });

  it("P0-2: adopts a compatible purge log only after revoking foreign access and verifying; refuses unsafe configuration", async () => {
    await withTx(async (c) => {
      // fresh creation: final privilege state is verified too, even with hostile default privileges
      await c.query("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO app_user, PUBLIC");
      expect(await attempt(c, [])).toBeUndefined();
      expect((await c.query(nonOwnerAcl)).rows[0].n, "fresh table: only the owner holds privileges").toBe(0);
      for (const r of ["app_user", "wos_signal_ingest", "wos_signal_worker"]) for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"])
        expect((await c.query("SELECT has_table_privilege($1, 'lead_signal_events_purge_log', $2) p", [r, p])).rows[0].p, `${r} ${p}`).toBe(false);
      for (const s of down) await c.query(s);
      await c.query("ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM app_user, PUBLIC");
      await c.query("DROP TABLE lead_signal_events_purge_log");

      // compatible shape + hostile grants (table, PUBLIC, column-level, grant option) -> adopted, access removed, state verified
      const hostile = [LOG_DDL(), "GRANT SELECT, INSERT ON lead_signal_events_purge_log TO app_user", "GRANT SELECT ON lead_signal_events_purge_log TO PUBLIC",
        "GRANT UPDATE (reason) ON lead_signal_events_purge_log TO app_user", "CREATE ROLE t_grantee NOLOGIN", "GRANT SELECT ON lead_signal_events_purge_log TO t_grantee WITH GRANT OPTION"];
      expect((await c.query("SELECT 1")).rowCount).toBe(1);
      for (const s of hostile.slice(0, 1)) await c.query(s);
      for (const s of hostile.slice(1)) await c.query(s);
      expect((await c.query(nonOwnerAcl)).rows[0].n, "setup really granted access").toBeGreaterThan(0);
      expect(await attempt(c, [])).toBeUndefined();
      expect((await c.query(nonOwnerAcl)).rows[0].n, "adopted table: foreign grants revoked").toBe(0);
      expect((await c.query("SELECT has_table_privilege('app_user', 'lead_signal_events_purge_log', 'SELECT') a, has_column_privilege('app_user', 'lead_signal_events_purge_log', 'reason', 'UPDATE') b, has_table_privilege('t_grantee', 'lead_signal_events_purge_log', 'SELECT') d")).rows[0]).toEqual({ a: false, b: false, d: false });
      await c.query("SAVEPOINT s0"); // the adopted log is still append-only
      await c.query("INSERT INTO lead_signal_events_purge_log (tenant_id, event_id, purged_by, ran_as, backend_pid, txid, reason) VALUES (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 1, 1, 'owner_correction')");
      await expect(c.query("DELETE FROM lead_signal_events_purge_log")).rejects.toThrow(/append-only/);
      await c.query("ROLLBACK TO SAVEPOINT s0");
      for (const s of down) await c.query(s);
      await c.query("DROP TABLE lead_signal_events_purge_log");

      // unsafe configuration of an otherwise compatible table is REFUSED, never adopted
      const refuse: [string, string[]][] = [
        ["a policy", [LOG_DDL(), "CREATE POLICY p ON lead_signal_events_purge_log USING (true)"]],
        ["row level security on", [LOG_DDL(), "ALTER TABLE lead_signal_events_purge_log ENABLE ROW LEVEL SECURITY"]],
        ["a rewrite rule", [LOG_DDL(), "CREATE RULE r AS ON INSERT TO lead_signal_events_purge_log DO ALSO NOTHING"]],
        ["a foreign trigger", [LOG_DDL(), "CREATE FUNCTION t_f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$", "CREATE TRIGGER evil BEFORE INSERT ON lead_signal_events_purge_log FOR EACH ROW EXECUTE FUNCTION t_f()"]],
        ["a child table (inheritance)", [LOG_DDL(), "CREATE TABLE t_child () INHERITS (lead_signal_events_purge_log)"]],
      ];
      for (const [name, setup] of refuse) {
        expect(await attempt(c, setup), name).toMatch(/policies, rules, inheritance, row security or foreign triggers/);
        await c.query("DROP TABLE IF EXISTS t_child"); await c.query("DROP TABLE IF EXISTS lead_signal_events_purge_log");
        expect((await c.query("SELECT to_regclass('lead_signal_events') t")).rows[0].t, `${name}: nothing partially applied`).toBeNull();
      }
    });
  });

  it("P0-3: a supersession chain is purged as a unit and every erased event is logged; retention waits for the whole chain", async () => {
    await withTx(async (c) => {
      for (const s of up) await c.query(s);
      const [t1, t2] = [randomUUID(), randomUUID()];
      for (const t of [t1, t2]) await c.query("INSERT INTO organizations (id, name) VALUES ($1, 'Org')", [t]);
      let n = 0;
      const chain = async (tenant: string, retention = "730 days", len = 3) => {
        n++;
        const ids: string[] = [];
        for (let i = 0; i < len; i++) {
          const cols = "tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, retention_until";
          const q = i === 0
            ? `INSERT INTO lead_signal_events (${cols}) VALUES ($1, 'quote_request', now(), 'twilio_sms', 'acct', 'E${n}_${i}', 'E${n}_${i}', 'verified', 'provider_signature', now(), 'r', 's', 'sms', now() + $2::interval) RETURNING id`
            : `INSERT INTO lead_signal_events (${cols}, supersedes_event_id) VALUES ($1, '${i === 1 ? "rejection" : "unsubscribe"}', now(), 'staff', 'owner', 'E${n}_${i}', 'E${n}_${i}', 'verified', 'staff_confirmed', now(), 'r', 's', 'web', now() + $2::interval, $3) RETURNING id`;
          ids.push((await c.query(q, i === 0 ? [tenant, retention] : [tenant, retention, ids[i - 1]])).rows[0].id as string);
        }
        return ids;
      };
      const count = async (ids: string[]) => (await c.query("SELECT count(*)::int n FROM lead_signal_events WHERE id = ANY($1)", [ids])).rows[0].n as number;
      const logged = async (ids: string[]) => (await c.query("SELECT event_id, reason, txid FROM lead_signal_events_purge_log WHERE event_id = ANY($1)", [ids])).rows as { event_id: string; reason: string; txid: string }[];
      const bystander = await chain(t1), foreign = await chain(t2);

      await c.query("SET LOCAL app.signal_purge_reason = 'subject_erasure'");
      for (const [label, pick] of [["oldest", 0], ["middle", 1], ["newest", 2]] as const) {
        const ids = await chain(t1);
        await c.query("DELETE FROM lead_signal_events WHERE id = $1", [ids[pick]]);
        expect(await count(ids), `${label}: whole chain removed`).toBe(0);
        const log = await logged(ids);
        expect(new Set(log.map((x) => x.event_id)), `${label}: every erased event is logged`).toEqual(new Set(ids));
        expect(new Set(log.map((x) => x.reason))).toEqual(new Set(["subject_erasure"]));
        expect(new Set(log.map((x) => x.txid)).size, `${label}: one transaction`).toBe(1);
        await c.query("SET CONSTRAINTS ALL IMMEDIATE"); // deferred supersession checks pass: nothing dangles
        await c.query("SET CONSTRAINTS ALL DEFERRED");
      }
      expect(await count(bystander), "another chain is untouched").toBe(3);
      expect(await count(foreign), "another tenant's chain is untouched").toBe(3);

      // multi-row erasure statement covering a whole chain at once: no 'already modified' error, each event logged once
      const multi = await chain(t1);
      await c.query("DELETE FROM lead_signal_events WHERE id = ANY($1)", [multi]);
      expect(await count(multi)).toBe(0);
      expect((await logged(multi)).length).toBe(3);

      // retention: the chain waits for its NEWEST member. Older members are expired, the newest is not.
      await c.query("SET LOCAL app.signal_purge_reason = 'retention_expiry'");
      const mixed = await chain(t1, "730 days");
      await c.query("INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, retention_until) VALUES ($1, 'quote_request', now(), 'twilio_sms', 'acct', 'EXP-ONLY', 'EXP-ONLY', 'verified', 'provider_signature', now(), 'r', 's', 'sms', now() - interval '1 day')", [t1]);
      const sweepOnlyExpired = await c.query("DELETE FROM lead_signal_events WHERE tenant_id = $1 AND retention_until < now() RETURNING external_event_id", [t1]);
      expect(sweepOnlyExpired.rows.map((r) => r.external_event_id)).toEqual(["EXP-ONLY"]); // a stand-alone expired event goes
      expect(await count(mixed)).toBe(3);
      // a chain whose members are ALL expired goes in one sweep statement, each logged once, no error from the statement scanning rows its own trigger removed
      const allExpired = await chain(t1, "-1 day");
      const mixedExpired = await chain(t1, "-1 day");
      const sweep = await c.query("DELETE FROM lead_signal_events WHERE tenant_id = $1 AND retention_until < now()", [t1]);
      expect(sweep.rowCount).toBeGreaterThanOrEqual(0);
      expect(await count([...allExpired, ...mixedExpired])).toBe(0);
      expect((await logged([...allExpired, ...mixedExpired])).length).toBe(6);
      expect(await count(mixed), "the chain with an unexpired member survives the sweep").toBe(3);
      // single-event retention delete in the middle of an all-expired chain removes the chain as well
      const midExpired = await chain(t1, "-1 day");
      await c.query("DELETE FROM lead_signal_events WHERE id = $1", [midExpired[1]]);
      expect(await count(midExpired)).toBe(0);

      // tenant erasure with chains is functional and auditable
      await c.query("SET LOCAL app.signal_purge_reason = 'tenant_erasure'");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [t1]);
      const before = (await c.query("SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1", [t1])).rows[0].n as number;
      expect(before).toBeGreaterThan(0);
      await c.query("DELETE FROM organizations WHERE id = $1", [t1]);
      expect((await c.query("SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1", [t1])).rows[0].n).toBe(0);
      expect((await c.query("SELECT count(*)::int n FROM lead_signal_events_purge_log WHERE tenant_id = $1 AND reason = 'tenant_erasure'", [t1])).rows[0].n).toBe(before);
      expect(await count(foreign), "tenant erasure leaves other tenants alone").toBe(3);
      await c.query("SET CONSTRAINTS ALL IMMEDIATE"); // no dangling supersession reference anywhere
    });
  });

  it("P0-1 rollback: with member roles attached in both directions, the down script drops both roles and leaves no membership", async () => {
    await withTx(async (c) => {
      for (const s of up) await c.query(s);
      await c.query("CREATE ROLE t_login_w NOLOGIN IN ROLE wos_signal_worker");
      await c.query("CREATE ROLE t_login_i NOLOGIN IN ROLE wos_signal_ingest");
      const mem = "SELECT count(*)::int n FROM pg_auth_members m JOIN pg_roles r ON r.oid IN (m.roleid, m.member) WHERE r.rolname LIKE 'wos_signal_%'";
      expect((await c.query(mem)).rows[0].n, "setup: memberships exist").toBe(2);
      for (const s of down) await c.query(s);
      expect((await c.query("SELECT count(*)::int n FROM pg_roles WHERE rolname LIKE 'wos_signal_%'")).rows[0].n).toBe(0);
      expect((await c.query("SELECT count(*)::int n FROM pg_auth_members m WHERE NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.oid = m.roleid) OR NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.oid = m.member)")).rows[0].n, "no orphan membership rows").toBe(0);
      expect((await c.query("SELECT count(*)::int n FROM pg_roles WHERE rolname IN ('t_login_w','t_login_i')")).rows[0].n, "the member logins themselves are left alone").toBe(2);
      expect((await c.query("SELECT count(*)::int n FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname IN ('t_login_w','t_login_i')")).rows[0].n).toBe(0);
      for (const s of up) await c.query(s); // and the migration re-applies cleanly afterwards
      for (const s of down) await c.query(s);
    });
  });

  it("P0-2: column-level-only grants (named role, PUBLIC, grant option and a passed-on grant) are removed and the catalogs prove it", async () => {
    await withTx(async (c) => {
      const L = "lead_signal_events_purge_log";
      await c.query(LOG_DDL());
      await c.query("CREATE ROLE t_x NOLOGIN; CREATE ROLE t_y NOLOGIN");
      await c.query(`GRANT SELECT (reason), UPDATE (txid) ON ${L} TO app_user`);
      await c.query(`GRANT SELECT (tenant_id) ON ${L} TO PUBLIC`);
      await c.query(`GRANT UPDATE (reason) ON ${L} TO t_x WITH GRANT OPTION`);
      await c.query("SET LOCAL ROLE t_x");
      await c.query(`GRANT UPDATE (reason) ON ${L} TO t_y`); // passed on by the grant-option holder
      await c.query("RESET ROLE");
      const cols = `SELECT attname, attacl::text AS acl FROM pg_attribute WHERE attrelid = '${L}'::regclass AND attacl IS NOT NULL ORDER BY attname`;
      const before = (await c.query(cols)).rows;
      expect((await c.query(`SELECT relacl IS NULL AS no_table_acl FROM pg_class WHERE oid = '${L}'::regclass`)).rows[0].no_table_acl, "setup: NO table-level grant, column-level only").toBe(true);
      expect(before.map((r) => r.attname)).toEqual(["reason", "tenant_id", "txid"]);
      expect(before.find((r) => r.attname === "reason")!.acl).toMatch(/t_y=w\//);
      expect(await attempt(c, [])).toBeUndefined();
      const after = (await c.query(cols)).rows;
      expect(after, "catalog: no column ACL entry left for anyone but the owner").toEqual([]);
      expect((await c.query(nonOwnerAcl)).rows[0].n).toBe(0);
      for (const [role, col, priv] of [["app_user", "reason", "SELECT"], ["app_user", "txid", "UPDATE"], ["t_x", "reason", "UPDATE"], ["t_y", "reason", "UPDATE"]] as const)
        expect((await c.query("SELECT has_column_privilege($1, $2, $3, $4) p", [role, L, col, priv])).rows[0].p, `${role} ${priv}(${col})`).toBe(false);
      expect((await c.query("SELECT has_column_privilege('public', $1, 'tenant_id', 'SELECT') p", [L])).rows[0].p, "PUBLIC SELECT(tenant_id)").toBe(false);
    });
  });
});
