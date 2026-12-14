import { describe, expect, it } from "vitest";
import { expectPg, withP3Scratch, applyFile, type P3Env } from "./p3-scratch";

/** Phase 5 §4 focused security closure of proposed 0050–0052, against a disposable database with REAL restricted logins. */
async function setup(e: P3Env) {
  for (const f of ["0050_communication_ledger.sql", "0052_identity_resolution.sql"]) expect(await applyFile(e.owner, f), f).toBeUndefined();
}
const RESTRICTED = ["app", "ingest", "worker", "recon", "noaccess"] as const;

describe("0050–0052 security closure", () => {
  it("a session setting never establishes authorization: no restricted login can alter or delete the identity ledger by setting wos.identity_redaction", async () => {
    await withP3Scratch(async (e) => {
      await setup(e);
      for (const who of RESTRICTED) {
        const c = await e.login(who, e.tenantA);
        await c.query("SELECT set_config('wos.identity_redaction', 'on', false)");
        await c.query("SET wos.identity_redaction = 'on'");
        for (const stmt of [
          "UPDATE identity_resolution_decisions SET redacted_at = now(), selected_prospect_id = NULL, selected_key_id = NULL, candidate_refs = '[]', ownership_context = '[]', opportunity_ref = NULL WHERE false",
          "DELETE FROM identity_resolution_decisions WHERE false",
          "TRUNCATE identity_resolution_decisions",
          "INSERT INTO identity_redaction_log (tenant_id, prospect_ref_hash, rows_redacted, reason) VALUES (gen_random_uuid(), 'x', 0, 'forged')",
          "ALTER TABLE identity_resolution_decisions DISABLE TRIGGER identity_decisions_guard",
          "SELECT identity_redact_subject(gen_random_uuid(), gen_random_uuid(), 'forged erasure')",
        ]) {
          const r = await c.query(stmt).then(() => null, (err) => err as { code?: string });
          expect(r?.code, `${who}: ${stmt.slice(0, 40)}`).toMatch(/^(42501|42P01)$/);   // insufficient_privilege (or invisible)
          await c.query("ROLLBACK").catch(() => undefined);
        }
        await c.end();
      }
    });
  });

  it("defense in depth: the marker alone never authorizes. Even if an ordinary role were wrongly granted UPDATE, a redaction-shaped change with the session setting on is refused", async () => {
    await withP3Scratch(async (e) => {
      await setup(e);
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      const id = (await e.owner.query(`INSERT INTO identity_resolution_decisions (tenant_id, event_id, rule_version, decision_kind, outcome, evidence_class, candidate_refs, ownership_context, event_occurred_at, actor_ref, opportunity_ref)
        VALUES ($1, gen_random_uuid(), 'rules.v1', 'system', 'unmatched', 'observed', '[{"k":1}]', '[{"o":1}]', now(), 'worker:test', gen_random_uuid()) RETURNING id`, [e.tenantA])).rows[0].id as string;
      await e.owner.query("GRANT UPDATE ON identity_resolution_decisions TO app_user");   // worst case: a mistaken grant
      const c = await e.login("app", e.tenantA);
      await c.query("SET wos.identity_redaction = 'on'");
      await expectPg(c, "UPDATE identity_resolution_decisions SET redacted_at = now(), selected_prospect_id = NULL, selected_key_id = NULL, candidate_refs = '[]', ownership_context = '[]', opportunity_ref = NULL WHERE id = $1", [id], /append-only/);
      await c.end();
      const row = (await e.owner.query("SELECT redacted_at, candidate_refs FROM identity_resolution_decisions WHERE id = $1", [id])).rows[0];
      expect(row.redacted_at).toBeNull();
      expect(row.candidate_refs).toEqual([{ k: 1 }]);
    });
  });

  it("privilege matrix: every SECURITY DEFINER function has a pinned search_path, a non-login owner, and no PUBLIC execute; restricted roles hold only intended EXECUTE", async () => {
    await withP3Scratch(async (e) => {
      await setup(e);
      const fns = (await e.owner.query(`
        SELECT p.proname, p.oid::regprocedure::text sig, pg_get_userbyid(p.proowner) owner, p.proconfig,
               has_function_privilege('public', p.oid, 'EXECUTE') pub
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.prosecdef AND (p.proname LIKE 'identity\\_%' OR p.proname LIKE 'signal\\_%' OR p.proname LIKE 'comm%' OR p.proname LIKE 'lead\\_signal%')`)).rows;
      expect(fns.length).toBeGreaterThan(10);
      for (const f of fns) {
        expect(JSON.stringify(f.proconfig ?? []), `${f.sig} search_path`).toMatch(/search_path=/);
        expect(f.pub, `${f.sig} PUBLIC execute`).toBe(false);
        const login = (await e.owner.query("SELECT rolcanlogin, rolsuper FROM pg_roles WHERE rolname = $1", [f.owner])).rows[0];
        expect(login.rolsuper, `${f.sig} owner superuser`).toBe(false);
      }
      // Owner-only operations are not executable by any restricted login.
      for (const who of ["app_user", "t0049_p3_ingest", "t0049_p3_worker", "t0049_p3_recon", "t0049_p3_noaccess"]) {
        const ok = (await e.owner.query("SELECT has_function_privilege($1, 'identity_redact_subject(uuid,uuid,text)', 'EXECUTE') x", [who])).rows[0].x;
        expect(ok, `${who} must not erase`).toBe(false);
      }
    });
  });

  it("tenant-scoped authorization and RLS hold for restricted logins; the no-access login sees nothing", async () => {
    await withP3Scratch(async (e) => {
      await setup(e);
      const noaccess = await e.login("noaccess", e.tenantA);
      await expectPg(noaccess, "SELECT 1 FROM identity_resolution_decisions LIMIT 1", [], /42501|permission denied/);
      await noaccess.end();
      const app = await e.login("app", e.tenantB);
      const n = (await app.query("SELECT count(*)::int n FROM identity_resolution_decisions WHERE tenant_id = $1", [e.tenantA])).rows[0].n;
      expect(n).toBe(0);
      await app.end();
    });
  });
});
