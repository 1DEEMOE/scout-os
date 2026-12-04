import { beginScratchRun, labelScratchDb } from "./scratch-safety";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { statements } from "./proposed-sql";

/**
 * Purge-boundary proof for proposed 0049 under REAL, non-superuser login principals (disposable database, dropped at the end).
 * The executor is a real LOGIN (t0049_owner_login, NOSUPERUSER) that assumes wos_owner, the project's table owner (NOSUPERUSER,
 * NOBYPASSRLS), so FORCE ROW LEVEL SECURITY applies to it exactly as in production, session_user is the authenticated login and
 * current_user is the owner role. (The migration is applied by the superuser here and the two new tables are then handed to
 * wos_owner; in production the migration runs as the owner. Nothing touches a real database; wos_owner itself is not altered.)
 */
function adminUrl(db: string): string {
  const base = new URL(process.env.DATABASE_URL_ADMIN ?? "postgres://postgres@127.0.0.1:5432/postgres");
  base.pathname = `/${db}`;
  return base.toString();
}
const COLS = "tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, retention_until";

describe("proposed 0049 purge boundary (real non-superuser owner login, disposable database)", () => {
  it("restricts ordinary purges to one tenant under FORCE RLS and keeps tenant erasure a separate, reason-gated path", async () => {
    const dbName = `wos_scratch_0049_${randomUUID().slice(0, 8)}`;
    const root = new pg.Client({ connectionString: adminUrl("postgres") });
    await root.connect();
    await beginScratchRun(root, adminUrl("postgres"), dbName);
    const clients: pg.Client[] = [];
    const LOGINS = ["t0049_owner_login", "t0049_app_login"];
    try {
      let created = false;
      for (let i = 0; i < 10 && !created; i++) {
        try { await root.query(`CREATE DATABASE ${dbName} TEMPLATE wos_test`); created = true; await labelScratchDb(root, dbName); }
        catch (e) { if (!/being accessed by other users/.test((e as Error).message)) throw e; await new Promise((r) => setTimeout(r, 500)); }
      }
      expect(created).toBe(true);
      const su = new pg.Client({ connectionString: adminUrl(dbName) }); await su.connect(); clients.push(su);
      for (const s of statements("0049_lead_signal_events.sql")) await su.query(s);
      await root.query("CREATE ROLE t0049_owner_login LOGIN PASSWORD 'pw0049' NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB IN ROLE wos_owner");
      await root.query("CREATE ROLE t0049_app_login LOGIN PASSWORD 'pw0049' IN ROLE app_user");
      await su.query("ALTER TABLE lead_signal_events OWNER TO wos_owner");
      await su.query("ALTER TABLE lead_signal_events_purge_log OWNER TO wos_owner");
      const login = async (name: string, tenant: string | null) => {
        const u = new URL(adminUrl(dbName)); u.username = name; u.password = "pw0049";
        const c = new pg.Client({ connectionString: u.toString() }); await c.connect(); clients.push(c);
        if (name === "t0049_owner_login") await c.query("SET ROLE wos_owner");
        if (tenant) await c.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]);
        return c;
      };
      const [A, B] = [randomUUID(), randomUUID()];
      for (const t of [A, B]) await su.query("INSERT INTO organizations (id, name) VALUES ($1, 'Org')", [t]);
      let n = 0;
      const seed = async (tenant: string, retention = "730 days") => {
        n++; const ids: string[] = [];
        for (let i = 0; i < 3; i++) {
          const q = i === 0
            ? `INSERT INTO lead_signal_events (${COLS}) VALUES ($1, 'quote_request', now(), 'twilio_sms', 'acct', 'P${n}_${i}', 'P${n}_${i}', 'verified', 'provider_signature', now(), 'r', 's', 'sms', now() + $2::interval) RETURNING id`
            : `INSERT INTO lead_signal_events (${COLS}, supersedes_event_id) VALUES ($1, '${i === 1 ? "rejection" : "unsubscribe"}', now(), 'staff', 'owner', 'P${n}_${i}', 'P${n}_${i}', 'verified', 'staff_confirmed', now(), 'r', 's', 'web', now() + $2::interval, $3) RETURNING id`;
          ids.push((await su.query(q, i === 0 ? [tenant, retention] : [tenant, retention, ids[i - 1]])).rows[0].id as string);
        }
        return ids;
      };
      const count = async (tenant: string) => (await su.query("SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1", [tenant])).rows[0].n as number;
      const reason = (c: pg.Client, r: string) => c.query("SELECT set_config('app.signal_purge_reason', $1, false)", [r]);

      // the executor really is an ordinary login: not superuser, not BYPASSRLS, not a member of anything, owner of the tables
      const owner0 = await login("t0049_owner_login", null);
      expect((await owner0.query("SELECT session_user su, current_user cu, (SELECT rolsuper FROM pg_roles WHERE rolname = session_user) s1, (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) s2")).rows[0]).toEqual({ su: "t0049_owner_login", cu: "wos_owner", s1: false, s2: false });
      expect((await owner0.query("SELECT relforcerowsecurity f, pg_get_userbyid(relowner) o FROM pg_class WHERE relname = 'lead_signal_events'")).rows[0]).toEqual({ f: true, o: "wos_owner" });

      // 1. no tenant context: the owner sees (and can delete) nothing, even with a valid reason and no WHERE clause
      await seed(A); await seed(B);
      await reason(owner0, "subject_erasure");
      expect((await owner0.query("DELETE FROM lead_signal_events")).rowCount).toBe(0);
      expect((await su.query("SELECT count(*)::int n FROM lead_signal_events_purge_log")).rows[0].n).toBe(0);

      // 2. tenant A context: tenant B's event cannot be deleted by id; an unfiltered delete removes only tenant A
      const ownerA = await login("t0049_owner_login", A);
      await reason(ownerA, "subject_erasure");
      const bIds = (await su.query("SELECT id FROM lead_signal_events WHERE tenant_id = $1", [B])).rows.map((r) => r.id as string);
      expect((await ownerA.query("DELETE FROM lead_signal_events WHERE id = ANY($1)", [bIds])).rowCount, "cross-tenant delete by id").toBe(0);
      expect(await count(B)).toBe(3);
      const aBefore = await count(A);
      expect((await ownerA.query("DELETE FROM lead_signal_events")).rowCount).toBe(aBefore);
      expect(await count(A)).toBe(0); expect(await count(B), "tenant B untouched").toBe(3);
      const log = (await su.query("SELECT DISTINCT purged_by, ran_as, reason, tenant_id FROM lead_signal_events_purge_log")).rows;
      expect(log).toEqual([{ purged_by: "t0049_owner_login", ran_as: "wos_owner", reason: "subject_erasure", tenant_id: A }]); // the authenticated login, one tenant

      // 3. 'tenant_erasure' cannot be used for a direct delete of events (even inside the tenant)
      await seed(A); await reason(ownerA, "tenant_erasure");
      await expect(ownerA.query("DELETE FROM lead_signal_events")).rejects.toThrow(/only valid when an organization is erased/);

      // 4. chain-as-a-unit works for the non-superuser owner under RLS, and stays inside the tenant
      await reason(ownerA, "subject_erasure");
      const aIds = (await su.query("SELECT id FROM lead_signal_events WHERE tenant_id = $1 ORDER BY occurred_at, id", [A])).rows.map((r) => r.id as string);
      const mid = (await su.query("SELECT id FROM lead_signal_events WHERE tenant_id = $1 AND kind = 'rejection'", [A])).rows[0].id as string;
      expect(aIds).toContain(mid);
      expect((await ownerA.query("DELETE FROM lead_signal_events WHERE id = $1", [mid])).rowCount).toBe(1);
      expect(await count(A), "whole chain removed by the owner, under FORCE RLS").toBe(0);
      expect(await count(B)).toBe(3);

      // 5. retention and legal-hold release: per tenant, chain waits for its newest member
      await seed(A, "-1 day"); await seed(A, "730 days"); const ownerRet = await login("t0049_owner_login", A);
      for (const r of ["retention_expiry", "legal_hold_release"]) {
        await reason(ownerRet, r);
        await ownerRet.query("DELETE FROM lead_signal_events WHERE retention_until < now()");
      }
      expect(await count(A), "the unexpired chain is retained (only the expired chain went, once)").toBe(3);
      expect(await count(B)).toBe(3);
      await ownerRet.query("DELETE FROM lead_signal_events"); // reason legal_hold_release: nothing unexpired may be removed
      expect(await count(A), "legal_hold_release removes only fully expired chains").toBe(3);
      await reason(ownerRet, "subject_erasure"); await ownerRet.query("DELETE FROM lead_signal_events"); expect(await count(A)).toBe(0);

      // 6. tenant erasure is a separate path: organization delete + reason tenant_erasure + that tenant's own context
      const ownerB = await login("t0049_owner_login", B);
      await expect(ownerB.query("DELETE FROM organizations WHERE id = $1", [B])).rejects.toThrow(/requires SET LOCAL app.signal_purge_reason/);
      await reason(ownerB, "retention_expiry");
      await expect(ownerB.query("DELETE FROM organizations WHERE id = $1", [B])).rejects.toThrow(/only valid as chain expansion or while an organization is erased/);
      const ownerWrong = await login("t0049_owner_login", A); await reason(ownerWrong, "tenant_erasure");
      expect((await ownerWrong.query("DELETE FROM organizations WHERE id = $1", [B])).rowCount, "another tenant's context cannot erase tenant B").toBe(0);
      expect(await count(B)).toBe(3);
      await reason(ownerB, "tenant_erasure");
      expect((await ownerB.query("DELETE FROM organizations WHERE id = $1", [B])).rowCount).toBe(1);
      expect(await count(B)).toBe(0);
      expect((await su.query("SELECT count(*)::int n FROM lead_signal_events_purge_log WHERE tenant_id = $1 AND reason = 'tenant_erasure' AND purged_by = 't0049_owner_login'", [B])).rows[0].n, "every erased event audited under the login").toBe(3);

      // 7. application logins cannot delete at all, and cannot read the purge log
      const app = await login("t0049_app_login", A);
      await expect(app.query("DELETE FROM lead_signal_events")).rejects.toThrow(/permission denied/);
      await expect(app.query("SELECT * FROM lead_signal_events_purge_log")).rejects.toThrow(/permission denied/);

      // 8. rollback with the owner's login in place: both roles drop cleanly, no leftover privileges
      for (const s of statements("0049_lead_signal_events.down.sql")) await su.query(s);
      expect((await su.query("SELECT count(*)::int n FROM pg_roles WHERE rolname LIKE 'wos_signal_%'")).rows[0].n).toBe(0);
    } finally {
      for (const c of clients) await c.end().catch(() => undefined);
      await root.query(`DROP DATABASE IF EXISTS ${dbName}`);
      const left = await root.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
      for (const l of LOGINS) await root.query(`DROP ROLE IF EXISTS ${l}`);
      for (const role of ["wos_signal_ingest", "wos_signal_worker"]) {
        const m = await root.query("SELECT shobj_description(oid, 'pg_authid') d FROM pg_roles WHERE rolname = $1", [role]);
        if (m.rows[0]?.d === "created by migration 0049") {
          await root.query(`REVOKE EXECUTE ON FUNCTION app_current_tenant() FROM ${role}`).catch(() => undefined);
          await root.query(`DROP ROLE ${role}`);
        }
      }
      expect(left.rowCount).toBe(0);
      await root.end();
    }
  }, 120_000);
});
