import { describe, expect, it } from "vitest";
import { withP3Scratch, applyFile, expectPg } from "./p3-scratch";

/**
 * Convergence A+ database security review: every table WITHOUT row-level security is on an explicit allowlist with its expected
 * privileges, tested with REAL login roles. A new un-RLS'd table, or a privilege widening, fails here.
 * Allowlist rationale per table: docs/apex/94-rls-exemption-review.md.
 */
const PRIVS = ["SELECT", "INSERT", "UPDATE", "DELETE"] as const;
// app_user privileges expected on each non-RLS table (everything else: none)
const EXPECT: Record<string, string> = {
  users: "SELECT,INSERT,UPDATE,DELETE", auth_sessions: "SELECT,INSERT,UPDATE,DELETE", auth_accounts: "SELECT,INSERT,UPDATE,DELETE",
  auth_verifications: "SELECT,INSERT,UPDATE,DELETE", rate_limits: "SELECT,INSERT,UPDATE,DELETE",
  webhook_events: "SELECT,INSERT,DELETE",
  platform_mail_suppressions: "", platform_mail_soft_bounces: "", lead_signal_events_purge_log: "", schema_migrations: "",
};

describe("tables without RLS: allowlist, privileges and controlled access (real login roles)", () => {
  it("the set of non-RLS tables is exactly the reviewed allowlist, with the reviewed app_user privileges", async () => {
    await withP3Scratch(async (e) => {
      expect(await applyFile(e.owner, "0025_platform_mail_suppressions.sql")).toBeUndefined();
      const noRls = (await e.owner.query(`SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p') AND NOT relrowsecurity ORDER BY 1`)).rows.map((r) => r.relname as string);
      expect(noRls).toEqual(Object.keys(EXPECT).sort());
      // Migration 0063 (auth least privilege) takes the authentication tables away from app_user on a cluster that has the wos_auth role.
      // Where it is present the stricter expectation applies; where it is absent the accepted-migration expectation applies.
      const hardened = ((await e.owner.query(`SELECT 1 FROM pg_roles WHERE rolname = 'wos_auth'`)).rowCount ?? 0) > 0;
      const AUTH_TABLES = new Set(["users", "auth_sessions", "auth_accounts", "auth_verifications", "rate_limits"]);
      for (const t of noRls) {
        const got: string[] = [];
        for (const p of PRIVS) if ((await e.owner.query(`SELECT has_table_privilege('app_user', $1, $2) AS h`, [`public.${t}`, p])).rows[0].h) got.push(p);
        expect(got.join(","), `app_user privileges on ${t}`).toBe(hardened && AUTH_TABLES.has(t) ? "" : EXPECT[t]);
      }
    });
  });

  it("platform mail suppression: the application role has no table access, only the three fixed functions", async () => {
    await withP3Scratch(async (e) => {
      expect(await applyFile(e.owner, "0025_platform_mail_suppressions.sql")).toBeUndefined();
      const app = await e.login("app");
      for (const t of ["platform_mail_suppressions", "platform_mail_soft_bounces"]) {
        await expectPg(app, `SELECT * FROM ${t}`, [], /permission denied/);
        await expectPg(app, `INSERT INTO ${t} (address) VALUES ('x@y.test')`, [], /permission denied/);
        await expectPg(app, `UPDATE ${t} SET address = address`, [], /permission denied/);
        await expectPg(app, `DELETE FROM ${t}`, [], /permission denied/);
      }
      expect((await app.query(`SELECT platform_mail_is_suppressed('Bounced@Example.test') AS s`)).rows[0].s).toBe(false);
      await app.query(`SELECT platform_mail_suppress('  Bounced@Example.test ', 'bounce')`);
      await app.query(`SELECT platform_mail_suppress('bounced@example.test', 'complaint')`); // idempotent: first reason wins, no error
      expect((await app.query(`SELECT platform_mail_is_suppressed('BOUNCED@example.test') AS s`)).rows[0].s).toBe(true);
      expect((await app.query(`SELECT platform_mail_is_suppressed('other@example.test') AS s`)).rows[0].s).toBe(false);
      expect((await e.owner.query(`SELECT reason FROM platform_mail_suppressions`)).rows).toEqual([{ reason: "bounce" }]);
      await expectPg(app, `SELECT platform_mail_suppress('x@y.test', 'not-a-reason')`, [], /check constraint|violates/);
      await expectPg(app, `SELECT platform_mail_suppress('no-at-sign', 'bounce')`, [], /check constraint|violates/);
      expect((await app.query(`SELECT platform_mail_soft_bounce('Soft@Example.test') AS c`)).rows[0].c).toBe(1);
      expect((await app.query(`SELECT platform_mail_soft_bounce('soft@example.test') AS c`)).rows[0].c).toBe(2);
      // the functions are hardened: definer-owned by the non-superuser migration principal, search_path pinned
      const f = (await e.owner.query(`SELECT p.proname, p.prosecdef, pg_get_userbyid(p.proowner) AS owner, p.proconfig::text AS cfg, r.rolsuper FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner WHERE p.proname LIKE 'platform_mail\\_%' ORDER BY 1`)).rows;
      expect(f).toHaveLength(3);
      for (const r of f) { expect(r.prosecdef).toBe(true); expect(r.owner).toBe("wos_owner"); expect(r.rolsuper).toBe(false); expect(r.cfg).toMatch(/search_path=pg_catalog, public, pg_temp/); }
    });
  });

  it("other principals (signal roles, a login with no grants) cannot call the platform mail functions", async () => {
    await withP3Scratch(async (e) => {
      expect(await applyFile(e.owner, "0025_platform_mail_suppressions.sql")).toBeUndefined();
      for (const who of ["ingest", "worker", "recon", "noaccess"] as const) {
        const c = await e.login(who);
        await expectPg(c, `SELECT platform_mail_is_suppressed('a@b.test')`, [], /permission denied/);
        await expectPg(c, `SELECT * FROM platform_mail_suppressions`, [], /permission denied/);
      }
    });
  });

  it("rollback of 0025 removes the functions and tables", async () => {
    await withP3Scratch(async (e) => {
      expect(await applyFile(e.owner, "0025_platform_mail_suppressions.sql")).toBeUndefined();
      const have = `SELECT (SELECT count(*) FROM pg_proc WHERE proname LIKE 'platform_mail\\_%')::int AS f, (SELECT count(*) FROM pg_tables WHERE tablename LIKE 'platform_mail\\_%')::int AS t`;
      expect((await e.owner.query(have)).rows[0]).toEqual({ f: 3, t: 2 }); // non-vacuous: they exist before the rollback
      expect(await applyFile(e.owner, "0025_platform_mail_suppressions.down.sql")).toBeUndefined();
      const left = await e.owner.query(`SELECT (SELECT count(*) FROM pg_proc WHERE proname LIKE 'platform_mail\\_%')::int AS f, (SELECT count(*) FROM pg_tables WHERE tablename LIKE 'platform_mail\\_%')::int AS t`);
      expect(left.rows[0]).toEqual({ f: 0, t: 0 });
    });
  });

  it("lead_signal_events_purge_log: owner-only, append-only evidence; no application or signal principal can read or write it", async () => {
    await withP3Scratch(async (e) => {
      for (const who of ["app", "ingest", "worker", "recon", "noaccess"] as const) {
        const c = await e.login(who);
        await expectPg(c, `SELECT * FROM lead_signal_events_purge_log`, [], /permission denied/);
        await expectPg(c, `INSERT INTO lead_signal_events_purge_log (tenant_id, event_id, purged_by, ran_as, backend_pid, txid, reason) VALUES (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 1, 1, 'retention_expiry')`, [], /permission denied/);
      }
      // even the owner cannot rewrite or delete evidence: the guard triggers refuse
      await e.owner.query(`INSERT INTO lead_signal_events_purge_log (tenant_id, event_id, purged_by, ran_as, backend_pid, txid, reason) VALUES (gen_random_uuid(), gen_random_uuid(), 'tester', 'wos_owner', 1, 1, 'retention_expiry')`).catch(() => undefined);
      await expectPg(e.owner, `UPDATE lead_signal_events_purge_log SET purged_by = 'forged'`, [], /append-only|not allowed|cannot|denied|guard/i);
      await expectPg(e.owner, `DELETE FROM lead_signal_events_purge_log`, [], /append-only|not allowed|cannot|denied|guard/i);
    });
  });
});
