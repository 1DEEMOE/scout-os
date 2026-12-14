import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyFile, withP3Scratch, type P3Env } from "./p3-scratch";
import { APPEND_ONLY, EXPECTED_EXECUTE, REQUIRED_FUNCTIONS, REQUIRED_TABLES, intelligenceReadiness, type RoleKind } from "../src/intelligence-readiness";

/**
 * Independent review finding F02: a restricted intelligence-readiness verification that cannot be fooled by errors, missing migrations or
 * over-privileged logins, and whose required-object lists are pinned to the migration SQL. Disposable database, REAL logins.
 */
const SQL = (f: string) => readFileSync(new URL(`../proposed/${f}`, import.meta.url), "utf8");
const FILES = ["0050_communication_ledger.sql", "0052_identity_resolution.sql", "0053_intelligence_evaluation.sql", "0054_contact_confirmation.sql", "0055_identity_erasure_verified_decisions.sql"];
const ALL = ["0049_lead_signal_events.sql", "0050_communication_ledger.sql", "0051_signal_ingestion_foundation.sql", "0052_identity_resolution.sql", "0053_intelligence_evaluation.sql", "0054_contact_confirmation.sql"];
async function chain(e: P3Env, files = FILES) { for (const f of files) expect(await applyFile(e.owner, f), f).toBeUndefined(); }
const asRole = async (e: P3Env, who: "app" | "ingest" | "worker", kind: RoleKind = who) => { const c = await e.login(who); try { return await intelligenceReadiness((s, p) => c.query(s, p), kind); } finally { await c.end(); } };
const failing = (r: { checks: { id: string; ok: boolean }[] }) => r.checks.filter((c) => !c.ok).map((c) => c.id);

describe("required-object lists are pinned to the migration SQL", () => {
  it("REQUIRED_TABLES is exactly the set of tables 0049-0054 create, and REQUIRED_FUNCTIONS exactly their SECURITY DEFINER functions", () => {
    const tables = new Set<string>(), fns = new Set<string>();
    for (const f of ALL) {
      const text = SQL(f);
      for (const m of text.matchAll(/^\s*CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?([a-z_0-9]+)/gim)) tables.add(m[1] as string);
      for (const chunk of text.split(/CREATE (?:OR REPLACE )?FUNCTION /i).slice(1)) {
        const name = /^(?:public\.)?([a-z_0-9]+)\(/i.exec(chunk)?.[1];
        const header = chunk.split(/\bAS \$/i)[0] ?? "";
        if (name && /SECURITY DEFINER/i.test(header)) fns.add(name);
      }
    }
    expect([...tables].sort()).toEqual([...REQUIRED_TABLES].sort());
    expect([...fns].sort()).toEqual([...REQUIRED_FUNCTIONS].sort());
    for (const kind of Object.keys(EXPECTED_EXECUTE) as RoleKind[]) for (const f of EXPECTED_EXECUTE[kind]) expect(REQUIRED_FUNCTIONS as readonly string[]).toContain(f);
    for (const t of APPEND_ONLY) expect(REQUIRED_TABLES as readonly string[]).toContain(t);
  });
});

describe("intelligence readiness, checked as each real restricted login", () => {
  it("reports READY for the runtime, worker and ingest logins on the full chain, and the catalog matches the pinned lists", async () => {
    await withP3Scratch(async (e) => {
      await chain(e);
      for (const who of ["app", "worker", "ingest"] as const) { const r = await asRole(e, who); expect(failing(r), `${who}: ${JSON.stringify(r.checks.filter((c) => !c.ok))}`).toEqual([]); expect(r.ready).toBe(true); }
      const cat = (await e.owner.query("SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef ORDER BY 1")).rows.map((x) => x.proname as string);
      expect(cat).toEqual([...REQUIRED_FUNCTIONS].sort());
    });
  }, 300_000);

  it("is NOT ready when 0055 is missing, when 0053/0054 are missing, or when a role is used as the wrong kind", async () => {
    await withP3Scratch(async (e) => {
      await chain(e, FILES.slice(0, 4));                                          // 0050, 0052, 0053, 0054 but NOT 0055
      const no55 = await asRole(e, "app");
      expect(no55.ready).toBe(false); expect(failing(no55)).toEqual(["migration_0055_effective"]);
      expect(await asRole(e, "worker", "app")).toMatchObject({ ready: false });    // worker login judged as the app kind: privilege sets differ
    });
    await withP3Scratch(async (e) => {
      await chain(e, FILES.slice(0, 2));                                          // 0050, 0052 only
      const r = await asRole(e, "app");
      expect(r.ready).toBe(false); expect(failing(r)).toEqual(expect.arrayContaining(["tables_present", "functions_present", "evaluation_queue"]));
    });
  }, 300_000);

  it("fails when a login holds more than it should: erasure EXECUTE, UPDATE on a ledger, a privileged role, or the owner itself", async () => {
    await withP3Scratch(async (e) => {
      await chain(e);
      await e.owner.query("GRANT EXECUTE ON FUNCTION identity_redact_subject(uuid, uuid, text) TO app_user");
      const a = await asRole(e, "app"); expect(a.ready).toBe(false); expect(failing(a)).toEqual(expect.arrayContaining(["execute_privileges_exact", "owner_only_functions_denied"]));
      await e.owner.query("REVOKE EXECUTE ON FUNCTION identity_redact_subject(uuid, uuid, text) FROM app_user");
      expect((await asRole(e, "app")).ready).toBe(true);                           // restored
      await e.owner.query("GRANT UPDATE ON intelligence_evaluations TO app_user");
      const b = await asRole(e, "app"); expect(failing(b)).toEqual(["append_only_ledgers"]);
      await e.owner.query("REVOKE UPDATE ON intelligence_evaluations FROM app_user");
      await e.owner.query("GRANT SELECT ON lead_signal_events_purge_log TO app_user");
      expect(failing(await asRole(e, "app"))).toEqual(["owner_only_tables_denied"]);
      await e.owner.query("REVOKE SELECT ON lead_signal_events_purge_log FROM app_user");
      await e.owner.query("ALTER TABLE signal_replay_ledger NO FORCE ROW LEVEL SECURITY");
      expect(failing(await asRole(e, "app"))).toEqual(["rls_forced"]);
      await e.owner.query("ALTER TABLE signal_replay_ledger FORCE ROW LEVEL SECURITY");
      await e.owner.query("ALTER TABLE identity_resolution_decisions ADD CONSTRAINT old_style CHECK (outcome <> 'verified_match' OR (selected_prospect_id IS NOT NULL AND selected_key_id IS NOT NULL))");
      expect(failing(await asRole(e, "app"))).toEqual(["migration_0055_effective"]);
      await e.owner.query("ALTER TABLE identity_resolution_decisions DROP CONSTRAINT old_style");
      expect((await asRole(e, "app")).ready).toBe(true);
      const c = await intelligenceReadiness((s, p) => e.owner.query(s, p), "app");  // wos_owner connecting as the runtime kind
      expect(c.ready).toBe(false); expect(failing(c)).toEqual(expect.arrayContaining(["role_not_privileged"]));
    });
  }, 300_000);

  it("fails when a login LACKS a privilege it needs (a revoked EXECUTE is not ready, and the failure names it)", async () => {
    await withP3Scratch(async (e) => {
      await chain(e);
      await e.owner.query("REVOKE EXECUTE ON FUNCTION signal_register_form_event FROM app_user");
      const a = await asRole(e, "app");
      expect(a.ready).toBe(false);
      expect(failing(a)).toEqual(["execute_privileges_exact"]);
      expect(JSON.stringify(a)).toContain("signal_register_form_event");
      await e.owner.query("GRANT EXECUTE ON FUNCTION signal_register_form_event TO app_user");
      expect((await asRole(e, "app")).ready).toBe(true);                           // restored
      await e.owner.query("REVOKE EXECUTE ON FUNCTION intelligence_eval_claim FROM wos_signal_worker");
      const w = await asRole(e, "worker");
      expect(w.ready).toBe(false);
      expect(failing(w)).toEqual(["execute_privileges_exact"]);
      await e.owner.query("GRANT EXECUTE ON FUNCTION intelligence_eval_claim TO wos_signal_worker");
      expect((await asRole(e, "worker")).ready).toBe(true);
    });
  }, 300_000);

  it("never reports ready from an error or an empty answer (fail closed)", async () => {
    const boom = await intelligenceReadiness(async () => { throw new Error("catalog unreadable"); }, "app");
    expect(boom.ready).toBe(false); expect(boom.checks.every((c) => !c.ok && c.detail.startsWith("UNVERIFIED"))).toBe(true);
    const empty = await intelligenceReadiness(async () => ({ rows: [] }), "app");
    expect(empty.ready).toBe(false);
    const partial = await intelligenceReadiness(async (sql) => { if (/pg_proc/.test(sql)) throw new Error("denied"); return { rows: [] }; }, "worker");
    expect(partial.ready).toBe(false);
  });
});
